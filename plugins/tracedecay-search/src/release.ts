import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "example/tracedecay-search",
  releaseId: "symbol-search-v3",
  hostApiVersion: "1",
} as const;

export const declaration = {
  localId: "search",
  version: "1",
  scope: "thread",
  access: "read",
} as const;

export const release = {
  format: 1,
  ...identity,
  operations: [declaration],
  contributions: [{ localId: "symbols", kind: "toolbar", order: 60 }],
  artifacts: {
    node: { entry: "node/mf-manifest.json", expose: "./feature" },
    web: { entry: "web/mf-manifest.json", expose: "./ui" },
  },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
