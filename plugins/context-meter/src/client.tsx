import {
  ComposerParts,
  useComposerController,
  useComposerThread,
  type ComposerContextWindow,
  type ComposerSurfaceProps,
  type UiPlugin,
} from "t3_api/ui";
import { useEffect, useRef, type CSSProperties } from "react";

import { describeCompaction, formatCost, formatPercentage, formatTokens } from "./meter.ts";
import styles from "./meter.module.css";
import { identity } from "./release.ts";
import { fill, textFor } from "./text.ts";

const HOVER_DELAY = 150;
const GAP = 8;

function Meter({ usage, locale }: { readonly usage: ComposerContextWindow; readonly locale: string }) {
  const { snapshot, actions } = useComposerController();
  const { compaction } = useComposerThread();
  const root = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const text = textFor(locale);
  const tokens = formatTokens(usage.usedTokens, locale);
  const percentage = formatPercentage(usage);
  const filled = Math.max(0, Math.min(100, usage.usedPercentage ?? 0));
  const { modelSelection: model } = snapshot;
  const modelName = snapshot.availableModels.find(
    (entry) => entry.instanceId === model?.instanceId && entry.model === model.model,
  )?.label;
  const compactionNote = describeCompaction(usage, modelName, text, locale);

  function show() {
    const panel = popup.current;
    const button = root.current?.getBoundingClientRect();
    if (!panel || !button || panel.matches(":popover-open")) return;
    panel.showPopover();
    const { width, height } = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(GAP, Math.min(button.right, innerWidth - GAP) - width)}px`;
    panel.style.top = `${Math.max(GAP, button.top - height - GAP)}px`;
  }
  function hide() {
    if (popup.current?.matches(":popover-open")) popup.current.hidePopover();
  }
  function later(change: () => void) {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(change, HOVER_DELAY);
  }

  return (
    <span
      ref={root}
      className={styles.root}
      data-high={filled > 90 || undefined}
      style={{ "--filled": filled } as CSSProperties}
      onPointerEnter={(event) => event.pointerType === "mouse" && later(show)}
      onPointerLeave={(event) => event.pointerType === "mouse" && later(hide)}
    >
      <ComposerParts.ActionButton
        aria-label={
          percentage
            ? fill(text.usedPercentage, { percentage })
            : fill(text.usedTokens, { tokens })
        }
        onClick={() => {
          clearTimeout(timer.current);
          show();
        }}
      >
        <svg viewBox="0 0 24 24" className={styles.ring} aria-hidden="true">
          <circle cx="12" cy="12" r="9.75" />
          <circle cx="12" cy="12" r="9.75" pathLength="100" className={styles.used} />
        </svg>
      </ComposerParts.ActionButton>
      <div ref={popup} popover="auto" role="group" aria-label={text.title} className={styles.popup}>
        <div className={styles.row}>
          <strong>{text.title}</strong>
          <span>
            {percentage
              ? `${percentage} · ${tokens}/${formatTokens(usage.maxTokens ?? 0, locale)}`
              : tokens}
          </span>
        </div>
        {percentage && (
          <div
            role="progressbar"
            className={styles.bar}
            aria-label={text.usage}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(filled)}
          />
        )}
        {usage.totalProcessedTokens ? (
          <div className={styles.row}>
            <span>{text.processed}</span>
            <span>{formatTokens(usage.totalProcessedTokens, locale)}</span>
          </div>
        ) : null}
        {usage.cost && (
          <div className={styles.row}>
            <span>{text.cost}</span>
            <span>{formatCost(usage.cost)}</span>
          </div>
        )}
        {compactionNote && <p>{compactionNote}</p>}
        {compaction && (
          <>
            <ComposerParts.ActionButton
              disabled={compaction.disabledReason !== null}
              onClick={() => {
                hide();
                actions.requestCompact();
              }}
            >
              {text.compact}
            </ComposerParts.ActionButton>
            {compaction.disabledReason && <p>{compaction.disabledReason}</p>}
          </>
        )}
      </div>
    </span>
  );
}

function ContextMeter({ locale }: ComposerSurfaceProps) {
  const { contextWindow } = useComposerThread();
  if (contextWindow) return <Meter usage={contextWindow} locale={locale} />;
  // Keeps the footer still while the thread loads.
  return contextWindow === undefined ? <span aria-hidden="true" className={styles.space} /> : null;
}

export const uiPlugin = {
  ...identity,
  target: "web",
  contributions: [{ localId: "meter", kind: "toolbar", Component: ContextMeter }],
} satisfies UiPlugin;
