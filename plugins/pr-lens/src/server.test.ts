import { safeParseGraphDoc } from "@coldtea/pr-lens-schema";
import { expect, it } from "#test/effect";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import { FeatureTaskContext, type FeatureDomainPlan } from "t3_api/feature-domain";
import { FeatureGeneration, FeatureGenerationError } from "t3_api/feature-generation";
import {
  FeatureProjectStorage,
  FeatureProjectStorageError,
  FeatureProjectStorageWriter,
} from "t3_api/feature-project-storage";
import { FeatureServiceInvocation } from "t3_api/feature-services";

import { buildDigest, type DigestInputFile } from "./digest.ts";
import { answerOf, featurePlugin, mapId, writerScreenView } from "./server.ts";
import { writeTask } from "./release.ts";
import type { MapDraftInput as MapDraft, MapJob, MapRecord } from "./writer.ts";
import { WRITING_MS } from "./writerRules.ts";
import { mapRequest } from "./written.ts";

const url = "https://github.com/acme/app/pull/42";
const head = "4c19ae2b7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a";
const added = (path: string, rows: ReadonlyArray<string>) => ({
  file: {
    path,
    pathSide: "right",
    changedRanges: [{ side: "right", startLine: 1, endLine: rows.length }],
    additions: rows.length,
    deletions: 0,
    unresolvedThreads: 0,
  } satisfies DigestInputFile,
  text: rows.join("\n"),
});
const changes = [
  added("packages/runtime/src/run.ts", ["export function runTurn() {", "  return { done: true };", "}"]),
  added("apps/web/src/Panel.tsx", ['import { runTurn } from "@acme/runtime/run";', "export const Panel = () => runTurn();"]),
];
const texts = new Map(changes.map((entry) => [entry.file.path, entry.text]));
const files = changes.map((entry) => entry.file);
const request = mapRequest({
  digest: buildDigest(files, texts),
  files,
  texts,
  review: { url, headOid: head, baseOid: null },
});
const id = mapId(url, head);
const mapKey = `map/${id}`;

const good: MapDraft = {
  title: "Panels can start a turn",
  summary: "A panel runs a turn through the runtime.",
  lanes: [{ id: "web", label: "Web app" }, { id: "runtime", label: "Runtime" }],
  cards: [
    { id: "panel", label: "Panel", kind: "ui", delta: "added", lane: "web", files: [{ path: "apps/web/src/Panel.tsx" }] },
    { id: "run-turn", label: "runTurn", kind: "function", delta: "added", lane: "runtime", files: [{ path: "packages/runtime/src/run.ts" }] },
  ],
  arrows: [{ from: "panel", to: "run-turn", label: "starts a turn", kind: "call", delta: "added", hero: true }],
  tour: [
    { heading: "Panel added", body: "It runs a turn when it is drawn.", cards: ["panel"] },
    { heading: "runTurn added", body: "It answers whether the turn finished.", cards: ["run-turn"] },
    { heading: "Panel now calls runTurn", body: "The two are joined by one call.", cards: ["panel", "run-turn"] },
  ],
};
/** An answer that cites a file the change does not have. */
const invented: MapDraft = {
  ...good,
  cards: good.cards.map((card) => (card.id === "panel" ? { ...card, files: [{ path: "apps/web/src/Made.tsx" }] } : card)),
};

const choice = { instanceId: "claude", model: "fast-model", revision: "revision-1" };
const settings = { model: choice, changedAt: "2027-01-01T00:00:00.000Z", savedBy: "save-1" };
const scope = { environmentId: "environment", projectId: "project", threadId: "thread" };
const snapshot = { pluginId: featurePlugin.pluginId, domainId: "map", scope, stateVersion: 1, revision: 0, state: {}, relations: [] };

type Answer = MapDraft | { readonly fails: string; readonly notSent?: true };

/** T3 as the task sees it: the project's records, and a model that answers from a script. */
function world(input: { readonly answers?: ReadonlyArray<Answer>; readonly refuse?: string; readonly chosen?: boolean } = {}) {
  const records = new Map<string, unknown>(input.chosen === false ? [] : [["settings", settings]]);
  let revision = 0;
  const prompts: string[] = [];
  const timeouts: number[] = [];
  const hooks: { beforeCommit?: () => void; models: ReadonlyArray<typeof choice> } = { models: [choice] };
  const put = (key: string, value: unknown) => {
    records.set(key, value);
    revision += 1;
  };
  let admission: Effect.Effect<void, FeatureGenerationError> = Effect.void;
  const generation = {
    // As the host does: the check is kept, and runs last before the request leaves.
    withDispatchAdmission: (check: typeof admission, operation: Effect.Effect<unknown, unknown>) =>
      Effect.suspend(() => {
        admission = check;
        return operation;
      }),
    provider: {
      models: Effect.sync(() => hooks.models),
      generate: (asked: { readonly prompt: string; readonly timeoutMs?: number }) =>
        Effect.gen(function* () {
          const code = (value: string, notSent?: true) =>
            new FeatureGenerationError({ code: value as "deadline", retryable: false, ...(notSent && { notSent }) });
          if (input.refuse) return yield* code(input.refuse);
          yield* admission;
          const answer = input.answers?.[prompts.length] ?? good;
          prompts.push(asked.prompt);
          timeouts.push(asked.timeoutMs ?? 0);
          return "fails" in answer ? yield* code(answer.fails, answer.notSent) : answer;
        }),
    },
    capabilities: () => Effect.fail(new FeatureGenerationError({ code: "unsupported", retryable: false })),
    generate: () => Effect.fail(new FeatureGenerationError({ code: "unsupported", retryable: false })),
  };
  const storage = {
    read: (_collection: string, key: string) =>
      Effect.sync(() => ({
        revision,
        record: records.has(key) ? { key, schemaVersion: 1, value: records.get(key) } : null,
      })),
  };
  const writer = {
    commit: (_collection: string, commit: { expectedRevision: number; changes: ReadonlyArray<{ type: string; key: string; value?: unknown }> }) =>
      Effect.suspend(() => {
        hooks.beforeCommit?.();
        delete hooks.beforeCommit;
        if (commit.expectedRevision !== revision) return Effect.fail(new FeatureProjectStorageError({ reason: "conflict" }));
        for (const change of commit.changes) put(change.key, change.value);
        return Effect.succeed({ revision, replayed: false });
      }),
  };
  const run = (job: Partial<MapJob> = {}, attempt = 1) =>
    (featurePlugin.domains[0]!.tasks[0]!.run({ id, key: "job-1", attempt: 1, request, ...job }) as Effect.Effect<FeatureDomainPlan, unknown, never>).pipe(
      Effect.provideService(FeatureTaskContext, { claim: { taskId: `task-${job.key ?? "job-1"}`, commandId: "command", attempt, scope }, snapshot, logicalTime: "", allocatedIds: [] } as never),
      Effect.provideService(FeatureGeneration, generation as never),
      Effect.provideService(FeatureProjectStorage, storage as never),
      Effect.provideService(FeatureProjectStorageWriter, writer as never),
      Effect.provideService(FeatureServiceInvocation, { scope: { type: "thread", ...scope } } as never),
    );
  return { run, prompts, timeouts, put, hooks, record: () => (records.get(mapKey) ?? null) as MapRecord | null, storage };
}
const nextJob = (plan: FeatureDomainPlan) => plan.jobs[0]!.payload as unknown as MapJob;

it.effect("writes the map of a head once, and keeps it for every later request", () =>
  Effect.gen(function* () {
    const t3 = world();
    expect((yield* t3.run()).jobs).toEqual([]);
    const record = t3.record();
    expect(record).toMatchObject({ status: "written", writer: "fast-model", uncovered: [] });
    const parsed = safeParseGraphDoc(record?.status === "written" && record.doc);
    expect(parsed.ok && parsed.value.nodes.map((node) => node.id)).toEqual(["panel", "run-turn"]);
    // The model was asked about this change, by the server's own words.
    expect(t3.prompts).toHaveLength(1);
    expect(t3.prompts[0]).toContain("You are writing the map of a pull request");
    // The request gets the task's time less what reading, checking and saving around it need.
    expect(t3.timeouts).toEqual([writeTask.timeoutMs - 10_000]);
    expect(writeTask).toMatchObject({ resourceClass: "generation", timeoutMs: 300_000 });
    expect(t3.prompts[0]).toContain("- packages/runtime/src/run.ts (code; new file; +3 -0; adds runTurn)");
    // A second request for the same head, from another page or thread, calls no model.
    yield* t3.run({ key: "job-2" });
    expect(t3.prompts).toHaveLength(1);
    expect(answerOf(t3.record(), 0)).toMatchObject({ state: "written", writer: "fast-model" });
    // Retry replaces the map the user saw, once.
    const seen = t3.record()!.at;
    yield* TestClock.adjust("1 second");
    yield* t3.run({ key: "job-3", request: { ...request, again: true, seen } });
    yield* t3.run({ key: "job-4", request: { ...request, again: true, seen } });
    expect(t3.prompts).toHaveLength(2);
  }),
);

it.effect("lets one of two jobs for a head send, whichever way they meet", () =>
  Effect.gen(function* () {
    // The other job already holds the head.
    const late = world();
    late.put(mapKey, { status: "writing", by: "other", at: 0, sent: true, attempt: 1 });
    yield* late.run();
    expect(late.prompts).toHaveLength(0);
    // The other job takes it between this one's look and its claim.
    const raced = world();
    raced.hooks.beforeCommit = () => raced.put(mapKey, { status: "writing", by: "other", at: 0, sent: true, attempt: 1 });
    yield* raced.run();
    expect(raced.prompts).toHaveLength(0);
    expect(raced.record()).toMatchObject({ by: "other" });
    // The other job was abandoned: its claim no longer holds, and what it cost is not hidden.
    yield* TestClock.adjust(WRITING_MS);
    expect(answerOf(late.record(), WRITING_MS)).toMatchObject({ state: "failed", reason: "no-answer" });
    yield* late.run({ request: { ...request, again: true, seen: 0 } });
    expect(late.prompts).toHaveLength(1);
    expect(late.record()).toMatchObject({ status: "written" });
  }),
);

it.effect("does not send a request twice when the task is tried again", () =>
  Effect.gen(function* () {
    const t3 = world();
    // The first try claimed the head and sent, and the server stopped before the answer was saved.
    t3.put(mapKey, { status: "writing", by: "job-1", at: 0, sent: true, attempt: 1 });
    yield* t3.run({}, 2);
    expect(t3.prompts).toHaveLength(0);
    expect(t3.record()).toMatchObject({ status: "failed", reason: "no-answer" });
  }),
);

it.effect("records why T3 refused, without sending and without losing a map that is there", () =>
  Effect.gen(function* () {
    const off = world({ refuse: "background-off" });
    yield* off.run();
    expect(off.record()).toMatchObject({ status: "failed", reason: "background-off", code: "background-off", sent: false });
    const limit = world({ refuse: "daily-limit" });
    yield* limit.run();
    expect(limit.record()).toMatchObject({ status: "failed", reason: "daily-limit" });
    // T3 will not send while the thread moves on under the task. Nothing was spent, and it is said so.
    const busy = world({ refuse: "stale" });
    yield* busy.run();
    expect(busy.record()).toMatchObject({ status: "failed", reason: "not-started" });
    // T3 itself refuses a second request for one task, which then counts as the first one's lost answer.
    const twice = world({ refuse: "dispatch-already-claimed" });
    yield* twice.run();
    expect(twice.record()).toMatchObject({ status: "failed", reason: "no-answer" });
    expect([...off.prompts, ...limit.prompts, ...busy.prompts, ...twice.prompts]).toHaveLength(0);
    const kept = world({ refuse: "background-off" });
    kept.put(mapKey, { status: "written", at: 0, doc: {}, uncovered: [], writer: "fast-model" });
    yield* kept.run({ request: { ...request, again: true, seen: 0 } });
    expect(kept.record()).toMatchObject({ status: "written" });
    // No model chosen, and a model that T3 no longer offers under the mark it was chosen with.
    const unchosen = world({ chosen: false });
    yield* unchosen.run();
    expect(unchosen.record()).toMatchObject({ status: "failed", reason: "no-model" });
    const gone = world();
    gone.hooks.models = [{ ...choice, revision: "revision-2" }];
    expect(yield* Effect.flip(gone.run())).toMatchObject({ code: "unavailable", retryable: true });
    yield* gone.run({}, 2);
    expect(gone.record()).toMatchObject({ status: "failed", reason: "model-gone" });
    expect([...unchosen.prompts, ...gone.prompts]).toHaveLength(0);
  }),
);

it.effect("has a wrong answer put right once, and no more than once", () =>
  Effect.gen(function* () {
    const t3 = world({ answers: [invented, good] });
    const repair = nextJob(yield* t3.run());
    expect(repair).toMatchObject({ id, attempt: 2 });
    expect(repair.problems).toEqual(['The card "panel" cites apps/web/src/Made.tsx, which this change does not touch.']);
    // The head stays taken between the two jobs, so nobody else starts a third call.
    expect(t3.record()).toMatchObject({ status: "writing", by: repair.key, sent: false, attempt: 2 });
    expect((yield* t3.run(repair)).jobs).toEqual([]);
    expect(t3.prompts[1]).toContain('- The card "panel" cites apps/web/src/Made.tsx, which this change does not touch.');
    expect(t3.record()).toMatchObject({ status: "written" });

    // A map too large for T3 to keep is sent back like any other answer that cannot be used.
    const padded: MapDraft = {
      ...good,
      cards: [
        ...good.cards,
        ...Array.from({ length: 30 }, (_, index) => ({
          id: `context-${index}`,
          label: `Context ${index}`,
          kind: "module",
          delta: "unchanged",
          lane: "web",
          summary: "s".repeat(1_900),
          files: [],
        })),
      ],
    };
    const large = world({ answers: [padded] });
    expect(nextJob(yield* large.run()).problems).toEqual(["The map is too large to keep. Use fewer cards and shorter summaries."]);

    const twice = world({ answers: [invented, { fails: "invalid-output" }] });
    expect((yield* twice.run(nextJob(yield* twice.run()))).jobs).toEqual([]);
    expect(twice.prompts).toHaveLength(2);
    // What T3 said is kept with the outcome, so an answer it could not decode can be told from one PR Lens refused.
    expect(twice.record()).toEqual({
      status: "rejected",
      at: 0,
      problems: ["The answer was not JSON in the shape that was asked for. Every key has to be there, with null where it has nothing."],
      code: "invalid-output",
      sent: true,
    });
  }),
);

it.effect("asks a model that ran out of time once more, for less", () =>
  Effect.gen(function* () {
    const t3 = world({ answers: [{ fails: "deadline" }, { fails: "deadline" }] });
    const shorter = nextJob(yield* t3.run());
    expect(shorter).toMatchObject({ attempt: 2, tight: true });
    expect((yield* t3.run(shorter)).jobs).toEqual([]);
    expect(t3.prompts[1]).toContain("Keep this answer short");
    // The full request has the task's time, and the shorter one after it half of that.
    expect(t3.timeouts).toEqual([writeTask.timeoutMs - 10_000, writeTask.timeoutMs / 2 - 10_000]);
    expect(t3.record()).toMatchObject({ status: "failed", reason: "too-slow", code: "deadline", sent: true });
    // Any other failure after the request left is not tried again by itself.
    const broken = world({ answers: [{ fails: "provider" }] });
    expect((yield* broken.run()).jobs).toEqual([]);
    // A provider that refuses the request, as one did a schema it would not take, is kept as T3 named it.
    expect(broken.record()).toEqual({ status: "failed", at: 0, reason: "provider-error", code: "provider", sent: true });
    expect(answerOf(broken.record(), 0)).toMatchObject({ state: "failed", reason: "provider-error", code: "provider", sent: true });
    const inside = world({ answers: [{ fails: "internal" }] });
    expect((yield* inside.run()).jobs).toEqual([]);
    expect(inside.record()).toMatchObject({ status: "failed", reason: "model-failed", code: "internal" });
  }),
);

it("queues a writing only where the record does not already answer", () => {
  const write = featurePlugin.domains[0]!.commands[0] as unknown as {
    readonly decide: (input: unknown) => Result.Result<FeatureDomainPlan, string>;
    readonly reads: (command: unknown) => ReadonlyArray<{ readonly key: string }>;
  };
  const decide = (record: MapRecord | null, chosen = true, command = request) =>
    write.decide({
      command,
      snapshot,
      logicalTime: "2027-01-01T00:00:10.000Z",
      allocatedIds: ["feature-1"],
      records: [
        { revision: 1, record: record && { key: mapKey, schemaVersion: 1, value: record } },
        { revision: 1, record: chosen ? { key: "settings", schemaVersion: 1, value: settings } : null },
      ],
    });
  expect(write.reads(request).map((entry) => entry.key)).toEqual([mapKey, "settings"]);
  const queued = decide(null);
  // It changes nothing itself, so a task that is already writing in the thread is not outdated.
  expect(Result.isSuccess(queued) && queued.success).toMatchObject({ enqueueOnly: true, state: {}, result: { state: "queued" } });
  expect(Result.isSuccess(queued) && queued.success.jobs).toMatchObject([
    { localId: "write-map", key: "feature-1", serializationKey: "write-map", payload: { id, key: "feature-1", attempt: 1 } },
  ]);
  const refusal = (result: ReturnType<typeof decide>) => (Result.isFailure(result) ? result.failure : "queued");
  const at = Date.parse("2027-01-01T00:00:00.000Z");
  expect(refusal(decide(null, false))).toBe("no-model");
  expect(refusal(decide({ status: "written", at, doc: {}, uncovered: [], writer: "" }))).toBe("written");
  expect(refusal(decide({ status: "writing", at, by: "other", sent: true, attempt: 1 }))).toBe("writing");
  expect(refusal(decide({ status: "rejected", at, problems: [] }))).toBe("spent");
  expect(refusal(decide({ status: "failed", at, reason: "daily-limit" }))).toBe("queued");
  expect(refusal(decide({ status: "written", at, doc: {}, uncovered: [], writer: "" }, true, { ...request, again: true }))).toBe("queued");
});

it.effect("answers a read from the record, and saves the chosen model from the settings screen", () =>
  Effect.gen(function* () {
    const t3 = world();
    const [read] = yield* featurePlugin.activate;
    const ask = (read!.handle({ url, head }) as Effect.Effect<unknown, unknown, never>).pipe(
      Effect.provideService(FeatureProjectStorage, t3.storage as never),
      Effect.provideService(FeatureServiceInvocation, { scope: { type: "project", ...scope } } as never),
    );
    expect(yield* ask).toEqual({ state: "none" });
    yield* t3.run();
    expect(yield* ask).toMatchObject({ state: "written", writer: "fast-model" });

    const save = featurePlugin.domains[0]!.commands[1] as unknown as {
      readonly decideProject: (input: unknown) => Result.Result<{ readonly result: unknown; readonly projectWrites?: ReadonlyArray<{ readonly changes: ReadonlyArray<unknown> }> }, unknown>;
    };
    const models = [choice, { ...choice, model: "other-model" }];
    const view = writerScreenView(null, models, "project", {});
    const items = view.sections[0]!.items as ReadonlyArray<Record<string, any>>;
    expect(items[0]).toMatchObject({ text: "No model is chosen, so maps in this project are drawn from the files alone." });
    // With a model chosen the screen says so once, and leaves its name to T3's picker, which knows it.
    const chosen = writerScreenView(settings, models, "project", {});
    const said = chosen.sections.flatMap((section) => section.items).flatMap((item) => ("text" in item ? [item.text] : []));
    expect(said).toEqual(["Maps in this project are written by the model chosen here."]);
    expect(chosen.sections[0]!.items[1]).toMatchObject({ kind: "choice", value: JSON.stringify(choice) });
    // T3 draws its own model picker from these, and the value carries its mark of the account.
    expect(items[1]!.options[2]).toEqual({
      value: JSON.stringify({ ...choice, model: "other-model" }),
      label: "claude / other-model",
      generationModel: { instanceId: "claude", model: "other-model" },
    });
    const decided = save.decideProject({
      command: { screenId: "writer", parameters: { ...items[2]!.parameters, model: items[1]!.options[2].value } },
      scope: { type: "project", environmentId: "environment", projectId: "project" },
      logicalTime: "2027-01-01T00:00:00.000Z",
      allocatedIds: ["save-2"],
      records: [{ revision: 3, record: null }],
    });
    expect(Result.isSuccess(decided) && decided.success).toMatchObject({ result: { message: "Saved." } });
    expect(Result.isSuccess(decided) && decided.success.projectWrites?.[0]).toMatchObject({
      expectedRevision: 3,
      changes: [{ type: "put", key: "settings", value: { model: { ...choice, model: "other-model" }, savedBy: "save-2" } }],
    });
    // A model whose account or settings changed since it was chosen is said to be gone.
    const stale = writerScreenView(settings, [{ ...choice, revision: "revision-2" }], "project", {});
    expect(stale.sections[0]!.items[0]).toMatchObject({ tone: "danger" });
    expect(Result.isFailure(save.decideProject({ command: { screenId: "writer", parameters: { projectId: "project" } }, scope: { projectId: "project" }, logicalTime: "", allocatedIds: [] }))).toBe(true);
  }),
);
