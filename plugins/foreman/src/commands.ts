import type { ComposerActions, ComposerSnapshot } from "t3_api/ui";
import { handoff, planPrefix } from "./coordinator.ts";

type Draft = Pick<ComposerSnapshot, "threadId" | "isRunning" | "text" | "attachmentCount">;
type Actions = Pick<ComposerActions, "startTurn" | "appendText" | "replaceText" | "requestSubmit">;

const unavailable = () => new Error("Foreman could not write the message.");

/** Sends the request on an idle thread. Otherwise it waits in the message box, after any draft. */
export async function runForeman(draft: Draft | undefined, actions: Actions | undefined) {
  if (!draft || !actions) throw unavailable();
  const text = handoff();
  const idle = draft.threadId !== null && !draft.isRunning;
  if (idle && (await actions.startTurn({ text }))) return;
  // The desktop composer starts turns for a plugin only while the plugin also shows a control there.
  // Foreman shows none, so it uses the composer's own Send.
  if (draft.text.trim() || draft.attachmentCount > 0) {
    const gap = !draft.text || /\s$/.test(draft.text) ? "" : "\n";
    if (actions.appendText(gap + text) === false) throw unavailable();
    return;
  }
  if (actions.replaceText(text) === false) throw unavailable();
  // The composer refuses to send until it has drawn the new text. If it still refuses after that,
  // the message stays in the box, ready to send by hand.
  for (let tries = 0; idle && tries < 20; tries++) {
    if (actions.requestSubmit() !== false) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Turns what is already typed into the goal. Nothing is sent. */
export function planWithForeman(draft: Draft | undefined, actions: Actions | undefined) {
  if (!draft || !actions) throw unavailable();
  const goal = draft.text.trimStart();
  if (goal.startsWith(planPrefix.trim())) return;
  if (actions.replaceText(planPrefix + goal) === false) throw unavailable();
}
