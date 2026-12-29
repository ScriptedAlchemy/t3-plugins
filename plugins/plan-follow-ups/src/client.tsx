import {
  ComposerParts,
  useComposerController,
  useComposerThread,
  type ComposerProposedPlan,
  type ComposerSurfaceProps,
  type UiPlugin,
} from "t3_api/ui";
import { useState } from "react";

import styles from "./plan.module.css";
import { implementPlan } from "./plan.ts";
import { identity } from "./release.ts";
import { textFor } from "./text.ts";

function PlanActions({ plan, locale }: { readonly plan: ComposerProposedPlan; readonly locale: string }) {
  const { snapshot, actions } = useComposerController();
  const { canStartTurn } = useComposerThread();
  const [busy, setBusy] = useState(false);
  const text = textFor(locale);

  async function implement(inNewThread: boolean) {
    setBusy(true);
    try {
      await actions.startTurn(implementPlan(plan, text, inNewThread));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="group" aria-label={text.ready} className={styles.plan}>
      <span className={styles.name} title={plan.title ?? undefined}>
        {text.ready}
      </span>
      {snapshot.text.trim() ? (
        <ComposerParts.ActionButton
          disabled={!snapshot.canSubmit}
          onClick={() => actions.requestSubmit({ expectedRevision: snapshot.revision })}
        >
          {text.refine}
        </ComposerParts.ActionButton>
      ) : (
        <>
          <span className={styles.main}>
            <ComposerParts.ActionButton
              disabled={busy || !canStartTurn}
              onClick={() => void implement(false)}
            >
              {busy ? text.sending : text.implement}
            </ComposerParts.ActionButton>
          </span>
          <ComposerParts.ActionButton
            disabled={busy || !canStartTurn}
            onClick={() => void implement(true)}
          >
            {text.newThread}
          </ComposerParts.ActionButton>
        </>
      )}
    </div>
  );
}

function PlanFollowUps({ locale }: ComposerSurfaceProps) {
  const { snapshot } = useComposerController();
  const { proposedPlan } = useComposerThread();
  // Attachments belong to an ordinary message, so they put the plan aside.
  if (!proposedPlan || snapshot.interactionMode !== "plan" || snapshot.attachmentCount > 0)
    return null;
  return <PlanActions key={proposedPlan.id} plan={proposedPlan} locale={locale} />;
}

export const uiPlugin = {
  ...identity,
  target: "web",
  contributions: [{ localId: "actions", kind: "toolbar", Component: PlanFollowUps }],
} satisfies UiPlugin;
