import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/skills-library",
  releaseId: "skills-library-v1",
  hostApiVersion: "1",
} as const;
export const service = {
  localId: "library",
  token: { id: "skills-library", version: "1", scope: "environment", target: "node" },
} as const;

export const release = {
  format: 29,
  ...identity,
  operations: [],
  contributions: [],
  providedServices: [service],
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
