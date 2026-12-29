import type { UiPluginRelease } from "t3_api/ui-release";

export const identity = {
  pluginId: "t3/context-meter",
  releaseId: "context-meter-v1",
  hostApiVersion: "1",
} as const;

export const release = {
  format: 1,
  ...identity,
  contributions: [{ localId: "meter", kind: "toolbar", order: 30 }],
  artifacts: { web: { entry: "web/mf-manifest.json", expose: "./ui" } },
} as const satisfies Omit<UiPluginRelease, "reactVersion">;
