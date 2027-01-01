import { useId, useState, type ReactNode } from "react";

import {
  acceptEffect,
  ago,
  blockers,
  clock,
  count,
  dependents,
  findWave,
  list,
  looks,
  madeBy,
  receiptFor,
  sentBack,
  verdict,
  waitingReason,
  type Receipt,
  type Survey,
} from "./board.ts";
import { runTitle } from "./coordinator.ts";
import css from "./foreman.module.css";
import { Icon, type IconName } from "./icons.tsx";
import type { Action, Artifact, Task } from "./model.ts";

/** What T3 can open from here. A page outside a thread can open only web links. */
export type Target =
  | { readonly kind: "thread"; readonly threadId: string }
  | { readonly kind: "artifact"; readonly item: Artifact; readonly threadId: string | undefined };
export interface Opener {
  readonly can: (target: Target) => boolean;
  readonly open: (target: Target) => void;
}
export type Send = (action: Action) => Promise<boolean>;

interface Shared {
  readonly view: Survey;
  readonly opener: Opener | undefined;
  readonly busy: boolean;
  readonly send: Send;
  readonly onSelect: (id: string) => void;
  readonly inThread: boolean;
  readonly run: Run | undefined;
}

const coarse = () => matchMedia("(pointer: coarse)").matches;

/** Starts Foreman in this chat. `state` outlives the button, so a second view never sends twice. */
export interface Run {
  readonly state: "ready" | "sending" | "sent" | "busy" | "failed";
  readonly start: () => void;
}

/** What the next run does, in words and on the button. Empty when it has nothing to do. */
function nextRun(view: Survey) {
  const { board, startable: starts, later } = view;
  const lost = view.withState("unsure").map(({ owner }) => owner);
  const wake = !board.paused && later !== null && !board.scheduleReceipt;
  const work = [
    lost.length > 0 && `check on ${list(lost)}`,
    starts.length > 0 && `start ${list(starts.map(({ title }) => `“${title}”`))}`,
    wake && "ask T3 to wake it at the start time",
  ].filter((one) => one !== false);
  const label =
    view.phase === "planned" && starts.length
      ? "Start the plan"
      : work.length > 1
        ? "Check and start"
        : lost.length
          ? `Check on ${list(lost)}`
          : wake
            ? "Set the wake-up"
            : starts.length === 1
              ? "Start it"
              : `Start ${count(starts.length, "task")}`;
  return { work: work.join(", then "), label };
}

const runNote = {
  sending: "Sending…",
  sent: "Foreman is working on it in this chat.",
  busy: "This chat's agent is busy. Try again when it finishes.",
  failed: "T3 did not send it.",
} as const;

/** One press where T3 lets a panel write in its chat. Elsewhere, where to send the message. */
function RunNext({
  view,
  run,
  inThread,
}: {
  readonly view: Survey;
  readonly run: Run | undefined;
  readonly inThread: boolean;
}) {
  const { work, label } = nextRun(view);
  if (!work) return null;
  if (!run)
    return (
      <p className={css.note}>
        <b>Agents start from a thread.</b> {inThread ? "In this one" : "Open one in this project"},
        choose <b>{runTitle}</b> from the {coarse() ? "+ menu" : "command palette"}. It will {work}.
      </p>
    );
  const waiting = run.state === "sending" || run.state === "sent";
  return (
    <div className={css.run}>
      <p className={css.note} role="status">
        {run.state === "ready" ? `Foreman will ${work}.` : runNote[run.state]}
      </p>
      <button type="button" className={css.button} disabled={waiting} onClick={run.start}>
        <Icon name={waiting ? "working" : "play"} />
        {label}
      </button>
    </div>
  );
}

const Fact = (props: {
  readonly icon: IconName;
  readonly label: string;
  readonly children: ReactNode;
}) => (
  <>
    <dt>
      <Icon name={props.icon} />
      {props.label}
    </dt>
    <dd>{props.children}</dd>
  </>
);

function TaskLink({
  task,
  view,
  onSelect,
}: Pick<Shared, "view" | "onSelect"> & { readonly task: Task }) {
  const state = view.state(task);
  return (
    <button
      type="button"
      className={css.link}
      data-tone={looks[state].tone}
      aria-label={`${task.title}, ${looks[state].label}`}
      onClick={() => onSelect(task.id)}
    >
      <Icon name={state} />
      <span>{task.title}</span>
    </button>
  );
}

const artifactLook = (item: Artifact): { icon: IconName; label: string; hint: string } => {
  switch (item.kind) {
    case "pull-request":
      return {
        icon: "pull",
        label: `${item.repository.split("/").at(-1)} #${item.number}`,
        hint: item.url,
      };
    case "file":
      return { icon: "file", label: item.path.split(/[\\/]/).at(-1) || item.path, hint: item.path };
    case "url":
      return { icon: "link", label: item.title, hint: item.url };
  }
};

function MadeLink(props: {
  readonly item: Artifact;
  readonly task: Task;
  readonly opener: Opener | undefined;
}) {
  const { item, opener } = props;
  const { icon, label, hint } = artifactLook(item);
  const target = { kind: "artifact", item, threadId: props.task.threadId } as const;
  const body = (
    <>
      <Icon name={icon} />
      <span>{label}</span>
    </>
  );
  if (opener?.can(target))
    return (
      <button type="button" className={css.link} title={hint} onClick={() => opener.open(target)}>
        {body}
      </button>
    );
  // Outside a thread, T3 has nowhere to open it beside.
  return (
    <span className={css.link} title={hint}>
      {body}
    </span>
  );
}

function ThreadLink({
  task,
  opener,
}: {
  readonly task: Task;
  readonly opener: Opener | undefined;
}) {
  if (!task.receipt) return <span className={css.dim}>No thread yet</span>;
  const target = task.threadId ? ({ kind: "thread", threadId: task.threadId } as const) : undefined;
  return target && opener?.can(target) ? (
    <button type="button" className={css.link} onClick={() => opener.open(target)}>
      <Icon name="chat" />
      <span>{task.owner}'s thread</span>
    </button>
  ) : (
    <span className={css.dim}>
      {opener ? "Open it from the chat that ran Foreman" : "Open Foreman beside a chat to read it"}
    </span>
  );
}

function Header(props: {
  readonly where: string;
  readonly title: string;
  readonly line: ReactNode;
}) {
  return (
    <header className={css.detailHead}>
      <p className={css.where}>{props.where}</p>
      <h2>{props.title}</h2>
      <p className={css.dim}>{props.line}</p>
    </header>
  );
}

const choices = [
  { accept: true, label: "Accept" },
  { accept: false, label: "Send back" },
] as const;

/** Nothing is chosen in advance, and nothing is sent before the second press. */
function Answer(props: {
  readonly view: Survey;
  readonly task: Task;
  readonly busy: boolean;
  readonly send: Send;
  readonly onSent: (receipt: Receipt) => void;
}) {
  const { view, task, busy } = props;
  const [picked, setPicked] = useState<boolean>();
  const [reason, setReason] = useState("");
  const label = useId();
  const missing = picked === false && !reason.trim();
  const choice = choices.find(({ accept }) => accept === picked);

  async function confirm() {
    if (picked === undefined) return;
    const receipt = receiptFor(view.board, task, picked);
    if (await props.send(verdict(task, picked, reason))) props.onSent(receipt);
  }
  return (
    <form
      className={css.foot}
      aria-label={`Answer ${task.owner}`}
      onSubmit={(event) => {
        event.preventDefault();
        void confirm();
      }}
    >
      <div className={css.cards}>
        {choices.map(({ accept, label: name }) => (
          <button
            key={name}
            type="button"
            className={css.card}
            aria-pressed={picked === accept}
            disabled={busy}
            onClick={() => setPicked(picked === accept ? undefined : accept)}
          >
            <b>{name}</b>
            <small>
              {accept
                ? acceptEffect(view.board, task)
                : `Needs a reason. ${task.owner} gets it with the next attempt.`}
            </small>
          </button>
        ))}
      </div>
      {picked !== undefined && (
        <textarea
          rows={2}
          maxLength={2048}
          aria-labelledby={label}
          placeholder={picked ? "Add a note, if you like" : "What has to change"}
          value={reason}
          disabled={busy}
          onChange={(event) => setReason(event.target.value)}
        />
      )}
      <div className={css.confirm} aria-live="polite">
        <span id={label}>
          {choice ? (
            missing ? (
              "Needs a reason."
            ) : (
              <>
                {busy ? "Sending " : "Answer "}
                <b>{choice.label}</b>
                {busy ? "…" : "?"}
              </>
            )
          ) : (
            <span className={css.hint}>Nothing is sent until you confirm.</span>
          )}
        </span>
        {choice && (
          <>
            <button
              type="button"
              className={css.button}
              data-kind="quiet"
              disabled={busy}
              onClick={() => setPicked(undefined)}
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
          </>
        )}
      </div>
    </form>
  );
}

const nextLabel = (task: Task) =>
  task.status === "review" ? `${task.owner}'s result` : `${task.owner} may not have started`;

export function TaskDetail(
  props: Shared & {
    readonly task: Task;
    readonly receipt: Receipt | undefined;
    readonly onSent: (receipt: Receipt) => void;
    readonly onClose: () => void;
  },
) {
  const { view, task, opener, receipt, onSelect } = props;
  const { board, now, needs } = view;
  const state = view.state(task);
  const look = looks[state];
  const place = needs.indexOf(task);
  const next = needs[(place + 1) % Math.max(1, needs.length)];
  const after = dependents(board, task.id);
  const before = board.tasks.filter(({ id }) => task.needs.includes(id));
  const { earlier } = blockers(board, task);
  const returned = sentBack(task);
  const age = task.since ? ` · ${ago(task.since, now)}` : "";
  const reported = task.status === "review" || task.status === "accepted";
  const question =
    state === "result"
      ? `${task.owner} says this is finished. Accept it?`
      : state === "unsure"
        ? task.claim
          ? `T3 never confirmed that ${task.owner} started, so the agent may or may not be working.`
          : `A place is held for ${task.owner}, but nobody has started the agent.`
        : undefined;
  const line = { ...props, view };
  return (
    <>
      <div className={css.detailTop}>
        {place >= 0 ? (
          <>
            <span>
              <b>Needs you</b>
              {needs.length > 1 && ` · ${place + 1} of ${needs.length}`}
            </span>
            {next && next !== task && (
              <button
                type="button"
                className={css.button}
                data-kind="quiet"
                onClick={() => onSelect(next.id)}
              >
                Next
                <Icon name="chevron" />
              </button>
            )}
          </>
        ) : (
          <button type="button" className={css.button} data-kind="quiet" onClick={props.onClose}>
            <Icon name={needs.length ? "back" : "close"} />
            {needs.length ? `Needs you (${needs.length})` : "Close"}
          </button>
        )}
      </div>
      <div className={css.detailBody}>
        <Header
          where={`${board.title} › ${findWave(board, task.waveId)?.title ?? ""}`}
          title={task.title}
          line={`${task.owner} · ${"why" in look ? look.why : look.label.toLowerCase()}${age}`}
        />
        {question && <p className={css.question}>{question}</p>}
        {(state === "unsure" || (state === "queued" && view.startable.length > 0)) && (
          <RunNext {...props} />
        )}
        {reported && (
          <section aria-label="Result">
            <h3>Result</h3>
            <p className={css.prose}>{task.evidence ?? "No result was recorded."}</p>
          </section>
        )}
        {returned && (
          <p className={css.note}>
            Sent back {ago(returned.at, now)}: “{returned.reason}”
          </p>
        )}
        <dl className={css.facts}>
          {(state === "queued" || state === "waiting") && (
            <Fact icon="queued" label="Starts">
              {waitingReason(view, task, (iso) => clock(iso, now))}
            </Fact>
          )}
          <Fact icon="chat" label="Thread">
            <ThreadLink task={task} opener={opener} />
          </Fact>
          {reported && (
            <Fact icon="link" label="Backed by">
              {task.made?.length ? (
                task.made.map((item, index) => (
                  <MadeLink key={index} item={item} task={task} opener={opener} />
                ))
              ) : (
                <span className={css.dim}>No pull request or file</span>
              )}
            </Fact>
          )}
          <Fact icon="back" label="Needs">
            {before.map((other) => (
              <TaskLink key={other.id} {...line} task={other} />
            ))}
            {!before.length && (
              <span className={css.dim}>
                {earlier.length ? "Everything in earlier stages" : "Nothing"}
              </span>
            )}
          </Fact>
          <Fact icon="chevron" label="Unlocks">
            {after.map((other) => (
              <TaskLink key={other.id} {...line} task={other} />
            ))}
            {!after.length && <span className={css.dim}>Nothing by itself</span>}
          </Fact>
        </dl>
        <details className={css.section}>
          <summary>
            Brief
            <Icon name="chevron" />
          </summary>
          <p className={css.prose}>{task.brief}</p>
        </details>
      </div>
      {receipt ? (
        <div className={css.foot} role="status">
          <p className={css.receipt}>
            <Icon name="done" />
            <span>
              <b>{receipt.title}</b> {receipt.text}
            </span>
          </p>
          {needs[0] ? (
            <button type="button" className={css.button} onClick={() => onSelect(needs[0]!.id)}>
              Next: {nextLabel(needs[0])}
              <Icon name="chevron" />
            </button>
          ) : (
            <p className={css.note}>Nothing else waits on you.</p>
          )}
          {state === "done" && <RunNext {...props} />}
        </div>
      ) : (
        state === "result" && <Answer key={`${task.id} ${task.attempt}`} {...props} />
      )}
    </>
  );
}

const hour = 60 * 60_000;
/** In an hour, and the next six in the evening and nine tomorrow morning on this device's clock. */
function laterTimes(now: string) {
  const at = (days: number, hours: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(hours, 0, 0, 0);
    return date.getTime();
  };
  const start = Date.parse(now);
  return [start + hour, at(at(0, 18) > start + hour ? 0 : 1, 18), at(1, 9)]
    .toSorted((a, b) => a - b)
    .map((time) => new Date(time).toISOString());
}

export function PaceDetail(
  props: Pick<Shared, "view" | "busy" | "send" | "run" | "inThread"> & {
    readonly onClose: () => void;
  },
) {
  const { view, busy, send } = props;
  const { board, now, queued, later } = view;
  const working = board.capacity - view.free;
  const size = (capacity: number) => send({ type: "configure", title: board.title, capacity });
  return (
    <>
      <div className={css.detailTop}>
        <button type="button" className={css.button} data-kind="quiet" onClick={props.onClose}>
          <Icon name="close" />
          Close
        </button>
      </div>
      <div className={css.detailBody}>
        <Header
          where={board.title}
          title="Starting work"
          line={
            board.paused
              ? "Paused"
              : later
                ? `Starts ${clock(later, now)}`
                : `${queued.length} queued · ${working} of ${board.capacity} agents busy`
          }
        />
        <div className={css.setting}>
          <span>
            <b>{board.paused ? "New work is paused" : "New work can start"}</b>
            <small>Agents that already started keep working.</small>
          </span>
          <button
            type="button"
            className={css.button}
            disabled={busy}
            onClick={() => void send({ type: "pause", paused: !board.paused })}
          >
            <Icon name={board.paused ? "play" : "pause"} />
            {board.paused ? "Resume" : "Pause"}
          </button>
        </div>
        <div className={css.setting}>
          <span>
            <b>{count(board.capacity, "agent")} at once</b>
            <small>More finish sooner and use more of your plan.</small>
          </span>
          <span className={css.stepper} role="group" aria-label="Agents at once">
            <button
              type="button"
              aria-label="Fewer agents"
              disabled={busy || board.capacity <= 1}
              onClick={() => void size(board.capacity - 1)}
            >
              <Icon name="minus" />
            </button>
            <button
              type="button"
              aria-label="More agents"
              disabled={busy || board.capacity >= 32}
              onClick={() => void size(board.capacity + 1)}
            >
              <Icon name="plus" />
            </button>
          </span>
        </div>
        <section aria-label="Start later">
          <h3>Start later</h3>
          <div className={css.times}>
            {laterTimes(now).map((at, index) => (
              <button
                key={index}
                type="button"
                className={css.button}
                disabled={busy}
                onClick={() => void send({ type: "schedule", at })}
              >
                {index ? clock(at, now) : "In 1 hour"}
              </button>
            ))}
            {board.at && (
              <button
                type="button"
                className={css.button}
                data-kind="quiet"
                disabled={busy}
                onClick={() => void send({ type: "schedule", at: null })}
              >
                Clear
              </button>
            )}
          </div>
          <p className={css.note}>
            {later
              ? board.scheduleReceipt
                ? `T3 wakes Foreman ${clock(later, now)}.`
                : `Nothing starts before ${clock(later, now)}. T3 has no wake-up for it yet, and ${runTitle} sets one.`
              : "Queued work waits until the time you pick."}
          </p>
        </section>
        <RunNext {...props} />
      </div>
    </>
  );
}

/** Shown when no task is chosen: the plan, the calm, or the end. */
export function Overview(props: Shared) {
  const { view, opener, onSelect } = props;
  const { board, now, phase, queued } = view;
  const working = view.withState("working", "starting");
  if (phase === "done") {
    const made = madeBy(board);
    return (
      <>
        <div className={css.detailBody}>
          <Header
            where={board.title}
            title="Everything is done"
            line={count(board.tasks.length, "task")}
          />
          <section aria-label="What was made">
            <h3>What was made</h3>
            {made.length ? (
              <div className={css.times}>
                {made.map(({ item, task }, index) => (
                  <MadeLink key={index} item={item} task={task} opener={opener} />
                ))}
              </div>
            ) : (
              <p className={css.note}>
                No pull request or file was recorded. Open a task to read its result.
              </p>
            )}
          </section>
          <p className={css.note}>
            <b>What next?</b> Describe it in a thread and Foreman plans it.
          </p>
        </div>
      </>
    );
  }
  if (phase === "planned")
    return (
      <>
        <div className={css.detailBody}>
          <Header
            where={board.title}
            title="Plan ready"
            line={`${count(board.tasks.length, "task")} in ${count(board.waves.length, "stage")}`}
          />
          <dl className={css.facts}>
            <Fact icon="user" label="At once">
              Up to {count(board.capacity, "agent")}
            </Fact>
            <Fact icon="play" label="First">
              {queued.slice(0, board.capacity).map((task) => (
                <TaskLink key={task.id} {...props} task={task} />
              ))}
            </Fact>
            <Fact icon="chat" label="Change it">
              <span className={css.dim}>Say what to change in a thread</span>
            </Fact>
          </dl>
          <RunNext {...props} />
        </div>
      </>
    );
  return (
    <>
      <div className={css.detailBody}>
        <div className={css.calm}>
          <Icon name="done" />
          <b>Nothing here waits on you</b>
          <p>
            {board.paused && "New work is paused. "}
            {working.length
              ? "You are asked when an agent reports."
              : queued.length
                ? `${queued.length} queued and nobody is working.`
                : "Nobody is working."}
          </p>
        </div>
        {working.map((task) => (
          <button
            key={task.id}
            type="button"
            className={css.row}
            data-tone="info"
            onClick={() => onSelect(task.id)}
          >
            <Icon name={view.state(task)} />
            <span>
              {task.owner} <small>· {task.title}</small>
            </span>
            <small>{task.since && ago(task.since, now)}</small>
          </button>
        ))}
        <RunNext {...props} />
      </div>
    </>
  );
}
