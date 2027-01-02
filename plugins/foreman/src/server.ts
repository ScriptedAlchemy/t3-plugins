import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as S from "effect/Schema";
import {
  defineFeatureTask,
  FeatureTaskContext,
  implementFeatureProjectCommand,
} from "t3_api/feature-domain";
import type { FeatureContextImplementation } from "t3_api/feature-context";
import { FeatureEvidence } from "t3_api/feature-evidence";
import { FeatureFinalizationInput } from "t3_api/feature-finalization";
import { FeatureProjectStorage } from "t3_api/feature-project-storage";
import { implementFeatureOperation, type ServerFeaturePlugin } from "t3_api/feature-server";
import { defineFeatureSkillPack } from "t3_api/feature-skill-pack";
import { requestFor, standing } from "./coordinator.ts";
import { readThread } from "./host.ts";
import { isOpen, todo } from "./lists.ts";
import type { Board } from "./model.ts";
import { board, change, conflict, screen, screenChange } from "./operations.ts";
import { join, pageKeys, split } from "./pages.ts";
import { collection, domain, identity, runEnd, standingContext } from "./release.ts";
import { decide, initial } from "./rules.ts";
import { screenActions, screenView } from "./screens.ts";
import { guide, skills } from "./skills.ts";
import { read as parse, StoredBoard, write } from "./stored.ts";
import { afterPress, afterRun } from "./wake.ts";

const isStored = S.is(StoredBoard);
/** Enough for one round. A long list would not fit beside a full page. */
const listed = (board: Board, now: string) => todo(board, now).slice(0, 12);
const collectionId = collection.localId;
const reads = { reads: () => pageKeys.map((key) => ({ collectionId, key })) };

type Row = { readonly record: { readonly value: unknown } | null; readonly revision: number };

function stored(records: readonly Row[] | undefined) {
  const revision = records?.[0]?.revision;
  if (
    !records ||
    revision === undefined ||
    records.length !== pageKeys.length ||
    records.some((row) => row.revision !== revision)
  )
    return Result.fail(conflict);
  const pages: StoredBoard[] = [];
  for (const [index, { record }] of records.entries()) {
    if (!record) continue;
    if (index !== pages.length || !isStored(record.value))
      return Result.fail("Invalid program record");
    pages.push(record.value);
  }
  return Result.succeed({
    revision,
    size: pages.length,
    board: pages.length ? parse(join(pages)) : initial,
  });
}

/** T3 keeps the pages as separate records, and lists them in one read. */
const everyPage = Effect.gen(function* () {
  const storage = yield* FeatureProjectStorage;
  const { records, complete, revision } = yield* storage
    .list(collectionId, { limit: pageKeys.length })
    .pipe(Effect.mapError(({ reason }) => reason));
  const pages = records.map(({ value }) => value);
  if (!complete || !pages.every(isStored)) return yield* Effect.fail("Invalid program record");
  return { pages, revision, board: pages.length ? parse(join(pages)) : initial };
});

function save(size: number, revision: number, board: Board) {
  const next = split(write(board));
  if (!next) return Result.fail("Program too large. Shorten the assignment or evidence.");
  return Result.succeed({
    collectionId,
    mutationId: "change",
    expectedRevision: revision,
    changes: [
      { type: "put" as const, key: pageKeys[0], value: next[0]! },
      ...pageKeys.slice(1, Math.max(size, next.length)).map((key, i) => {
        const value = next[i + 1];
        return value ? { type: "put" as const, key, value } : { type: "delete" as const, key };
      }),
    ] as const,
  });
}

const update = implementFeatureProjectCommand(
  change,
  ({ command, logicalTime, records, allocatedIds, principal, scope }) =>
    Result.gen(function* () {
      const { board, revision, size } = yield* stored(records);
      if (command.revision !== undefined && revision !== command.revision)
        return yield* Result.fail(conflict);
      const thread = principal.threadId;
      const { environmentId: here } = scope;
      const result = decide(board, command.action, logicalTime, allocatedIds[0], thread, here);
      if (!result.ok) return yield* Result.fail(result.error);
      // An agent's own thread is running already, and T3 refuses a wake from its tool.
      const { board: next, wakes } = thread
        ? { board: result.board, wakes: [] }
        : afterPress(result.board, [command.action], logicalTime, revision + 1);
      return {
        projectWrites: [yield* save(size, revision, next)] as const,
        intents: wakes,
        result: {
          revision: revision + 1,
          todo: listed(result.board, logicalTime),
          request: requestFor(result.board, command.action),
        },
      };
    }),
  undefined,
  reads,
);

/** A phone form saves against the board as it is now. Each action checks its own task and attempt. */
const press = implementFeatureProjectCommand(
  screenChange,
  ({ command, logicalTime, records }) =>
    Result.gen(function* () {
      const { board, revision, size } = yield* stored(records);
      const { actions, ...result } = yield* screenActions(command.parameters, board, logicalTime);
      let next = board;
      for (const action of actions) {
        const decision = decide(next, action, logicalTime);
        if (!decision.ok) return yield* Result.fail(decision.error);
        next = decision.board;
      }
      const after = afterPress(next, actions, logicalTime, revision + 1);
      return {
        projectWrites: [yield* save(size, revision, after.board)] as const,
        intents: after.wakes,
        result,
      };
    }).pipe(Result.mapError((message) => ({ message }))),
  undefined,
  reads,
);

const time = Effect.map(Clock.currentTimeMillis, (now) => new Date(now).toISOString());

const settle = defineFeatureTask({
  ...runEnd,
  payload: FeatureFinalizationInput,
  error: S.String,
  run: ({ completedAt, status }) =>
    Effect.gen(function* () {
      const nothing = { state: {}, events: [], intents: [], jobs: [], result: null };
      const { claim } = yield* FeatureTaskContext;
      const { pages, revision, board } = yield* everyPage;
      const { threadId } = claim.scope;
      const questions = board.tasks.flatMap((task) =>
        isOpen(task) && task.asked?.threadId === threadId ? [task.asked.requestId] : [],
      );
      const workers = board.tasks.flatMap(({ progress }) =>
        progress.is === "working" && !progress.ended && progress.claim?.threadId === threadId
          ? [progress.receipt]
          : [],
      );
      const { heard, over, busy, queuedOnly } = yield* readThread(
        yield* FeatureEvidence,
        [...new Set(questions)],
        workers,
      );
      // T3 may hold its queue just after it reports a failure. Recheck before relying on a queued turn.
      const recheck = status === "failed" && queuedOnly && claim.attempt < runEnd.maxAttempts;
      const run = { threadId, endedAt: completedAt, status, over, busy: busy && !recheck };
      const next = afterRun(board, run, yield* time, revision + 1, heard);
      if (!next) return nothing;
      if (recheck && next.wakes.length && board.coordinator?.threadId === threadId)
        return yield* Effect.fail("T3 is settling the failed turn's queue");
      const saved = save(pages.length, revision, next.board);
      return Result.isSuccess(saved)
        ? { ...nothing, projectWrites: [saved.success] as const, intents: next.wakes }
        : nothing;
    }),
});

const coordinating: FeatureContextImplementation = {
  declaration: standingContext,
  collect: ({ scope }) =>
    Effect.gen(function* () {
      const { board, revision } = yield* everyPage;
      const over = board.tasks.every(({ progress }) => progress.is === "done") && !board.planning;
      if (over || board.coordinator?.threadId !== scope.threadId) return [];
      const text = standing(board, yield* time);
      return [{ localId: "plan", sourceId: "board", sourceRevision: String(revision), text }];
    }),
  revalidate: (_, [item]) =>
    Effect.map(everyPage, ({ revision }) => !item || item.sourceRevision === String(revision)),
};

const pack = defineFeatureSkillPack({ prefix: "foreman" }).implement({
  version: identity.releaseId,
  skills,
});

const view = implementFeatureOperation(screen, (request) =>
  Effect.gen(function* () {
    const { board } = yield* everyPage.pipe(Effect.mapError((message) => ({ message })));
    const shown = screenView(request, board, yield* time);
    return typeof shown === "string" ? yield* Effect.fail({ message: shown }) : shown;
  }),
);

const read = implementFeatureOperation(board, ({ page = 0, revision, guide: wantsGuide }) =>
  Effect.gen(function* () {
    const { pages, board, ...saved } = yield* everyPage;
    if ((page > 0 || revision !== undefined) && saved.revision !== revision)
      return yield* Effect.fail(conflict);
    if (page > 0 && !pages[page]) return yield* Effect.fail("There is no such page");
    const here = new Set(pages[page]?.tasks.map(({ id }) => id));
    return {
      board: {
        ...board,
        tasks: board.tasks.filter(({ id }) => here.has(id)),
        history: page ? [] : board.history,
      },
      revision: saved.revision,
      next: page + 1 < pages.length ? page + 1 : null,
      ...(!page && { todo: listed(board, yield* time) }),
      ...(wantsGuide && { guide }),
    };
  }),
);

export const featurePlugin = {
  ...identity,
  target: "node",
  projectStorage: [{ declaration: collection, schema: StoredBoard, migrations: [] }],
  domains: [
    {
      declaration: domain,
      state: S.Struct({}),
      initialState: {},
      commands: [update, press],
      events: [],
      tasks: [settle],
    },
  ],
  contexts: [coordinating],
  activate: Effect.succeed([read, view, pack]),
} satisfies ServerFeaturePlugin;
