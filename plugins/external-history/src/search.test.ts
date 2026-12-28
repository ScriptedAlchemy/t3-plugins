import { createHash } from "node:crypto";
import { expect, it } from "#test/effect";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { HistoryFailure, HistoryPage, HistoryTranscript } from "t3_api/feature-server";
import { local, native } from "./search.ts";

const request = { operation: "search", sourceId: "local", query: "need.le" } as const;
const transcript = (key: string, texts: string[]): HistoryTranscript => ({
  key,
  mightMention: Effect.succeed(true),
  load: Effect.succeed({
    title: key,
    version: "v1",
    items: texts.map((text, i) => ({ id: String(i), role: "user" as const, text })),
  }),
});

it.effect("resumes at match and character limits and refuses a reordered listing", () =>
  Effect.gen(function* () {
    const heavy = (key: string) => transcript(key, ["x".repeat(2_500_000), "need.le"]);
    const refs = [
      transcript(
        "crowded",
        Array.from({ length: 45 }, () => "NEED.LE"),
      ),
      heavy("a"),
      heavy("b"),
      heavy("c"),
      heavy("d"),
      transcript("last", ["needXle", "need.le"]),
    ];
    const first = yield* local(request, refs);
    expect(first.matches).toHaveLength(20);
    const mismatch = yield* local(
      { ...request, cursor: first.nextCursor! },
      refs.toReversed(),
    ).pipe(Effect.flip);
    expect(mismatch.reason).toBe("changed");
    const found: string[] = [];
    let page = first;
    for (;;) {
      found.push(...page.matches.map((m) => m.ref.threadId + ":" + m.itemId));
      if (!page.nextCursor) break;
      page = yield* local({ ...request, cursor: page.nextCursor }, refs);
    }
    expect(found).toEqual([
      ...Array.from({ length: 45 }, (_, i) => "crowded:" + i),
      "a:1",
      "b:1",
      "c:1",
      "d:1",
      "last:1",
    ]);
  }),
);

it.effect("finds deep matches while skipping failed and prefiltered transcripts", () =>
  Effect.gen(function* () {
    const page = yield* local(request, [
      {
        key: "broken",
        mightMention: Effect.succeed(true),
        load: Effect.fail({ reason: "changed" }),
      },
      { key: "skip", mightMention: Effect.succeed(false), load: Effect.die("prefilter ignored") },
      ...Array.from({ length: 400 }, (_, i) =>
        transcript(String(i), [i === 299 ? "need.le" : "other"]),
      ),
    ]);
    expect(page.matches.map((m) => m.ref.threadId)).toEqual(["299"]);
    expect(page.examinedItems).toBe(400);
    expect(page.nextCursor).toBeNull();
  }),
);

it.effect("charges failed loads but skips out-of-scope transcripts", () =>
  Effect.gen(function* () {
    const excluded = Array.from({ length: 4 }, (_, i) => ({
      key: String(i),
      mightMention: Effect.succeed(true),
      load: Effect.undefined,
    }));
    const hit = transcript("hit", ["need.le"]);
    const page = yield* local(request, [...excluded, hit]);
    expect(page.matches.map((m) => m.ref.threadId)).toEqual(["hit"]);
    expect(page.examinedItems).toBe(1);
    const failed = excluded.map((ref) => ({
      ...ref,
      load: Effect.fail({ reason: "limit_exceeded" as const }),
    }));
    const limited = yield* local(request, [...failed, hit]);
    expect(limited.matches).toHaveLength(0);
    expect(limited.nextCursor).toBeTruthy();
    const resumed = yield* local({ ...request, cursor: limited.nextCursor! }, [...failed, hit]);
    expect(resumed.matches).toEqual(page.matches);
  }),
);

it.effect("continues past an excluded transcript without naming it, also from a saved v3 link", () =>
  Effect.gen(function* () {
    const excluded = {
      key: "t3-owned.jsonl",
      mightMention: Effect.succeed(true),
      load: Effect.undefined,
    };
    const last = transcript("last", ["need.le"]);
    const crowded = (count: number) =>
      transcript(
        "crowded",
        Array.from({ length: count }, () => "need.le"),
      );
    const heavy = transcript("heavy", ["x".repeat(4_000_000)]);
    for (const [refs, expected] of [
      [[crowded(20), excluded, last], ["last:0"]],
      [[crowded(21), excluded, last], ["crowded:20", "last:0"]],
      [[heavy, excluded, last], ["last:0"]],
    ] as const) {
      const { nextCursor } = yield* local(request, refs);
      expect(nextCursor).toBeTruthy();
      expect(nextCursor).not.toContain(excluded.key);
      const next = yield* local({ ...request, cursor: nextCursor! }, refs);
      expect(next.matches.map((m) => m.ref.threadId + ":" + m.itemId)).toEqual(expected);
      expect(next.nextCursor).toBeNull();
    }

    const refs = [crowded(20), excluded, last];
    const saved = JSON.stringify({
      v: 3,
      sourceId: request.sourceId,
      query: request.query,
      filterCwd: null,
      listingDigest: createHash("sha256")
        .update(JSON.stringify(refs.map((ref) => ref.key)))
        .digest("hex"),
      afterKey: excluded.key,
      itemOffset: 0,
      version: null,
    });
    const resumed = yield* local({ ...request, cursor: saved }, refs);
    expect(resumed.matches.map((m) => m.ref.threadId)).toEqual(["last"]);
    const changed = yield* local({ ...request, cursor: saved }, refs.toReversed()).pipe(
      Effect.flip,
    );
    expect(changed.reason).toBe("changed");
  }),
);

it.effect("binds native continuations to the request and advances to archives only on opt-in", () =>
  Effect.gen(function* () {
    const phases: boolean[] = [];
    const reader = {
      list: (archived: boolean) =>
        Effect.sync(() => {
          phases.push(archived);
          return { threads: [], nextCursor: null };
        }),
      items: () => Effect.die("No threads"),
    };
    const input = { ...request, includeArchived: true };
    const first = yield* native(input, reader);
    const cursor = first.nextCursor!;
    expect((yield* native({ ...request, cursor }, reader).pipe(Effect.flip)).reason).toBe(
      "invalid_cursor",
    );
    expect((yield* native({ ...input, cursor }, reader)).nextCursor).toBeNull();
    expect(phases).toEqual([false, true]);
    const overflow = yield* native(input, {
      ...reader,
      list: () => Effect.succeed({ threads: [], nextCursor: '"'.repeat(9000) }),
    }).pipe(Effect.flip);
    expect(overflow.reason).toBe("limit_exceeded");
  }),
);

class NativeHistoryError extends Data.TaggedError("ProviderNativeHistoryError")<{
  readonly operation: "items";
  readonly reason: Exclude<HistoryFailure["reason"], "disabled">;
}> {}

it.effect("skips a Codex conversation it cannot read, but not a source it cannot read", () =>
  Effect.gen(function* () {
    const thread = (nativeThreadId: string) => ({
      nativeThreadId,
      cwd: "/project",
      title: nativeThreadId,
      preview: "",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      source: "cli",
      originator: null,
      ephemeral: false,
    });
    const fail = (reason: NativeHistoryError["reason"]) =>
      Effect.fail(new NativeHistoryError({ operation: "items", reason }));
    /** "" is a page whose only thread the host left out. "half" breaks after its first page. */
    const reader = (
      active: readonly string[],
      archived: readonly string[] = [],
    ): Parameters<typeof native>[1] => ({
      list: (isArchived, cursor) => {
        const ids = isArchived ? archived : active;
        const at = Number(cursor ?? 0);
        return Effect.succeed({
          threads: ids[at] ? [thread(ids[at])] : [],
          nextCursor: at + 1 < ids.length ? String(at + 1) : null,
        });
      },
      items: (id, cursor) => {
        if (id.startsWith("old") || cursor !== null) return fail("unsupported");
        if (id === "denied") return fail("unavailable");
        return Effect.succeed({
          thread: thread(id),
          items: [
            {
              nativeThreadId: id,
              nativeTurnId: "turn",
              nativeItemId: "item",
              kind: "userMessage",
              role: "user" as const,
              status: null,
              createdAt: null,
              digest: "digest",
              readCursor: "read",
              text: "need.le",
              textOffset: 0,
              totalChars: 7,
              truncated: false,
              match: { start: 0, end: 7 },
            },
          ],
          examinedItems: 1,
          nextCursor: id === "half" ? "more" : null,
        });
      },
    });
    const run = Effect.fn(function* (
      source: ReturnType<typeof reader>,
      includeArchived = false,
      saved?: string,
    ) {
      const found: string[] = [];
      const visited = new Set<string>();
      let cursor: string | null | undefined = saved;
      for (;;) {
        const result: HistoryPage | HistoryFailure = yield* native(
          { ...request, includeArchived, ...(cursor ? { cursor } : {}) },
          source,
        ).pipe(Effect.catch(Effect.succeed));
        if ("reason" in result) return [...found, result.reason];
        found.push(...result.matches.map((match) => match.ref.threadId));
        cursor = result.nextCursor;
        if (cursor === null) return found;
        // Every page must move on, or a client would follow the same link for ever.
        expect(visited).not.toContain(cursor);
        visited.add(cursor);
      }
    });

    expect(yield* run(reader(["old", "a", "old-2", "", "b", "old-3"]))).toEqual(["a", "b"]);
    expect(yield* run(reader(["old"], ["old-2", "z"]), true)).toEqual(["z"]);
    expect(yield* run(reader(["a"], ["old"]), true)).toEqual(["a"]);
    expect(yield* run(reader(["", "old", "old-2", ""], ["old-3"]), true)).toEqual(["unsupported"]);
    expect(yield* run(reader(["", ""]))).toEqual([]);
    expect(yield* run(reader(["old", "denied", "a"]))).toEqual(["unavailable"]);
    expect(yield* run(reader(["half", "a"]))).toEqual(["half", "unsupported"]);

    // Saved by history-v5 or earlier after it read "a". Only older conversations are left.
    const saved = JSON.stringify({
      version: 1,
      sourceId: request.sourceId,
      query: request.query,
      filterCwd: null,
      includeArchived: false,
      archived: false,
      listCursor: "1",
      threadId: null,
      itemCursor: null,
    });
    expect(yield* run(reader(["a", "old", "old-2"]), false, saved)).toEqual([]);
    expect(yield* run(reader(["a", "old", "b"]), false, saved)).toEqual(["b"]);
  }),
);
