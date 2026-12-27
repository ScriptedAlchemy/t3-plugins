import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/model-evaluations",
  releaseId: "model-evaluations-1.0.0",
  hostApiVersion: "1",
} as const;

export const release = {
  format: 29,
  ...identity,
  operations: [],
  contributions: [],
  modelEvaluation: "1",
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion"> & { modelEvaluation: "1" };
