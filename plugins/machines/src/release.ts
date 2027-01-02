import type { FeatureContextDeclaration } from "t3_api/feature-context";
import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/machines",
  releaseId: "machines-v2",
  hostApiVersion: "1",
} as const;

/** What agents call: this machine and every linked one. */
export const machineLoad = {
  localId: "machine_load",
  version: "2",
  scope: "thread",
  access: "read",
} as const;

/** What the plugin on a linked machine reads. Its name must not end in machine_load. */
export const ownLoad = {
  localId: "own_load",
  version: "1",
  scope: "environment",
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
  hostResources: "1",
  operations: [machineLoad, ownLoad],
  contexts: [instructions],
  contributions: [],
  tools: [
    {
      localId: machineLoad.localId,
      title: "Compare machine load",
      description:
        "Load of this machine and every linked one, most free first, each with a verdict: free, busy, overloaded or unknown. Call it with empty input before heavy work. The reason says what an unknown machine needs.",
      searchTerms: ["machine load", "linked machines", "free cpu", "memory", "gpu", "delegate"],
      access: "read",
      operationId: machineLoad.localId,
    },
    {
      localId: ownLoad.localId,
      title: "Load of one machine",
      description:
        "Load of one machine alone. T3 uses it between linked machines. Call the tool ending in machine_load instead, which covers every machine and adds verdicts.",
      access: "read",
      operationId: ownLoad.localId,
      linkedEnvironments: true,
    },
  ],
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
