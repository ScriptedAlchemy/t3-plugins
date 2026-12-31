import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "#test/effect";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as TestClock from "effect/testing/TestClock";
import { EnvironmentId, ProjectId } from "t3_api/contracts";
import { FeatureEvidenceError, FeatureProjectEvidence } from "t3_api/feature-evidence";
import { FeatureProjectWorker } from "t3_api/feature-project-workers";
import { FeatureServiceInvocation } from "t3_api/feature-services";
import { check, compile } from "tla";

import { read } from "./screens.ts";
import { search } from "./search.ts";
import { openStore } from "./store.ts";
import { excerpt, terms, toolItem } from "./text.ts";
import { indexes, run } from "./worker.ts";

const projectId = ProjectId.make("project");
const environmentId = EnvironmentId.make("environment");
const command = (output: string, extra: object = {}) => ({
  type: "command_execution", status: "completed", runId: "run-1", input: "make test", output,
  exitCode: 1, updatedAt: "2026-12-01T00:00:00.000Z", ...extra,
});

/** The host's side: threads with items, a change feed, and reads that fail once a thread moved. */
function fakeHost() {
  const directory = mkdtempSync(join(tmpdir(), "tool-output-"));
  const threads = new Map<string, { title: string; archivedAt?: string; runs: Record<string, string>; items: Record<string, object> }>();
  const changes: Array<{ id: string; membership: "present" | "removed" }> = [];
  const wake = { current: Deferred.makeUnsafe<void>() };
  const reads: string[] = [];
  let onRead: ((id: string) => void) | undefined;
  const revisionOf = (id: string) => `core:2:${changes.filter((change) => change.id === id).length}`;
  const change = (id: string, membership: "present" | "removed" = "present") => {
    changes.push({ id, membership });
    const current = wake.current;
    wake.current = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(current, Exit.void);
  };
  const fail = (reason: "stale" | "invalid-scope" | "not-found" | "invalid-input") =>
    Effect.fail(new FeatureEvidenceError({ reason }));
  const evidence = {
    thread: (id: string) => {
      if (!threads.has(id)) return fail("invalid-scope");
      return Effect.succeed({
        query: ({ kind, turnItemFilter }: { kind: string; turnItemFilter?: string }) =>
          Effect.sync(() => ({
            revision: revisionOf(id),
            watermark: 0,
            nextCursor: null,
            completeness: "complete",
            items:
              kind === "thread"
                ? [{ id, runId: null, characters: 1 }]
                : turnItemFilter === "finished-tools"
                  ? Object.entries(threads.get(id)!.items).map(([itemId, item]) => ({
                      id: itemId, runId: null, characters: 1, recordRevision: String(JSON.stringify(item).length),
                    }))
                  : [],
          })),
        readRecord: ({ kind, id: record, revision }: { kind: string; id: string; revision: string }) => {
          const thread = threads.get(id)!;
          if (revision !== revisionOf(id)) return fail("stale");
          const json = JSON.stringify(
            kind === "thread" ? thread : kind === "run" ? { status: thread.runs[record] } : thread.items[record],
          );
          return Effect.succeed({ json, characters: json.length, nextOffset: null });
        },
        readRecords: ({ ids, revision }: { ids: string[]; revision: string }) =>
          Effect.suspend(() => {
            reads.push(...ids);
            const hook = onRead;
            onRead = undefined;
            hook?.(id);
            if (revision !== revisionOf(id)) return fail("stale");
            const { items } = threads.get(id)!;
            return Effect.succeed({
              records: ids.filter((key) => items[key]).map((key) => ({ id: key, json: JSON.stringify(items[key]) })),
              omitted: ids.filter((key) => !items[key]).map((key) => ({ id: key, reason: "not-found" })),
            });
          }),
      });
    },
    readChanges: ({ cursor }: { cursor?: string }) => {
      if (cursor === "foreign") return fail("invalid-input");
      return Effect.succeed({
        cursor: String(changes.length),
        completeness: cursor === undefined ? "resync-required" : "complete",
        items:
          cursor === undefined
            ? []
            : changes.slice(Number(cursor)).map((entry) => ({ threadId: entry.id, membership: entry.membership })),
      });
    },
    awaitChange: (cursor: string) =>
      Effect.suspend(() => (Number(cursor) < changes.length ? Effect.void : Deferred.await(wake.current))),
  } as unknown as FeatureProjectEvidence["Service"];
  const start = Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const fiber = yield* run.pipe(
      Effect.provideService(FeatureProjectEvidence, evidence),
      Effect.provideService(FeatureProjectWorker, {
        project: { projectId, environmentId },
        cache: { directory, revision: "1", retention: "derived" },
        worktrees: () =>
          Effect.sync(() => ({
            items: [...threads.keys()].map((threadId) => ({ threadId, archived: false })),
            complete: true,
          })),
      } as unknown as FeatureProjectWorker["Service"]),
      Scope.provide(scope),
      Effect.forkIn(scope, { startImmediately: true }),
    );
    return {
      stop: Fiber.interrupt(fiber).pipe(Effect.andThen(Scope.close(scope, Exit.void))),
    };
  });
  const settle = Effect.gen(function* () {
    for (let turn = 0; turn < 6; turn++) {
      yield* Effect.yieldNow;
      yield* TestClock.adjust("2 seconds");
    }
  });
  const invocation = <A, E>(effect: Effect.Effect<A, E, FeatureProjectEvidence | FeatureServiceInvocation>) =>
    effect.pipe(
      Effect.provideService(FeatureProjectEvidence, evidence),
      Effect.provideService(FeatureServiceInvocation, {
        scope: { type: "project", environmentId, projectId },
      } as unknown as FeatureServiceInvocation["Service"]),
    );
  return {
    directory, threads, change, start, settle, reads,
    onNextRead: (hook: (id: string) => void) => void (onRead = hook),
    find: (input: Parameters<typeof search>[0]) => invocation(search(input)),
    screen: (input: Parameters<typeof read>[0]) => invocation(read(input)),
  };
}
type Host = ReturnType<typeof fakeHost>;
const withHost = <A, E, R>(use: (host: Host) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(fakeHost),
    use,
    ({ directory }) => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  );
const add = (host: Host, id: string, output: string, extra: object = {}) => {
  host.threads.set(id, { title: `About ${id}`, runs: { "run-1": "completed" }, items: { [`${id}-item`]: command(output, extra) } });
  host.change(id);
};

describe("the index of a project", () => {
  it.effect("finds old and new output, and drops a thread that left the project", () =>
    withHost((host) =>
      Effect.gen(function* () {
        add(host, "old", "FAIL settles captured orders");
        yield* host.start;
        yield* host.settle;
        add(host, "new", "captured nothing, orders were fine", { updatedAt: "2026-12-02T00:00:00.000Z" });
        yield* host.settle;
        const { matches, complete } = yield* host.find({ query: "captured orders" });
        expect(complete).toBe(true);
        // The exact phrase comes before the newer thread that only has both words.
        expect(matches.map((match) => match.threadId)).toEqual(["old", "new"]);
        expect(matches[0]).toMatchObject({ itemId: "old-item", title: "About old", toolType: "command_execution" });

        host.threads.delete("old");
        host.change("old", "removed");
        yield* host.settle;
        expect((yield* host.find({ query: "captured orders" })).matches).toHaveLength(1);
      }),
    ),
  );

  it.effect("reads a thread again when it changed during the read", () =>
    withHost((host) =>
      Effect.gen(function* () {
        add(host, "busy", "first");
        host.onNextRead((id) => {
          host.threads.get(id)!.items["late"] = command("arrived meanwhile");
          host.change(id);
        });
        yield* host.start;
        yield* host.settle;
        expect((yield* host.find({ query: "arrived" })).matches).toHaveLength(1);
      }),
    ),
  );

  it.effect("goes on after a restart without reading everything again", () =>
    withHost((host) =>
      Effect.gen(function* () {
        add(host, "a", "alpha");
        const first = yield* host.start;
        yield* host.settle;
        yield* first.stop;
        expect(indexes.size).toBe(0);
        expect(yield* Effect.flip(host.find({ query: "alpha" }))).toBe("not-ready");
        add(host, "b", "beta");
        host.reads.length = 0;
        yield* host.start;
        yield* host.settle;
        expect(host.reads).toEqual(["b-item"]);
        expect((yield* host.find({ query: "alpha" })).matches).toHaveLength(1);
        expect((yield* host.find({ query: "beta" })).matches).toHaveLength(1);
      }),
    ),
  );

  it.effect("starts over when the host refuses the saved position", () =>
    withHost((host) =>
      Effect.gen(function* () {
        const store = openStore(host.directory);
        store.saveCursor("foreign");
        store.put("gone", [{ id: "x", revision: "1", content: toolItem(JSON.stringify(command("alpha"))) }]);
        store.close();
        add(host, "a", "alpha");
        yield* host.start;
        yield* host.settle;
        expect((yield* host.find({ query: "alpha" })).matches.map((match) => match.threadId)).toEqual(["a"]);
      }),
    ),
  );
});

describe("a search", () => {
  it.effect("leaves out archived threads and rewound runs, and checks each hit against the thread", () =>
    withHost((host) =>
      Effect.gen(function* () {
        add(host, "kept", "needle");
        add(host, "archived", "needle");
        add(host, "rewound", "needle");
        yield* host.start;
        yield* host.settle;
        // Changed after the index was written, without a change it could have seen yet.
        host.threads.get("archived")!.archivedAt = "2026-12-03T00:00:00.000Z";
        host.threads.get("rewound")!.runs["run-1"] = "rolled_back";
        const ids = (input: object) =>
          host.find({ query: "needle", ...input }).pipe(
            Effect.map(({ matches }) => matches.map((match) => match.threadId)),
          );
        expect(yield* ids({})).toEqual(["kept"]);
        expect(yield* ids({ includeArchived: true })).toEqual(["archived", "kept"]);
      }),
    ),
  );

  it.effect("pages through every thread once", () =>
    withHost((host) =>
      Effect.gen(function* () {
        for (let n = 0; n < 5; n++) add(host, `t${n}`, n % 2 ? "red blue" : "blue then red");
        yield* host.start;
        yield* host.settle;
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
          const page: Effect.Success<ReturnType<typeof host.find>> = yield* host.find({
            query: "red blue", limit: 2, ...(cursor === null ? {} : { cursor }),
          });
          seen.push(...page.matches.map((match) => match.threadId));
          cursor = page.nextCursor;
        } while (cursor !== null);
        expect(seen).toEqual(["t1", "t3", "t0", "t2", "t4"]);
        const { nextCursor } = yield* host.find({ query: "red blue", limit: 2 });
        expect(yield* Effect.flip(host.find({ query: "other", cursor: nextCursor! }))).toBe("invalid-cursor");
      }),
    ),
  );

  it.effect("tries a thread's other hits where its best one went out of date, and ends on a full page", () =>
    withHost((host) =>
      Effect.gen(function* () {
        host.threads.set("a", {
          title: "About a",
          runs: { "run-1": "completed", "run-2": "completed" },
          items: {
            "a-best": command("red blue", { updatedAt: "2026-12-05T00:00:00.000Z" }),
            "a-other": command("blue then red", { runId: "run-2" }),
          },
        });
        host.change("a");
        add(host, "b", "red blue", { updatedAt: "2026-12-04T00:00:00.000Z" });
        add(host, "c", "red blue", { updatedAt: "2026-12-03T00:00:00.000Z" });
        add(host, "d", "blue then red", { updatedAt: "2026-11-01T00:00:00.000Z" });
        yield* host.start;
        yield* host.settle;
        // Rewound after the index was written: the best hit of a and the only hit of d.
        host.threads.get("a")!.runs["run-1"] = "rolled_back";
        host.threads.get("d")!.runs["run-1"] = "rolled_back";
        const first = yield* host.find({ query: "red blue", limit: 2 });
        expect(first.matches.map((match) => [match.threadId, match.itemId])).toEqual([
          ["a", "a-other"],
          ["b", "b-item"],
        ]);
        const second = yield* host.find({ query: "red blue", limit: 2, cursor: first.nextCursor! });
        expect(second.matches.map((match) => match.threadId)).toEqual(["c"]);
        expect(second.nextCursor).toBeNull();
        const exact = yield* host.find({ query: "red blue", limit: 3 });
        expect(exact.matches.map((match) => match.threadId)).toEqual(["a", "b", "c"]);
        expect(exact.nextCursor).toBeNull();
      }),
    ),
  );

  it.effect("asks to correct a query it cannot search, keeping what was typed", () =>
    withHost((host) =>
      Effect.gen(function* () {
        for (const [typed, message] of [
          [" a ", "between 2 and 200"],
          ["x".repeat(201), "between 2 and 200"],
          ["-- ..", "a word or a number"],
        ] as const) {
          const view = yield* host.screen({ screenId: "search", parameters: { query: typed } });
          expect(view.sections).toHaveLength(1);
          expect(view.sections[0]!.items).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ kind: "text-input", id: "query", value: typed }),
              expect.objectContaining({ kind: "text", tone: "danger", text: expect.stringContaining(message) }),
            ]),
          );
        }
      }),
    ),
  );

  it.effect("shows results and the original on the plugin's own screens", () =>
    withHost((host) =>
      Effect.gen(function* () {
        add(host, "t", `${"x ".repeat(20_000)}needle here`);
        const parameters = { query: "needle" };
        expect(yield* Effect.flip(host.screen({ screenId: "search", parameters }))).toEqual({
          message: expect.stringContaining("still starting"),
        });
        yield* host.start;
        yield* host.settle;
        const view = yield* host.screen({ screenId: "search", parameters });
        const link = view.sections[1]!.items[0]!;
        expect(link).toMatchObject({ kind: "link", label: "About t", screenId: "output" });
        if (link.kind !== "link") throw new Error("No result.");
        expect(JSON.stringify(yield* host.screen({ screenId: "output", parameters: link.parameters! }))).toContain("needle here");
      }),
    ),
  );
});

describe("tool text", () => {
  it("covers what a tool was asked and what it returned", () => {
    const text = (item: object) => toolItem(JSON.stringify({ status: "completed", ...item }))?.text;
    expect(text(command("boom"))).toBe("make test\nboom\nExit code: 1");
    expect(text({ type: "dynamic_tool", toolName: "lookup", input: { a: 1 }, output: { list: ["b", true] } })).toBe("lookup\n1\nb\ntrue");
    expect(text({ type: "file_change", fileName: "a.ts", diffStr: "+new" })).toBe("a.ts\n+new");
    expect(text({ type: "dynamic_tool", toolName: "shot", output: { data: "A1b/".repeat(1_000), note: "ok" } })).toBe("shot\nok");
  });

  it("skips unfinished, withheld and unknown items, and the search's own answers", () => {
    for (const item of [
      command("x", { status: "running" }),
      command("x", { outputOmitted: true }),
      { type: "checkpoint", status: "completed" },
      { type: "dynamic_tool", status: "completed", toolName: "mcp__t3-code__t3_thread_read", output: "x" },
      { type: "dynamic_tool", status: "completed", toolName: "mcp__t3-code__t3_plugin_1_tool_output_search", output: "x" },
    ])
      expect(toolItem(JSON.stringify(item))).toBeNull();
  });

  it("keeps quoted phrases, and shows the text around the match", () => {
    expect(terms('fail "captured orders" -- "')).toEqual(["fail", "captured orders"]);
    expect(excerpt(`${"a".repeat(500)} needle ${"b".repeat(500)}`, "needle", 100)).toMatch(/^…a+ needle b+…$/);
    expect(excerpt("🐦".repeat(100), "none", 51).isWellFormed()).toBe(true);
  });
});

describe("the order of indexing", () => {
  const source = readFileSync(join(import.meta.dirname, "../tla/index.tla.ts"), "utf8");
  const verify = async (text: string) =>
    check({ ...(await compile({ source: text, fileName: "index.tla.ts" })), workers: 1, onPrint: () => {} });

  it("holds, and each rule is needed", async () => {
    expect((await verify(source)).status).toBe("success");
    for (const [rule, property] of [
      ["SAVE_POSITION_LAST", "savedPositionIsIndexed"],
      ["CHANGED_THREAD_COMES_BACK", "completeIsTrue"],
      ["COMPLETE_MEANS_INDEXED", "completeIsTrue"],
      ["RESULTS_ARE_READ_AGAIN", "rewoundOutputStaysHidden"],
    ]) {
      const off = source.replace(`const ${rule}: boolean = true`, `const ${rule}: boolean = false`);
      expect(off).not.toBe(source);
      expect((await verify(off)).violation?.name, rule).toBe(property);
    }
  });
});
