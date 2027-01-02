/**
 * The part of PR Lens that runs in T3 Code's server: it has a model write the map of a pull
 * request, checks the answer against the change, and keeps it for every later reader.
 *
 * T3 lets a plugin call a model only from a task, and only a thread's command can queue one. So
 * the page reads with `written-map`, which never starts anything, and asks with the `write`
 * command, which queues the task below. The task keeps its result in the project's storage, so a
 * map is written once for a head and then read from any thread, or from none.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The record of a head is keyed by a digest, which the Web Crypto of this runtime only computes asynchronously.
import { createHash } from "node:crypto";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  defineFeatureScreenOperation,
  type PluginScreenItem,
  type PluginScreenParameters,
  type PluginScreenView,
} from "t3_api/feature";
import {
  defineFeatureScreenCommand,
  defineFeatureTask,
  FeatureTaskContext,
  implementFeatureDomainCommand,
  implementFeatureProjectCommand,
  type FeatureDomainPlan,
  type FeatureStoredRecord,
  type FeatureTaskRequest,
} from "t3_api/feature-domain";
import {
  FeatureGeneration,
  FeatureGenerationError,
  type FeatureProviderSelection,
} from "t3_api/feature-generation";
import {
  FeatureProjectStorage,
  FeatureProjectStorageError,
  FeatureProjectStorageWriter,
} from "t3_api/feature-project-storage";
import {
  FeatureDomainReadError,
  implementFeatureOperation,
  type ServerFeaturePlugin,
} from "t3_api/feature-server";
import { FeatureServiceInvocation } from "t3_api/feature-services";

import { prLensIdentity } from "./identity.ts";
import {
  mapCollection,
  mapDomain,
  readWriterScreen,
  saveWriter,
  writerScreen,
  writeTask,
} from "./release.ts";
import {
  Choice,
  MapDraft,
  MapJob,
  MapRecord,
  readWrittenMap,
  WriterSettings,
  writeWrittenMap,
  type MapAnswer,
} from "./writer.ts";
import {
  afterOutcome,
  holds,
  mayAsk,
  onEntering,
  settled,
  TIGHT_MS,
  type FailReason,
  type Outcome,
} from "./writerRules.ts";
import { draftedMap, fitRequest, PROMPT_LIMITS, WRITER_VERSION, writtenMapPrompt } from "./written.ts";

const collectionId = mapCollection.localId;
const SETTINGS = "settings";
const digest = (...parts: ReadonlyArray<unknown>) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
/** One record for each head of each pull request, under each version of the instructions. */
export const mapId = (url: string, head: string | null) => digest(url, head ?? "", WRITER_VERSION);
const mapKey = (id: string) => `map/${id}`;

const decodeRecord = Schema.decodeUnknownOption(MapRecord);
const decodeSettings = Schema.decodeUnknownOption(WriterSettings);
const decodeChoice = Schema.decodeUnknownOption(Schema.fromJsonString(Choice));
const isChoice = Schema.is(Choice);
type Row = Pick<FeatureStoredRecord, "record"> | undefined;
const recordOf = (row: Row) => Option.getOrNull(decodeRecord(row?.record?.value));
const settingsOf = (row: Row) => Option.getOrNull(decodeSettings(row?.record?.value));

/**
 * T3 keeps a record of at most 65,536 bytes, and a read answers with no more. A map of a dozen
 * cards is a tenth of that.
 */
const MAX_RECORD_BYTES = 60_000;
const MAX_DOC_BYTES = 48_000;
const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/** The time the answer has left once the task has read, checked and saved around it. */
const SAVING_MS = 10_000;
/** Tasks of one thread run one after another, so a second request cannot outdate the first. */
const QUEUE = "write-map";

const causeOf = ({ code, sent }: { readonly code?: string; readonly sent?: boolean }) => ({
  ...(code !== undefined && { code }),
  ...(sent !== undefined && { sent }),
});

/** What a reader is told about a record. */
export function answerOf(record: MapRecord | null, now: number): MapAnswer {
  const current = settled(record, now);
  if (current === null) return { state: "none" };
  if (current.status === "writing") return { state: "writing" };
  if (current.status === "failed")
    return {
      state: "failed",
      at: current.at,
      reason: current.reason,
      ...(record?.status === "failed" && causeOf(record)),
    };
  if (record?.status === "written") {
    const { at, doc, uncovered, writer } = record;
    return { state: "written", at, doc, uncovered, writer };
  }
  return record?.status === "rejected"
    ? { state: "rejected", at: record.at, problems: record.problems, ...causeOf(record) }
    : { state: "none" };
}

const read = implementFeatureOperation(readWrittenMap, ({ url, head }) =>
  Effect.gen(function* () {
    const storage = yield* FeatureProjectStorage;
    const row = yield* storage
      .read(collectionId, mapKey(mapId(url, head)))
      .pipe(Effect.mapError(() => new FeatureDomainReadError({ reason: "unavailable" })));
    return answerOf(recordOf(row), yield* Clock.currentTimeMillis);
  }),
);

const job = (payload: typeof MapJob.Type): FeatureTaskRequest => ({
  localId: writeTask.localId,
  version: writeTask.version,
  key: payload.key,
  serializationKey: QUEUE,
  payload: payload as unknown as FeatureTaskRequest["payload"],
});

/**
 * Queues the writing, and nothing else: it changes no state, so T3 lets it through without
 * moving the thread's revision, which would outdate a task that is already writing. What decides
 * whether a model is called is the task's own claim on the record. This only saves a task where
 * the record already answers.
 */
const write = implementFeatureDomainCommand(
  writeWrittenMap,
  ({ command, records, snapshot, logicalTime, allocatedIds }) => {
    // A host that does not pass the records lets the task decide everything.
    if (records !== undefined) {
      if (settingsOf(records[1]) === null) return Result.fail("no-model" as const);
      const asked = mayAsk(recordOf(records[0]), Date.parse(logicalTime), command.again === true);
      if (asked !== "queue") return Result.fail(asked);
    }
    const id = mapId(command.url, command.head);
    const key = allocatedIds[0] ?? `write-${digest(id, logicalTime)}`;
    return Result.succeed({
      enqueueOnly: true as const,
      state: snapshot.state,
      events: [],
      intents: [],
      jobs: [job({ id, key, attempt: 1, request: command })],
      result: { state: "queued" },
    });
  },
  {
    reads: ({ url, head }) => [
      { collectionId, key: mapKey(mapId(url, head)) },
      { collectionId, key: SETTINGS },
    ],
  },
);

const stale = () => new FeatureGenerationError({ code: "stale", retryable: false });

const task = defineFeatureTask({
  ...writeTask,
  payload: MapJob,
  error: Schema.Union([FeatureProjectStorageError, FeatureGenerationError]),
  run: Effect.fn("PrLens.writeMap")(function* (payload) {
    const startedAt = yield* Clock.currentTimeMillis;
    const { claim, snapshot } = yield* FeatureTaskContext;
    const storage = yield* FeatureProjectStorage;
    const writer = yield* FeatureProjectStorageWriter;
    const generation = yield* FeatureGeneration;
    const context = yield* Effect.context<FeatureServiceInvocation>();
    const { id, key, attempt, request } = payload;
    const self = { key, again: request.again === true && attempt === 1, seen: request.seen };
    const done = (jobs: ReadonlyArray<FeatureTaskRequest> = []): FeatureDomainPlan => ({
      state: snapshot.state,
      events: [],
      intents: [],
      jobs,
      result: null,
    });

    /**
     * Changes the record, against what it holds at that moment. Another save in between makes it
     * look and decide again, which is how two jobs for one head find out about each other. False
     * means `change` declined.
     */
    const save = Effect.fn("PrLens.saveMap")(function* (
      purpose: string,
      change: (record: MapRecord | null, now: number) => MapRecord | undefined,
    ) {
      for (let attempts = 0; attempts < 8; attempts++) {
        const row = yield* storage.read(collectionId, mapKey(id));
        const next = change(recordOf(row), yield* Clock.currentTimeMillis);
        if (next === undefined) return false;
        const saved = yield* writer
          .commit(collectionId, {
            mutationId: `${purpose}-${digest(claim.taskId, claim.attempt, attempts)}`,
            expectedRevision: row.revision,
            changes: [{ type: "put", key: mapKey(id), value: next as never }],
          })
          .pipe(
            Effect.as(true),
            Effect.catchIf(
              (error) => error.reason === "conflict",
              () => Effect.succeed(false),
            ),
          );
        if (saved) return true;
      }
      return yield* new FeatureProjectStorageError({ reason: "conflict" });
    });
    // T3's own word for how the request ended, and whether it had left, kept with the outcome.
    let cause: { readonly code?: string; readonly sent?: boolean } = {};
    /** Ends the job with a reason. A refusal never takes away a map that is there. */
    const fail = (reason: FailReason) =>
      save("fail", (record, now) =>
        holds(record, key) || (record?.status !== "written" && onEntering(record, self, now) === "send")
          ? { status: "failed", reason, at: now, ...cause }
          : undefined,
      ).pipe(Effect.as(done()));
    /** Hands the head to one more job, which is told what went wrong with this one's answer. */
    const again = (more: Pick<typeof MapJob.Type, "problems" | "tight">) =>
      Effect.gen(function* () {
        const next = `write-${digest(key, "second")}`;
        const handed = yield* save("hand", (record, now) =>
          holds(record, key)
            ? { status: "writing", by: next, at: now, sent: false, attempt: 2 }
            : undefined,
        );
        return done(handed ? [job({ id, key: next, attempt: 2, request, ...more })] : []);
      });

    const settings = settingsOf(yield* storage.read(collectionId, SETTINGS));
    if (settings === null) return yield* fail("no-model");
    const entering = onEntering(
      recordOf(yield* storage.read(collectionId, mapKey(id))),
      self,
      yield* Clock.currentTimeMillis,
    );
    if (entering === "yield") return done();
    // Its own request went out in an earlier try, and may have been paid for. It is not sent twice.
    if (entering === "lost") {
      cause = { sent: true };
      return yield* fail("no-answer");
    }

    const { provider } = generation;
    const listed =
      provider !== undefined &&
      (yield* provider.models.pipe(
        Effect.map((models) =>
          models.some(
            (model) =>
              model.instanceId === settings.model.instanceId &&
              model.model === settings.model.model &&
              model.revision === settings.model.revision,
          ),
        ),
        Effect.orElseSucceed(() => false),
      ));
    if (!provider || !listed) {
      // Just after a start T3 may still be connecting to the provider, so the task is tried once more.
      if (provider && claim.attempt < writeTask.maxAttempts)
        return yield* new FeatureGenerationError({ code: "unavailable", retryable: true });
      return yield* fail("model-gone");
    }

    const asking = { tight: payload.tight === true, problems: payload.problems };
    const fitted = fitRequest(request, asking);
    const prompt = writtenMapPrompt(fitted, asking);
    if (prompt.length > PROMPT_LIMITS.chars) return yield* fail("model-failed");

    // T3 runs this check last before it sends. It is where this job takes the head for itself,
    // so of two jobs for one head only one request ever leaves.
    const sending: { claimed?: boolean } = {};
    const beforeDispatch = Effect.gen(function* () {
      if (sending.claimed !== undefined) return yield* stale();
      // The model was chosen for this. A choice changed since then was not.
      const current = settingsOf(yield* storage.read(collectionId, SETTINGS));
      if (current?.savedBy !== settings.savedBy) return yield* stale();
      sending.claimed = yield* save("send", (record, now) =>
        onEntering(record, self, now) === "send"
          ? { status: "writing", by: key, at: now, sent: true, attempt }
          : undefined,
      );
      if (!sending.claimed) return yield* stale();
    }).pipe(
      Effect.mapError((error) => (error._tag === "FeatureGenerationError" ? error : stale())),
      Effect.provideContext(context),
    );
    const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
    const call = generation.withDispatchAdmission(
      beforeDispatch,
      provider.generate({
        // T3's own type for a listed model. The choice was decoded from one, and T3 checks it again.
        modelSelection: settings.model as FeatureProviderSelection,
        prompt,
        output: MapDraft,
        purpose: "pr-lens.written-map",
        timeoutMs: Math.max(1, (asking.tight ? TIGHT_MS : writeTask.timeoutMs) - SAVING_MS - elapsed),
      }),
    );
    // An answer is checked and saved before the task can be cancelled again: it was paid for.
    let problems: ReadonlyArray<string> = [];
    const outcome: Outcome | "overtaken" = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const returned = yield* Effect.result(restore(call));
        if (Result.isFailure(returned)) {
          // Read loosely: an older T3 has neither the two refusals nor `notSent`.
          const code: string = returned.failure.code;
          const notSent = "notSent" in returned.failure && returned.failure.notSent === true;
          if (sending.claimed === false) return "overtaken" as const;
          cause = { code: code.slice(0, 64), sent: sending.claimed === true };
          const refused: FailReason | undefined =
            code === "background-off" || code === "daily-limit" ? code : undefined;
          // Without a claim the check never ran, so nothing was sent by this try. T3 says
          // `unsupported` for a model it does not list, and that an earlier try of this task sent.
          // Anything else is T3 not sending just now, as when the thread moved on under the task.
          if (sending.claimed === undefined) {
            if (code === "dispatch-already-claimed") return { kind: "refused", reason: "no-answer" } as const;
            const unsent = code === "unsupported" ? "model-gone" : "not-started";
            return { kind: "refused", reason: refused ?? unsent } as const;
          }
          if (refused && notSent) return { kind: "refused", reason: refused } as const;
          if (code === "deadline") return { kind: "slow" } as const;
          // `provider` is all T3 says of a provider's own error, a busy account and a refused request alike.
          if (code !== "invalid-output") return { kind: "failed", provider: code === "provider" } as const;
          problems = [
            "The answer was not JSON in the shape that was asked for. Every key has to be there, with null where it has nothing.",
          ];
          return { kind: "rejected" } as const;
        }
        if (!sending.claimed) return { kind: "failed" } as const;
        cause = { sent: true };
        const checked = draftedMap(returned.success, fitted, settings.model.model);
        if (!checked.ok) {
          problems = checked.problems;
          return { kind: "rejected" } as const;
        }
        if (size(checked.doc) > MAX_DOC_BYTES) {
          problems = ["The map is too large to keep. Use fewer cards and shorter summaries."];
          return { kind: "rejected" } as const;
        }
        // The list of files the map leaves out shares the record with it. A very long one is cut.
        const uncovered = [...checked.uncovered];
        while (size(uncovered) > MAX_RECORD_BYTES - MAX_DOC_BYTES) uncovered.pop();
        const kept = yield* save("map", (record, now) =>
          holds(record, key)
            ? { status: "written", at: now, doc: checked.doc, uncovered, writer: settings.model.model }
            : undefined,
        );
        return kept ? ({ kind: "map" } as const) : ("overtaken" as const);
      }),
    );
    if (outcome === "overtaken") return done();

    const next = afterOutcome(outcome, attempt);
    if (next === "save-map") return done();
    if (next === "repair") return yield* again({ problems: problems.slice(0, 12) });
    if (next === "tighter") return yield* again({ tight: true });
    if (next !== "save-rejected") return yield* fail(next.fail);
    yield* save("reject", (record, now) =>
      holds(record, key)
        ? { status: "rejected", at: now, problems: problems.slice(0, 12), ...cause }
        : undefined,
    );
    return done();
  }),
});

const text = (value: string, tone?: "danger" | "muted") =>
  ({ kind: "text", text: value, ...(tone && { tone }) }) as const;
const modelName = ({ instanceId, model }: Choice) => `${instanceId} / ${model}`;
const sameChoice = (left: Choice, right: Choice) =>
  left.instanceId === right.instanceId && left.model === right.model && left.revision === right.revision;
/** A choice's list holds 64 entries, and one of them says that nothing is chosen. */
const MODELS_PER_PAGE = 60;

/**
 * The setting under Settings → Plugins → PR Lens: which model writes the maps of this project.
 * T3 draws its own model picker for the choice, from the models it offers this project. Each is
 * saved with T3's mark of the account and settings it was offered under, so a provider that
 * changed afterwards is refused instead of used.
 */
export function writerScreenView(
  settings: WriterSettings | null,
  models: ReadonlyArray<Choice> | null,
  projectId: string,
  parameters: PluginScreenParameters,
): PluginScreenView {
  const chosen = settings?.model;
  const offered = chosen && models?.find((model) => sameChoice(model, chosen));
  // The server knows a model by its ids. T3's picker beside this line shows it by name, so the
  // line does not name it.
  const status = !chosen
    ? text("No model is chosen, so maps in this project are drawn from the files alone.")
    : models && !offered
      ? text("The chosen model is no longer offered, or its account or settings changed. Choose a model again.", "danger")
      : text("Maps in this project are written by the model chosen here.");
  const command = (label: string, more: PluginScreenParameters = {}) =>
    ({
      kind: "command",
      label,
      domainId: mapDomain.localId,
      commandId: saveWriter.localId,
      parameters: { projectId, ...more },
    }) as const;
  const stop = chosen ? [command("Stop writing maps", { clear: true })] : [];
  const footer =
    "T3 Code decides whether PR Lens may call a model, and how often, under Model use: Background model calls and its daily limit. A map takes one call, or two when the first answer has to be put right.";
  if (!models?.length)
    return {
      sections: [
        {
          footer,
          items: [
            status,
            models
              ? text("T3 Code offers no models for this project.")
              : text("T3 Code could not list its models. Try again.", "danger"),
            { kind: "submit", label: "Refresh models", parameters: {} },
            ...stop,
          ],
        },
      ],
    };
  const last = Math.ceil(models.length / MODELS_PER_PAGE) - 1;
  const asked = Number(parameters.page);
  const page =
    Number.isInteger(asked) && asked >= 0 && asked <= last
      ? asked
      : offered
        ? Math.floor(models.indexOf(offered) / MODELS_PER_PAGE)
        : 0;
  const options = models.slice(page * MODELS_PER_PAGE, (page + 1) * MODELS_PER_PAGE).map((model) => ({
    value: JSON.stringify({ instanceId: model.instanceId, model: model.model, revision: model.revision }),
    label: modelName(model),
    generationModel: { instanceId: model.instanceId, model: model.model },
  }));
  const selected = offered && options.find((option) => option.label === modelName(offered))?.value;
  const items: PluginScreenItem[] = [
    status,
    {
      kind: "choice",
      id: "model",
      label: "Model",
      value: selected || "",
      options: [{ value: "", label: "Choose a model" }, ...options],
      // T3 types the instance of a model hint as its own kind of id. These are the ones it listed.
    } as unknown as PluginScreenItem,
    command("Use this model"),
    ...stop,
    ...(page > 0
      ? [{ kind: "submit", label: "Previous models", parameters: { page: String(page - 1) } } as const]
      : []),
    ...(page < last
      ? [{ kind: "submit", label: "More models", parameters: { page: String(page + 1) } } as const]
      : []),
  ];
  return { sections: [{ footer, items }] };
}

const screen = implementFeatureOperation(
  defineFeatureScreenOperation(readWriterScreen),
  ({ screenId, parameters }) =>
    Effect.gen(function* () {
      const { scope, generationModels } = yield* FeatureServiceInvocation;
      if (screenId !== writerScreen.localId || scope.type !== "project")
        return yield* Effect.fail({ message: "Open Written map from a project in T3 Code's Settings." });
      // An empty list is T3 offering nothing. A failed read is T3 not saying.
      const models = generationModels
        ? yield* generationModels.pipe(
            Effect.map((list): ReadonlyArray<Choice> | null => list.filter(isChoice)),
            Effect.orElseSucceed(() => null),
          )
        : null;
      const storage = yield* FeatureProjectStorage;
      const row = yield* storage
        .read(collectionId, SETTINGS)
        .pipe(Effect.mapError(() => ({ message: "The setting could not be read. Try again." })));
      return writerScreenView(settingsOf(row), models, scope.projectId, parameters);
    }),
);

const saveChoice = implementFeatureProjectCommand(
  defineFeatureScreenCommand(saveWriter),
  ({ command, records, scope, logicalTime, allocatedIds }) => {
    if (command.screenId !== writerScreen.localId || command.parameters.projectId !== scope.projectId)
      return Result.fail({ message: "Open Written map for this project and try again." });
    const row = records?.[0];
    const expectedRevision = row?.revision ?? 0;
    if (command.parameters.clear === true)
      return Result.succeed({
        result: { message: "Saved." },
        ...(row?.record && {
          projectWrites: [
            {
              collectionId,
              mutationId: "save-writer",
              expectedRevision,
              changes: [{ type: "delete" as const, key: SETTINGS }],
            },
          ] as const,
        }),
      });
    const model = Option.getOrNull(decodeChoice(command.parameters.model));
    if (model === null) return Result.fail({ message: "Choose a model, then save." });
    const settings: WriterSettings = {
      model,
      changedAt: logicalTime,
      savedBy: allocatedIds[0] ?? logicalTime,
    };
    return Result.succeed({
      // The screen is read again after a save and says which model writes, so this does not repeat it.
      result: { message: "Saved." },
      projectWrites: [
        {
          collectionId,
          mutationId: "save-writer",
          expectedRevision,
          changes: [{ type: "put" as const, key: SETTINGS, value: settings }],
        },
      ] as const,
    });
  },
  undefined,
  { reads: () => [{ collectionId, key: SETTINGS }] },
);

export const featurePlugin = {
  ...prLensIdentity,
  target: "node",
  // T3 fails a whole page of records when its schema refuses one. Each reader decodes its own.
  projectStorage: [{ declaration: mapCollection, schema: Schema.Json, migrations: [] }],
  domains: [
    {
      declaration: mapDomain,
      state: Schema.Struct({}),
      initialState: {},
      commands: [write, saveChoice],
      events: [],
      tasks: [task],
    },
  ],
  activate: Effect.succeed([read, screen]),
} satisfies ServerFeaturePlugin;
