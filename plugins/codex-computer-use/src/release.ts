import type { FeaturePluginRelease } from "t3_api/feature-release";

export const identity = {
  pluginId: "t3/codex-computer-use",
  releaseId: "codex-computer-use-v1",
  hostApiVersion: "1",
} as const;
/** T3 Code calls every plugin that provides this service while a Codex session runs. */
export const service = {
  localId: "session",
  token: { id: "codex-session", version: "1", scope: "environment", target: "node" },
} as const;

export const release = {
  format: 29,
  ...identity,
  operations: [],
  contributions: [],
  providedServices: [service],
  artifacts: { node: { entry: "node/mf-manifest.json", expose: "./feature" } },
} as const satisfies Omit<FeaturePluginRelease, "effectVersion" | "reactVersion">;
