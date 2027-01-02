import { expect, it } from "@rstest/core";

import {
  buildDigest,
  dependencyOrder,
  fileArea,
  fileRole,
  nameMentions,
  type DigestInputFile,
} from "./digest.ts";

/**
 * A changed file written as its new text, one line per row. A row starting with `+` was added; any
 * other row starts with a space and was already there.
 */
function changed(path: string, marked: string, deletions = 0) {
  const rows = marked.split("\n");
  const changedRanges = rows.flatMap((row, index) =>
    row.startsWith("+") ? [{ side: "right" as const, startLine: index + 1, endLine: index + 1 }] : [],
  );
  const file: DigestInputFile = {
    path,
    pathSide: "right",
    changedRanges,
    additions: changedRanges.length,
    deletions,
    unresolvedThreads: 0,
  };
  return { file, text: rows.map((row) => row.slice(1)).join("\n") };
}

function digestOf(entries: ReadonlyArray<ReturnType<typeof changed>>, read = true) {
  return buildDigest(
    entries.map((entry) => entry.file),
    new Map(read ? entries.map((entry) => [entry.file.path, entry.text]) : []),
  );
}

const fileOf = (digest: ReturnType<typeof buildDigest>, path: string) => {
  for (const step of digest.steps)
    for (const row of step.rows) {
      if (row.file.path === path) return row.file;
      if (row.twin?.file.path === path) return row.twin.file;
      const test = row.tests.find((entry) => entry.path === path);
      if (test) return test;
    }
  throw new Error(`${path} is in no step`);
};

// A contract, the runtime that implements it, and an app that calls both. Given in the order a
// forge lists them, which is alphabetical and the reverse of the order to read them in.
const app = changed(
  "apps/web/src/Panel.tsx",
  [
    ' import { runTurn } from "@acme/runtime/turns";',
    '+import type { TurnResult } from "@acme/api/workspace";',
    " export function Panel() {",
    "+  const outcome: Promise<TurnResult> = runTurn({ text: 'go', retries: 2 });",
    "   return outcome;",
    " }",
  ].join("\n"),
);
const runtime = changed(
  "packages/runtime/src/turns.ts",
  [
    '+import type { TurnResult } from "@acme/api/workspace";',
    " export const unrelated = 1;",
    "+export async function runTurn(",
    "+  request: { text: string; retries: number },",
    "+): Promise<TurnResult> {",
    "+  const attempt = request.retries;",
    "+  return { status: attempt > 0 ? 'completed' : 'failed' };",
    "+}",
  ].join("\n"),
);
const runtimeTest = changed(
  "packages/runtime/src/turns.test.ts",
  [
    '+import { runTurn } from "./turns.ts";',
    "+it('runs', async () => {",
    "+  expect(await runTurn({ text: 'go', retries: 1 })).toEqual({ status: 'completed' });",
    "+});",
  ].join("\n"),
);
const api = changed(
  "packages/api/src/workspace.ts",
  [
    " export interface Existing {",
    "   readonly status: string;",
    " }",
    "+export type TurnResult =",
    "+  | { readonly status: 'completed' }",
    "+  | { readonly status: 'failed' };",
    "+export interface TurnRequest {",
    "+  readonly text: string;",
    "+  readonly retries: number;",
    "+}",
  ].join("\n"),
);
const docs = changed("docs/turns.md", "+A panel can start a turn.");

it("reads a change in the order its code depends on itself", () => {
  const digest = digestOf([app, docs, api, runtimeTest, runtime]);
  expect(digest.steps.map((step) => [step.kind, step.areas, step.uses, step.usedBy])).toEqual([
    // Both the runtime and the app build on the contract, so it is read first.
    ["code", ["packages/api"], [], 2],
    ["code", ["packages/runtime"], [0], 1],
    ["code", ["apps/web"], [0, 1], 0],
    ["docs", ["docs"], [], 0],
  ]);
  expect([digest.files, digest.additions, digest.unread]).toEqual([5, 21, 0]);
});

it("names what each file adds and which earlier names it uses", () => {
  const digest = digestOf([app, docs, api, runtimeTest, runtime]);
  expect(fileOf(digest, api.file.path).adds).toEqual(["TurnResult", "TurnRequest", "retries"]);
  expect(fileOf(digest, runtime.file.path)).toMatchObject({
    adds: ["runTurn"],
    uses: ["TurnResult", "retries"],
  });
  // The app's import of `runTurn` was already there. Its new call is what counts as a use.
  expect(fileOf(digest, app.file.path).uses).toEqual(["TurnResult", "runTurn", "retries"]);
  expect(digest.names.find((entry) => entry.name === "TurnResult")).toEqual({
    name: "TurnResult",
    declared: true,
    origins: [api.file.path],
    files: [api.file.path, runtime.file.path, app.file.path],
  });
});

it("does not offer locals, parameters, common field names or old names as names", () => {
  const names = digestOf([app, docs, api, runtimeTest, runtime]).names.map((entry) => entry.name);
  // `attempt` is a local, `request` a parameter, `text` and `status` are fields every file has.
  // The most widely used name comes first.
  expect(names).toEqual(["retries", "TurnResult", "runTurn", "TurnRequest"]);
});

it("attaches a changed test to the file it exercises and says where none changed", () => {
  const digest = digestOf([app, docs, api, runtimeTest, runtime]);
  const [contract, run, web] = digest.steps;
  expect(run!.rows[0]!.tests.map((test) => test.path)).toEqual([runtimeTest.file.path]);
  expect([contract!.untested, run!.untested, web!.untested]).toEqual([true, false, true]);
  // The test's lines count toward its step.
  expect(run!.additions).toBe(runtime.file.additions + runtimeTest.file.additions);
});

it("still groups by path and pairs tests by name before any text is read", () => {
  const digest = digestOf([app, docs, api, runtimeTest, runtime], false);
  expect(digest.unread).toBe(5);
  expect(digest.steps.map((step) => step.areas)).toEqual([
    ["apps/web"],
    ["packages/api"],
    ["packages/runtime"],
    ["docs"],
  ]);
  expect(digest.steps[2]!.rows[0]!.tests.map((test) => test.name)).toEqual(["turns.test.ts"]);
  expect(digest.names).toEqual([]);
  expect(fileOf(digest, api.file.path)).toMatchObject({ read: false, adds: [], excerpt: [] });
});

const screen = (area: string, settings: string) =>
  changed(
    `apps/${area}/src/features/send.ts`,
    [
      " import { base } from './base';",
      "+export async function sendFromPanel(text: string) {",
      "+  const shell = readShell();",
      "+  if (shell === null) return { status: 'refused' };",
      `+  const chosen = ${settings};`,
      "+  return start({ text, model: chosen });",
      "+}",
    ].join("\n"),
  );

it("shows two areas that carry the same change as one step, with what differs counted", () => {
  const caller = changed(
    "apps/phone/src/features/Screen.tsx",
    [" const x = 1;", "+import { sendFromPanel } from './send';", "+sendFromPanel('go');"].join("\n"),
  );
  const twinCaller = changed(
    "apps/tablet/src/features/Screen.tsx",
    [" const x = 1;", "+import { sendFromPanel } from './send';", "+sendFromPanel('go');"].join("\n"),
  );
  const digest = digestOf([
    screen("phone", "draft.model ?? shell.model"),
    caller,
    screen("tablet", "settings.model ?? shell.model"),
    twinCaller,
  ]);
  expect(digest.steps).toHaveLength(1);
  const [step] = digest.steps;
  expect(step!.areas).toEqual(["apps/phone", "apps/tablet"]);
  expect(
    step!.rows.map((row) => [row.file.path, row.twin?.file.path, row.twin?.same, row.twin?.differ]),
  ).toEqual([
    ["apps/phone/src/features/send.ts", "apps/tablet/src/features/send.ts", 5, 1],
    ["apps/phone/src/features/Screen.tsx", "apps/tablet/src/features/Screen.tsx", 2, 0],
  ]);
  expect(step!.rows.every((row) => row.twin?.merged === true)).toBe(true);
  expect(step!.additions).toBe(16);
  // Each area declares its own `sendFromPanel`. A caller uses the one it imports.
  expect(digest.names).toEqual([
    {
      name: "sendFromPanel",
      declared: true,
      origins: ["apps/phone/src/features/send.ts", "apps/tablet/src/features/send.ts"],
      files: [
        "apps/phone/src/features/send.ts",
        "apps/tablet/src/features/send.ts",
        "apps/phone/src/features/Screen.tsx",
        "apps/tablet/src/features/Screen.tsx",
      ],
    },
  ]);
});

it("names the earlier file a later one repeats when their areas differ otherwise", () => {
  const extra = changed("apps/tablet/src/only-here.ts", "+export const onlyHere = 1;");
  const digest = digestOf([
    screen("phone", "draft.model"),
    screen("tablet", "settings.model"),
    extra,
  ]);
  expect(digest.steps.map((step) => step.areas)).toEqual([["apps/phone"], ["apps/tablet"]]);
  expect(digest.steps[0]!.rows[0]!.twin).toBeUndefined();
  expect(digest.steps[1]!.rows[0]!.twin).toMatchObject({
    file: { path: "apps/phone/src/features/send.ts" },
    same: 5,
    differ: 1,
    merged: false,
  });
});

it("says what an edit touched when it adds no name", () => {
  const edit = changed(
    "src/host.ts",
    [
      " export function useHost(input: Input) {",
      "   const wanted =",
      "     snapshot.layout !== null ||",
      "+    // Both start turns without drawing in the composer.",
      "+    snapshot.commands.length > 0;",
      "   return wanted;",
      " }",
    ].join("\n"),
    1,
  );
  const file = fileOf(digestOf([edit]), "src/host.ts");
  expect(file).toMatchObject({ adds: [], uses: [], edits: ["useHost"], changes: 1, firstLine: 4 });
  expect(file.excerpt.map((line) => line.text)).toEqual([
    "// Both start turns without drawing in the composer.",
    "snapshot.commands.length > 0;",
  ]);
});

it("keeps a deleted file, loose tests and settings in the order, after the code", () => {
  const removed: DigestInputFile = {
    path: "src/old.ts",
    pathSide: "left",
    changedRanges: [{ side: "left", startLine: 1, endLine: 9 }],
    additions: 0,
    deletions: 9,
    unresolvedThreads: 2,
  };
  const loose = changed("test/smoke.test.ts", "+it('boots', () => {});");
  const settings = changed("package.json", '+  "version": "2.0.0"');
  const digest = buildDigest([settings.file, loose.file, removed], new Map());
  expect(digest.steps.map((step) => [step.kind, step.rows.map((row) => row.file.path)])).toEqual([
    ["code", ["src/old.ts"]],
    ["tests", ["test/smoke.test.ts"]],
    ["config", ["package.json"]],
  ]);
  expect(fileOf(digest, "src/old.ts")).toMatchObject({ deleted: true, unresolvedThreads: 2 });
  // A deleted file has no text to read, so it is not counted as unread.
  expect([digest.unread, digest.readable, digest.deletions]).toEqual([2, 2, 9]);
});

it("splits one crowded folder a level deeper", () => {
  const files = ["a", "b", "c"].flatMap((folder) =>
    [1, 2, 3, 4].map((index) => changed(`server/${folder}/file${index}.go`, "+package x")),
  );
  expect(digestOf(files).steps.map((step) => step.areas)).toEqual([
    ["server/a"],
    ["server/b"],
    ["server/c"],
  ]);
});

it("finds where a followed name appears among a file's added lines", () => {
  expect(nameMentions("runTurn", app.file, app.text)).toEqual([
    { line: 4, text: "const outcome: Promise<TurnResult> = runTurn({ text: 'go', retries: 2 });" },
  ]);
  // The import of `runTurn` was already there.
  expect(nameMentions("runTurn", runtimeTest.file, runtimeTest.text).map((entry) => entry.line)).toEqual([
    1, 3,
  ]);
  expect(nameMentions("runTurn", app.file, undefined)).toEqual([]);
});

it("recognises tests, docs and settings by path", () => {
  expect(
    [
      "src/a.ts",
      "src/a.test.ts",
      "src/__tests__/a.ts",
      "pkg/a_test.go",
      "docs/guide.md",
      "README.md",
      "package.json",
      "rsbuild.config.ts",
      ".gitignore",
      "Tests/LoginTests.swift",
    ].map(fileRole),
  ).toEqual([
    "source",
    "test",
    "test",
    "test",
    "docs",
    "docs",
    "config",
    "config",
    "config",
    "test",
  ]);
  expect(["README.md", "apps/web/src/a.ts", "server/a.go", "src/lib/a.ts"].map(fileArea)).toEqual([
    "",
    "apps/web",
    "server",
    "src/lib",
  ]);
});

it("orders every item once, even around a cycle", () => {
  const needs: Record<string, string[]> = { a: ["b"], b: ["c"], c: ["a"], d: ["a"], e: [] };
  const ordered = dependencyOrder(Object.keys(needs), (item) => needs[item]!);
  expect([...ordered].sort()).toEqual(["a", "b", "c", "d", "e"]);
  // Nothing stands in `e`'s way, and `d` waits for the cycle it depends on.
  expect(ordered[0]).toBe("e");
  expect(ordered.indexOf("d")).toBeGreaterThan(ordered.indexOf("a"));
});
