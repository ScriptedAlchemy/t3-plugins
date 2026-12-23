import type { UiPluginRelease } from "t3_api/ui-release";

import { prLensIdentity } from "./identity.ts";

export const release = {
  format: 1,
  ...prLensIdentity,
  contributions: [
    { localId: "diagrams", kind: "pull-request.code-view", label: "PR Lens", order: 10 },
  ],
  artifacts: { web: { entry: "web/mf-manifest.json", expose: "./ui" } },
} as const satisfies Omit<UiPluginRelease, "reactVersion">;
