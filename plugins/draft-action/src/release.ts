import type { UiPluginRelease } from "t3_api/ui-release";

import { draftActionIdentity } from "./identity.ts";

export const release = {
  format: 1,
  ...draftActionIdentity,
  contributions: [
    { localId: "insert", kind: "toolbar", order: 10 },
    { localId: "validate", kind: "composer.intent.validate", order: 10, required: true },
  ],
  artifacts: { web: { entry: "web/mf-manifest.json", expose: "./ui" } },
} as const satisfies Omit<UiPluginRelease, "reactVersion">;
