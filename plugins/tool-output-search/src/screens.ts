import * as Effect from "effect/Effect";
import { ThreadId } from "t3_api/contracts";
import type { FeatureProjectEvidence } from "t3_api/feature-evidence";
import type { FeatureServiceInvocation } from "t3_api/feature-services";
import {
  defineFeatureScreenOperation,
  type PluginScreenParameters,
  type PluginScreenRequest,
  type PluginScreenView,
} from "t3_api/feature";
import { readScreen, screens } from "./release.ts";
import { readOutput, search } from "./search.ts";
import { excerpt, terms } from "./text.ts";

export const screenOperation = defineFeatureScreenOperation(readScreen);

const SHOWN = 12_000;
const kinds: Record<string, string> = {
  command_execution: "Command",
  dynamic_tool: "Tool",
  file_change: "File edit",
  file_search: "File search",
  web_search: "Web search",
};
const heading = (title: string) =>
  title.replace(/\s+/g, " ").trim().slice(0, 100).toWellFormed().trim() || "Untitled thread";
const problem = (message: string) => Effect.fail({ message });
const value = (parameters: PluginScreenParameters, id: string) => {
  const found = parameters[id];
  return typeof found === "string" ? found.trim() : "";
};

const searchView = Effect.fn("ToolOutput.searchScreen")(function* (
  parameters: PluginScreenParameters,
) {
  // The field shows what was typed, so the host keeps the cursor there when it asks for a correction.
  const typed = typeof parameters["query"] === "string" ? parameters["query"] : "";
  const query = typed.trim();
  const includeArchived = parameters["archived"] === true;
  const cursor = value(parameters, "cursor");
  const form: PluginScreenView["sections"] = [
    {
      items: [
        {
          kind: "text-input", id: "query", label: "Text", value: typed,
          placeholder: "An error, a file name or a value",
        },
        { kind: "toggle", id: "archived", label: "Include archived threads", value: includeArchived },
        { kind: "submit", label: "Search" },
      ],
    },
  ];
  if (query === "") return { sections: form } satisfies PluginScreenView;
  const mistake =
    query.length < 2 || query.length > 200
      ? "Search for between 2 and 200 characters."
      : terms(query).length === 0
        ? "Search for a word or a number."
        : undefined;
  if (mistake)
    return {
      sections: [{ items: [...form[0]!.items, { kind: "text", text: mistake, tone: "danger" }] }],
    } satisfies PluginScreenView;
  const page = yield* search({
    query, includeArchived, limit: 20, ...(cursor ? { cursor } : {}),
  }).pipe(
    Effect.mapError((error) => ({
      message:
        error === "not-ready"
          ? "The index for this project is still starting. Try again in a moment."
          : error === "invalid-cursor"
            ? "The search changed. Start it again."
            : "Tool output is unavailable. Try again.",
    })),
  );
  const incomplete = "Older threads are still being added, so there can be more matches.";
  return {
    sections: [
      ...form,
      {
        title: "Results",
        ...(page.complete ? {} : { footer: incomplete }),
        items:
          page.matches.length === 0
            ? [{ kind: "text", text: "No matching tool output.", tone: "muted" }]
            : page.matches.map((match) => ({
                kind: "link" as const,
                label: heading(match.title),
                detail: `${kinds[match.toolType] ?? "Tool"} · ${match.snippet}`,
                screenId: screens.output,
                parameters: { thread: match.threadId, item: match.itemId, query },
              })),
      },
      ...(page.nextCursor === null
        ? []
        : [
            {
              items: [
                {
                  kind: "link" as const, label: "More results", screenId: screens.search,
                  parameters: { query, archived: includeArchived, cursor: page.nextCursor },
                },
              ],
            },
          ]),
    ],
  } satisfies PluginScreenView;
});

const outputView = Effect.fn("ToolOutput.outputScreen")(function* (
  parameters: PluginScreenParameters,
) {
  const thread = value(parameters, "thread");
  const item = value(parameters, "item");
  if (thread === "" || item === "") return yield* problem("This result is no longer available.");
  const output = yield* readOutput(ThreadId.make(thread), item).pipe(
    Effect.mapError(() => ({ message: "This result is no longer available." })),
  );
  if (!output) return yield* problem("This result is no longer available.");
  return {
    title: kinds[output.type] ?? "Tool output",
    sections: [
      {
        title: heading(output.title),
        footer: `${output.archived ? "Archived thread" : "Thread"} ${thread}`.slice(0, 512),
        items: [
          {
            kind: "text",
            text: excerpt(output.text, value(parameters, "query"), SHOWN) || "This tool returned no text.",
          },
        ],
      },
    ],
  } satisfies PluginScreenView;
});

export const read = ({
  screenId,
  parameters,
}: PluginScreenRequest): Effect.Effect<
  PluginScreenView,
  { readonly message: string },
  FeatureProjectEvidence | FeatureServiceInvocation
> =>
  screenId === screens.search
    ? searchView(parameters)
    : screenId === screens.output
      ? outputView(parameters)
      : problem("This screen is not available.");
