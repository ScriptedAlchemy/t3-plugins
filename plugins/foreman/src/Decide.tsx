import { useId, useState } from "react";

import type { Choice } from "./choices.ts";
import css from "./foreman.module.css";
import type { Send } from "./Detail.tsx";

/** Nothing is chosen in advance, and nothing is sent before the second press. */
export function Decide(props: {
  readonly choices: readonly Choice[];
  readonly busy: boolean;
  readonly act: Send;
  /** What follows by itself. */
  readonly then: string;
  /** Kept but out of sight while a phone shows the map, so half-written words survive. */
  readonly hidden?: boolean;
  readonly onSent: (past: string) => void;
  /** Set when the person opened this themselves. */
  readonly onCancel?: () => void;
}) {
  const { choices, busy, onCancel } = props;
  const [only] = choices.length === 1 ? choices : [];
  const [label, setLabel] = useState(only?.label);
  const [note, setNote] = useState("");
  const id = useId();
  const choice = choices.find((one) => one.label === label);
  const missing = choice?.needs !== undefined && !note.trim();

  return (
    <form
      className={css.foot}
      aria-label="Answer"
      hidden={props.hidden}
      onSubmit={async (event) => {
        event.preventDefault();
        if (choice && !missing && (await props.act(choice.act(note)))) props.onSent(choice.past);
      }}
    >
      {only ? (
        <p className={css.say}>{only.leads}</p>
      ) : (
        <div
          className={css.cards}
          data-many={choices.length > 2 || undefined}
          data-picked={choice !== undefined || undefined}
        >
          {choices.map((one) => (
            <button
              key={one.label}
              type="button"
              className={css.card}
              aria-pressed={one === choice}
              disabled={busy}
              onClick={() => setLabel(one === choice ? undefined : one.label)}
            >
              <b>
                {one.label}
                {one.recommended && <span className={css.badge}>Recommended</span>}
              </b>
              {one.leads && <small>{one.leads}</small>}
            </button>
          ))}
        </div>
      )}
      {choice && (
        <>
          <textarea
            rows={2}
            maxLength={2048}
            aria-labelledby={id}
            placeholder={choice.needs ?? "Add a note, if you like"}
            value={note}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
          <p className={css.then} id={id} aria-live="polite">
            <b>{choice.label}</b>
            {busy ? "…" : `. ${props.then}`}
          </p>
          <div className={css.confirm}>
            <button
              type="button"
              className={css.button}
              data-kind="quiet"
              disabled={busy}
              onClick={() => (only ? onCancel?.() : setLabel(undefined))}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={css.button}
              data-kind="primary"
              disabled={busy || missing}
            >
              Confirm
            </button>
          </div>
        </>
      )}
    </form>
  );
}
