import { expect, it } from "#test/effect";
import * as Effect from "effect/Effect";
import type { PluginScreenParameters, PluginScreenView } from "t3_api/feature";
import { FeatureHistory, type HistoryPage, type HistoryQuery } from "t3_api/feature-server";
import { read } from "./screens.ts";

type Runner = NonNullable<typeof FeatureHistory.Service>;
const catalog = {
  operation: "sources" as const,
  enabled: true,
  sources: [
    {
      id: "codex",
      label: "Codex",
      kind: "codex" as const,
      capabilities: { cwdFilter: true, archived: true },
      status: "ready" as const,
    },
    {
      id: "claude",
      label: "Claude Code",
      kind: "local_transcript" as const,
      capabilities: { cwdFilter: true, archived: false },
      status: "ready" as const,
    },
  ],
  unsupported: [{ provider: "kiro" as never, label: "Kiro", reason: "Not readable yet." }],
};
const match = (id: number, excerpt = `before needle ${id}`): HistoryPage["matches"][number] => ({
  ref: { sourceId: "codex", threadId: `t${id}`, readCursor: `cursor-${id}`, digest: "a".repeat(64) },
  threadTitle: `Thread ${id}`,
  itemId: String(id),
  role: "user",
  excerpt,
  textOffset: 0,
  totalChars: excerpt.length,
});
const page = (
  matches: HistoryPage["matches"],
  examinedItems: number,
  nextCursor: string | null,
): HistoryPage => ({ operation: "search", matches, examinedItems, nextCursor });

/** Serves pages by cursor, "" being the first, and keeps every search it was asked for. */
const serve = (pages: Record<string, HistoryPage>, searches: HistoryQuery[] = []): Runner =>
  (request) => {
    if (request.operation === "sources") return Effect.succeed(catalog);
    if (request.operation === "read") return Effect.die("Unexpected read");
    searches.push(request);
    return Effect.succeed(pages[request.cursor ?? ""]!);
  };
const open = (runner: Runner | undefined, screenId: string, parameters: PluginScreenParameters = {}) =>
  read({ screenId, parameters }).pipe(Effect.provideService(FeatureHistory, runner));
const links = (view: PluginScreenView) =>
  view.sections.flatMap(({ items }) => items.flatMap((item) => (item.kind === "link" ? [item] : [])));
const found = (view: PluginScreenView) =>
  links(view).filter(({ screenId }) => screenId === "evidence").map(({ label }) => label);
const next = (view: PluginScreenView) => links(view).find(({ screenId }) => screenId === "results");
const footer = (view: PluginScreenView) =>
  view.sections.find(({ title }) => title === "Results")?.footer;
const size = (view: PluginScreenView) => Buffer.byteLength(JSON.stringify(view));

it.effect("reads past empty pages and counts each page once, forward and back", () =>
  Effect.gen(function* () {
    const searches: HistoryQuery[] = [];
    const long = "n".repeat(9_000);
    const runner = serve(
      {
        "": page([], 100, "a"),
        a: page([match(1)], 100, long),
        [long]: page([match(2)], 50, null),
      },
      searches,
    );
    const input = { source: "codex", query: " needle ", directory: "/work", archived: true };
    const first = yield* open(runner, "search", input);
    expect(found(first)).toEqual(["Thread 1"]);
    expect(footer(first)).toBe("Searched 200 items.");
    const more = next(first)!;
    for (let visit = 0; visit < 2; visit++) {
      const second = yield* open(runner, "results", more.parameters);
      expect(found(second)).toEqual(["Thread 2"]);
      expect(footer(second)).toBe("Searched 250 items.");
      expect(next(second)).toBeUndefined();
    }
    for (const { cursor: _, ...request } of searches)
      expect(request).toEqual({
        operation: "search",
        sourceId: "codex",
        query: "needle",
        filterCwd: "/work",
        includeArchived: true,
      });
  }),
);

it.effect("asks a source only for the filters it supports", () =>
  Effect.gen(function* () {
    const searches: HistoryQuery[] = [];
    const runner = serve({ "": page([], 0, null) }, searches);
    yield* open(runner, "search", { source: "claude", query: "x", archived: true });
    expect(searches).toEqual([{ operation: "search", sourceId: "claude", query: "x" }]);
    const form = yield* open(runner, "search");
    expect(searches).toHaveLength(1);
    expect(JSON.stringify(form)).toContain("Kiro · Not readable yet.");
  }),
);

it.effect("fits 64 KB without losing a match", () =>
  Effect.gen(function* () {
    const wide = Array.from({ length: 20 }, (_, id) => ({
      ...match(id),
      ref: { ...match(id).ref, readCursor: "é".repeat(4_000) + id },
    }));
    const runner = serve({ "": page(wide, 20, "z"), z: page([match(20)], 5, null) });
    const titles: string[] = [];
    let view = yield* open(runner, "search", { query: "needle" });
    for (;;) {
      expect(size(view)).toBeLessThan(65_536);
      titles.push(...found(view));
      const link = next(view);
      if (!link) break;
      view = yield* open(runner, "results", link.parameters);
    }
    expect(titles).toEqual(Array.from({ length: 21 }, (_, id) => `Thread ${id}`));
    expect(footer(view)).toBe("Searched 25 items.");
  }),
);

it.effect("opens the exact message in parts that fit, and explains a refusal", () =>
  Effect.gen(function* () {
    const readCursor = "é".repeat(5_000);
    const body = "\u0001".repeat(15_000) + "end";
    const runner: Runner = (request) => {
      if (request.operation === "search")
        return Effect.succeed(
          page([{ ...match(1), ref: { ...match(1).ref, readCursor } }], 1, null),
        );
      if (request.operation === "sources") return Effect.succeed(catalog);
      expect(request.ref).toEqual({ ...match(1).ref, readCursor });
      const from = request.textOffset ?? 0;
      const end = Math.min(body.length, from + request.maxChars!);
      return Effect.succeed({
        operation: "read",
        ref: request.ref,
        threadTitle: "",
        role: "tool",
        text: body.slice(from, end),
        textOffset: from,
        totalChars: body.length,
        nextTextOffset: end < body.length ? end : null,
      });
    };
    let link = links(yield* open(runner, "search", { query: "needle" }))[0];
    let text = "";
    while (link) {
      const view = yield* open(runner, link.screenId, link.parameters);
      expect(size(view)).toBeLessThan(65_536);
      expect(view).toMatchObject({ title: "Conversation" });
      const item = view.sections[0]!.items[0]!;
      text += item.kind === "text" ? item.text : "";
      link = links(view)[0];
    }
    expect(text).toBe(body);

    const refuse =
      (reason: "changed" | "disabled"): Runner =>
      () =>
        Effect.fail({ reason });
    expect((yield* open(refuse("changed"), "evidence").pipe(Effect.flip)).message).toContain(
      "Search again",
    );
    expect((yield* open(refuse("disabled"), "search").pipe(Effect.flip)).message).toContain(
      "Allow external history search",
    );
    expect((yield* open(undefined, "search").pipe(Effect.flip)).message).toContain("Try again");
    const off = yield* open(
      () => Effect.succeed({ ...catalog, enabled: false, sources: [] }),
      "search",
    ).pipe(Effect.flip);
    expect(off.message).toContain("Allow external history search");
  }),
);
