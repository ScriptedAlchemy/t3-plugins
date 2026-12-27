import { savedDraftsIdentity } from "./identity.ts";

export const release = {
  format: 1,
  ...savedDraftsIdentity,
  contributions: [{ localId: "history", kind: "composer.drafts", order: 0 }],
  artifacts: { web: { entry: "web/mf-manifest.json", expose: "./ui" } },
} as const;
