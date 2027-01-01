import { useId, useRef, useState, type ReactNode } from "react";

import { findWave, nextId, tasksIn } from "./board.ts";
import type { Action, Board, Task } from "./model.ts";
import { ready } from "./rules.ts";
import { Icon } from "./parts.tsx";
import css from "./foreman.module.css";

export type Apply = (action: Action) => Promise<boolean>;
type Common = {
  readonly board: Board;
  readonly busy: boolean;
  readonly apply: Apply;
  readonly onDone?: (() => void) | undefined;
};

export type Draft = {
  readonly stale: boolean;
  readonly onEdit: () => void;
  readonly onReset: () => void;
};

/**
 * Holds the values a form was opened on once the user edits it. Key the form with `key`, so an untouched
 * form follows the board and an edited one keeps its entries but cannot save over someone else's change.
 */
export function useDraft<Value extends object>(latest: Value) {
  const [held, hold] = useState<{ readonly value: Value }>();
  const shown = held?.value ?? latest;
  const key = JSON.stringify(shown);
  const draft: Draft = {
    stale: key !== JSON.stringify(latest),
    onEdit: () => hold((current) => current ?? { value: latest }),
    onReset: () => hold(undefined),
  };
  return { shown, key, dirty: held !== undefined, draft };
}

export const read = (data: FormData, field: string) => String(data.get(field) ?? "").trim();

export function ActionForm(props: {
  readonly label: string;
  readonly submit: string;
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly draft?: Draft | undefined;
  readonly hint?: ReactNode;
  readonly apply: Apply;
  readonly action: (data: FormData) => Action;
  readonly onDone?: (() => void) | undefined;
  readonly children?: ReactNode;
}) {
  const [problem, setProblem] = useState("");
  const pending = useRef(false);
  const blocked = props.disabled || props.draft?.stale;
  const submit = async (form: HTMLFormElement) => {
    if (pending.current || blocked) return;
    const blank = [
      ...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[required]"),
    ].find((field) => !field.value.trim());
    if (blank) {
      setProblem("Fill in every required field.");
      blank.focus();
      return;
    }
    pending.current = true;
    setProblem("");
    try {
      if (await props.apply(props.action(new FormData(form)))) {
        form.reset();
        props.draft?.onReset();
        props.onDone?.();
      } else setProblem("Not saved. Your entries are still here.");
    } finally {
      pending.current = false;
    }
  };
  return (
    <form
      aria-label={props.label}
      className={css.form}
      onChange={props.draft?.onEdit}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <div className={css.fields}>{props.children}</div>
      <div className={css.line}>
        <p className={css.hint}>{props.hint}</p>
        <button type="submit" className={css.primary} disabled={props.busy || blocked}>
          {props.submit}
        </button>
      </div>
      {props.draft?.stale && !props.busy ? (
        <div className={css.line}>
          <p role="alert" className={css.problem}>
            Someone else changed this while you were editing, so it cannot be saved. Your entries
            are still here. Copy what you need, then reset to load the current version.
          </p>
          <button type="button" className={css.button} onClick={props.draft.onReset}>
            Reset to current
          </button>
        </div>
      ) : (
        problem && (
          <p role="alert" className={css.problem}>
            {problem}
          </p>
        )
      )}
    </form>
  );
}

export const Field = ({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: ReactNode;
}) => (
  <label className={wide ? css.wide : undefined}>
    {label}
    {children}
  </label>
);

export function OwnerField({
  board,
  label,
  value,
}: {
  board: Board;
  label: string;
  value?: string | undefined;
}) {
  const list = useId();
  return (
    <Field label={label}>
      <input
        name="owner"
        required
        maxLength={128}
        defaultValue={value}
        list={list}
        placeholder="Agent or model name"
      />
      <datalist id={list}>
        {[...new Set(board.tasks.map((task) => task.owner))].map((owner) => (
          <option key={owner} value={owner} />
        ))}
      </datalist>
    </Field>
  );
}

export function ProgramForm({ board, busy, apply, onDone }: Common) {
  const { shown, key, draft } = useDraft({ title: board.title, capacity: board.capacity });
  return (
    <ActionForm
      key={key}
      label="Program settings"
      submit="Save program"
      busy={busy}
      draft={draft}
      apply={apply}
      onDone={onDone}
      hint="Running work continues if you lower the limit."
      action={(data) => ({
        type: "configure",
        title: read(data, "title"),
        capacity: Number(read(data, "capacity")),
      })}
    >
      <Field label="Program name">
        <input name="title" required maxLength={128} defaultValue={shown.title} />
      </Field>
      <Field label="Worker slots">
        <input
          name="capacity"
          type="number"
          required
          min={1}
          max={32}
          step={1}
          defaultValue={shown.capacity}
        />
      </Field>
    </ActionForm>
  );
}

export const WaveForm = ({ board, busy, apply, onDone }: Common) => (
  <ActionForm
    label="New wave"
    submit="Add wave"
    busy={busy}
    apply={apply}
    onDone={onDone}
    hint="Waves run in order. A wave opens when all earlier work is verified."
    action={(data) => ({ type: "wave", id: nextId("W", board.waves), title: read(data, "title") })}
  >
    <Field label="Wave name" wide>
      <input name="title" required maxLength={128} placeholder="Host contracts" />
    </Field>
  </ActionForm>
);

export function TaskForm(
  props: Common & {
    readonly waveId?: string | undefined;
    readonly task?: Task;
    readonly draft?: Draft;
  },
) {
  const { board, task: existing } = props;
  const [chosen, setChosen] = useState(existing?.waveId ?? props.waveId);
  const wave = (chosen && findWave(board, chosen)) || board.waves[0];
  if (!wave) return <p className={css.empty}>Add a wave first. Every task belongs to one.</p>;
  const candidates = board.waves
    .slice(0, board.waves.indexOf(wave) + 1)
    .flatMap(({ id }) => tasksIn(board, id))
    .filter(({ id }) => id !== existing?.id);
  return (
    <ActionForm
      label={existing ? `Edit ${existing.id}` : "New task"}
      submit={existing ? "Save task" : "Add task"}
      busy={props.busy}
      draft={props.draft}
      apply={props.apply}
      onDone={props.onDone}
      hint={existing ? "Only waiting tasks can be edited." : "Adding a task does not start it."}
      action={(data) => ({
        type: "task",
        id: existing?.id ?? nextId("T", board.tasks),
        waveId: wave.id,
        title: read(data, "title"),
        brief: read(data, "brief"),
        owner: read(data, "owner"),
        needs: data.getAll("needs").map(String),
      })}
    >
      <Field label="Task name">
        <input name="title" required maxLength={128} defaultValue={existing?.title} />
      </Field>
      <Field label="Wave">
        <select value={wave.id} onChange={(event) => setChosen(event.currentTarget.value)}>
          {board.waves.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </Field>
      <OwnerField board={board} label="Worker" value={existing?.owner} />
      <Field label="Brief" wide>
        <textarea
          name="brief"
          required
          maxLength={2048}
          rows={4}
          defaultValue={existing?.brief}
          placeholder="Scope, constraints and how to verify the result"
        />
      </Field>
      {candidates.length > 0 && (
        <fieldset className={css.wide}>
          <legend>Prerequisites (optional, up to 32)</legend>
          <div className={css.choices}>
            {candidates.map((task) => (
              <label key={task.id}>
                <input
                  type="checkbox"
                  name="needs"
                  value={task.id}
                  defaultChecked={existing?.needs.includes(task.id)}
                />
                <span className={css.mono}>{task.id}</span>
                <span className={css.clip}>{task.title}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </ActionForm>
  );
}

export function DispatchForm(props: Common & { readonly onReserved: (task: Task) => void }) {
  const { board } = props;
  const now = new Date().toISOString();
  const available = board.tasks.filter((task) => ready(board, task, now));
  const [chosen, setChosen] = useState(available[0]?.id ?? "");
  const task = available.find(({ id }) => id === chosen);
  // While busy, the task may be missing because this form just reserved it.
  const lost = chosen && !task && !props.busy ? `${chosen} is no longer available. ` : "";
  if (!available.length)
    return (
      <p className={css.empty}>
        {lost}
        {board.paused
          ? "New work is paused. Resume it to reserve a launch."
          : "No task is ready. Tasks need verified prerequisites, verified earlier waves and a free worker slot."}
      </p>
    );
  return (
    <ActionForm
      label="Dispatch work"
      submit="Reserve launch"
      busy={props.busy}
      disabled={!task}
      apply={props.apply}
      onDone={() => task && props.onReserved(task)}
      hint="Reserves a worker slot. Nothing runs until a T3 agent launches it and records a receipt."
      action={() => ({ type: "dispatch", taskId: task?.id ?? "" })}
    >
      <Field label="Ready task" wide>
        <select
          required
          value={task?.id ?? ""}
          onChange={(event) => setChosen(event.currentTarget.value)}
        >
          {!task && (
            <option value="" disabled>
              Choose a task
            </option>
          )}
          {available.map(({ id, title, owner }) => (
            <option key={id} value={id}>
              {id} · {title} · {owner}
            </option>
          ))}
        </select>
      </Field>
      {lost && (
        <p role="alert" className={`${css.problem} ${css.wide}`}>
          {lost}Someone else may have reserved it. Choose another task.
        </p>
      )}
    </ActionForm>
  );
}

function wallClock(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return "";
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ScheduleForm({ board, busy, apply }: Common) {
  const { shown, key, draft } = useDraft({ at: board.at });
  return <StartTime key={key} at={shown.at} busy={busy} draft={draft} apply={apply} />;
}

function StartTime({
  at,
  busy,
  draft,
  apply,
}: Omit<Common, "board"> & { readonly at: string | null; readonly draft: Draft }) {
  const [value, setValue] = useState(at ? wallClock(at) : "");
  const clear = async () => {
    if (await apply({ type: "schedule", at: null })) draft.onReset();
  };
  const date = new Date(value);
  const iso = Number.isNaN(date.valueOf()) ? undefined : date.toISOString();
  return (
    <ActionForm
      label="Program schedule"
      submit="Save start time"
      busy={busy}
      disabled={!iso}
      draft={draft}
      apply={apply}
      hint={
        iso && value ? <span className={css.mono}>{iso}</span> : "Choose a time in your time zone."
      }
      action={() => ({ type: "schedule", at: iso ?? null })}
    >
      <Field label="Start time">
        <input
          type="datetime-local"
          required
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
        />
      </Field>
      {at && (
        <button
          type="button"
          className={css.button}
          disabled={busy || draft.stale}
          onClick={() => void clear()}
        >
          <Icon name="close" />
          Clear schedule
        </button>
      )}
    </ActionForm>
  );
}
