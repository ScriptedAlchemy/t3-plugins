import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/secret-approval",
  releaseId: "secret-approval-v1",
  hostApiVersion: "1",
} as const;

export const release = {
  format: 29,
  ...identity,
  operations: [],
  contributions: [],
  // T3 Code enforces this while the plugin runs. It never hands the plugin a secret or a decision.
  secretUse: "each-use",
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
