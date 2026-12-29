import * as Effect from "effect/Effect";
import type { ThreadId } from "t3_api/contracts";
import {
  FeatureProjectEvidence,
  type FeatureEvidence,
  type FeatureEvidenceError,
} from "t3_api/feature-evidence";
import { FeatureProjectWorker } from "t3_api/feature-project-workers";
import { openStore, type Store } from "./store.ts";
import { toolItem } from "./text.ts";

type Evidence = FeatureEvidence["Service"];
export interface ProjectIndex {
  readonly store: Store;
  /** Every change up to the last look is in the index. */
  complete: boolean;
}
/** The indexes of the projects whose worker runs, for the operations of this same process. */
export const indexes = new Map<string, ProjectIndex>();

const PAGE = 100;
const LARGEST_RECORD = 8_000_000;
/** Lets a running agent's changes collect, since each look lists the thread's tool items again. */
const SETTLE = "2 seconds";

/** A whole record in slices, or null when it is larger than this reads. */
export const readRecord = Effect.fn("ToolOutput.readRecord")(function* (
  evidence: Evidence,
  kind: "thread" | "run" | "turn-item",
  id: string,
  revision: string,
) {
  let json = "";
  for (let offset: number | null = 0; offset !== null; ) {
    const slice: Effect.Success<ReturnType<Evidence["readRecord"]>> = yield* evidence.readRecord({
      kind, id, revision, offset, limit: 8_192,
    });
    if (slice.characters > LARGEST_RECORD) return null;
    json += slice.json;
    offset = slice.nextOffset;
  }
  return json;
});

/** Each requested item's JSON, or null for one that is gone or too large to read. */
export const readItems = Effect.fn("ToolOutput.readItems")(function* (
  evidence: Evidence,
  ids: ReadonlyArray<string>,
  revision: string,
) {
  const found = new Map<string, string | null>();
  let wanted = [...ids];
  while (wanted.length > 0) {
    const batch = evidence.readRecords
      ? yield* evidence.readRecords({ kind: "turn-item", ids: wanted, revision })
      : { records: [], omitted: wanted.map((id) => ({ id, reason: "too-large" as const })) };
    for (const { id, json } of batch.records) found.set(id, json);
    for (const { id, reason } of batch.omitted)
      if (reason === "not-found") found.set(id, null);
      else if (reason === "too-large") found.set(id, yield* readRecord(evidence, "turn-item", id, revision));
    wanted = wanted.filter((id) => !found.has(id));
  }
  return found;
});

const indexThread = Effect.fn("ToolOutput.indexThread")(function* (store: Store, id: ThreadId) {
  const evidence = yield* (yield* FeatureProjectEvidence).thread(id);
  const known = store.revisions(id);
  const gone = new Set(known.keys());
  for (const turnItemFilter of ["finished-tools", "file-changes"] as const) {
    let cursor: string | null = null;
    do {
      const page: Effect.Success<ReturnType<Evidence["query"]>> = yield* evidence.query({
        kind: "turn-item", turnItemFilter, limit: PAGE, ...(cursor === null ? {} : { cursor }),
      });
      const changed = page.items.filter((item) => {
        gone.delete(item.id);
        return known.get(item.id) !== (item.recordRevision ?? "");
      });
      const read = yield* readItems(evidence, changed.map((item) => item.id), page.revision);
      store.put(
        id,
        changed.map((item) => {
          const json = read.get(item.id);
          return {
            id: item.id,
            revision: item.recordRevision ?? "",
            content: json == null ? null : toolItem(json),
          };
        }),
      );
      cursor = page.nextCursor;
      yield* Effect.yieldNow;
    } while (cursor !== null);
  }
  store.remove(id, gone);
});

/** A thread that is gone leaves the index. One that changed while it was read comes round again. */
const refresh = (store: Store, id: ThreadId): Effect.Effect<boolean, FeatureEvidenceError, FeatureProjectEvidence> =>
  indexThread(store, id).pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => error.reason === "invalid-scope" || error.reason === "not-found",
      () => Effect.sync(() => (store.remove(id, store.revisions(id).keys()), true)),
    ),
    Effect.catchIf(
      (error) => error.reason === "stale",
      () => Effect.succeed(false),
    ),
  );

const listThreads = Effect.fn("ToolOutput.listThreads")(function* () {
  const { worktrees } = yield* FeatureProjectWorker;
  const threads: ThreadId[] = [];
  let afterThreadId: ThreadId | undefined;
  for (;;) {
    const page = yield* worktrees({
      checkouts: false, limit: 64, ...(afterThreadId ? { afterThreadId } : {}),
    });
    threads.push(...page.items.map((item) => item.threadId));
    if (page.complete || !page.nextThreadId) return threads;
    afterThreadId = page.nextThreadId;
  }
});

export const run = Effect.gen(function* () {
  const { project, cache } = yield* FeatureProjectWorker;
  const evidence = yield* FeatureProjectEvidence;
  const index = yield* Effect.acquireRelease(
    Effect.try({
      try: (): ProjectIndex => ({ store: openStore(cache.directory), complete: false }),
      catch: (cause) => cause,
    }),
    ({ store }) =>
      Effect.sync(() => {
        if (indexes.get(project.projectId)?.store === store) indexes.delete(project.projectId);
        store.close();
      }),
  );
  indexes.set(project.projectId, index);
  const { store } = index;
  const waiting = new Set<ThreadId>();
  let cursor = store.cursor();
  for (;;) {
    let more = true;
    while (more) {
      const from = cursor;
      const page: Effect.Success<ReturnType<typeof evidence.readChanges>> =
        yield* evidence.readChanges({ limit: PAGE, ...(from === undefined ? {} : { cursor: from }) }).pipe(
          // A restored or replaced database does not know the saved position. Start over.
          Effect.catchIf(
            (error) => error.reason === "invalid-input" && from !== undefined,
            () => evidence.readChanges({ limit: PAGE }),
          ),
        );
      cursor = page.cursor;
      more = page.completeness === "more";
      if (page.completeness === "resync-required") {
        const threads = yield* listThreads();
        for (const id of threads) waiting.add(id);
        for (const id of store.threads())
          if (!waiting.has(id as ThreadId)) store.remove(id, store.revisions(id).keys());
      }
      for (const item of page.items) if (item.threadId !== null) waiting.add(item.threadId);
    }
    index.complete &&= waiting.size === 0;
    for (const id of waiting) if (yield* refresh(store, id)) waiting.delete(id);
    if (waiting.size > 0) {
      yield* Effect.sleep(SETTLE);
      continue;
    }
    // Saved only now: after a crash, the threads that were not finished are looked at again.
    store.saveCursor(cursor!);
    index.complete = true;
    // Stale means that the position expired, which the next look settles.
    yield* evidence.awaitChange(cursor!).pipe(
      Effect.catchIf((error) => error.reason === "stale", () => Effect.void),
    );
    yield* Effect.sleep(SETTLE);
  }
});
