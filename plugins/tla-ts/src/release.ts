import type { FeatureContextDeclaration } from "t3_api/feature-context";
import type { FeatureProjectWorkerDeclaration } from "t3_api/feature-project-workers";
import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/tla-ts",
  releaseId: "tla-ts-v3",
  hostApiVersion: "1",
} as const;

export const WORKER_ID = "check";
export const WORKER_RESOURCE_ID = "worker";

export const results = {
  localId: "tla-results",
  version: "1",
  scope: "thread",
  access: "read",
} as const;

export const contextDeclaration = {
  localId: "tla-feedback",
  version: 1,
  order: 200,
  policy: "optional",
  maxTokens: 2_500,
  phases: ["start", "steer"],
} as const satisfies FeatureContextDeclaration;

export const toolDeclaration = {
  localId: "tla_results",
  title: "Check TLA-ts models",
  description:
    "Model-check the standalone TLA-ts files in tla/*.tla.ts of this thread's checkout. Reports verdicts, failed properties and action traces, including invalid or inconclusive models. A pass covers only what the model represents.",
  access: "read",
  operationId: results.localId,
} as const;

export const tlaRelease = (worker: FeatureProjectWorkerDeclaration) =>
  ({
    format: 29,
    ...identity,
    evidence: { version: "1" },
    operations: [results],
    contributions: [],
    contexts: [contextDeclaration],
    tools: [toolDeclaration],
    projectWorkers: [worker],
    artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
  }) as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
