import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  clock,
  findTask,
  looks,
  statusLine,
  survey,
  type Receipt,
  type State,
  type Survey,
} from "./board.ts";
import { Overview, PaceDetail, TaskDetail, type Opener, type Run, type Send } from "./Detail.tsx";
import css from "./foreman.module.css";
import { Icon } from "./icons.tsx";
import type { Board } from "./model.ts";
import { WorkList, WorkMap, type Scope } from "./WorkMap.tsx";

/** Ages and start times move on without a change to the board. */
function useNow() {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 20_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export type StartRun = () => Promise<Exclude<Run["state"], "ready" | "sending">>;
/** Foreman claims tasks one by one, so it is done only once the board has been still this long. */
const runSettles = 10_000;
/** With no change at all after this long, it may be asked again. */
const runPatience = 60_000;

/** What became of the last start, kept while Foreman still works through the board. */
function useRun(start: StartRun | undefined, board: Board): Run | undefined {
  const moves = board.tasks.map(({ id, status, attempt }) => `${id} ${status} ${attempt}`).join();
  const key = `${moves} ${board.scheduleReceipt}`;
  const [last, setLast] = useState<{ readonly state: Run["state"]; readonly key: string }>();
  useEffect(() => {
    if (!last || last.state === "sending") return;
    const moved = last.key !== key;
    // Advice about a start that did not happen is out of date once the board moves.
    const wait = !moved ? runPatience : last.state === "sent" ? runSettles : 0;
    const timer = setTimeout(() => setLast(undefined), wait);
    return () => clearTimeout(timer);
  }, [last, key]);
  if (!start) return undefined;
  const state = last?.state ?? "ready";
  return {
    state,
    start: () => {
      if (state === "sending" || state === "sent") return;
      setLast({ state: "sending", key });
      void start().then(
        (answer) => setLast({ state: answer, key }),
        () => setLast({ state: "failed", key }),
      );
    },
  };
}

/** T3 opens its side panel narrow, so the details sit beside the map only when both fit. */
type Layout = "phone" | "stacked" | "wide";
function useLayout() {
  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>("stacked");
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      setLayout(width < 460 ? "phone" : width < 800 ? "stacked" : "wide");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { root, layout };
}

function Status({ view }: { readonly view: Survey }) {
  const { text, need } = statusLine(view);
  return (
    <p className={css.status}>
      {text}
      {need && (
        <>
          {" · "}
          <b>{need}</b>
        </>
      )}
    </p>
  );
}

const legend: readonly (readonly [State, readonly State[]])[] = [
  ["done", ["done"]],
  ["working", ["working", "starting"]],
  ["result", ["result", "unsure"]],
  ["queued", ["queued"]],
  ["waiting", ["waiting"]],
];
const zooms = [0.8, 1, 1.25];

function Switch<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly (readonly [Value, string, number?])[];
  readonly onChange: (value: Value) => void;
}) {
  return (
    <div className={css.switch} role="group" aria-label={props.label}>
      {props.options.map(([value, label, amount]) => (
        <button
          key={value}
          type="button"
          aria-pressed={props.value === value}
          onClick={() => props.onChange(value)}
        >
          {label}
          {amount !== undefined && (
            <span
              className={css.badge}
              data-tone={value === "needs" && amount ? "warning" : undefined}
            >
              {amount}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export function Foreman(props: {
  readonly board: Board;
  readonly busy: boolean;
  readonly send: Send;
  readonly opener: Opener | undefined;
  readonly inThread: boolean;
  readonly startRun: StartRun | undefined;
}) {
  const { board, busy, send, opener, inThread } = props;
  const run = useRun(props.startRun, board);
  const now = useNow();
  const view = useMemo(() => survey(board, now), [board, now]);
  const { root, layout } = useLayout();
  const [chosen, setChosen] = useState<{ readonly id: string; readonly opened?: true }>();
  const [pane, setPane] = useState(false);
  const [receipt, setReceipt] = useState<Receipt & { readonly taskId: string }>();
  const [scope, setScope] = useState<Scope>(() => (view.needs.length ? "needs" : "running"));
  const [shown, setShown] = useState<"map" | "list">("map");
  const [query, setQuery] = useState("");
  const [zoom, setZoom] = useState(1);

  // The first question opens by itself. It then stays, so a new one cannot take its place mid-answer.
  // Once someone else settles it, the next one may.
  const task = findTask(board, chosen?.id);
  const [first] = view.needs;
  const settled = chosen?.opened && task && !receipt && !view.needs.includes(task);
  if (!pane && (settled || (!task && first))) setChosen(first && { id: first.id, opened: true });

  const select = (id: string | undefined) => {
    setReceipt(undefined);
    setPane(false);
    setChosen(id === undefined ? undefined : { id });
  };
  const shape = `${css.root} ${inThread ? "" : css.page}`;
  const phone = layout === "phone";
  const pace = board.paused
    ? "Paused"
    : view.later
      ? `Starts ${clock(view.later, now)}`
      : view.startable.length
        ? `${view.startable.length} to start`
        : "Start or pause";
  const paceIcon = board.paused ? "pause" : view.later ? "queued" : "play";
  const common = { view, opener, busy, send, inThread, run, onSelect: select };
  const shared = { view, selected: pane ? undefined : task, onSelect: select, query };
  const step = zooms.indexOf(zoom);

  if (view.phase === "empty")
    return (
      <div ref={root} className={shape} data-layout={layout}>
        <div className={css.calm}>
          <Icon name="map" />
          <b>No plan yet</b>
          <p>
            Say what you want done in {inThread ? "the" : "a"} thread. Foreman turns it into a plan
            and starts nothing until you say so.
          </p>
        </div>
      </div>
    );
  return (
    <div ref={root} className={shape} data-layout={layout}>
      <div className={css.main}>
        <header className={css.head}>
          <h1>{board.title}</h1>
          {phone ? (
            <Status view={view} />
          ) : (
            <Switch
              label="View"
              value={shown}
              options={[
                ["map", "Map"],
                ["list", "List"],
              ]}
              onChange={setShown}
            />
          )}
          {view.phase !== "done" && (
            <button
              type="button"
              className={css.button}
              data-kind={phone ? undefined : "quiet"}
              aria-pressed={pane}
              aria-label={`Starting work: ${pace}`}
              onClick={() => {
                setReceipt(undefined);
                setPane(!pane);
              }}
            >
              <Icon name={paceIcon} />
              {pace}
            </button>
          )}
        </header>
        {phone && view.phase === "active" && (
          <div className={css.tabs}>
            <Switch
              label="Show"
              value={scope}
              options={[
                ["needs", "Needs you", view.needs.length],
                ["running", "Running", view.withState("working", "starting").length],
                ["all", "All", board.tasks.length],
              ]}
              onChange={setScope}
            />
          </div>
        )}
        <div className={css.frame}>
          {!phone && (
            <div className={css.toolbar}>
              <label className={css.find}>
                <Icon name="search" />
                <input
                  type="search"
                  placeholder="Find a task"
                  aria-label="Find a task or agent"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <Status view={view} />
            </div>
          )}
          {shown === "list" && !phone ? (
            <WorkList {...shared} />
          ) : (
            <WorkMap
              {...shared}
              query={phone ? "" : query}
              scope={phone ? (view.phase === "active" ? scope : "all") : "running"}
              beside={!phone}
              zoom={phone ? 1 : zoom}
            />
          )}
          {!phone && (
            <div className={css.toolbar} data-end>
              <p className={css.legend}>
                {legend.map(([state, members]) => (
                  <span key={state} data-tone={looks[state].tone}>
                    <Icon name={state} />
                    {view.withState(...members).length} {looks[state].label}
                  </span>
                ))}
              </p>
              {shown === "map" && (
                <span className={css.stepper} role="group" aria-label="Zoom">
                  <button
                    type="button"
                    aria-label="Zoom out"
                    disabled={step <= 0}
                    onClick={() => setZoom(zooms[step - 1] ?? 1)}
                  >
                    <Icon name="minus" />
                  </button>
                  <button
                    type="button"
                    aria-label="Zoom in"
                    disabled={step >= zooms.length - 1}
                    onClick={() => setZoom(zooms[step + 1] ?? 1)}
                  >
                    <Icon name="plus" />
                  </button>
                  <button type="button" aria-label="Actual size" onClick={() => setZoom(1)}>
                    <Icon name="fit" />
                  </button>
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      <aside className={css.detail} aria-label="Details">
        {pane ? (
          <PaceDetail {...common} onClose={() => setPane(false)} />
        ) : task ? (
          <TaskDetail
            {...common}
            key={task.id}
            task={task}
            receipt={receipt?.taskId === task.id ? receipt : undefined}
            onSent={(sent) => setReceipt({ ...sent, taskId: task.id })}
            onClose={() => select(undefined)}
          />
        ) : (
          <Overview {...common} />
        )}
      </aside>
    </div>
  );
}
