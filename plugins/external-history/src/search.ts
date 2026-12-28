import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { HistoryPage, HistorySearch } from "t3_api/feature-server";

const searchPosition = {
  sourceId: Schema.String,
  query: Schema.String,
  filterCwd: Schema.NullOr(Schema.String),
  listingDigest: Schema.String,
  itemOffset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  version: Schema.NullOr(Schema.String),
};
// Clients can decode cursors, and only loading a transcript shows whether it is excluded.
// The position in the digested listing identifies it without giving its key.
const SearchCursor = Schema.Struct({
  v: Schema.Literal(4),
  ...searchPosition,
  index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
// Saved links from history-v3 and earlier.
const KeyedSearchCursor = Schema.Struct({
  v: Schema.Literal(3),
  ...searchPosition,
  afterKey: Schema.NullOr(Schema.String),
});
const ReadCursor = Schema.Struct({
  v: Schema.Literal(2),
  sourceId: Schema.String,
  key: Schema.String,
  version: Schema.String,
  itemId: Schema.String,
});
const decodeSearchCursor = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Union([SearchCursor, KeyedSearchCursor])),
);
const encodeSearchCursor = Schema.encodeSync(Schema.fromJsonString(SearchCursor));

const encodeReadCursor = Schema.encodeSync(Schema.fromJsonString(ReadCursor));
const SEARCH_MATCHES = 20;
// Set from measurement against ~1,800 real sessions; see the commit message.
const SEARCH_CHAR_BUDGET = 4_000_000;
const SEARCH_THREAD_BUDGET = 2_000;
// Oversized sessions fail only after about half a second of parsing.
const FAILED_LOAD_CHARS = 1_000_000;
// One unreadable or live-changing session must not end a search across everything else.
const SKIPPED_THREAD_REASONS: ReadonlySet<string> = new Set([
  "unsupported",
  "unavailable",
  "limit_exceeded",
  "missing",
  "changed",
]);
const isTextBoundary = (text: string, offset: number): boolean =>
  offset === 0 ||
  offset === text.length ||
  !(
    text.charCodeAt(offset - 1) >= 0xd800 &&
    text.charCodeAt(offset - 1) <= 0xdbff &&
    text.charCodeAt(offset) >= 0xdc00 &&
    text.charCodeAt(offset) <= 0xdfff
  );

export const boundedTextEnd = (text: string, start: number, maxChars: number): number => {
  const end = Math.min(text.length, start + maxChars);
  return isTextBoundary(text, end) ? end : end - 1;
};

const invalidCursor = () => ({ reason: "invalid_cursor" as const });
const evidence = (item: { readonly role: string; readonly text: string }) =>
  `external-history-v2\n${item.role}\n${item.text}`;

const encodeListingKeys = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export const local: HistorySearch["local"] = Effect.fn("ExternalHistory.searchLocal")(
  function* (input, refs) {
    const cursor =
      input.cursor === undefined
        ? undefined
        : yield* decodeSearchCursor(input.cursor).pipe(Effect.mapError(invalidCursor));
    if (
      cursor &&
      (cursor.sourceId !== input.sourceId ||
        cursor.query !== input.query ||
        cursor.filterCwd !== (input.filterCwd ?? null))
    )
      return yield* Effect.fail(invalidCursor());

    // Appends can reorder sessions between pages; never silently skip or repeat them.
    const listingDigest = yield* encodeListingKeys(refs.map((ref) => ref.key)).pipe(
      Effect.mapError(() => ({ reason: "unavailable" as const })),
      Effect.map(digest),
    );
    if (cursor && cursor.listingDigest !== listingDigest)
      return yield* Effect.fail({ reason: "changed" as const });
    const first =
      cursor?.v === 4
        ? cursor.index
        : cursor?.afterKey == null
          ? 0
          : refs.findIndex((ref) => ref.key === cursor.afterKey);
    if (first < 0) return yield* Effect.fail({ reason: "changed" as const });
    if (cursor && first >= refs.length) return yield* Effect.fail(invalidCursor());
    const cursorAt = (index: number, itemOffset: number, version: string | null) =>
      index < refs.length
        ? encodeSearchCursor({
            v: 4,
            sourceId: input.sourceId,
            query: input.query,
            filterCwd: input.filterCwd ?? null,
            listingDigest,
            index,
            itemOffset,
            version,
          })
        : null;
    const pattern = new RegExp(input.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
    const matches: Array<HistoryPage["matches"][number]> = [];
    let examinedItems = 0;
    let examinedChars = 0;
    let visited = 0;
    for (let index = first; index < refs.length; index++) {
      if (examinedChars >= SEARCH_CHAR_BUDGET || visited >= SEARCH_THREAD_BUDGET)
        return {
          operation: "search",
          matches,
          examinedItems,
          nextCursor: cursorAt(index, 0, null),
        } satisfies HistoryPage;
      const ref = refs[index]!;
      visited++;
      const resumed = index === first ? cursor : undefined;
      if (!resumed?.itemOffset && !(yield* ref.mightMention)) continue;
      const thread = yield* ref.load.pipe(
        Effect.catchIf(
          (error) => SKIPPED_THREAD_REASONS.has(error.reason),
          () => Effect.succeed(null),
        ),
      );
      if (resumed?.version != null && resumed.version !== thread?.version)
        return yield* Effect.fail({ reason: "changed" as const });
      if (thread === null) examinedChars += FAILED_LOAD_CHARS;
      if (!thread) continue;
      examinedChars += thread.items.reduce((sum, item) => sum + item.text.length, 0);
      const offset = resumed?.itemOffset ?? 0;
      if (offset > thread.items.length) return yield* Effect.fail(invalidCursor());
      for (let position = offset; position < thread.items.length; position++) {
        const item = thread.items[position]!;
        examinedItems++;
        const match = pattern.exec(item.text);
        if (!match) continue;
        let start = Math.max(0, match.index - 200);
        if (!isTextBoundary(item.text, start)) start--;
        const readCursor = encodeReadCursor({
          v: 2,
          sourceId: input.sourceId,
          key: ref.key,
          version: thread.version,
          itemId: item.id,
        });
        if (readCursor.length > 16_384 || item.id.length > 512)
          return yield* Effect.fail({ reason: "limit_exceeded" as const });
        matches.push({
          ref: {
            sourceId: input.sourceId,
            threadId: ref.key,
            readCursor,
            digest: digest(evidence(item)),
          },
          threadTitle: thread.title,
          itemId: item.id,
          role: item.role,
          excerpt: item.text.slice(start, boundedTextEnd(item.text, start, 2_000)),
          textOffset: start,
          totalChars: item.text.length,
        });
        if (matches.length === SEARCH_MATCHES)
          return {
            operation: "search",
            matches,
            examinedItems,
            nextCursor:
              position + 1 < thread.items.length
                ? cursorAt(index, position + 1, thread.version)
                : cursorAt(index + 1, 0, null),
          } satisfies HistoryPage;
      }
    }
    return {
      operation: "search",
      matches,
      examinedItems,
      nextCursor: null,
    } satisfies HistoryPage;
  },
);

const NativeCursor = Schema.Struct({
  version: Schema.Literal(1),
  sourceId: Schema.String,
  query: Schema.String,
  filterCwd: Schema.NullOr(Schema.String),
  includeArchived: Schema.Boolean,
  archived: Schema.Boolean,
  listCursor: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  itemCursor: Schema.NullOr(Schema.String),
  // Which conversations came before. Without any that it could read, a search ends as unsupported.
  seen: Schema.optionalKey(Schema.Literals(["none", "unsupported", "some"])),
});
const decodeCursor = Schema.decodeUnknownEffect(Schema.fromJsonString(NativeCursor));
const encodeCursorValue = Schema.encodeSync(Schema.fromJsonString(NativeCursor));
const encodeCursor = (cursor: typeof NativeCursor.Type) =>
  Effect.suspend(() => {
    const encoded = encodeCursorValue(cursor);
    return encoded.length <= 16_384
      ? Effect.succeed(encoded)
      : Effect.fail({ reason: "limit_exceeded" as const });
  });
export const native: HistorySearch["native"] = Effect.fn("ExternalHistory.nativeSearch")(
  function* (input, reader) {
    const decoded =
      input.cursor === undefined
        ? undefined
        : yield* decodeCursor(input.cursor).pipe(
            Effect.mapError(() => ({ reason: "invalid_cursor" as const })),
          );
    // Releases before history-v6 stopped at a conversation they could not read, so none was skipped.
    let cursor: typeof NativeCursor.Type = decoded ? { seen: "some", ...decoded } : {
      version: 1,
      sourceId: input.sourceId,
      query: input.query,
      filterCwd: input.filterCwd ?? null,
      includeArchived: input.includeArchived ?? false,
      archived: false,
      listCursor: null,
      threadId: null,
      itemCursor: null,
      seen: "none",
    };
    if (
      cursor.sourceId !== input.sourceId ||
      cursor.query !== input.query ||
      cursor.filterCwd !== (input.filterCwd ?? null) ||
      cursor.includeArchived !== (input.includeArchived ?? false) ||
      (cursor.archived && !cursor.includeArchived)
    )
      return yield* Effect.fail({ reason: "invalid_cursor" as const });
    const afterPhase = () =>
      cursor.includeArchived && !cursor.archived
        ? encodeCursor({
            ...cursor,
            archived: true,
            listCursor: null,
            threadId: null,
            itemCursor: null,
          })
        : cursor.seen === "unsupported"
          ? Effect.fail({ reason: "unsupported" as const })
          : Effect.succeed(null);
    if (cursor.threadId === null) {
      const page = yield* reader.list(cursor.archived, cursor.listCursor);
      if (page.threads.length > 1) return yield* Effect.fail({ reason: "unsupported" as const });
      const thread = page.threads[0];
      if (!thread)
        return {
          operation: "search",
          matches: [],
          examinedItems: 0,
          nextCursor: yield* page.nextCursor === null
            ? afterPhase()
            : encodeCursor({ ...cursor, listCursor: page.nextCursor }),
        } satisfies HistoryPage;
      cursor = { ...cursor, threadId: thread.nativeThreadId, listCursor: page.nextCursor };
    }
    // Codex cannot list the messages of conversations in its older format. It did list this one, so
    // skip it alone. A failure partway through a conversation still ends the search.
    const page = yield* reader.items(cursor.threadId!, cursor.itemCursor).pipe(
      Effect.catchIf(
        ({ reason }) => reason === "unsupported" && cursor.itemCursor === null,
        () => Effect.succeed(null),
      ),
    );
    if (page) cursor = { ...cursor, seen: "some" };
    else if (cursor.seen === "none") cursor = { ...cursor, seen: "unsupported" };
    const nextCursor = yield* page && page.nextCursor !== null
      ? encodeCursor({ ...cursor, itemCursor: page.nextCursor })
      : cursor.listCursor !== null
        ? encodeCursor({ ...cursor, threadId: null, itemCursor: null })
        : afterPhase();
    if (!page)
      return { operation: "search", matches: [], examinedItems: 0, nextCursor } satisfies HistoryPage;
    return {
      operation: "search",
      examinedItems: page.examinedItems,
      nextCursor,
      matches: page.items.map((item) => ({
        ref: {
          sourceId: input.sourceId,
          threadId: page.thread.nativeThreadId,
          readCursor: item.readCursor,
          digest: item.digest,
        },
        threadTitle: page.thread.title,
        itemId: item.nativeItemId,
        role: item.role,
        excerpt: item.text,
        textOffset: item.textOffset,
        totalChars: item.totalChars,
      })),
    } satisfies HistoryPage;
  },
);
