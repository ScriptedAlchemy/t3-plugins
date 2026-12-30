import type { FeatureProjectWorkerDeclaration } from "t3_api/feature-project-workers";
import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/tool-output-search",
  hostApiVersion: "1",
} as const;

export const searchOutput = {
  localId: "search-tool-output",
  version: "1",
  scope: "project",
  access: "read",
} as const;
export const readScreen = { localId: "read-screen", version: "1", scope: "project" } as const;
export const screens = { search: "search", output: "output" } as const;

const searchScreen = {
  localId: screens.search,
  title: "Search tool output",
  description: "Find text in command output, tool results and file edits of this project.",
  operationId: readScreen.localId,
  placements: ["thread-actions"],
} as const;

export const worker = {
  localId: "index",
  version: 1,
  includeArchived: true,
  evidence: { version: "2" },
  restart: { attempts: 3, delayMs: 5_000 },
} as const satisfies FeatureProjectWorkerDeclaration;

export const release = {
  format: 29,
  ...identity,
  releaseId: "tool-output-search-v2",
  evidence: { version: "3", projectThreads: true },
  operations: [searchOutput, { ...readScreen, access: "read" }],
  contributions: [],
  projectWorkers: [worker],
  tools: [
    {
      localId: "tool_output_search",
      title: "Search tool output",
      description:
        "Search what tools returned in this project's past threads: command output, tool results, file edits and searches. Use it for an error or value that no message repeats. All words must match one item; quote phrases. One hit per thread, best first. complete=false means indexing is still running. Page with nextCursor and an unchanged query. Read the original with t3_thread_read, the hit's threadId and itemId, view=activity.",
      access: "read",
      operationId: searchOutput.localId,
    },
  ],
  screens: [
    searchScreen,
    {
      localId: screens.output,
      title: "Tool output",
      operationId: readScreen.localId,
      linkOnly: true,
    },
  ],
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
