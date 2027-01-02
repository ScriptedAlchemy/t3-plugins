import { postmarkRefactorGraph } from "@coldtea/pr-lens-schema/examples";
import { expect, it } from "@rstest/core";
import * as Schema from "effect/Schema";
import type { PullRequestCodeViewProps } from "t3_api/ui";

import { buildDigest, type DigestInputFile } from "./digest.ts";
import { writeTask } from "./release.ts";
import { MapDraft, MapRequest, type MapAnswer, type MapDraftInput } from "./writer.ts";
import { afterOutcome, mayAsk, nextStep, onEntering, settled, TIGHT_MS, WRITING_MS, type Stored } from "./writerRules.ts";
import {
  assembleWrittenMap,
  canWriteMap,
  checkWrittenMap,
  draftedMap,
  fitRequest,
  mapRequest,
  PROMPT_LIMITS,
  requestWrittenMap,
  writtenMapPrompt,
  type MapClient,
} from "./written.ts";

const review = {
  url: "https://github.com/acme/app/pull/42",
  headOid: "4c19ae2b7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a",
  baseOid: "9c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d",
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
  additions: 0,
  deletions: 30,
  unresolvedThreads: 0,
};
const entries = [api, runtime, runtimeTest, app];
const files = [...entries.map((entry) => entry.file), removed];
const texts = new Map(entries.map((entry) => [entry.file.path, entry.text]));
const digest = buildDigest(files, texts);
const paths = files.map((file) => file.path);
const request = mapRequest({
  digest,
  files,
  texts,
  review,
  title: "Let a panel start a turn",
  description: "Panels can now run a turn on their thread.",
});

/** What a model might answer for the change above. */
const draft: MapDraftInput = {
  title: "Panels can start a turn",
  summary: "A panel runs a turn through the runtime, which answers with a TurnResult.",
  lanes: [
    { id: "web", label: "Web app", subtitle: "apps/web" },
    { id: "packages", label: "Packages" },
  ],
  cards: [
    {
      id: "panel",
      label: "Panel",
      kind: "ui",
      delta: "modified",
      lane: "web",
      summary: "Runs a turn when it is drawn.",
      files: [{ path: "apps/web/src/Panel.tsx", startLine: 3, endLine: 3 }],
    },
    {
      id: "legacy",
      label: "Legacy panel",
      kind: "ui",
      delta: "removed",
      lane: "web",
      files: [{ path: "apps/web/src/Legacy.tsx", startLine: 1 }],
    },
    {
      id: "run-turn",
      label: "runTurn",
      kind: "function",
      delta: "new",
      lane: "packages",
      files: [{ path: "packages/runtime/src/run.ts" }, { path: "packages/runtime/src/run.test.ts" }],
    },
    {
      id: "turn-result",
      label: "TurnResult",
      kind: "type",
      delta: "added",
      lane: "packages",
      files: [{ path: "packages/api/src/turns.ts" }],
    },
  ],
  arrows: [
    { from: "panel", to: "run-turn", label: "starts a turn", kind: "call", delta: "added", hero: true },
    { from: "run-turn", to: "turn-result", label: "answers with", kind: "data", delta: "added", hero: true },
  ],
  flow: {
    title: "Starting a turn",
    steps: [
      { from: "panel", to: "run-turn", label: "run", delta: "added" },
      { from: "run-turn", to: "panel", label: "TurnResult", kind: "return", delta: "added" },
    ],
  },
  tour: [
    { heading: "Panel now starts a turn", body: "Drawing the panel runs a turn on its thread.", cards: ["panel", "run-turn"] },
    { heading: "runTurn answers with a TurnResult", body: "The caller learns whether the turn finished.", steps: [2] },
    { heading: "Legacy panel removed", body: "Nothing draws the old panel any more.", cards: ["legacy"] },
  ],
};

function accepted() {
  const assembled = assembleWrittenMap(draft, request, "fast-model");
  if (!assembled.ok) throw new Error(assembled.problems.join("\n"));
  return assembled.doc as Record<string, any>;
}

it("gives the writer the facts of the change and the lines it added", () => {
  const prompt = writtenMapPrompt(request);
  expect(prompt).toContain("Title: Let a panel start a turn");
  expect(prompt).toContain("Panels can now run a turn on their thread.");
  expect(prompt).toContain("5 changed files, +8 -30.");
  // Reading order, with what each file adds and uses, and which test goes with it.
  expect(prompt.indexOf("packages/api/src/turns.ts")).toBeLessThan(prompt.indexOf("apps/web/src/Panel.tsx"));
  expect(prompt).toContain("- packages/api/src/turns.ts (code; new file; +1 -0; adds TurnResult)");
  expect(prompt).toMatch(/- packages\/runtime\/src\/run\.ts \(code; changed; \+4 -0; adds runTurn; uses TurnResult; tested by run\.test\.ts\)/);
  expect(prompt).toContain("- apps/web/src/Legacy.tsx (code; deleted; +0 -30)");
  // An added line keeps its number, so a card can cite it. A line that was there before is left out.
  expect(prompt).toContain("    3| export function runTurn(): TurnResult {");
  expect(prompt).not.toContain('import { old } from "./old.ts"');
  expect(Schema.decodeUnknownSync(MapRequest)(request)).toEqual(request);
});

/** The JSON schema T3 appends to the prompt and hands to the provider, built the way its GenerationPort builds it. */
function answerSchema(codec: Schema.Top = MapDraft) {
  const document = Schema.toJsonSchemaDocument(Schema.toEncoded(codec), { onExcessProperty: "error" });
  return { ...document.schema, ...(document.definitions ? { $defs: document.definitions } : {}) } as Record<string, unknown>;
}

/**
 * What a provider with strict structured output would refuse in a schema: an object that allows
 * other keys or leaves a property out of `required`, a number that is not a plain number, and any
 * keyword beyond the few every such provider takes.
 */
function strictProblems(schema: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const types = ["object", "array", "string", "number", "integer", "boolean", "null"];
  const walk = (node: unknown, at: string) => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return void problems.push(`${at} is not a schema`);
    const part = node as Record<string, unknown>;
    for (const keyword of Object.keys(part))
      if (!["type", "properties", "required", "additionalProperties", "items", "anyOf"].includes(keyword))
        problems.push(`${at} uses ${keyword}`);
    if (Array.isArray(part.anyOf)) {
      if (at === "$") problems.push("$ is a choice, and the answer has to be one object");
      part.anyOf.forEach((branch, index) => walk(branch, `${at}.anyOf[${index}]`));
      return;
    }
    if (typeof part.type !== "string" || !types.includes(part.type)) return void problems.push(`${at} has the type ${JSON.stringify(part.type)}`);
    if (part.type === "array") walk(part.items, `${at}.items`);
    if (part.type !== "object") return;
    const properties = (part.properties ?? {}) as Record<string, unknown>;
    const required = Array.isArray(part.required) ? part.required : [];
    if (part.additionalProperties !== false) problems.push(`${at} allows other keys`);
    for (const name of Object.keys(properties)) {
      if (!required.includes(name)) problems.push(`${at}.${name} is not required`);
      walk(properties[name], `${at}.${name}`);
    }
    for (const name of required) if (!(name in properties)) problems.push(`${at} requires ${name}, which it does not describe`);
  };
  const { $defs, ...root } = schema;
  if ($defs !== undefined && JSON.stringify($defs) !== "{}") problems.push("$ refers to definitions");
  walk(root, "$");
  return problems;
}

it("asks for the answer in a shape a strict provider takes", () => {
  expect(strictProblems(answerSchema())).toEqual([]);
  expect(answerSchema()).toMatchObject({ type: "object", additionalProperties: false });
  // The walk notices what a provider refused in the first schema: a key that may be left out, and
  // a number that may also be "NaN" or "Infinity".
  const loose = Schema.Struct({
    lanes: Schema.Array(Schema.Struct({ id: Schema.String, subtitle: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
    line: Schema.Number,
    count: Schema.Int,
  });
  expect(strictProblems(answerSchema(loose))).toEqual([
    "$.lanes.items.subtitle is not required",
    "$.line.anyOf[1] uses enum",
    "$.count uses minimum",
    "$.count uses maximum",
  ]);
  // A whole answer, with null where a part has nothing, decodes. One that leaves a key out does
  // not: T3 drops it, and the repair is told why.
  const decode = Schema.decodeUnknownOption(MapDraft, { onExcessProperty: "error" });
  const whole = {
    title: "t",
    summary: "s",
    lanes: [{ id: "web", label: "Web", subtitle: null }],
    cards: [{ id: "a", label: "A", kind: "ui", delta: "added", lane: "web", subtitle: null, summary: null, files: [{ path: "a.ts", startLine: 3, endLine: null }] }],
    arrows: [{ from: "a", to: "a", label: null, kind: "call", delta: "added", hero: null }],
    flow: null,
    tables: null,
    tour: [{ heading: "h", body: "b", cards: ["a"], steps: null, tables: null }],
  };
  expect(decode(whole)._tag).toBe("Some");
  expect(decode({ ...whole, flow: undefined })._tag).toBe("None");
  expect(decode({ ...whole, lanes: [{ id: "web", label: "Web" }] })._tag).toBe("None");
  expect(writtenMapPrompt(request)).toContain("Every key named here is in the answer.");
});

it("keeps a large change inside what T3 takes, and cuts lines before facts", () => {
  const wide = "const value = compute(input) // ✓ checked, ünïcode and all ".repeat(2);
  const many = Array.from({ length: 120 }, (_, index) =>
    changed(
      index % 10 === 0 ? `packages/p${index}/pnpm-lock.yaml` : `packages/p${index}/src/part${index}.ts`,
      [`+export function part${index}() {`, ...Array.from({ length: 200 }, () => `+  ${wide}`), "+}"],
    ),
  );
  const big = mapRequest({
    digest: buildDigest(many.map((entry) => entry.file), new Map(many.map((entry) => [entry.file.path, entry.text]))),
    files: many.map((entry) => entry.file),
    texts: new Map(many.map((entry) => [entry.file.path, entry.text])),
    review,
  });
  const schema = JSON.stringify(answerSchema());
  const size = (text: string) => new TextEncoder().encode(text).byteLength;
  for (const options of [{}, { tight: true }, { problems: Array.from({ length: 12 }, () => "x".repeat(400)) }]) {
    const prompt = writtenMapPrompt(fitRequest(big, options), options);
    expect(prompt.length).toBeLessThanOrEqual(options.tight ? PROMPT_LIMITS.tightChars : PROMPT_LIMITS.chars);
    expect(size(prompt) + size(schema) + 64).toBeLessThanOrEqual(PROMPT_LIMITS.bytes);
    expect(size(schema)).toBeLessThanOrEqual(PROMPT_LIMITS.schemaBytes);
  }
  const prompt = writtenMapPrompt(big);
  // Every file the request lists keeps its line of facts, and the rest are counted.
  expect(big.files.length + big.more).toBe(120);
  for (const file of big.files) expect(prompt).toContain(`- ${file.path} (`);
  // Each code file's declaration is shown before any file is shown in full. A lockfile's lines never are.
  const code = big.files.filter((file) => file.role === "source");
  expect(code.length).toBeGreaterThan(50);
  expect(code.every((file) => file.lines[0]?.text[0]?.startsWith("export function part"))).toBe(true);
  expect(big.files.filter((file) => file.path.endsWith("pnpm-lock.yaml")).every((file) => file.lines.length === 0)).toBe(true);
  expect(size(JSON.stringify(big))).toBeLessThanOrEqual(60_000);
});

it("turns a draft into a whole document, filling in what takes no judgment", () => {
  const doc = accepted();
  const checked = checkWrittenMap(doc, paths);
  if (!checked.ok) throw new Error(checked.problems.join("\n"));
  expect(checked.uncovered).toEqual([]);
  expect(doc.provenance).toMatchObject({
    repo: { owner: "acme", name: "app", host: "github.com" },
    head: { sha: review.headOid },
    base: { sha: review.baseOid },
    pullRequest: { number: 42, title: "Let a panel start a turn" },
    generator: { name: "t3-pr-lens-writer", model: "fast-model" },
  });
  expect(doc.stats).toMatchObject({ filesChanged: 5, additions: 8, deletions: 30 });
  expect(doc.lenses).toEqual(["architecture", "data-flow"]);
  const card = (id: string) => checked.doc.nodes.find((node) => node.id === id)!;
  // The lines behind a card are counted from its files, and a deleted file is cited on the old side.
  expect(card("run-turn")).toMatchObject({ delta: "added", badges: ["+6 / -0"] });
  expect(card("legacy").files).toEqual([{ path: "apps/web/src/Legacy.tsx", revision: "base" }]);
  expect(card("turn-result").kind).toBe("other");
  // One arrow is the hero, however many the model marked.
  expect(checked.doc.edges.map((edge) => edge.emphasis)).toEqual(["hero", "normal"]);
  expect(checked.doc.walkthrough?.steps.map((step) => [step.stage, step.focus])).toEqual([
    [{ kind: "view", view: "overview" }, expect.objectContaining({ nodes: ["panel", "run-turn"], edges: ["arrow-1"] })],
    [{ kind: "flow", flow: "flow" }, expect.objectContaining({ messages: ["step-2"] })],
    [{ kind: "view", view: "overview" }, expect.objectContaining({ nodes: ["legacy"] })],
  ]);
});

it("sends a draft that names what it does not have back in the model's own terms", () => {
  const broken: MapDraftInput = {
    ...draft,
    cards: draft.cards.map((card) => (card.id === "panel" ? { ...card, lane: "phone", delta: "risky" } : card)),
    arrows: [{ from: "panel", to: "server", kind: "call", delta: "added" }],
    tour: [{ heading: "Only stop", body: "One.", cards: ["nowhere"] }],
  };
  const assembled = assembleWrittenMap(broken, request, null);
  expect(assembled).toMatchObject({ ok: false });
  expect(assembled.ok ? [] : assembled.problems).toEqual([
    'The card "panel" is in the lane "phone", which is not one of the lanes.',
    'The card "panel" has the delta "risky". Use added, modified, removed or unchanged.',
    'Arrow 1 runs from "panel" to "server", and the second is not a card.',
    "The tour needs 3 to 7 stops.",
    'Stop 1 of the tour names the card "nowhere", which the map does not have.',
  ]);
  // A heading far over its length is the schema's to refuse, named as the model wrote it.
  const long = draftedMap(
    { ...draft, tour: draft.tour.map((stop, index) => (index === 0 ? { ...stop, heading: "x".repeat(90) } : stop)) },
    request,
    null,
  );
  expect(long.ok ? [] : long.problems.join("\n")).toMatch(/^tour\[0\]\.heading: /);
  // One a little over is cut at a word instead.
  const near = draftedMap(
    { ...draft, tour: draft.tour.map((stop, index) => (index === 0 ? { ...stop, heading: "Panel now starts a turn on the thread it belongs to" } : stop)) },
    request,
    null,
  );
  expect(near.ok && near.doc.walkthrough?.steps[0]?.heading).toBe("Panel now starts a turn on the thread it…");
});

it("refuses a document that is not a map of this change", () => {
  const problems = (doc: unknown, changedPaths = paths) => {
    const checked = checkWrittenMap(doc, changedPaths);
    return checked.ok ? [] : checked.problems;
  };
  // Not the schema's shape.
  expect(problems({ ...accepted(), nodes: [] })[0]).toMatch(/^cards: /);
  expect(problems("a map")).not.toEqual([]);
  // The upstream golden is a fine document, of another change.
  expect(problems(postmarkRefactorGraph, ["functions/src/broadcast/schema.ts"]).join("\n")).toContain(
    'The card "queue-route" cites app/api/broadcasts/queue/route.ts, which this change does not touch.',
  );
  // An arrow to a card that is not there.
  const dangling = accepted();
  dangling.edges = [...dangling.edges, { id: "lost", from: "panel", to: "nowhere", kind: "call", delta: "added" }];
  expect(problems(dangling).join("\n")).toContain("unknown node 'nowhere'");
  // Findings, as a key of the document or of a card. Upstream has no place for them by design.
  expect(problems({ ...accepted(), findings: [{ severity: "high", text: "Race in runTurn" }] })).not.toEqual([]);
  const judged = accepted();
  judged.nodes = judged.nodes.map((node: object) => ({ ...node, risk: "high" }));
  expect(problems(judged)).not.toEqual([]);
  // A card the change made, tied to no file.
  const untied = accepted();
  untied.nodes = untied.nodes.map((node: { id: string }) => (node.id === "panel" ? { ...node, files: [], badges: [] } : node));
  expect(problems(untied)).toContain('The card "panel" is modified and cites no changed file.');
});

it("refuses a map of a corner of the change, and lists what a fair one leaves out", () => {
  const only = (kept: ReadonlyArray<string>) => {
    const doc = accepted();
    doc.nodes = doc.nodes.filter((node: { id: string }) => kept.includes(node.id));
    doc.edges = [];
    doc.flows = [];
    doc.lenses = ["architecture"];
    doc.views = doc.views.filter((view: { id: string }) => view.id === "overview");
    delete doc.walkthrough;
    return checkWrittenMap(doc, paths);
  };
  // One of four code files.
  expect(only(["turn-result"])).toEqual({
    ok: false,
    problems: ["The map cites 1 of the 4 changed code files. Put each file under the card it belongs to, so that at least half are on the map."],
  });
  // Half of them is a map, with the rest told to the reader.
  expect(only(["turn-result", "panel"])).toMatchObject({
    ok: true,
    uncovered: ["packages/runtime/src/run.ts", "packages/runtime/src/run.test.ts", "apps/web/src/Legacy.tsx"],
  });
  // Tests alone do not make up for the code.
  const tests = accepted();
  tests.nodes = tests.nodes
    .filter((node: { id: string }) => node.id === "run-turn")
    .map((node: object) => ({ ...node, files: [{ path: "packages/runtime/src/run.test.ts" }] }));
  tests.edges = [];
  tests.flows = [];
  tests.lenses = ["architecture"];
  tests.views = [];
  delete tests.walkthrough;
  expect(checkWrittenMap(tests, paths).ok).toBe(false);
  // The server counts the half over the files the model was shown.
  expect(checkWrittenMap(tests, paths, { shown: ["packages/runtime/src/run.test.ts"] }).ok).toBe(true);
});

it("decides who may send, and what a late or lost answer may change", () => {
  const writing = (by: string, sent: boolean, at = 0, attempt: 1 | 2 = 1): Stored => ({ status: "writing", by, at, sent, attempt });
  const written: Stored = { status: "written", at: 5 };
  const fresh = { key: "a", again: false, seen: null };
  // Two jobs for one head: the second finds the first's claim, and a written map, and sends nothing.
  expect(onEntering(null, fresh, 0)).toBe("send");
  expect(onEntering(writing("b", true), fresh, 1)).toBe("yield");
  expect(onEntering(written, fresh, 9)).toBe("yield");
  // A job tried again after its request went out does not send it twice.
  expect(onEntering(writing("a", true), fresh, 1)).toBe("lost");
  expect(onEntering(writing("a", false, 0, 2), fresh, 1)).toBe("send");
  // An abandoned claim frees the head, and reads as what it cost.
  expect(onEntering(writing("b", false), fresh, WRITING_MS)).toBe("send");
  expect(settled(writing("b", true), WRITING_MS)).toEqual({ status: "failed", reason: "no-answer", at: 0 });
  expect(settled(writing("b", false), WRITING_MS)).toBeNull();
  // Retry replaces the map the user saw, and only that one.
  expect(onEntering(written, { key: "a", again: true, seen: 5 }, 9)).toBe("send");
  expect(onEntering(written, { key: "a", again: true, seen: 4 }, 9)).toBe("yield");
  // A fresh request repeats a refusal that cost nothing, and never a call that was made.
  expect(mayAsk({ status: "failed", reason: "background-off", at: 0 }, 1, false)).toBe("queue");
  expect(mayAsk({ status: "failed", reason: "too-slow", at: 0 }, 1, false)).toBe("spent");
  expect(mayAsk({ status: "rejected", at: 0 }, 1, false)).toBe("spent");
  expect(mayAsk({ status: "rejected", at: 0 }, 1, true)).toBe("queue");
  expect(mayAsk(written, 9, false)).toBe("written");
  expect(mayAsk(writing("b", true), 1, true)).toBe("writing");
  // One follow-up job, and none after it.
  expect([afterOutcome({ kind: "rejected" }, 1), afterOutcome({ kind: "rejected" }, 2)]).toEqual(["repair", "save-rejected"]);
  expect([afterOutcome({ kind: "slow" }, 1), afterOutcome({ kind: "slow" }, 2)]).toEqual(["tighter", { fail: "too-slow" }]);
  // A provider's own error is not tried again by itself, and is told apart from any other failure.
  expect([afterOutcome({ kind: "failed", provider: true }, 1), afterOutcome({ kind: "failed" }, 1)]).toEqual([{ fail: "provider-error" }, { fail: "model-failed" }]);
  // A claim is believed for longer than T3 lets a task run, so a job that is still waiting keeps the head.
  expect(WRITING_MS).toBeGreaterThan(writeTask.timeoutMs);
  expect(onEntering(writing("b", true), fresh, writeTask.timeoutMs)).toBe("yield");
  // After asking, what was stored before is old news.
  expect(nextStep({ state: "written", at: 5 }, { asked: true, again: false, seen: 5, late: false })).toBe("wait");
  expect(nextStep({ state: "written", at: 6 }, { asked: true, again: false, seen: 5, late: false })).toBe("show");
  expect(nextStep({ state: "none" }, { asked: true, again: false, seen: null, late: true })).toBe("gave-up");
});

const doc = accepted();
const stored = (at: number): MapAnswer => ({ state: "written", at, doc, uncovered: ["apps/web/src/Legacy.tsx"], writer: "fast-model" });

/** A host whose read answers from a script, one answer a read, and whose command is counted. */
function host(
  answers: ReadonlyArray<MapAnswer | "fails" | "refuses">,
  command: "queued" | "written" | "writing" | "spent" | "no-model" | "unavailable" = "queued",
  more: { readonly thread?: boolean; readonly client?: boolean; readonly partial?: boolean } = {},
) {
  let reads = 0;
  let clock = 0;
  const commands: Array<MapRequest> = [];
  const controller = new AbortController();
  const props = {
    environmentId: "environment",
    url: review.url,
    headOid: review.headOid,
    commitOid: null,
    files,
    hasMoreFiles: more.partial === true,
    reviewThreadsTruncated: false,
    title: "Let a panel start a turn",
    readRevisionFile: async () => ({ status: "unavailable" }),
    revealLocation: async () => ({ status: "unavailable" }),
    featureContext: {
      scope: { environmentId: "environment", projectId: "project", threadId: more.thread === false ? null : "thread" },
      operations: [
        {
          pluginId: "community/pr-lens",
          releaseId: "pr-lens-v7",
          hostApiVersion: "1",
          localId: "written-map",
          version: "1",
          scope: "project",
          access: "read",
          read: async (input: unknown) => {
            expect(input).toEqual({ url: review.url, head: review.headOid });
            const answer = answers[Math.min(reads++, answers.length - 1)]!;
            if (answer === "refuses") return { ok: false, code: "invalid-scope" };
            return answer === "fails" ? { ok: false, code: "unavailable" } : { ok: true, value: answer };
          },
        },
      ],
    },
  } as unknown as PullRequestCodeViewProps;
  const client = {
    commandAvailability: () => ({ available: true }),
    command: async (_identity: unknown, domain: string, definition: { localId: string }, input: MapRequest, options: { commandId: string }) => {
      expect([domain, definition.localId]).toEqual(["map", "write"]);
      commands.push(Schema.decodeUnknownSync(MapRequest)(input));
      const failed = { ok: false, commandId: options.commandId, retryable: false, uncertain: false };
      if (command === "queued")
        return { ok: true, commandId: options.commandId, value: { state: "queued" }, revision: 0, replayed: false };
      return command === "unavailable" ? { ...failed, code: "unavailable" } : { ...failed, code: "plugin-error", pluginError: command };
    },
  } as unknown as MapClient;
  const timing = {
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
  };
  return {
    props,
    controller,
    commands,
    reads: () => reads,
    ask: (again = false) =>
      requestWrittenMap({
        props,
        digest,
        texts,
        review,
        signal: controller.signal,
        timing,
        ...(again && { again }),
        ...(more.client !== false && { client }),
      }),
    timing,
  };
}

it("asks for the writing to start, waits through it, and returns the map", async () => {
  const page = host([{ state: "none" }, { state: "none" }, { state: "writing" }, { state: "writing" }, stored(7)]);
  const result = await page.ask();
  expect(result).toMatchObject({ status: "written", uncovered: ["apps/web/src/Legacy.tsx"], writer: "fast-model" });
  expect(result.status === "written" && result.doc.nodes.map((node) => node.id)).toEqual(["panel", "legacy", "run-turn", "turn-result"]);
  expect(page.commands).toHaveLength(1);
  // The request carries the change and the pull request's own title, and nothing else to run.
  expect(page.commands[0]).toMatchObject({ url: review.url, head: review.headOid, seen: null, title: "Let a panel start a turn" });
  expect(page.commands[0]).not.toHaveProperty("again");
  expect(canWriteMap(page.props)).toBe(true);
});

it("returns a map that is already written without asking for another", async () => {
  const page = host([stored(7)]);
  expect(await page.ask()).toMatchObject({ status: "written" });
  expect(await page.ask()).toMatchObject({ status: "written" });
  expect(page.commands).toHaveLength(0);
  expect(page.reads()).toBe(2);
  // Another page got there first: the answer is its map, not a second writing.
  const second = host([{ state: "none" }, { state: "writing" }, stored(7)], "writing");
  expect(await second.ask()).toMatchObject({ status: "written" });
  expect(second.commands).toHaveLength(1);
});

it("writes again only when the user asks, and shows the new map, not the old one", async () => {
  const page = host([stored(7), stored(7), { state: "writing" }, stored(9)]);
  const result = await page.ask(true);
  expect(result).toMatchObject({ status: "written" });
  expect(page.commands).toEqual([expect.objectContaining({ again: true, seen: 7 })]);
  expect(page.reads()).toBe(4);
});

it("says where to put it right when T3 refuses the call", async () => {
  const off = host([{ state: "none" }, { state: "failed", at: 3, reason: "background-off" }]);
  expect(await off.ask()).toEqual({
    status: "unavailable",
    reason: "background-off",
    message: "Background model calls are off for PR Lens. Turn them on in Settings → Plugins.",
    retryable: true,
  });
  const limit = host([{ state: "none" }, { state: "failed", at: 3, reason: "daily-limit" }]);
  expect(await limit.ask()).toMatchObject({ reason: "daily-limit", message: expect.stringContaining("Settings → Plugins") });
  // A refusal cost nothing, so the next visit asks again. Turning the setting on is enough.
  const fixed = host([{ state: "failed", at: 3, reason: "background-off" }, { state: "failed", at: 3, reason: "background-off" }, stored(8)]);
  expect(await fixed.ask()).toMatchObject({ status: "written" });
  expect(fixed.commands).toHaveLength(1);
  const unchosen = host([{ state: "none" }], "no-model");
  expect(await unchosen.ask()).toMatchObject({ reason: "no-model", message: expect.stringContaining("Settings → Plugins → PR Lens") });
  const gone = host([{ state: "none" }, { state: "failed", at: 3, reason: "model-gone" }]);
  expect(await gone.ask()).toMatchObject({ reason: "no-model", retryable: true });
});

it("does not repeat a call that was made, until the user retries", async () => {
  const slow = host([{ state: "failed", at: 3, reason: "too-slow" }]);
  expect(await slow.ask()).toMatchObject({ status: "unavailable", reason: "failed", retryable: true, message: expect.stringContaining(`longer than the ${writeTask.timeoutMs / 60_000} minutes PR Lens gives it`) });
  const busy = host([{ state: "failed", at: 3, reason: "provider-error" }]);
  expect(await busy.ask()).toMatchObject({ reason: "failed", retryable: true, message: "The model's provider reported an error. It may be busy, offline or out of quota." });
  expect(busy.commands).toHaveLength(0);
  const rejected = host([{ state: "rejected", at: 3, problems: ["The tour needs 3 to 7 stops."] }]);
  expect(await rejected.ask()).toEqual({
    status: "rejected",
    problems: ["The tour needs 3 to 7 stops."],
    message: "The model answered, but not with a map of this change.",
    retryable: true,
  });
  expect([...slow.commands, ...rejected.commands]).toHaveLength(0);
  const retried = host([{ state: "rejected", at: 3, problems: [] }, { state: "rejected", at: 3, problems: [] }, stored(8)]);
  expect(await retried.ask(true)).toMatchObject({ status: "written" });
  expect(retried.commands).toHaveLength(1);
});

it("stops when it is told to, and gives up when nothing comes", async () => {
  const page = host([{ state: "none" }, { state: "writing" }]);
  const sleep = page.timing.sleep;
  page.timing.sleep = async (ms) => {
    await sleep(ms);
    if (page.reads() === 3) page.controller.abort();
  };
  expect(await page.ask()).toMatchObject({ status: "unavailable", message: "Stopped." });
  expect(page.reads()).toBe(3);
  const stuck = host([{ state: "none" }, { state: "writing" }]);
  expect(await stuck.ask()).toMatchObject({ reason: "failed", retryable: true, message: "T3 Code has not finished writing the map." });
  expect(stuck.commands).toHaveLength(1);
  // It outlasts the full request and the shorter one after it, a task's whole time each, and then stops.
  expect(stuck.timing.now()).toBeGreaterThan(writeTask.timeoutMs + TIGHT_MS);
  expect(stuck.timing.now()).toBeLessThan(2 * writeTask.timeoutMs);
  // Over those minutes it asks less and less often.
  expect(stuck.reads()).toBeLessThan(50);
});

it("shows a stored map where none can be written, and says why none can", async () => {
  // No thread is linked to the pull request.
  const unlinked = host([stored(7)], "queued", { thread: false });
  expect(await unlinked.ask()).toMatchObject({ status: "written" });
  const empty = host([{ state: "none" }], "queued", { thread: false });
  expect(await empty.ask()).toEqual({
    status: "unavailable",
    reason: "no-host",
    message: "A map can be written only for a pull request that is linked to a thread. Open it from its thread to have one written.",
    retryable: false,
  });
  // An older host, or a phone before its update, passes no feature client.
  const old = host([stored(7)], "queued", { client: false });
  expect(await old.ask()).toMatchObject({ status: "written" });
  const bare = host([{ state: "none" }], "queued", { client: false });
  expect(await bare.ask()).toMatchObject({ reason: "no-host", retryable: false, message: "This T3 Code cannot write a map here." });
  // What an earlier writing was refused for still holds where a new one cannot start.
  const refused = host([{ state: "failed", at: 3, reason: "daily-limit" }], "queued", { client: false });
  expect(await refused.ask()).toMatchObject({ reason: "daily-limit" });
  expect([...unlinked.commands, ...empty.commands, ...old.commands, ...bare.commands, ...refused.commands]).toHaveLength(0);
  // A change that has not all loaded is not the whole story.
  const partial = host([{ state: "none" }], "queued", { partial: true });
  expect(await partial.ask()).toMatchObject({ reason: "failed", message: expect.stringContaining("not every file") });
  // The screen has its own Try again button, so no sentence asks for it.
  for (const reason of ["background-off", "daily-limit", "no-model", "model-gone", "not-started", "too-slow", "no-answer", "provider-error", "model-failed"] as const) {
    const told = await host([{ state: "failed", at: 3, reason }], "queued", { client: false }).ask();
    expect(told.status === "unavailable" && told.message).not.toMatch(/try again/i);
  }
  // No server part at all.
  const none = { ...bare.props, featureContext: undefined } as PullRequestCodeViewProps;
  expect(canWriteMap(none)).toBe(false);
  expect(await requestWrittenMap({ props: none, digest, texts, review, signal: new AbortController().signal })).toMatchObject({ reason: "no-host" });
  // A host whose read keeps failing, and one that lists the read and refuses to run it here.
  const down = host(["fails"]);
  expect(await down.ask()).toMatchObject({ reason: "no-host" });
  expect(down.reads()).toBe(3);
  const refuses = host(["refuses"]);
  expect(await refuses.ask()).toMatchObject({ status: "unavailable", reason: "no-host", retryable: false });
  expect(refuses.reads()).toBe(1);
});
