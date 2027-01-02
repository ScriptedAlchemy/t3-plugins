/**
 * The digest of a pull request as a PR Lens graph document, so a change nobody drew a map for still
 * gets one, in the same picture language as a map somebody did: lanes of cards with the change
 * written on them, arrows for what builds on what, and a short tour.
 *
 * Lanes are the steps of the reading order. A card is a changed file. An arrow runs from the file
 * that adds a name to a file that uses it, and carries the name. The tour has one stop per step.
 * Everything here is worked out from the digest; nothing is written by a model.
 */
import {
  areaLabel,
  clip,
  listed,
  plural,
  stepTitle,
  type Digest,
  type DigestFile,
  type DigestRow,
  type DigestStep,
} from "./digest.ts";

export interface StoryReview {
  readonly url: string;
  readonly headOid: string | null;
  readonly baseOid?: string | null | undefined;
}

/** More cards than this and a map stops being read. The rest of a lane folds into one card. */
const MAX_CARDS = 28;
const MAX_LANES = 12;
const MAX_STOPS = 12;
const HEADING = 48;
const BODY = 140;

const shortArea = (area: string) => (area === "" ? "Root files" : area.slice(area.lastIndexOf("/") + 1));

/** A review's address: the host, the repository's path on it, and the review's number. */
export const REVIEW_URL =
  /^https?:\/\/([^/]+)\/(.+?)\/(?:-\/)?(?:pull|pulls|merge_requests|pull-requests)\/(\d+)/;

/** The repository a review belongs to, as a document records it, with the address it came from. */
export function reviewRepo(url: string) {
  const match = REVIEW_URL.exec(url);
  const [owner = "unknown", ...rest] = (match?.[2] ?? "").split("/");
  return {
    match,
    repo: {
      owner: clip(owner || "unknown", 64),
      name: clip(rest.join("/") || "unknown", 128),
      host: clip(match?.[1] ?? "unknown", 128),
    },
  };
}

/** A commit as a document records it. One the host did not name is all zeros. */
export const commitSha = (value: string | null | undefined) =>
  value && /^[0-9a-f]{7,40}$/.test(value.toLowerCase()) ? value.toLowerCase() : "0000000";

/** A legal, unique document id for anything named by a path. */
function idMaker() {
  const taken = new Set<string>();
  return (raw: string) => {
    const clean = raw.replace(/[^A-Za-z0-9._:/-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
    const base = (clean === "" ? "item" : clean).slice(-110);
    const start = /^[A-Za-z0-9]/.test(base) ? base : `f${base}`;
    let id = start;
    for (let copy = 2; taken.has(id); copy++) id = `${start}:${copy}`;
    taken.add(id);
    return id;
  };
}

function cardKind(file: DigestFile): string {
  if (file.role === "test") return "test";
  if (file.role === "config") return "config";
  if (file.role === "docs") return "other";
  return /\.(tsx|jsx|vue|svelte|astro|swift|kt)$/.test(file.name) ? "ui" : "module";
}

function cardDelta(file: DigestFile): "added" | "modified" | "removed" {
  return file.deleted ? "removed" : file.created ? "added" : "modified";
}

function cardSubtitle(file: DigestFile): string | undefined {
  const name = (names: ReadonlyArray<string>) =>
    names.length === 1 ? names[0]! : `${names[0]} and ${names.length - 1} more`;
  if (file.adds.length > 0) return clip(`adds ${name(file.adds)}`, 120);
  if (file.uses.length > 0) return clip(`uses ${name(file.uses)}`, 120);
  if (file.edits.length > 0) return clip(`edits ${file.edits[0]}`, 120);
  return undefined;
}

const stat = (additions: number, deletions: number) => `+${additions} / -${deletions}`;

/** What a stop on the tour is called: the area and the one thing it does. */
function stopHeading(step: DigestStep): string {
  if (step.kind !== "code") return clip(`${stepTitle(step)}: ${plural(step.rows.length, "file")}`, HEADING);
  const area = step.areas.map(shortArea).join(" and ");
  const files = step.rows.map((row) => row.file);
  const adds = [...new Set(files.flatMap((file) => file.adds))];
  const uses = [...new Set(files.flatMap((file) => file.uses))];
  const many = step.areas.length > 1;
  const options =
    adds.length > 0
      ? [`${area} ${many ? "add" : "adds"} ${adds[0]}`, `${area} ${many ? "add" : "adds"} ${plural(adds.length, "name")}`]
      : uses.length > 0
        ? [`${area} ${many ? "use" : "uses"} ${uses[0]}`, `${area} ${many ? "use" : "uses"} ${plural(uses.length, "new name")}`]
        : [`${area}: ${plural(files.length, "file")} edited`];
  return clip(options.find((option) => option.length <= HEADING) ?? options.at(-1)!, HEADING);
}

function stopBody(step: DigestStep, index: number): string {
  const tests = step.rows.reduce((sum, row) => sum + row.tests.length, 0);
  const files = step.rows.length * (step.areas.length > 1 ? 2 : 1);
  const parts: string[] = [];
  if (step.kind === "code") {
    if (step.uses.length > 0)
      parts.push(
        `Builds on ${step.uses.length === 1 ? "step" : "steps"} ${listed(step.uses.map((used) => String(used + 1)))}.`,
      );
    else if (step.usedBy > 0 && index === 0) parts.push("Start here.");
    if (step.usedBy > 0)
      parts.push(`${plural(step.usedBy, "later step")} ${step.usedBy === 1 ? "builds" : "build"} on it.`);
    if (step.areas.length > 1) parts.push("The same change in both.");
  }
  parts.push(
    `${plural(files, "file")}${tests > 0 ? ` and ${plural(tests, "test")}` : ""}, +${step.additions} −${step.deletions}.`,
  );
  if (step.untested) parts.push("No test changed.");
  return clip(parts.join(" "), BODY);
}

/**
 * The digest as a graph document, ready for `safeParseGraphDoc`. Null when the digest holds no
 * files, since a document needs a card.
 */
export function digestGraphDoc(digest: Digest, review: StoryReview): Record<string, unknown> | null {
  if (digest.steps.length === 0) return null;
  const id = idMaker();
  const { match, repo } = reviewRepo(review.url);

  // Steps past the lane limit share the last lane.
  const laneOf = (index: number) => Math.min(index, MAX_LANES - 1);
  const laneIds = digest.steps.slice(0, MAX_LANES).map((_, index) => id(`step-${index + 1}`));
  const lanes = laneIds.map((laneId, index) => {
    const step = digest.steps[index]!;
    const folded = index === MAX_LANES - 1 && digest.steps.length > MAX_LANES;
    return {
      id: laneId,
      label: clip(folded ? "Everything else" : stepTitle(step), 120),
      subtitle: `Step ${index + 1}`,
      order: index,
    };
  });

  // The biggest files keep their own card. Past the limit, a lane's smaller files share one.
  const rows = digest.steps.flatMap((step, index) => step.rows.map((row) => ({ row, index })));
  const weight = (row: DigestRow) => row.file.additions + row.file.deletions + row.file.adds.length * 50;
  const kept = new Set(
    rows.length <= MAX_CARDS
      ? rows.map((entry) => entry.row)
      : [...rows].sort((a, b) => weight(b.row) - weight(a.row)).slice(0, MAX_CARDS).map((entry) => entry.row),
  );
  const nodeOf = new Map<string, string>();
  const nodes: Array<Record<string, unknown>> = [];
  const card = (file: DigestFile, lane: string, extra: ReadonlyArray<string>) => {
    const nodeId = id(file.path);
    nodeOf.set(file.path, nodeId);
    const subtitle = cardSubtitle(file);
    const line = file.firstLine ?? undefined;
    nodes.push({
      id: nodeId,
      label: clip(file.name, 120),
      kind: cardKind(file),
      delta: cardDelta(file),
      lane,
      ...(subtitle && { subtitle }),
      files: [
        {
          path: file.path,
          ...(line !== undefined && !file.deleted && { startLine: line }),
          ...(file.deleted && { revision: "base" }),
        },
      ],
      badges: [stat(file.additions, file.deletions), ...extra].map((badge) => clip(badge, 120)),
    });
    return nodeId;
  };
  const foldedByLane = new Map<string, DigestRow[]>();
  for (const { row, index } of rows) {
    const lane = laneIds[laneOf(index)]!;
    if (!kept.has(row)) {
      foldedByLane.set(lane, [...(foldedByLane.get(lane) ?? []), row]);
      continue;
    }
    const merged = row.twin?.merged ? row.twin : undefined;
    card(
      row.file,
      lane,
      merged
        ? [
            merged.differ === 0
              ? `same in ${shortArea(merged.file.area)}`
              : `${plural(merged.differ, "line")} ${merged.differ === 1 ? "differs" : "differ"} in ${shortArea(merged.file.area)}`,
          ]
        : [],
    );
    if (merged) nodeOf.set(merged.file.path, nodeOf.get(row.file.path)!);
    for (const test of row.tests) card(test, lane, []);
  }
  for (const [lane, folded] of foldedByLane) {
    const files = folded.flatMap((row) => [row.file, ...row.tests]);
    const nodeId = id(`${lane}/more`);
    for (const file of files) nodeOf.set(file.path, nodeId);
    nodes.push({
      id: nodeId,
      label: plural(files.length, "smaller file"),
      kind: "other",
      delta: "modified",
      lane,
      files: files.slice(0, 64).map((file) => ({ path: file.path })),
      badges: [
        stat(
          files.reduce((sum, file) => sum + file.additions, 0),
          files.reduce((sum, file) => sum + file.deletions, 0),
        ),
      ],
    });
  }

  // An arrow runs from the file that adds a name to a file that uses it. A card keeps only the
  // arrow for the widest-used name it takes, or the picture is all arrows. A test sits under the
  // file it exercises and needs none.
  const tests = new Set(rows.flatMap((entry) => entry.row.tests.map((test) => test.path)));
  const arrows = new Map<string, { from: string; to: string; names: string[]; spread: number }>();
  for (const name of digest.names)
    for (const user of name.files) {
      if (name.origins.includes(user) || tests.has(user)) continue;
      // A name several files declare is used from the one nearest: the same step, else the first.
      const origin = name.origins[0]!;
      const from = nodeOf.get(origin);
      const to = nodeOf.get(user);
      if (!from || !to || from === to) continue;
      const key = `${from}\u0000${to}`;
      const arrow = arrows.get(key) ?? { from, to, names: [], spread: 0 };
      arrow.names.push(name.name);
      arrow.spread = Math.max(arrow.spread, name.files.length);
      arrows.set(key, arrow);
    }
  const widest = new Map<string, { from: string; to: string; names: string[]; spread: number }>();
  for (const arrow of arrows.values()) {
    const best = widest.get(arrow.to);
    if (!best || arrow.spread > best.spread) widest.set(arrow.to, arrow);
  }
  const drawn = [...arrows.values()].filter((arrow) => widest.get(arrow.to) === arrow);
  const laneOfNode = new Map(nodes.map((node) => [node.id as string, node.lane as string]));
  const placed = new Map<string, number>();
  const rank: Record<string, number> = {};
  for (const node of nodes) {
    const lane = node.lane as string;
    rank[node.id as string] = placed.get(lane) ?? 0;
    placed.set(lane, (placed.get(lane) ?? 0) + 1);
  }
  // The hero is the widest-used name where it first crosses into another step.
  const hero = drawn
    .filter((arrow) => laneOfNode.get(arrow.from) !== laneOfNode.get(arrow.to))
    .sort((a, b) => b.spread - a.spread)[0];
  const edges = drawn.slice(0, 512).map((arrow, index) => ({
    id: `uses-${index + 1}`,
    from: arrow.from,
    to: arrow.to,
    kind: "dependency",
    delta: "added",
    label: clip(arrow.names.length === 1 ? arrow.names[0]! : `${arrow.names[0]} +${arrow.names.length - 1}`, 120),
    emphasis: arrow === hero ? "hero" : "normal",
    animated: arrow === hero,
    files: [],
  }));

  const stops = digest.steps.slice(0, MAX_STOPS).map((step, index) => ({
    id: `stop-${index + 1}`,
    heading: stopHeading(step),
    body: stopBody(step, index),
    focus: { kind: "selection", lanes: [laneIds[laneOf(index)]!] },
  }));

  const codeSteps = digest.steps.filter((step) => step.kind === "code");
  const untested = codeSteps.filter((step) => step.untested).flatMap((step) => step.areas.map(areaLabel));
  const shared = digest.names.filter((name) => name.files.length > 1);
  const mirrored = codeSteps.filter((step) => step.areas.length > 1);
  const summary = [
    `${plural(digest.files, "file")} in ${plural(new Set(codeSteps.flatMap((step) => step.areas)).size, "area")} of code, +${digest.additions} −${digest.deletions}.`,
    shared.length > 0 &&
      `Adds ${plural(shared.length, "name")} that other files use; the most used are ${listed(shared.slice(0, 3).map((name) => name.name))}.`,
    ...mirrored.map((step) => `${listed(step.areas.map(areaLabel))} carry the same change.`),
    untested.length > 0 && `No test changed for ${listed(untested)}.`,
  ]
    .filter(Boolean)
    .join(" ");

  return {
    schemaVersion: "0.3.1",
    kind: "graph",
    title: clip(match ? `#${match[3]} · ${match[2]}` : "This pull request", 120),
    summary: clip(summary, 2000),
    lenses: ["architecture"],
    provenance: {
      repo,
      base: { sha: commitSha(review.baseOid) },
      head: { sha: commitSha(review.headOid) },
      ...(match && { pullRequest: { number: Number(match[3]), url: match[0] } }),
      generator: { name: "t3-pr-lens-digest", version: "1" },
    },
    lanes,
    nodes,
    edges,
    stats: { filesChanged: digest.files, additions: digest.additions, deletions: digest.deletions, chips: [] },
    ...(stops.length >= 2 && { walkthrough: { steps: stops } }),
    // Cards run down a lane in reading order, a test under the file it exercises. The renderer
    // treats a rank as a floor, so an arrow still never points upward.
    layout: { laneOrder: laneIds, rank },
  };
}
