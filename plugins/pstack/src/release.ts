import type { FeaturePluginRelease } from "t3_api/feature-release";
import manifest from "../pack.json" with { type: "json" };

export const identity = {
  pluginId: "t3/pstack",
  releaseId: "pstack-" + manifest.version,
  hostApiVersion: "1",
} as const;
export const operation = {
  localId: "pstack-pack",
  version: "1",
  scope: "project",
  access: "read",
} as const;

export const release = {
  format: 29,
  ...identity,
  operations: [operation],
  contributions: [],
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
