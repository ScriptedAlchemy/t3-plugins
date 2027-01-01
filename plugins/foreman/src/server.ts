import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as S from "effect/Schema";
import { implementFeatureProjectCommand } from "t3_api/feature-domain";
import { FeatureProjectStorage } from "t3_api/feature-project-storage";
import { implementFeatureOperation, type ServerFeaturePlugin } from "t3_api/feature-server";
import { requestFor } from "./coordinator.ts";
import { Board } from "./model.ts";
import { board, change } from "./operations.ts";
import { join, pageKeys, split } from "./pages.ts";
import { collection, domain, identity } from "./release.ts";
import { decide, initial } from "./rules.ts";

const isBoard = S.is(Board);
const collectionId = collection.localId;
const conflict = "Foreman changed. Refresh and review the current plan.";

const update = implementFeatureProjectCommand(
  change,
  ({ command, logicalTime, records, allocatedIds }) => {
    if (
      !records ||
      records.length !== pageKeys.length ||
      records.some((row) => row.revision !== command.revision)
    )
      return Result.fail(conflict);
    const pages: Board[] = [];
    for (const [index, { record }] of records.entries()) {
      if (!record) continue;
      if (index !== pages.length || !isBoard(record.value))
        return Result.fail("Invalid program record");
      pages.push(record.value);
    }
    const result = decide(
      pages.length ? join(pages) : initial,
      command.action,
      logicalTime,
      allocatedIds[0],
    );
    if (!result.ok) return Result.fail(result.error);
    const next = split(result.board);
    if (!next) return Result.fail("Program too large. Shorten the assignment or evidence.");
    const revision = command.revision + 1;
    return Result.succeed({
      projectWrites: [
        {
          collectionId,
          mutationId: "change",
          expectedRevision: command.revision,
          changes: [
            { type: "put", key: pageKeys[0], value: next[0]! },
            ...pageKeys.slice(1, Math.max(pages.length, next.length)).map((key, i) => {
              const value = next[i + 1];
              return value
                ? { type: "put" as const, key, value }
                : { type: "delete" as const, key };
            }),
          ],
        },
      ],
      result: { revision, request: requestFor(result.board, command.action) },
    });
  },
  undefined,
  { reads: () => pageKeys.map((key) => ({ collectionId, key })) },
);

const read = implementFeatureOperation(board, ({ page = 0, revision }) =>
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
      commands: [update],
      events: [],
      tasks: [],
    },
  ],
  activate: Effect.succeed([read]),
} satisfies ServerFeaturePlugin;
