import { savedDraftsIdentity } from "./identity.ts";
import { history } from "./history.ts";

export const uiPlugin = {
  ...savedDraftsIdentity,
  target: "web",
  contributions: [{ localId: "history", kind: "composer.drafts", history }],
} as const;
