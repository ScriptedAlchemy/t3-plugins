import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as S from "effect/Schema";
import { implementFeatureProjectCommand } from "t3_api/feature-domain";
import { FeatureProjectStorage } from "t3_api/feature-project-storage";
import { implementFeatureOperation, type ServerFeaturePlugin } from "t3_api/feature-server";
import { defineFeatureSkillPack } from "t3_api/feature-skill-pack";
import { requestFor } from "./coordinator.ts";
import { Board } from "./model.ts";
import { board, change, replaceWorker, screen, screenChange } from "./operations.ts";
import { join, pageKeys, split } from "./pages.ts";
import { collection, domain, identity } from "./release.ts";
import { decide, initial } from "./rules.ts";
import { screenActions, screenView } from "./screens.ts";
import { guide, skills } from "./skills.ts";

const isBoard = S.is(Board);
const collectionId = collection.localId;
const conflict = "Foreman changed. Refresh and review the current plan.";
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
  const pages: Board[] = [];
  for (const [index, { record }] of records.entries()) {
    if (!record) continue;
    if (index !== pages.length || !isBoard(record.value))
      return Result.fail("Invalid program record");
    pages.push(record.value);
  }
  return Result.succeed({
    revision,
    size: pages.length,
    board: pages.length ? join(pages) : initial,
  });
}

function save(size: number, revision: number, board: Board) {
  const next = split(board);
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
  ({ command, logicalTime, records, allocatedIds }) =>
    Result.gen(function* () {
      const { board, revision, size } = yield* stored(records);
      if (revision !== command.revision) return yield* Result.fail(conflict);
      const result = decide(board, command.action, logicalTime, allocatedIds[0]);
      if (!result.ok) return yield* Result.fail(result.error);
      return {
        projectWrites: [yield* save(size, revision, result.board)] as const,
        result: {
          revision: revision + 1,
          request: requestFor(result.board, command.action),
        },
      };
    }),
  undefined,
  reads,
);

/** A phone form saves against the board as it is now. Each action checks its own task and attempt. */
const fromScreen = (
  definition: typeof screenChange | typeof replaceWorker,
  fixed?: { readonly do: string },
) =>
  implementFeatureProjectCommand(
    definition,
    ({ command, logicalTime, records }) =>
      Result.gen(function* () {
        const { board, revision, size } = yield* stored(records);
        const { actions, ...result } = yield* screenActions(
          { ...command.parameters, ...fixed },
          board,
          logicalTime,
        );
        let next = board;
        for (const action of actions) {
          const decision = decide(next, action, logicalTime);
          if (!decision.ok) return yield* Result.fail(decision.error);
          next = decision.board;
        }
        return { projectWrites: [yield* save(size, revision, next)] as const, result };
      }).pipe(Result.mapError((message) => ({ message }))),
    undefined,
    reads,
  );

const pack = defineFeatureSkillPack({ prefix: "foreman" }).implement({
  version: identity.releaseId,
  skills,
});

const view = implementFeatureOperation(screen, (request) =>
  Effect.gen(function* () {
    const storage = yield* FeatureProjectStorage;
    const { records, complete } = yield* storage
      .list(collectionId, { limit: pageKeys.length })
      .pipe(Effect.mapError(({ reason }) => ({ message: reason })));
    const pages = records.map(({ value }) => value);
    if (!complete || !pages.every(isBoard))
      return yield* Effect.fail({ message: "Foreman could not read this project's board." });
    const shown = screenView(
      request,
      pages.length ? join(pages) : initial,
      new Date(yield* Clock.currentTimeMillis).toISOString(),
    );
    return typeof shown === "string" ? yield* Effect.fail({ message: shown }) : shown;
  }),
);

const read = implementFeatureOperation(board, ({ page = 0, revision, guide: wantsGuide }) =>
  Effect.gen(function* () {
    const storage = yield* FeatureProjectStorage;
    const query = yield* storage
      .list(collectionId, { limit: pageKeys.length })
      .pipe(Effect.mapError((error) => error.reason));
    if ((page > 0 || revision !== undefined) && query.revision !== revision)
      return yield* Effect.fail(conflict);
    const value = query.records.length === 0 && page === 0 ? initial : query.records[page]?.value;
    if (!query.complete || !isBoard(value)) return yield* Effect.fail("Invalid program page");
    return {
      board: value,
      revision: query.revision,
      next: page + 1 < query.records.length ? page + 1 : null,
      ...(wantsGuide && { guide }),
    };
  }),
);

export const featurePlugin = {
  ...identity,
  target: "node",
  projectStorage: [{ declaration: collection, schema: Board, migrations: [] }],
  domains: [
    {
      declaration: domain,
      state: S.Struct({}),
      initialState: {},
      commands: [update, fromScreen(screenChange), fromScreen(replaceWorker, { do: "replace" })],
      events: [],
      tasks: [],
    },
  ],
  activate: Effect.succeed([read, view, pack]),
} satisfies ServerFeaturePlugin;
