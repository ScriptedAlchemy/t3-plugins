import type { FeatureContextDeclaration } from "t3_api/feature-context";
import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/machines",
  releaseId: "machines-v1",
  hostApiVersion: "1",
} as const;

export const machineLoad = {
  localId: "machine_load",
  version: "1",
  scope: "thread",
  access: "read",
} as const;

export const instructions = {
  localId: "instructions",
  version: 1,
  // General advice goes after what another plugin says about the thread's own work.
  order: 300,
  policy: "optional",
  maxTokens: 96,
  phases: ["start"],
} as const satisfies FeatureContextDeclaration;

/** Every turn carries this text, so keep it under 40 words. */
export const instructionText =
  "Before heavy work (builds, test suites, many workers or delegates), call the T3 tool ending in machine_load and prefer a free machine that has what the task needs. Do not move small tasks.";

export const release = {
  format: 29,
  ...identity,
  operations: [machineLoad],
  contexts: [instructions],
  contributions: [],
  tools: [
    {
      localId: machineLoad.localId,
      title: "Compare machine load",
      description:
        "Load of this machine and every linked one, most free first, each with a verdict: free, busy, overloaded or unknown. Call it with empty input before heavy work. The reason says what an unknown machine needs. T3 reads a linked machine through one of its threads; if a reason asks for one, get an ID with t3_thread_list (environmentId, limit 1) and pass it once in threads. It is remembered.",
      searchTerms: ["machine load", "linked machines", "free cpu", "memory", "gpu", "delegate"],
      access: "read",
      operationId: machineLoad.localId,
      // The same tool answers for its own machine when a linked one asks.
      linkedEnvironments: true,
    },
  ],
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
