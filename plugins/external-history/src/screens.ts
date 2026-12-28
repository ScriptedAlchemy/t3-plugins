import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import {
  defineFeatureScreenOperation,
  type PluginScreenItem,
  type PluginScreenParameters,
  type PluginScreenRequest,
  type PluginScreenView,
} from "t3_api/feature";
import {
  FeatureHistory,
  type HistoryFailure,
  type HistoryPage,
  type HistoryQuery,
} from "t3_api/feature-server";
import { boundedTextEnd } from "./search.ts";
import { readHistory, screens } from "./release.ts";

export const readHistoryOperation = defineFeatureScreenOperation(readHistory);

type Runner = NonNullable<typeof FeatureHistory.Service>;
type Match = HistoryPage["matches"][number];
// T3 Code that cannot follow steps has neither field in its API types, and never sends `canContinue`.
type ScreenRequest = PluginScreenRequest & { readonly canContinue?: true };
type ScreenView = PluginScreenView & { readonly continues?: PluginScreenParameters };

// The host refuses an answer over 64 KB. This leaves room for its envelope.
const MAX_VIEW_BYTES = 60_000;
// The host ends a read after 30 seconds, and one provider page can take a few of them.
const SEARCH_MS = 12_000;
// A client that follows `continues` can stop between answers, so it gets them often.
const STEP_MS = 1_500;
const READ_CHARS = 12_000;
const PARAMETER_CHARS = 4_096;
const MAX_SOURCES = 32;

const failures: Record<HistoryFailure["reason"], string> = {
  disabled:
    "External history search is off for this environment. Turn on “Allow external history search” first.",
  unavailable: "This history can't be read right now. Try again.",
  unsupported: "This history uses a format or filter that can't be read here.",
  missing: "This history or message is no longer available.",
  changed: "The conversations changed. Search again.",
  invalid_cursor: "This page no longer matches the search. Search again.",
  limit_exceeded: "This conversation is too large to read.",
};
const problem = (message: string) => Effect.fail({ message });
const explain = <A>(effect: Effect.Effect<A, HistoryFailure>) =>
  effect.pipe(Effect.mapError(({ reason }) => ({ message: failures[reason] })));

const bytes = (view: PluginScreenView) => Buffer.byteLength(JSON.stringify(view));
const text = (parameters: PluginScreenParameters, id: string) => {
  const value = parameters[id];
  return typeof value === "string" ? value : "";
};
const count = (parameters: PluginScreenParameters, id: string) => {
  const value = Number(text(parameters, id));
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
};
const items = (total: number) => `${total.toLocaleString("en")} ${total === 1 ? "item" : "items"}`;
const roles = { user: "User", assistant: "Assistant", tool: "Tool" } as const;
/** One line of at most `length` characters that never ends inside a surrogate pair. */
const line = (value: string, length: number, fallback: string) => {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.slice(0, boundedTextEnd(flat, 0, length)).trim() || fallback;
};

/** A cursor can be longer than one screen parameter. */
const split = (name: string, value: string): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: Math.ceil(value.length / PARAMETER_CHARS) }, (_, index) => [
      `${name}${index}`,
      value.slice(index * PARAMETER_CHARS, (index + 1) * PARAMETER_CHARS),
    ]),
  );
const join = (name: string, parameters: PluginScreenParameters) => {
  let value = "";
  for (let index = 0; text(parameters, `${name}${index}`) !== ""; index++)
    value += text(parameters, `${name}${index}`);
  return value;
};

/** The part of an excerpt around the words, short enough for one row. */
function snippet({ excerpt, role }: Match, query: string) {
  const at = excerpt.search(new RegExp(RegExp.escape(query), "iu"));
  const start = Math.max(0, at - 80);
  return `${roles[role]} · ${line(excerpt.slice(boundedTextEnd(excerpt, 0, start)), 240, "No text")}`;
}

const evidenceLink = (match: Match, query: string): PluginScreenItem => ({
  kind: "link",
  label: line(match.threadTitle, 200, "Conversation"),
  detail: snippet(match, query),
  screenId: screens.evidence,
  parameters: {
    source: match.ref.sourceId,
    thread: match.ref.threadId,
    item: match.itemId,
    digest: match.ref.digest,
    ...split("at", match.ref.readCursor),
  },
});

/** Reads on past pages without a match, until one has some, the search ends or time runs out. */
const findPage = Effect.fn("ExternalHistory.findPage")(function* (
  query: Runner,
  request: HistoryQuery,
  examinedBefore: number,
  budgetMs: number,
) {
  const started = yield* Clock.currentTimeMillis;
  let cursor = request.cursor;
  let examined = examinedBefore;
  for (;;) {
    const page = yield* query({ ...request, ...(cursor === undefined ? {} : { cursor }) });
    if (page.operation !== "search") return yield* Effect.fail({ reason: "unavailable" as const });
    const done = page.matches.length > 0 || page.nextCursor === null;
    if (done || (yield* Clock.currentTimeMillis) - started > budgetMs)
      return { page, cursor, before: examined, after: examined + page.examinedItems };
    examined += page.examinedItems;
    cursor = page.nextCursor;
  }
});

/**
 * One page of matches. The page after it is a link, so Back returns to this one, and each link
 * carries the items examined before it, so going back and forward counts nothing twice.
 */
const resultSections = Effect.fn("ExternalHistory.results")(function* (
  query: Runner,
  parameters: PluginScreenParameters,
  request: HistoryQuery,
  form: PluginScreenView["sections"],
  canContinue: boolean,
) {
  const { page, cursor, before, after } = yield* explain(
    findPage(query, request, count(parameters, "seen"), canContinue ? STEP_MS : SEARCH_MS),
  );
  const skip = count(parameters, "skip");
  const matches = page.matches.slice(skip);
  const build = (shown: number): ScreenView => {
    const here = skip + shown < page.matches.length;
    const next = here ? cursor : page.nextCursor;
    const more = here || page.nextCursor !== null;
    const rest = {
      source: request.sourceId,
      query: request.query,
      directory: request.filterCwd ?? "",
      archived: request.includeArchived === true,
      seen: String(here ? before : after),
      ...(here ? { skip: String(skip + shown) } : {}),
      ...split("cursor", next ?? ""),
    };
    // Only a scan without a match goes on by itself. After a match, the user asks for more.
    const scanning = canContinue && more && matches.length === 0;
    return {
      ...(scanning ? { continues: rest } : {}),
      sections: [
        ...form,
        {
          title: "Results",
          footer: `Searched ${items(after)}.`,
          items:
            matches.length === 0
              ? [
                  {
                    kind: "text",
                    text: more
                      ? "No matches yet. There is more to search."
                      : // The form is only on the first page, which has had no match so far.
                        request.cursor === undefined || form.length > 0
                        ? "No matches found."
                        : "No more matches found.",
                    tone: "muted",
                  },
                ]
              : matches.slice(0, shown).map((match) => evidenceLink(match, request.query)),
        },
        ...(more && !scanning
          ? [
              {
                items: [
                  {
                    kind: "link" as const,
                    label: "Continue search",
                    screenId: screens.results,
                    parameters: rest,
                  },
                ],
              },
            ]
          : []),
      ],
    };
  };
  for (let shown = matches.length; ; shown--) {
    const view = build(shown);
    if (bytes(view) <= MAX_VIEW_BYTES) return view;
    if (shown <= 1) return yield* problem("This result is too large to show here.");
  }
});

const searchRequest = (parameters: PluginScreenParameters, cursor: string) => {
  const directory = text(parameters, "directory").trim();
  return {
    operation: "search",
    sourceId: text(parameters, "source"),
    query: text(parameters, "query").trim(),
    ...(directory ? { filterCwd: directory } : {}),
    ...(parameters["archived"] === true ? { includeArchived: true } : {}),
    ...(cursor ? { cursor } : {}),
  } satisfies HistoryQuery;
};

const search = Effect.fn("ExternalHistory.searchScreen")(function* (
  query: Runner,
  parameters: PluginScreenParameters,
  canContinue: boolean,
) {
  const catalog = yield* explain(query({ operation: "sources", catalogVersion: 2 }));
  if (catalog.operation !== "sources") return yield* problem(failures.unavailable);
  if (!catalog.enabled) return yield* problem(failures.disabled);
  const ready = catalog.sources.filter(({ status }) => status === "ready").slice(0, MAX_SOURCES);
  const unread = [
    ...catalog.sources
      .filter(({ status }) => status !== "ready")
      .slice(0, MAX_SOURCES)
      .map(
        ({ label, status, message }) =>
          `${line(label, 60, "History")} · ${message ?? (status === "unavailable" ? "Cannot read" : "Unsupported history format")}`,
      ),
    ...[...Map.groupBy(catalog.unsupported, ({ reason }) => reason)].map(
      ([reason, providers]) => `${providers.map(({ label }) => label).join(", ")} · ${reason}`,
    ),
  ];
  const unreadSections =
    unread.length === 0
      ? []
      : [
          {
            title: "Not available",
            items: [{ kind: "text" as const, text: unread.join("\n"), tone: "muted" as const }],
          },
        ];
  const source = ready.find(({ id }) => id === text(parameters, "source")) ?? ready[0];
  if (!source)
    return {
      sections: [
        {
          items: [
            {
              kind: "text",
              text: "No local history found. Try again after adding conversations on this server.",
            },
          ],
        },
        ...unreadSections,
      ],
    } satisfies PluginScreenView;
  const words = text(parameters, "query").trim();
  const [firstReady, ...otherReady] = ready;
  const option = ({ id, label }: typeof source) => ({ value: id, label: line(label, 60, "History") });
  const form: PluginScreenView["sections"] = [
    {
      items: [
        {
          kind: "choice",
          id: "source",
          label: "Source",
          value: source.id,
          options: [option(firstReady!), ...otherReady.map(option)],
        },
        {
          kind: "text-input",
          id: "query",
          label: "Text",
          placeholder: "Find text in messages and tool evidence",
          value: words,
        },
        ...(ready.some(({ capabilities }) => capabilities.cwdFilter)
          ? [
              {
                kind: "text-input" as const,
                id: "directory",
                label: "Directory",
                placeholder: "All project directories",
                value: text(parameters, "directory").trim(),
              },
            ]
          : []),
        ...(ready.some(({ capabilities }) => capabilities.archived)
          ? [
              {
                kind: "toggle" as const,
                id: "archived",
                label: "Include archived threads",
                detail: "Only for sources that keep an archive, such as Codex.",
                value: parameters["archived"] === true,
              },
            ]
          : []),
        { kind: "submit", label: "Search" },
      ],
    },
  ];
  if (words === "") return { sections: [...form, ...unreadSections] } satisfies PluginScreenView;
  if (words.length > 256) return yield* problem("Search for at most 256 characters.");
  // A continued search carries its cursor, which only its own source can read.
  const cursor = join("cursor", parameters);
  if (cursor && source.id !== text(parameters, "source")) return yield* problem(failures.missing);
  return yield* resultSections(
    query,
    cursor ? parameters : {},
    searchRequest(
      {
        source: source.id,
        query: words,
        directory: source.capabilities.cwdFilter ? text(parameters, "directory") : "",
        archived: source.capabilities.archived && parameters["archived"] === true,
      },
      cursor,
    ),
    form,
    canContinue,
  );
});

const evidence = Effect.fn("ExternalHistory.evidenceScreen")(function* (
  query: Runner,
  parameters: PluginScreenParameters,
) {
  const ref = {
    sourceId: text(parameters, "source"),
    threadId: text(parameters, "thread"),
    digest: text(parameters, "digest"),
    readCursor: join("at", parameters),
  };
  const textOffset = count(parameters, "from");
  // Escapes and wide characters can take several times their length.
  for (let maxChars = READ_CHARS; ; maxChars = Math.floor(maxChars / 2)) {
    const page = yield* explain(query({ operation: "read", ref, textOffset, maxChars }));
    if (page.operation !== "read") return yield* problem(failures.unavailable);
    const end = page.textOffset + page.text.length;
    const first = page.text === "" ? page.textOffset : page.textOffset + 1;
    const view: PluginScreenView = {
      title: line(page.threadTitle, 120, "Conversation"),
      sections: [
        {
          title: roles[page.role],
          footer: `Characters ${first.toLocaleString("en")}–${end.toLocaleString("en")} of ${page.totalChars.toLocaleString("en")}`,
          items: [
            // A link from before this release names no item.
            {
              kind: "text",
              text: [
                `Thread ${ref.threadId}`,
                ...(text(parameters, "item") ? [`Item ${text(parameters, "item")}`] : []),
              ].join(" · "),
              tone: "muted",
            },
            { kind: "text", text: page.text || "This message is empty." },
          ],
        },
        ...(page.nextTextOffset === null
          ? []
          : [
              {
                items: [
                  {
                    kind: "link" as const,
                    label: "More source text",
                    screenId: screens.evidence,
                    parameters: { ...parameters, from: String(page.nextTextOffset) },
                  },
                ],
              },
            ]),
      ],
    };
    if (bytes(view) <= MAX_VIEW_BYTES) return view;
    if (maxChars < 1_000) return yield* problem("This message is too large to show here.");
  }
});

export const read = Effect.fn("ExternalHistory.screen")(function* ({
  screenId,
  parameters,
  canContinue: asked,
}: ScreenRequest): Effect.fn.Return<
  ScreenView,
  { readonly message: string }
> {
  const canContinue = asked === true;
  const query = yield* FeatureHistory;
  if (!query) return yield* problem(failures.unavailable);
  if (screenId === screens.evidence) return yield* evidence(query, parameters);
  if (screenId === screens.results)
    return yield* resultSections(
      query,
      parameters,
      searchRequest(parameters, join("cursor", parameters)),
      [],
      canContinue,
    );
  return yield* search(query, parameters, canContinue);
});
