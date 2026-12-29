const finished = new Set(["completed", "failed", "cancelled", "interrupted"]);
// A search or read of old output would otherwise be found in place of the output itself.
const REPEATS_OUTPUT = /(?:^|[_.])(?:t3_(?:thread_search|thread_read)|tool_output_search)$/;
// Images and other encoded files. No one searches for them, and each is one huge word.
const ENCODED = /^(?:data:[^,]*,)?[A-Za-z0-9+/_=-]{2048,}$/;

const fields: Record<string, readonly string[]> = {
  command_execution: ["input", "output"],
  dynamic_tool: ["toolName", "input", "output"],
  file_change: ["fileName", "diffStr", "oldStr", "newStr", "changes"],
  file_search: ["pattern", "results"],
  web_search: ["patterns", "results"],
};

function collect(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (!ENCODED.test(value)) out.push(value);
  } else if (typeof value === "number" || typeof value === "boolean") out.push(String(value));
  else if (value !== null && typeof value === "object")
    for (const entry of Object.values(value)) collect(entry, out);
}

export interface ToolItem {
  readonly type: string;
  readonly runId: string | null;
  readonly updatedAt: string;
  readonly text: string;
}

/** What a finished tool item shows its reader, or null when there is nothing to search. */
export function toolItem(json: string): ToolItem | null {
  const item: Record<string, unknown> = JSON.parse(json);
  const { type, status, toolName, runId, updatedAt } = item;
  if (typeof type !== "string" || typeof status !== "string" || !finished.has(status)) return null;
  if (!Object.hasOwn(fields, type) || item["outputOmitted"] === true) return null;
  if (typeof toolName === "string" && REPEATS_OUTPUT.test(toolName)) return null;
  const parts: string[] = [];
  for (const field of fields[type]!) collect(item[field], parts);
  if (type === "command_execution" && typeof item["exitCode"] === "number")
    parts.push(`Exit code: ${item["exitCode"]}`);
  return {
    type,
    runId: typeof runId === "string" ? runId : null,
    updatedAt: typeof updatedAt === "string" ? updatedAt : "",
    text: parts.join("\n"),
  };
}

/** The words and quoted phrases of a query, without those that hold only punctuation. */
export const terms = (query: string) =>
  Array.from(query.matchAll(/"([^"]+)"|(\S+)/g), (match) =>
    (match[1] ?? match[2] ?? "").replaceAll('"', "").trim(),
  ).filter((term) => /[\p{L}\p{N}]/u.test(term));

/** Up to `length` characters around the first match, without splitting a character. */
export function excerpt(text: string, query: string, length: number) {
  const folded = text.toLowerCase();
  const words = terms(query).map((term) => term.toLowerCase());
  const at = [words.join(" "), ...words].map((term) => folded.indexOf(term)).find((i) => i >= 0);
  const start = Math.max(0, Math.min((at ?? 0) - Math.floor(length / 4), text.length - length));
  const shown = text.slice(start, start + length).toWellFormed().replace(/^\uFFFD|\uFFFD$/g, "");
  return `${start > 0 ? "…" : ""}${shown}${start + length < text.length ? "…" : ""}`;
}
