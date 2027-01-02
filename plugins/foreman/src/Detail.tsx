import { useState, type ReactNode } from "react";

import {
  ago,
  clock,
  count,
  decidedBy,
  dependents,
  findWave,
  looks,
  madeBy,
  shortSha,
  stopReason,
  type Survey,
} from "./board.ts";
import { cardFor, redoCard } from "./choices.ts";
import { runTitle } from "./coordinator.ts";
import { Decide } from "./Decide.tsx";
import css from "./foreman.module.css";
import { Icon, type IconName } from "./icons.tsx";
import type { Artifact, Task } from "./model.ts";
import type { Going } from "./run.ts";

/** T3 has no view of a single commit. */
type Openable = Exclude<Artifact, { readonly kind: "commit" }>;
/** What T3 can open from here. A page outside a thread can open only web links. */
export type Target =
  | { readonly kind: "thread"; readonly threadId: string }
  | { readonly kind: "artifact"; readonly item: Openable; readonly threadId: string | undefined };
export interface Opener {
  readonly can: (target: Target) => boolean;
  readonly open: (target: Target) => void;
}

/** Where this map stands towards the plan. Only the thread that runs it can be sent on from here. */
export type Place = "runs" | "free" | "other" | "worker" | "nowhere";

export interface Shared {
  readonly view: Survey;
  readonly opener: Opener | undefined;
  readonly busy: boolean;
  readonly going: Going;
  readonly place: Place;
  /** The chat the map sits beside. */
  readonly threadId: string | undefined;
  readonly onSelect: (id: string) => void;
}

const coarse = () => matchMedia("(pointer: coarse)").matches;

/** The one press that gets a plan going, or going again. The first line says where that happens. */
function Go(props: Shared & { readonly label: string; readonly primary?: boolean }) {
  const { view, opener, busy, going, place, threadId, label } = props;
  const runs = view.board.coordinator?.threadId;
  const target = runs === undefined ? undefined : ({ kind: "thread", threadId: runs } as const);
  const open = place !== "runs" && target && opener?.can(target) && (
    <button type="button" className={css.button} onClick={() => opener.open(target)}>
      Open that thread
    </button>
  );
  if (going.waiting)
    return (
      <div className={css.foot}>
        <p className={css.say} role="status">
          <Icon name="clock" />
          <span>Goes on when this chat is free.</span>
        </p>
      </div>
    );
  return (
    <div className={css.foot}>
      {place === "other" && (
        <p className={css.say}>
          Another thread runs this plan. If you go on here, this one takes over.
        </p>
      )}
      {place === "worker" && (
        <p className={css.say}>This thread did work for the plan. Go on in the one that runs it.</p>
      )}
      {place === "nowhere" && (
        <p className={css.say}>
          Choose <b>{runTitle}</b> from the {coarse() ? "+ menu" : "command palette"} in{" "}
          {runs ? "the thread that runs the plan" : "a thread of this project"}.
        </p>
      )}
      <div className={css.confirm} data-start>
        {(place === "runs" || place === "free" || place === "other") && (
          <button
            type="button"
            className={css.button}
            data-kind="primary"
            disabled={busy}
            onClick={() => void going.act({ type: "start", threadId: threadId! })}
          >
            <Icon name="play" />
            {label}
          </button>
        )}
        {open}
      </div>
    </div>
  );
}

/** What follows by itself once the person has answered. */
const then = ({ view, place }: Pick<Shared, "view" | "place">) => {
  if (view.board.paused) return "New work starts after you resume.";
  if (view.board.coordinator?.halted) return "Foreman stays stopped until you continue.";
  return place === "runs"
    ? "Foreman goes on by itself."
    : "It is saved for the thread that runs the plan.";
};

export interface Receipt {
  /** What the person did, such as "Accepted". */
  readonly past: string;
  readonly title: string;
}
/** What the last answer did. It names the past, so it stays true while the board moves on. */
export const Sent = ({ receipt, going }: { readonly receipt: Receipt; readonly going: Going }) => (
  <p className={css.receipt} role="status">
    <Icon name="done" />
    <span>
      <b>{receipt.past}</b>: “{receipt.title}”.
      {going.waiting && " Foreman goes on when this chat is free."}
    </span>
  </p>
);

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
    case "commit":
      return { icon: "commit", label: `${item.title} · ${shortSha(item)}`, hint: item.sha };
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
  const { progress } = props.task;
  const threadId = "threadId" in progress ? progress.threadId : undefined;
  const target =
    item.kind === "commit" ? undefined : ({ kind: "artifact", item, threadId } as const);
  const body = (
    <>
      <Icon name={icon} />
      <span>{label}</span>
    </>
  );
  if (target && opener?.can(target))
    return (
      <button type="button" className={css.link} title={hint} onClick={() => opener.open(target)}>
        {body}
      </button>
    );
  // Outside a thread, T3 has nowhere to open anything beside.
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
  const { progress } = task;
  const threadId = "threadId" in progress ? progress.threadId : undefined;
  if (!threadId) return <span className={css.dim}>No thread yet</span>;
  const target = { kind: "thread", threadId } as const;
  return opener?.can(target) ? (
    <button type="button" className={css.link} onClick={() => opener.open(target)}>
      <Icon name="chat" />
      <span>Open thread</span>
    </button>
  ) : (
    <span className={css.dim}>
      {opener
        ? "Open it from the chat that runs the plan"
        : "Open Foreman beside a chat to read it"}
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

const Words = ({ title, text }: { readonly title: string; readonly text: string | undefined }) =>
  text ? (
    <section aria-label={title}>
      <h3>{title}</h3>
      <p className={css.prose}>{text}</p>
    </section>
  ) : null;

export function TaskDetail(
  props: Shared & {
    readonly task: Task;
    /** A phone first shows a task under the map, then over it. Other screens have room for both. */
    readonly size: "peek" | "full" | undefined;
    readonly onSize: () => void;
    readonly onSent: (past: string) => void;
    readonly onClose: () => void;
  },
) {
  const { view, task, opener, going, size, onSize, onSelect } = props;
  const { board, now, questions } = view;
  const [again, setAgain] = useState(false);
  const { progress, decision, question } = task;
  const card = cardFor(board, task);
  const place = questions.indexOf(task);
  const next = questions[(place + 1) % Math.max(1, questions.length)];
  const after = dependents(board, task.id);
  const before = board.tasks.filter(({ id }) => task.needs.includes(id));
  const result = progress.is === "reported" || progress.is === "done" ? progress : undefined;
  const done = progress.is === "done" ? decision : undefined;
  const back = decision && !decision.accepted ? decision : undefined;
  const answer = question?.answer;
  const line = [looks[view.state(task)].label, view.detail(task)].filter(Boolean).join(" · ");
  const peek = size === "peek";
  return (
    <>
      <div className={css.detailTop}>
        {size === "full" && (
          <button type="button" className={css.button} data-kind="quiet" onClick={onSize}>
            <Icon name="back" />
            Map
          </button>
        )}
        {card ? (
          <span>
            <b>Needs you</b>
            {questions.length > 1 && ` · ${place + 1} of ${questions.length}`}
          </span>
        ) : (
          size !== "full" && (
            <button type="button" className={css.button} data-kind="quiet" onClick={props.onClose}>
              <Icon name={view.needs ? "back" : "close"} />
              {view.needs ? `Needs you (${view.needs})` : "Close"}
            </button>
          )
        )}
        {card && next && next !== task ? (
          <button
            type="button"
            className={css.button}
            data-kind="quiet"
            onClick={() => onSelect(next.id)}
          >
            Next
            <Icon name="chevron" />
          </button>
        ) : (
          peek &&
          !card && (
            <button type="button" className={css.button} data-kind="quiet" onClick={onSize}>
              Show more
            </button>
          )
        )}
      </div>
      <div className={css.detailBody}>
        <Header
          where={`${board.title} › ${findWave(board, task.waveId)?.title ?? ""}`}
          title={card?.title ?? task.title}
          line={
            card ? (
              `About “${task.title}”`
            ) : (
              <>
                {line} · <span title={task.owner}>{view.name(task)}</span>
              </>
            )
          }
        />
        {card && <p className={css.note}>{card.why}</p>}
        <Words title="More about it" text={card?.context} />
        <Words title={done ? "Result" : "What the worker reports"} text={result?.evidence} />
        <Words title="What was checked" text={done?.checked} />
        <Words title="Not tested" text={done?.untested} />
        {answer && (
          <Words
            title={answer.relayed ? "You said in the thread" : "You answered"}
            text={[answer.choice, answer.note].filter(Boolean).join(". ")}
          />
        )}
        {back && (
          <p className={css.note}>
            Came back {ago(back.at, now)}: “{back.reason}”
          </p>
        )}
        <dl className={css.facts}>
          {done && (
            <Fact icon="user" label="Accepted">
              {decidedBy(task)}
            </Fact>
          )}
          {task.allowed && (
            <Fact icon="alert" label="Allowed">
              {task.outside}
            </Fact>
          )}
          {progress.is !== "todo" && (
            <Fact icon="chat" label="Thread">
              <ThreadLink task={task} opener={opener} />
            </Fact>
          )}
          {result?.made?.length ? (
            <Fact icon="link" label="Made">
              {result.made.map((item, index) => (
                <MadeLink key={index} item={item} task={task} opener={opener} />
              ))}
            </Fact>
          ) : null}
          {before.length > 0 && (
            <Fact icon="back" label="Needs">
              {before.map((other) => (
                <TaskLink key={other.id} {...props} task={other} />
              ))}
            </Fact>
          )}
          {after.length > 0 && (
            <Fact icon="chevron" label="Unlocks">
              {after.map((other) => (
                <TaskLink key={other.id} {...props} task={other} />
              ))}
            </Fact>
          )}
        </dl>
        <details className={css.section}>
          <summary>
            Brief
            <Icon name="chevron" />
          </summary>
          <p className={css.prose}>{task.brief}</p>
        </details>
      </div>
      {card ? (
        <>
          <Decide
            key={`${task.attempt} ${card.title}`}
            {...props}
            act={going.act}
            choices={card.choices}
            then={then(props)}
            hidden={peek}
          />
          {/* Reading comes first. A phone has no room for a result and its answers under the map. */}
          {peek && (
            <div className={css.foot}>
              <button type="button" className={css.button} data-kind="primary" onClick={onSize}>
                Read and answer
              </button>
            </div>
          )}
        </>
      ) : (
        result &&
        !peek &&
        (again ? (
          <Decide
            {...props}
            act={going.act}
            choices={[redoCard(board, task)]}
            then={then(props)}
            onCancel={() => setAgain(false)}
          />
        ) : (
          <div className={css.foot}>
            <button type="button" className={css.button} onClick={() => setAgain(true)}>
              <Icon name="redo" />
              Do it again
            </button>
          </div>
        ))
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

/** What the person may set for the whole plan. */
export function Options(props: Shared & { readonly onClose: () => void }) {
  const { view, busy, going } = props;
  const { board, now } = view;
  const act = (action: Parameters<Going["act"]>[0]) => () => void going.act(action);
  const size = (capacity: number) => act({ type: "configure", title: board.title, capacity });
  const later = board.at !== null && Date.parse(board.at) > Date.parse(now) ? board.at : null;
  return (
    <>
      <div className={css.detailTop}>
        <button type="button" className={css.button} data-kind="quiet" onClick={props.onClose}>
          <Icon name="close" />
          Close
        </button>
      </div>
      <div className={css.detailBody}>
        <Header where={board.title} title="Options" line="For this plan" />
        <div className={css.setting}>
          <span>
            <b>{board.paused ? "New work is paused" : "New work can start"}</b>
            <small>Agents that already started keep working.</small>
          </span>
          <button
            type="button"
            className={css.button}
            disabled={busy}
            onClick={act({ type: "pause", paused: !board.paused })}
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
              onClick={size(board.capacity - 1)}
            >
              <Icon name="minus" />
            </button>
            <button
              type="button"
              aria-label="More agents"
              disabled={busy || board.capacity >= 32}
              onClick={size(board.capacity + 1)}
            >
              <Icon name="plus" />
            </button>
          </span>
        </div>
        <div className={css.setting}>
          <span>
            <b>{board.reviews ? "You check every result" : "Foreman checks the results"}</b>
            <small>
              {board.reviews
                ? "Each one waits for you."
                : "You are asked only what it cannot settle."}
            </small>
          </span>
          <button
            type="button"
            className={css.button}
            disabled={busy}
            onClick={act({ type: "reviews", by: board.reviews ? "coordinator" : "user" })}
          >
            {board.reviews ? "Let Foreman check" : "Check them myself"}
          </button>
        </div>
        <section aria-label="Start later">
          <h3>{later ? `Starts ${clock(later, now)}` : "Start later"}</h3>
          <div className={css.times}>
            {laterTimes(now).map((at, index) => (
              <button
                key={index}
                type="button"
                className={css.button}
                disabled={busy}
                onClick={act({ type: "schedule", at })}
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
                onClick={act({ type: "schedule", at: null })}
              >
                Clear
              </button>
            )}
          </div>
        </section>
      </div>
    </>
  );
}

/** Shown when no task is chosen: how the plan stands, and the one press that moves it. */
export function Overview(props: Shared) {
  const { view, opener, going, onSelect, threadId } = props;
  const { board, now, phase, left } = view;
  const tasks = count(board.tasks.length, "task");
  const size = `${tasks} in ${count(board.waves.length, "stage")}`;
  const thread = threadId ? "the thread" : "a thread";
  if (phase === "stopped" || (going.refused && phase !== "done"))
    return (
      <>
        <div className={css.detailBody}>
          <Header
            where={board.title}
            title={board.going ? "Foreman stopped with work left" : "The plan was not finished"}
            line={stopReason(board, going.refused)}
          />
          {board.going && left.length > 0 && (
            <dl className={css.facts}>
              <Fact icon="clock" label="Left">
                {[...new Set(left.flatMap((item) => ("taskId" in item ? [item.taskId] : [])))]
                  .slice(0, 4)
                  .flatMap((id) => board.tasks.filter((task) => task.id === id))
                  .map((task) => (
                    <TaskLink key={task.id} {...props} task={task} />
                  ))}
              </Fact>
            </dl>
          )}
        </div>
        <Go {...props} label="Continue" />
      </>
    );
  if (phase === "done") {
    const made = madeBy(board);
    const untested = board.tasks.filter(({ decision }) => decision?.untested);
    return (
      <div className={css.detailBody}>
        <Header where={board.title} title="Everything is done" line={tasks} />
        {made.length > 0 && (
          <section aria-label="What was made">
            <h3>What was made</h3>
            <div className={css.times}>
              {made.map(({ item, task }, index) => (
                <MadeLink key={index} item={item} task={task} opener={opener} />
              ))}
            </div>
          </section>
        )}
        {untested.length > 0 && (
          <section aria-label="Not tested">
            <h3>Not tested</h3>
            {untested.map((task) => (
              <p key={task.id} className={css.untested}>
                {task.decision?.untested} <TaskLink {...props} task={task} />
              </p>
            ))}
          </section>
        )}
        <p className={css.note}>
          <b>Not right?</b> Open a task and choose Do it again. For something new, ask in {thread}.
        </p>
      </div>
    );
  }
  if (phase === "planning")
    return (
      <div className={css.detailBody}>
        <Header where={board.title} title="Making a plan" line={`${size} so far`} />
        <p className={css.say} role="status">
          <Icon name="working" />
          <span>Tasks appear as the agent adds them. You can start once the plan is complete.</span>
        </p>
      </div>
    );
  if (phase === "ready") {
    const outside = board.tasks.filter((task) => task.outside && !task.allowed);
    return (
      <>
        <div className={css.detailBody}>
          <Header where={board.title} title="Plan ready" line={size} />
          <dl className={css.facts}>
            <Fact icon="user" label="Agents">
              {view.agents.length === 1 && `${view.agents[0]}, `}up to {board.capacity} at once
            </Fact>
            <Fact icon="play" label="First">
              {view.next.map((task) => (
                <TaskLink key={task.id} {...props} task={task} />
              ))}
            </Fact>
            {outside.length > 0 && (
              <Fact icon="alert" label="Asks you">
                {outside.map((task) => (
                  <TaskLink key={task.id} {...props} task={task} />
                ))}
              </Fact>
            )}
          </dl>
          <p className={css.note}>To change it, say so in {thread}.</p>
        </div>
        <Go {...props} label="Start the plan" />
      </>
    );
  }
  const working = view.withState("working");
  return (
    <div className={css.detailBody}>
      <div className={css.calm}>
        <Icon name={going.waiting ? "clock" : "done"} />
        <b>Nothing waits on you</b>
        <p>
          {board.paused
            ? "New work is paused."
            : board.planning
              ? "The plan is being changed. New work starts when that is done."
              : going.waiting
                ? "Foreman goes on when this chat is free."
                : board.reviews
                  ? "You are asked when a result is in."
                  : "You are asked only what Foreman cannot settle."}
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
          <Icon name="working" />
          <span>
            {task.title}
            {view.who(task) && <small> · {view.who(task)}</small>}
          </span>
          <small>{view.detail(task)}</small>
        </button>
      ))}
    </div>
  );
}
