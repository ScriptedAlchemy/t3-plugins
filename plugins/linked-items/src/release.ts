import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/linked-items",
  releaseId: "linked-items-v2",
  hostApiVersion: "1",
} as const;

export const release = {
  format: 29,
  ...identity,
  operations: [],
  contributions: [
    { localId: "controls", kind: "view.decorator", surface: "thread.linked-items", order: 0 },
  ],
  artifacts: {
    node: { entry: "node/mf-manifest.json", expose: "./feature" },
    web: { entry: "web/mf-manifest.json", expose: "./ui" },
  },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
