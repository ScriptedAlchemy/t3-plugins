import type { UiPluginRelease } from "t3_api/ui-release";

import { followIdentity } from "./identity.ts";

export const release = {
  format: 1,
  ...followIdentity,
  contributions: [{ localId: "pane", kind: "workspace.panel", order: 20, title: "Follow" }],
  artifacts: { web: { entry: "web/mf-manifest.json", expose: "./ui" } },
} as const satisfies Omit<UiPluginRelease, "reactVersion">;
