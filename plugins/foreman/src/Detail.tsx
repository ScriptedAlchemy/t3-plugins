import { useId, useState, type ReactNode } from "react";

import {
  clock,
  count,
  decidedBy,
  dependents,
  findWave,
  looks,
  madeBy,
  redoEffect,
  shortSha,
  stopReason,
  type Survey,
} from "./board.ts";
import { runTitle } from "./coordinator.ts";
import css from "./foreman.module.css";
import { Icon, type IconName } from "./icons.tsx";
import type { Action, Artifact, Task } from "./model.ts";
import { ends, heldBack, results, slots, upNext, type Slot } from "./overview.ts";
import { elsewhere, placeWords } from "./place.ts";
import { worksFor } from "./rules.ts";

/** T3 has no view of a single commit. */
type Openable = Exclude<Artifact, { readonly kind: "commit" }>;
/** What T3 can open from here. A page outside a thread can open only web links. */
export type Target =
  | {
      readonly kind: "thread";
      readonly threadId: string;
      /** The other machine that has the thread. */
      readonly environmentId?: string | undefined;
    }
  /** A question that T3 holds, with the controls to answer it. */
  | { readonly kind: "question"; readonly threadId: string; readonly requestId: string }
  | { readonly kind: "artifact"; readonly item: Openable; readonly threadId: string | undefined };
export interface Opener {
  readonly can: (target: Target) => boolean;
  readonly open: (target: Target) => void;
}

/** Does what the person pressed, and says whether the board took it. */
export type Send = (action: Action) => Promise<boolean>;

export interface Shared {
  readonly view: Survey;
  readonly opener: Opener | undefined;
  readonly busy: boolean;
  readonly send: Send;
  /** The chat the map sits beside. */
  readonly threadId: string | undefined;
  readonly onSelect: (id: string) => void;
}

const coarse = () => matchMedia("(pointer: coarse)").matches;

/** The one press that gets a plan going, or going again, in the thread that runs it. */
function Go(props: Shared & { readonly label: string }) {
  const { view, opener, busy, send, threadId, label } = props;
  const { board } = view;
  const runs = board.coordinator?.threadId;
  const home = runs ?? threadId;
  const go = (to: string) => () => void send({ type: "start", threadId: to });
  const target = runs !== undefined && ({ kind: "thread", threadId: runs } as const);
  const elsewhere = threadId !== undefined && runs !== undefined && runs !== threadId;
  return (
    <div className={css.foot}>
      {elsewhere && <p className={css.say}>Another thread runs this plan.</p>}
      {!home && (
        <p className={css.say}>
          Choose <b>{runTitle}</b> from the {coarse() ? "+ menu" : "command palette"} in a thread of
          this project.
        </p>
      )}
      <div className={css.confirm} data-start>
        {home && (
          <button
            type="button"
            className={css.button}
            data-kind="primary"
            disabled={busy}
            onClick={go(home)}
          >
            <Icon name="play" />
            {label}
          </button>
        )}
        {elsewhere && target && opener?.can(target) && (
          <button type="button" className={css.button} onClick={() => opener.open(target)}>
            Open that thread
          </button>
        )}
        {/* This is how a plan goes on when its thread is gone. */}
        {elsewhere && !worksFor(board, threadId) && (
          <button
            type="button"
            className={css.button}
            data-kind="quiet"
            disabled={busy}
            onClick={go(threadId)}
          >
            Run it here instead
          </button>
        )}
      </div>
    </div>
  );
}

/** A task by its sign and name, inside a line of text. Pressing it shows it on the map. */
function TaskRef({
  task,
  view,
  onSelect,
}: Pick<Shared, "view" | "onSelect"> & { readonly task: Task }) {
  const state = view.state(task);
  return (
    <button
      type="button"
      className={css.ref}
      data-tone={looks[state].tone}
      aria-label={`${task.title}, ${looks[state].label}`}
      onClick={() => onSelect(task.id)}
    >
      <Icon name={view.checking(task) ? "checking" : state} />
      <span>{task.title}</span>
    </button>
  );
}

/** An open question in its full words. T3 has the card, the options and the answer. */
function Question(
  props: Pick<Shared, "opener"> & { readonly task: Task; readonly children?: ReactNode },
) {
  const { task, opener } = props;
  const { text, threadId, requestId } = task.asked!;
  const target = [
    { kind: "question", threadId, requestId } as const,
    { kind: "thread", threadId } as const,
  ].find((one) => opener?.can(one));
  return (
    <div className={css.question}>
      <Icon name="asks" />
      <span data-asked>{text}</span>
      {target ? (
        <button
          type="button"
          className={css.button}
          data-kind="primary"
          onClick={() => opener?.open(target)}
        >
          Open the chat
        </button>
      ) : (
        <small>Answer it in the chat.</small>
      )}
      {props.children}
    </div>
  );
}

/** One of the overview's parts, or nothing when there is nothing in it. */
const Part = (props: {
  readonly title: string;
  readonly aside?: string;
  readonly children: readonly ReactNode[];
}) =>
  props.children.length > 0 ? (
    <section className={css.part} data-part={props.title} aria-label={props.title}>
      <h3>
        {props.title}
        {props.aside && <small>{props.aside}</small>}
      </h3>
      {props.children}
    </section>
  ) : null;

/** The open questions, each with what it holds back. */
function Questions(props: Shared) {
  const { view, opener } = props;
  return (
    <Part title="Needs you">
      {view.questions.map((task) => {
        const { direct, more } = heldBack(view, task);
        const shown = ends(direct, 4, 0);
        const others = shown.left + more;
        return (
          <Question key={task.id} task={task} opener={opener}>
            <dl className={css.relations}>
              <dt>Task</dt>
              <dd>
                <TaskRef {...props} task={task} />
              </dd>
              {direct.length > 0 && (
                <>
                  <dt>Holds back</dt>
                  <dd>
                    {shown.first.map((other) => (
                      <TaskRef key={other.id} {...props} task={other} />
                    ))}
                    {others > 0 && <span>and {count(others, "more task")}</span>}
                  </dd>
                </>
              )}
            </dl>
          </Question>
        );
      })}
    </Part>
  );
}

/** A task in a box, with its look from the map. */
function Box(
  props: Pick<Shared, "view" | "onSelect"> & {
    readonly task: Task;
    readonly is: Exclude<Slot["is"], "free"> | "checking";
    readonly line: readonly string[];
  },
) {
  const { view, onSelect, task, is, line } = props;
  const icons = { next: "clock", answer: "asks", working: "working", ended: "checking" } as const;
  return (
    <button
      type="button"
      className={css.slot}
      data-is={is}
      data-tone={looks[view.state(task)].tone}
      onClick={() => onSelect(task.id)}
    >
      <Icon name={is === "checking" ? is : icons[is]} />
      <span>
        <b>{task.title}</b>
        <small>{line.filter(Boolean).join(" · ")}</small>
      </span>
    </button>
  );
}

/** Why a free agent has nothing to do. */
function idleReason({ board, now }: Survey) {
  if (board.paused) return "New work is paused";
  if (board.planning) return "Waits until the plan is complete";
  if (board.at !== null && Date.parse(board.at) > Date.parse(now))
    return `Starts ${clock(board.at, now)}`;
  return "Nothing can start yet";
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One slot for each agent, and below them the results that are in but not done, which use none. */
function Now(props: Shared) {
  const { view } = props;
  const working = (task: Task) => [
    view.who(task),
    capital([view.brief(task), view.age(task)].join(" ").trim()),
  ];
  return (
    <Part title="Now">
      {[
        ...slots(view).map((slot) => {
          if (slot.is === "free")
            return (
              <div key="free" className={css.slot} data-is="free">
                <Icon name="agent" />
                <span>
                  <b>{slot.amount === 1 ? "Free agent" : `${slot.amount} free agents`}</b>
                  <small>{idleReason(view)}</small>
                </span>
              </div>
            );
          const { is, task } = slot;
          const line =
            is === "next"
              ? ["Free agent", "starts here next"]
              : is === "answer"
                ? ["Free agent", "starts here once you answer"]
                : working(task);
          return <Box key={task.id} {...props} task={task} is={is} line={line} />;
        }),
        ...results(view).map((task) => (
          <Box
            key={task.id}
            {...props}
            task={task}
            is="checking"
            line={[view.who(task), capital(view.brief(task))]}
          />
        )),
      ]}
    </Part>
  );
}

/** What starts when something that runs now ends, and what it still waits for. */
function Next(props: Shared) {
  const coming = upNext(props.view);
  const { first, left } = ends(coming, 6, 0);
  return (
    <Part title="Next" aside={coming.length ? count(coming.length, "task") : ""}>
      {[
        ...first.map(({ task, waits }) => {
          const some = ends(waits, 4, 0);
          return (
            <div key={task.id} className={css.coming}>
              <TaskRef {...props} task={task} />
              <dl className={css.relations}>
                <dt>Waits for</dt>
                <dd>
                  {some.first.map((other) => (
                    <TaskRef key={other.id} {...props} task={other} />
                  ))}
                  {some.left > 0 && <span>and {some.left} more</span>}
                  {!waits.length && <span>a free agent</span>}
                </dd>
              </dl>
            </div>
          );
        }),
        ...(left
          ? [
              <p key="left" className={css.more}>
                and {left} more
              </p>,
            ]
          : []),
      ]}
    </Part>
  );
}

/** How far the end is: the tasks that can only be done one after another. */
function End(props: Shared) {
  const { tasks } = props.view.chain;
  const { first, left, last } = ends(tasks, 8, 2);
  const step = (task: Task) => (
    <li key={task.id}>
      <TaskRef {...props} task={task} />
    </li>
  );
  return (
    <Part title="The end" aside={`${count(tasks.length, "step")} away`}>
      {tasks.length
        ? [
            <ol key="chain" className={css.chain} aria-label="Longest chain left">
              {first.map(step)}
              {left > 0 && (
                <li key="left" className={css.skipped}>
                  {left} more
                </li>
              )}
              {last.map(step)}
            </ol>,
          ]
        : []}
    </Part>
  );
}

/** The person's way to step in: any result or finished task can be done again. */
function Redo(props: Shared & { readonly task: Task; readonly onClose: () => void }) {
  const { task, view, busy, send, onClose } = props;
  const [reason, setReason] = useState("");
  const id = useId();
  const missing = !reason.trim();
  return (
    <form
      className={css.foot}
      aria-labelledby={id}
      onSubmit={async (event) => {
        event.preventDefault();
        const { id: taskId, attempt } = task;
        if (!missing && (await send({ type: "redo", taskId, attempt, reason: reason.trim() })))
          onClose();
      }}
    >
      <p className={css.say} id={id}>
        {redoEffect(view.board, task)}
      </p>
      <textarea
        rows={2}
        maxLength={2048}
        aria-labelledby={id}
        placeholder="What has to change"
        value={reason}
        disabled={busy}
        onChange={(event) => setReason(event.target.value)}
      />
      <div className={css.confirm}>
        <button
          type="button"
          className={css.button}
          data-kind="quiet"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="submit"
          className={css.button}
          data-kind="primary"
          disabled={busy || missing}
        >
          Do it again
        </button>
      </div>
    </form>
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
  // A thread of another machine has no files here.
  const threadId = "threadId" in progress && !elsewhere(props.task) ? progress.threadId : undefined;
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
  const machine = elsewhere(task);
  const target = { kind: "thread", threadId, environmentId: machine?.environmentId } as const;
  // T3 opens the thread of another machine only beside the chat that started it, and older ones never do.
  if (machine && !opener?.can(target))
    return <span className={css.dim}>Open it in T3 Code on {machine.label}</span>;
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
    readonly onClose: () => void;
  },
) {
  const { view, task, opener, size, onSize } = props;
  const { board, questions } = view;
  const [again, setAgain] = useState(false);
  const { progress, decision, asked } = task;
  const after = dependents(board, task.id);
  const before = board.tasks.filter(({ id }) => task.needs.includes(id));
  const result = progress.is === "reported" || progress.is === "done" ? progress : undefined;
  const done = progress.is === "done" ? decision : undefined;
  const line = [looks[view.state(task)].label, view.story(task)].filter(Boolean).join(" · ");
  const peek = size === "peek";
  return (
    <>
      <div className={css.detailTop}>
        {size === "full" ? (
          <button type="button" className={css.button} data-kind="quiet" onClick={onSize}>
            <Icon name="back" />
            Map
          </button>
        ) : (
          <button type="button" className={css.button} data-kind="quiet" onClick={props.onClose}>
            <Icon name="back" />
            Overview
            {questions.length > 0 && (
              <span className={css.badge} data-tone="warning">
                {questions.length}
                <span className={css.hidden}> need you</span>
              </span>
            )}
          </button>
        )}
        {peek && (
          <button type="button" className={css.button} data-kind="quiet" onClick={onSize}>
            Show more
          </button>
        )}
      </div>
      <div className={css.detailBody}>
        <Header
          where={`${board.title} › ${findWave(board, task.waveId)?.title ?? ""}`}
          title={task.title}
          line={
            <>
              {line} · <span title={task.owner}>{view.name(task)}</span>
            </>
          }
        />
        {questions.includes(task) && <Question task={task} opener={opener} />}
        <Words title={done ? "Result" : "What the worker reports"} text={result?.evidence} />
        <Words title="What was checked" text={done?.checked} />
        <Words title="Not tested" text={done?.untested} />
        <Words title={asked?.choice ? `You answered “${asked.text}”` : ""} text={asked?.choice} />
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
          {task.place && (
            <Fact icon="machine" label="Machine">
              {placeWords(task.place)}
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
      {result &&
        !peek &&
        (again ? (
          <Redo {...props} onClose={() => setAgain(false)} />
        ) : (
          <div className={css.foot}>
            <button type="button" className={css.button} onClick={() => setAgain(true)}>
              <Icon name="redo" />
              Do it again
            </button>
          </div>
        ))}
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
  const { view, busy, send } = props;
  const { board, now } = view;
  const act = (action: Action) => () => void send(action);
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

/** What there is to say about single tasks at the end, each under the task's own name. */
function Notes(
  props: Shared & {
    readonly title: string;
    readonly text: (task: Task) => string | undefined;
  },
) {
  const { title, text, view } = props;
  const tasks = view.board.tasks.filter(text);
  return tasks.length > 0 ? (
    <section aria-label={title}>
      <h3>{title}</h3>
      {tasks.map((task) => (
        <div key={task.id} className={css.untested}>
          <TaskLink {...props} task={task} />
          <p>{text(task)}</p>
        </div>
      ))}
    </section>
  ) : null;
}

/** Shown when no task is chosen: how the plan stands, and the one press that moves it. */
export function Overview(props: Shared) {
  const { view, opener, threadId } = props;
  const { board, phase, left } = view;
  const tasks = count(board.tasks.length, "task");
  const size = `${tasks} in ${count(board.waves.length, "stage")}`;
  const thread = threadId ? "the thread" : "a thread";
  if (phase === "stopped")
    return (
      <>
        <div className={css.detailBody}>
          <div className={css.overview}>
            <div>
              <Header
                where={board.title}
                title={board.going ? "Foreman stopped with work left" : "The plan was not finished"}
                line={stopReason(board)}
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
            <Questions {...props} />
            <End {...props} />
          </div>
        </div>
        <Go {...props} label="Continue" />
      </>
    );
  if (phase === "done") {
    const made = madeBy(board);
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
        <Notes {...props} title="Came back" text={(task) => task.sentBack?.reason} />
        <Notes {...props} title="Not tested" text={({ decision }) => decision?.untested} />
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
          <div className={css.overview}>
            <div>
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
            <Questions {...props} />
            <End {...props} />
          </div>
        </div>
        <Go {...props} label="Start the plan" />
      </>
    );
  }
  return (
    <div className={css.detailBody}>
      <div className={css.overview}>
        <Questions {...props} />
        {!view.questions.length && (
          <p className={css.say}>
            <Icon name="done" />
            <span>
              <b>Nothing waits on you</b>{" "}
              <span>
                {board.paused
                  ? "New work is paused."
                  : board.planning
                    ? "The plan is being changed. New work starts when that is done."
                    : board.reviews
                      ? "You are asked when a result is in."
                      : "You are asked only what Foreman cannot settle."}
              </span>
            </span>
          </p>
        )}
        <Now {...props} />
        <Next {...props} />
        <End {...props} />
      </div>
    </div>
  );
}
