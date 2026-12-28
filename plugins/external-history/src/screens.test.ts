import { expect, it } from "#test/effect";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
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
const open = (
  runner: Runner | undefined,
  screenId: string,
  parameters: PluginScreenParameters = {},
  locale?: string,
) =>
  read({ screenId, parameters, ...(locale === undefined ? {} : { locale }) }).pipe(Effect.provideService(FeatureHistory, runner));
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

it.effect("answers a slow search in steps that resume without counting twice", () =>
  Effect.gen(function* () {
    const pages: Record<string, HistoryPage> = {
      "": page([], 100, "a"),
      a: page([], 50, "b"),
      b: page([match(1)], 25, "c"),
    };
    const searches: HistoryQuery[] = [];
    const instant = serve(pages, searches);
    // Every page takes longer than a step may.
    const slow: Runner = (request) =>
      request.operation === "search"
        ? TestClock.adjust("2 seconds").pipe(Effect.andThen(instant(request)))
        : instant(request);
    const step = (parameters: PluginScreenParameters) =>
      read({ screenId: "search", parameters, canContinue: true }).pipe(
        Effect.provideService(FeatureHistory, slow),
      );
    const input = { source: "codex", query: "needle", directory: "/work", archived: true };
    const first = yield* step(input);
    expect([footer(first), found(first), next(first)]).toEqual(["Searched 100 items.", [], undefined]);
    // The user stopped here. Resuming reads the same step again, twice over.
    for (let visit = 0; visit < 2; visit++) {
      const second = yield* step(first.continues!);
      expect(footer(second)).toBe("Searched 150 items.");
      expect(second.sections[0]).toEqual(first.sections[0]);
      const third = yield* step(second.continues!);
      expect([footer(third), found(third)]).toEqual(["Searched 175 items.", ["Thread 1"]]);
      // A match ends the scan. The user asks for the rest.
      expect(third.continues).toBeUndefined();
      expect(next(third)!.parameters).toMatchObject({ seen: "175", cursor0: "c" });
    }
    expect(searches.map(({ cursor }) => cursor)).toEqual([undefined, "a", "b", "a", "b"]);
    const other = yield* step({ ...first.continues!, source: "gone" }).pipe(Effect.flip);
    expect(other.message).toContain("no longer available");

    // An older host or client never asks for steps, so it gets the rest as a link.
    const whole = yield* open(slow, "search", input);
    expect([footer(whole), found(whole)]).toEqual(["Searched 175 items.", ["Thread 1"]]);
    expect(whole.continues).toBeUndefined();
    const endless = yield* open(
      () => TestClock.adjust("20 seconds").pipe(Effect.as(page([], 10, "z"))),
      "results",
      input,
    );
    expect(endless.continues).toBeUndefined();
    expect(next(endless)!.parameters).toMatchObject({ seen: "10", cursor0: "z" });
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
    for (const locale of [undefined, "ru"]) {
      const titles: string[] = [];
      let view = yield* open(runner, "search", { query: "needle" }, locale);
      for (;;) {
        expect(size(view)).toBeLessThan(65_536);
        titles.push(...found(view));
        const link = next(view);
        if (!link) break;
        view = yield* open(runner, "results", link.parameters, locale);
      }
      expect(titles).toEqual(Array.from({ length: 21 }, (_, id) => `Thread ${id}`));
      expect(view.sections[0]!.footer).toContain("25");
    }
  }),
);

it.effect("answers each client in its own language, step by step", () =>
  Effect.gen(function* () {
    // Text from a conversation that looks like the plugin's own.
    const quoted = { ...match(1, "No text {count} needle"), threadTitle: "Conversation" };
    const pages: Record<string, HistoryPage> = {
      "": page([], 1, "a"),
      a: page([], 1, "b"),
      b: page([quoted], 12_343, "c"),
    };
    const instant = serve(pages);
    const scan = (locale: string | undefined, gate: Effect.Effect<unknown>) => {
      const runner: Runner = (request) =>
        request.operation === "search"
          ? gate.pipe(
              Effect.andThen(TestClock.adjust("2 seconds")),
              Effect.andThen(instant(request)),
            )
          : instant(request);
      const step = (parameters: PluginScreenParameters) =>
        read({
          screenId: "search",
          parameters,
          canContinue: true,
          ...(locale === undefined ? {} : { locale }),
        }).pipe(Effect.provideService(FeatureHistory, runner));
      return Effect.gen(function* () {
        const first = yield* step({ source: "codex", query: "needle", archived: true });
        // Stopped here, then resumed from the same place.
        const second = yield* step(first.continues!);
        return [first, second, yield* step(second.continues!)] as const;
      });
    };

    // Neither client's search is answered before both have asked.
    const both = yield* Deferred.make<void>();
    let waiting = 0;
    const gate = Effect.suspend(() =>
      ++waiting === 2 ? Deferred.succeed(both, undefined) : Deferred.await(both),
    );
    const [german, russian] = yield* Effect.all([scan("de", gate), scan("ru", gate)], {
      concurrency: "unbounded",
    });
    const english = yield* scan(undefined, Effect.void);
    const footers = (views: readonly PluginScreenView[]) =>
      views.map(({ sections }) => sections[1]!.footer);
    expect(footers(german)).toEqual([
      "1 Element durchsucht.",
      "2 Elemente durchsucht.",
      "12.345 Elemente durchsucht.",
    ]);
    expect(footers(russian)).toEqual([
      "Проверено: 1 элемент.",
      "Проверено: 2 элемента.",
      "Проверено: 12\u00a0345 элементов.",
    ]);
    expect(footers(english)).toEqual([
      "Searched 1 item.",
      "Searched 2 items.",
      "Searched 12,345 items.",
    ]);
    expect(german[0].title).toBe("Externen Verlauf durchsuchen");
    expect(next(russian[2])!.label).toBe("Продолжить поиск");
    expect(links(german[2])[0]).toMatchObject({
      label: "Conversation",
      detail: "Benutzer · No text {count} needle",
    });
    // The language changes no cursor, count or selection.
    for (const views of [german, russian])
      for (const [index, view] of views.entries()) {
        expect(view.continues).toEqual(english[index]!.continues);
        expect(links(view).map(({ parameters }) => parameters)).toEqual(
          links(english[index]!).map(({ parameters }) => parameters),
        );
      }

    for (const unknown of ["xx", "constructor", ""])
      expect(yield* scan(unknown, Effect.void)).toEqual(english);
    const refused = yield* open(() => Effect.fail({ reason: "changed" }), "search", {}, "fr").pipe(
      Effect.flip,
    );
    expect(refused.message).toBe("Les conversations ont changé. Relancez la recherche.");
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
      const [ids, item] = view.sections[0]!.items;
      expect(ids).toMatchObject({ text: "Thread t1 · Item 1" });
      text += item?.kind === "text" ? item.text : "";
      link = links(view)[0];
    }
    expect(text).toBe(body);
    const parameters = { source: "codex", thread: "{itemId}", item: "$&", digest: "a".repeat(64) };
    const japanese = yield* open(
      (request) =>
        request.operation === "read"
          ? Effect.succeed({
              operation: "read",
              ref: request.ref,
              threadTitle: "Conversation",
              role: "user",
              text: "This message is empty.",
              textOffset: 0,
              totalChars: 22,
              nextTextOffset: null,
            })
          : Effect.die("Unexpected request"),
      "evidence",
      parameters,
      "ja",
    );
    expect(japanese).toEqual({
      title: "Conversation",
      sections: [
        {
          title: "ユーザー",
          footer: "1–22 文字目 / 全 22 文字",
          items: [
            { kind: "text", text: "スレッド {itemId} · 項目 $&", tone: "muted" },
            { kind: "text", text: "This message is empty." },
          ],
        },
      ],
    });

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
