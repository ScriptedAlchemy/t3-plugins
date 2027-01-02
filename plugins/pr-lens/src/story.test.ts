import { safeParseGraphDoc } from "@coldtea/pr-lens-schema";
import { expect, it } from "@rstest/core";

import { buildDigest, type DigestInputFile } from "./digest.ts";
import { digestGraphDoc } from "./story.ts";

const review = {
  url: "https://github.com/acme/app/pull/42",
  headOid: "4C19AE2B7D6E5F4A3B2C1D0E9F8A7B6C5D4E3F2A",
  baseOid: null,
};

/** A changed file as its new text. A row starting with `+` was added; any other starts with a space. */
function changed(path: string, rows: ReadonlyArray<string>) {
  const changedRanges = rows.flatMap((row, index) =>
    row.startsWith("+") ? [{ side: "right" as const, startLine: index + 1, endLine: index + 1 }] : [],
  );
  const file: DigestInputFile = {
    path,
    pathSide: "right",
    changedRanges,
    additions: changedRanges.length,
    deletions: 0,
    unresolvedThreads: 0,
  };
  return { file, text: rows.map((row) => row.slice(1)).join("\n") };
}

function story(entries: ReadonlyArray<ReturnType<typeof changed>>, extra: DigestInputFile[] = []) {
  const digest = buildDigest(
    [...entries.map((entry) => entry.file), ...extra],
    new Map(entries.map((entry) => [entry.file.path, entry.text])),
  );
  const parsed = safeParseGraphDoc(digestGraphDoc(digest, review));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.value;
}

const api = changed("packages/api/src/turns.ts", [
  "+export type TurnResult = { readonly done: boolean };",
]);
const runtime = changed("packages/runtime/src/run.ts", [
  ' import { old } from "./old.ts";',
  '+import type { TurnResult } from "@acme/api/turns";',
  "+export function runTurn(): TurnResult {",
  "+  return { done: true };",
  "+}",
]);
const runtimeTest = changed("packages/runtime/src/run.test.ts", [
  '+import { runTurn } from "./run.ts";',
  "+it('runs', () => expect(runTurn().done).toBe(true));",
]);
const app = changed("apps/web/src/Panel.tsx", [
  ' import { runTurn } from "@acme/runtime/run";',
  " export function Panel() {",
  "+  return runTurn();",
  " }",
]);
const removed: DigestInputFile = {
  path: "apps/web/src/Legacy.tsx",
  pathSide: "left",
  changedRanges: [{ side: "left", startLine: 1, endLine: 30 }],
  additions: 0,
  deletions: 30,
  unresolvedThreads: 0,
};

it("draws a change nobody mapped as a document the upstream schema accepts", () => {
  const doc = story([app, api, runtimeTest, runtime], [removed]);
  // A lane per step of the reading order, in that order.
  expect(doc.lanes.map((lane) => [lane.label, lane.subtitle])).toEqual([
    ["packages/api", "Step 1"],
    ["packages/runtime", "Step 2"],
    ["apps/web", "Step 3"],
  ]);
  expect(doc.layout?.laneOrder).toEqual(doc.lanes.map((lane) => lane.id));
  expect(doc.nodes.map((node) => [node.label, node.delta, node.kind, node.subtitle, node.badges])).toEqual([
    // A file whose every line is new is drawn as new; one only on the base side as removed.
    ["turns.ts", "added", "module", "adds TurnResult", ["+1 / -0"]],
    ["run.ts", "modified", "module", "adds runTurn", ["+4 / -0"]],
    ["run.test.ts", "added", "test", "uses runTurn", ["+2 / -0"]],
    ["Panel.tsx", "modified", "ui", "uses runTurn", ["+1 / -0"]],
    ["Legacy.tsx", "removed", "ui", undefined, ["+0 / -30"]],
  ]);
  expect(doc.provenance).toMatchObject({
    repo: { owner: "acme", name: "app", host: "github.com" },
    head: { sha: "4c19ae2b7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a" },
    pullRequest: { number: 42 },
  });
  expect(doc.stats).toMatchObject({ filesChanged: 5, additions: 8, deletions: 30 });
});

it("draws one arrow into a card, for the widest-used name it takes, and none into a test", () => {
  const doc = story([app, api, runtimeTest, runtime]);
  const label = (id: string) => doc.nodes.find((node) => node.id === id)!.label;
  expect(doc.edges.map((edge) => [label(edge.from), label(edge.to), edge.label, edge.emphasis])).toEqual([
    // `runTurn` reaches two files and `TurnResult` one, so the hero is where `runTurn` leaves its step.
    ["run.ts", "Panel.tsx", "runTurn", "hero"],
    ["turns.ts", "run.ts", "TurnResult", "normal"],
  ]);
  // A test sits under the file it exercises: a rank is how the renderer is told so.
  const ranks = doc.layout?.rank ?? {};
  const id = (name: string) => doc.nodes.find((node) => node.label === name)!.id;
  expect(ranks[id("run.test.ts")]).toBe((ranks[id("run.ts")] ?? 0) + 1);
});

it("tours the steps in a heading and a line each, within the lengths a tour allows", () => {
  const doc = story([app, api, runtimeTest, runtime]);
  expect(doc.walkthrough?.steps.map((step) => [step.heading, step.body])).toEqual([
    ["api adds TurnResult", "Start here. 1 later step builds on it. 1 file, +1 −0. No test changed."],
    ["runtime adds runTurn", "Builds on step 1. 1 later step builds on it. 1 file and 1 test, +6 −0."],
    ["web uses runTurn", "Builds on step 2. 1 file, +1 −0. No test changed."],
  ]);
  // Each stop lights the lane of its step.
  expect(
    doc.walkthrough?.steps.map((step) => (step.focus.kind === "selection" ? step.focus.lanes : [])),
  ).toEqual(doc.lanes.map((lane) => [lane.id]));
});

it("folds a very large change into a map that can still be read", () => {
  const files = Array.from({ length: 15 }, (_, area) =>
    Array.from({ length: 5 }, (_, index) =>
      changed(`packages/area${area}/src/a-very-long-module-name-for-file-number-${index}.ts`, [
        `+export const value${area}x${index} = ${index};`,
        ...Array.from({ length: index }, () => "+// more"),
      ]),
    ),
  ).flat();
  const doc = story(files);
  expect(doc.lanes).toHaveLength(12);
  expect(doc.lanes.at(-1)?.label).toBe("Everything else");
  // The largest files keep a card; the rest of each lane shares one.
  expect(doc.nodes.filter((node) => node.kind !== "other")).toHaveLength(28);
  expect(doc.nodes.some((node) => /^\d+ smaller files?$/.test(node.label))).toBe(true);
  expect(doc.walkthrough?.steps).toHaveLength(12);
  for (const step of doc.walkthrough?.steps ?? []) {
    expect(step.heading.length).toBeLessThanOrEqual(48);
    expect(step.body.length).toBeLessThanOrEqual(140);
  }
});

it("gives every card a legal id of its own, whatever its path looks like", () => {
  const doc = story([
    changed("src/[id]/page (copy).tsx", ["+export const a = 1;"]),
    changed("src/@modal/.hidden/page.tsx", ["+export const b = 1;"]),
    changed("über/naïve file.ts", ["+export const c = 1;"]),
  ]);
  const ids = doc.nodes.map((node) => node.id);
  expect(new Set(ids).size).toBe(3);
  for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/);
});

it("has no tour for one step and no document for no files", () => {
  expect(story([api]).walkthrough).toBeUndefined();
  expect(digestGraphDoc(buildDigest([], new Map()), review)).toBeNull();
});
