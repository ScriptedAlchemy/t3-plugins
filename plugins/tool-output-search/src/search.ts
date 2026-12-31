import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ThreadId } from "t3_api/contracts";
import { defineFeatureOperation } from "t3_api/feature";
import { FeatureProjectEvidence } from "t3_api/feature-evidence";
import { FeatureServiceInvocation } from "t3_api/feature-services";
import { searchOutput } from "./release.ts";
import type { Hit } from "./store.ts";
import { excerpt, toolItem } from "./text.ts";
import { indexes, readItems, readRecord } from "./worker.ts";

const SNIPPET = 240;
const Cursor = Schema.Struct({
  query: Schema.String,
  includeArchived: Schema.Boolean,
  rank: Schema.Number,
  updatedAt: Schema.String,
  threadId: Schema.String,
});
const decodeCursor = Schema.decodeUnknownOption(Schema.fromJsonString(Cursor));
const encodeCursor = Schema.encodeSync(Schema.fromJsonString(Cursor));

const Match = Schema.Struct({
  threadId: ThreadId,
  itemId: Schema.String,
  title: Schema.String,
  toolType: Schema.String,
  archived: Schema.Boolean,
  updatedAt: Schema.String,
  snippet: Schema.String,
});

export const searchOperation = defineFeatureOperation({
  ...searchOutput,
  input: Schema.Struct({
    query: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
    includeArchived: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
    cursor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_048))),
  }),
  output: Schema.Struct({
    matches: Schema.Array(Match),
    nextCursor: Schema.NullOr(Schema.String),
    complete: Schema.Boolean,
  }),
  error: Schema.Literals(["not-ready", "invalid-cursor"]),
});
type Input = typeof searchOperation.input.Type;

/** The thread's own title and state, or none when it is gone or its history was rewound past. */
const readThread = Effect.fn("ToolOutput.readThread")(function* (id: ThreadId) {
  const evidence = yield* (yield* FeatureProjectEvidence).thread(id);
  const { revision, items } = yield* evidence.query({ kind: "thread", limit: 1 });
  const read = (kind: "thread" | "run", record: string) =>
    readRecord(evidence, kind, record, revision).pipe(
      Effect.map((json) => (json === null ? {} : JSON.parse(json)) as Record<string, unknown>),
    );
  const thread = items[0] && (yield* read("thread", items[0].id));
  if (!thread || thread["deletedAt"] != null) return undefined;
  return {
    evidence,
    revision,
    title: typeof thread["title"] === "string" ? thread["title"] : "",
    archived: thread["archivedAt"] != null,
    rolledBack: (runId: string | null) =>
      runId === null
        ? Effect.succeed(false)
        : read("run", runId).pipe(Effect.map((run) => run["status"] === "rolled_back")),
  };
});

/** The item as T3 Code has it now. The index can trail an edit, a rewind or a deletion. */
export const readOutput = Effect.fn("ToolOutput.readOutput")(function* (
  threadId: ThreadId,
  itemId: string,
) {
  const thread = yield* readThread(threadId);
  if (!thread) return undefined;
  const json = (yield* readItems(thread.evidence, [itemId], thread.revision)).get(itemId);
  const item = json == null ? null : toolItem(json);
  if (!item || (yield* thread.rolledBack(item.runId))) return undefined;
  return { title: thread.title, archived: thread.archived, ...item };
});
/** A thread that changes during the read is read once more. */
const readCurrent = (hit: Pick<Hit, "threadId" | "itemId">) =>
  readOutput(ThreadId.make(hit.threadId), hit.itemId).pipe(
    Effect.retry({ times: 2, while: (error) => error.reason === "stale" }),
    Effect.catchIf(
      (error) => ["stale", "invalid-scope", "not-found"].includes(error.reason),
      () => Effect.succeed(undefined),
    ),
  );

export const search = Effect.fn("ToolOutput.search")(function* (input: Input) {
  const { scope } = yield* FeatureServiceInvocation;
  const index = scope.type === "project" ? indexes.get(scope.projectId) : undefined;
  if (!index) return yield* Effect.fail("not-ready" as const);
  const query = input.query.trim();
  const includeArchived = input.includeArchived ?? false;
  const limit = input.limit ?? 20;
  const after =
    input.cursor === undefined ? undefined : Option.getOrUndefined(decodeCursor(input.cursor));
  if (
    input.cursor !== undefined &&
    (after?.query !== query || after.includeArchived !== includeArchived)
  )
    return yield* Effect.fail("invalid-cursor" as const);
  const { complete } = index;
  // All rows are taken before the first read, since the worker can write between two reads.
  const hits = [...index.store.search(query)];
  // A thread is placed by its best indexed hit. When that hit is out of date, the thread's other hits
  // are tried in its place, so whether it is shown is settled there and never on a later page.
  const threads = new Map<string, Hit[]>();
  for (const hit of hits) {
    const own = threads.get(hit.threadId);
    if (own) own.push(hit);
    else threads.set(hit.threadId, [hit]);
  }
  const later = (hit: Hit) =>
    after === undefined ||
    hit.rank > after.rank ||
    (hit.rank === after.rank &&
      (hit.updatedAt < after.updatedAt ||
        (hit.updatedAt === after.updatedAt && hit.threadId > after.threadId)));
  const matches: Array<typeof Match.Type> = [];
  let last: Hit | undefined;
  let nextCursor: string | null = null;
  for (const own of threads.values()) {
    const placed = own[0]!;
    if (!later(placed)) continue;
    let found: { hit: Hit; output: NonNullable<Effect.Success<ReturnType<typeof readCurrent>>> } | undefined;
    for (const hit of own) {
      const output = yield* readCurrent(hit);
      if (output) {
        found = { hit, output };
        break;
      }
    }
    if (!found || (found.output.archived && !includeArchived)) continue;
    // Only a thread that would be shown makes another page, so the last page is never empty.
    if (matches.length === limit) {
      nextCursor = encodeCursor({
        query, includeArchived, rank: last!.rank, updatedAt: last!.updatedAt, threadId: last!.threadId,
      });
      break;
    }
    last = placed;
    const { hit, output } = found;
    matches.push({
      threadId: ThreadId.make(hit.threadId),
      itemId: hit.itemId,
      title: output.title,
      toolType: output.type,
      archived: output.archived,
      updatedAt: output.updatedAt,
      snippet: excerpt(output.text.replace(/\s+/g, " ").trim(), query, SNIPPET),
    });
  }
  return { matches, nextCursor, complete };
});
