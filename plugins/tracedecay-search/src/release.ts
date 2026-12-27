import type { UiPluginRelease } from "t3_api/ui-release";

export const identity = {
  pluginId: "example/tracedecay-search",
  releaseId: "symbol-search-v6",
  hostApiVersion: "1",
} as const;

export const release = {
  format: 1,
  ...identity,
  contributions: [{ localId: "symbols", kind: "toolbar", order: 60 }],
  artifacts: {
    web: { entry: "web/mf-manifest.json", expose: "./ui" },
  },
} as const satisfies Omit<UiPluginRelease, "reactVersion">;
