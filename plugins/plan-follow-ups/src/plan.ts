import type { ComposerProposedPlan, ComposerTurnRequest } from "t3_api/ui";
import { fill, type Text } from "./text.ts";

/** T3 Code leaves messages that start with this out of the prompt history. */
const PROMPT_PREFIX = "PLEASE IMPLEMENT THIS PLAN:\n";

export function implementPlan(
  plan: ComposerProposedPlan,
  text: Text,
  inNewThread: boolean,
): ComposerTurnRequest {
  return {
    text: PROMPT_PREFIX + plan.markdown.trim(),
    interactionMode: "default",
    implementsPlanId: plan.id,
    ...(inNewThread && {
      newThread: {
        title: plan.title ? fill(text.threadTitle, { title: plan.title }) : text.untitled,
      },
    }),
  };
}
