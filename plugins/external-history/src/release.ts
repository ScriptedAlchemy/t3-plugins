import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/external-history",
  releaseId: "history-v1",
  hostApiVersion: "1",
} as const;

export const release = {
  format: 29,
  ...identity,
  operations: [],
  contributions: [],
  historySearch: "1",
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
