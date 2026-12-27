import { beginSend, sendingEnds } from "./sends.ts";
import { recoverSend, rewindCards, rewindActions } from "./recovery.ts";
import { nextStep, versionToOffer, visibleDraftVersions } from "./rules.ts";
import {
  importDrafts,
  readDraftVersions,
  saveDraftVersion,
  removeDraftVersion,
  markDraftsErased,
  readErasedMarks,
} from "./versions.ts";
import { inStore } from "./rewind.ts";

export const history = {
  importDrafts,
  beginSend,
  sendingEnds,
  readDraftVersions,
  saveDraftVersion,
  removeDraftVersion,
  markDraftsErased,
  readErasedMarks,
  nextStep,
  versionToOffer,
  visibleDraftVersions,
  inStore,
  recoverSend,
  rewindCards,
  rewindActions,
};
