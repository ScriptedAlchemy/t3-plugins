import { useState, type ReactNode } from "react";

import { dependents, downstreamCount, findWave, localTime, waitingReason } from "./board.ts";
import { ActionForm, Field, OwnerField, read, TaskForm, useDraft, type Apply } from "./forms.tsx";
import type { Board, Task } from "./model.ts";
import { Claim, Icon, Prompt, RunHint, State, Time } from "./parts.tsx";
import { ready } from "./rules.ts";
import css from "./foreman.module.css";

export type Commands = {
  readonly board: Board;
  readonly busy: boolean;
  readonly apply: Apply;
  readonly handoff: (task?: Task) => string;
};

const Evidence = ({ text }: { readonly text: string }) => (
  <>
    <h3>Reported evidence</h3>
    <p className={css.prose}>{text}</p>
  </>
);

function Replace({ board, busy, apply, task }: Commands & { readonly task: Task }) {
  return (
    <details>
      <summary>Replace worker</summary>
      <ActionForm
        label={`Replace worker on ${task.id}`}
        submit="Replace and requeue"
        busy={busy}
        apply={apply}
        hint="This does not stop the current T3 thread. Stop it there first. Late results stay in history."
        action={(data) => ({
          type: "replace",
          taskId: task.id,
          attempt: task.attempt,
          owner: read(data, "owner"),
          reason: read(data, "reason"),
        })}
      >
        <OwnerField board={board} label="Next worker" />
        <Field label="Reason">
          <input name="reason" required maxLength={2048} />
        </Field>
      </ActionForm>
    </details>
  );
}

function EditTask({ board, busy, apply, task }: Commands & { readonly task: Task }) {
  const [open, setOpen] = useState(false);
  const { shown, key, dirty, draft } = useDraft(task);
  // Unsaved entries stay on screen even if someone dispatches the task.
  if (task.status !== "waiting" && !dirty) return null;
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Edit task</summary>
      {(open || dirty) && (
        <TaskForm key={key} board={board} busy={busy} apply={apply} task={shown} draft={draft} />
      )}
    </details>
  );
}

function Step(props: Commands & { readonly task: Task }) {
  const { board, busy, apply, task } = props;
  const attempt = { taskId: task.id, attempt: task.attempt };
  switch (task.status) {
    case "waiting": {
      const open = ready(board, task, new Date().toISOString());
      return (
        <div className={css.actionbar}>
          <p>
            {open
              ? "Ready. This reserves a slot. An agent launches the work from a thread."
              : waitingReason(board, task, localTime)}
          </p>
          <button
            type="button"
            className={css.primary}
            disabled={busy || !open}
            onClick={() => void apply({ type: "dispatch", taskId: task.id })}
          >
            Reserve launch
          </button>
        </div>
      );
    }
    case "unconfirmed":
      return (
        <>
          {task.claim ? (
            <p className={css.hint}>
              Thread <span className={css.mono}>{task.claim.threadId}</span> claimed this launch, so
              the worker may already be running. Check that thread and record its receipt. Do not
              launch this attempt again.
            </p>
          ) : (
            <Prompt text={props.handoff(task)}>
              A slot is reserved and nothing has launched yet. <RunHint />
            </Prompt>
          )}
          <details>
            <summary>Record a receipt</summary>
            <ActionForm
              label={`Record receipt for ${task.id}`}
              submit="Record receipt"
              busy={busy}
              apply={apply}
              hint="Enter the ID that T3 returned. Foreman does not verify it."
              action={(data) => ({ type: "link", ...attempt, receipt: read(data, "receipt") })}
            >
              <Field label="T3 receipt" wide>
                <input name="receipt" required maxLength={512} placeholder="Thread or task ID" />
              </Field>
            </ActionForm>
          </details>
          <Replace {...props} />
        </>
      );
    case "running":
      return (
        <>
          <p className={css.hint}>
            A user or agent supplied this receipt. Foreman has not verified it. Check progress in
            the T3 thread.
          </p>
          <ActionForm
            label={`Report result for ${task.id}`}
            submit="Send to review"
            busy={busy}
            apply={apply}
            hint="An independent reviewer decides whether this is enough."
            action={(data) => ({ type: "report", ...attempt, evidence: read(data, "evidence") })}
          >
            <Field label="Evidence" wide>
              <textarea
                name="evidence"
                required
                maxLength={2048}
                rows={3}
                placeholder="Revision, checks run and their results"
              />
            </Field>
          </ActionForm>
          <Replace {...props} />
        </>
      );
    case "review":
      return (
        <>
          <Evidence text={task.evidence ?? "No evidence recorded."} />
          <ActionForm
            label={`Review ${task.id}`}
            submit="Record verdict"
            busy={busy}
            apply={apply}
            hint={`The reviewer cannot be ${task.owner}. A rejection returns the task to waiting.`}
            action={(data) => ({
              type: "verify",
              ...attempt,
              reviewer: read(data, "reviewer"),
              decision: read(data, "decision") === "accept" ? "accept" : "reject",
              reason: read(data, "reason"),
            })}
          >
            <Field label="Reviewer">
              <input name="reviewer" required maxLength={128} />
            </Field>
            <Field label="Verdict">
              <select name="decision" required defaultValue="">
                <option value="" disabled>
                  Choose a verdict
                </option>
                <option value="accept">Accept</option>
                <option value="reject">Reject</option>
              </select>
            </Field>
            <Field label="Reason" wide>
              <textarea name="reason" required maxLength={2048} rows={2} />
            </Field>
          </ActionForm>
          <Replace {...props} />
        </>
      );
    case "accepted":
      return <Evidence text={task.evidence ?? "No evidence recorded."} />;
  }
}

export function TaskDetail(
  props: Commands & { readonly task: Task; readonly children?: ReactNode },
) {
  const { board, task } = props;
  const direct = dependents(board, task.id).length;
  const all = downstreamCount(board, task.id);
  const { verdict, priorReceipts } = task;
  return (
    <section className={css.panel} aria-label={`Task ${task.id}`}>
      <div className={css.line}>
        <h2>
          <span className={css.mono}>{task.id}</span> {task.title}
        </h2>
        <State board={board} task={task} />
      </div>
      <div className={css.facts}>
        <span className={css.who}>
          <Icon name="agents" />
          {task.owner}
        </span>
        <span>{findWave(board, task.waveId)?.title}</span>
        {task.attempt > 0 && <span>Attempt {task.attempt}</span>}
        {task.receipt && (
          <span>
            Unverified receipt <span className={css.mono}>{task.receipt}</span>
          </span>
        )}
        {task.claim && <Claim claim={task.claim} />}
        {all > 0 && (
          <span>
            {direct} direct {direct === 1 ? "dependent" : "dependents"}
            {all > direct && `, ${all} downstream`}
          </span>
        )}
      </div>
      <p className={css.prose}>{task.brief}</p>
      {verdict && (
        <p className={css.verdict}>
          {verdict.reviewer} {verdict.decision === "accept" ? "accepted" : "rejected"} attempt{" "}
          {verdict.attempt}: {verdict.reason} · <Time iso={verdict.at} />
        </p>
      )}
      {priorReceipts && priorReceipts.length > 0 && (
        <details>
          <summary>Earlier receipts ({priorReceipts.length})</summary>
          <p className={css.hint}>
            These threads may still be running. Check them in T3 before starting more work.
          </p>
          <p className={`${css.prose} ${css.mono}`}>{priorReceipts.join("\n")}</p>
        </details>
      )}
      <Step key={`${task.id}:${task.attempt}:${task.status}`} {...props} />
      <EditTask key={`edit:${task.id}`} {...props} />
      <div className={css.ops}>{props.children}</div>
    </section>
  );
}
