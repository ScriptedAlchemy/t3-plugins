import type { UiPluginRelease } from "t3_api/ui-release";

import { composerLayoutIdentity } from "./identity.ts";

export const release = {
  format: 1,
  ...composerLayoutIdentity,
  contributions: [
    { localId: "plain-editor", kind: "composer.editor", order: 0 },
    { localId: "frame", kind: "decorator", order: 10 },
    {
      localId: "compact",
      kind: "replacement",
      order: 0,
      slots: ["controls", "toolbar"],
    },
  ],
  artifacts: { web: { entry: "web/mf-manifest.json", expose: "./ui" } },
} as const satisfies Omit<UiPluginRelease, "reactVersion">;
