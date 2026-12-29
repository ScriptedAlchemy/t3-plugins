import type { UiPluginRelease } from "t3_api/ui-release";

export const identity = {
  pluginId: "t3/plan-follow-ups",
  releaseId: "plan-follow-ups-v1",
  hostApiVersion: "1",
} as const;

export const release = {
  format: 1,
  ...identity,
  contributions: [{ localId: "actions", kind: "toolbar", order: 0 }],
  artifacts: { web: { entry: "web/mf-manifest.json", expose: "./ui" } },
} as const satisfies Omit<UiPluginRelease, "reactVersion">;
