import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { findTask, statusLine, survey, type Survey } from "./board.ts";
import {
  Options,
  Overview,
  Sent,
  TaskDetail,
  type Opener,
  type Place,
  type Receipt,
  type Shared,
} from "./Detail.tsx";
import css from "./foreman.module.css";
import { Icon } from "./icons.tsx";
import type { Board } from "./model.ts";
import { worksFor } from "./rules.ts";
import { useGoing, type Send, type WakeChat } from "./run.ts";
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

/** How long an answer stays confirmed once it waits for nothing more. */
const receiptStays = 8_000;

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

const zooms = [0.8, 1, 1.25];
/** From here on a plan no longer fits at a glance, and finding a task takes tools. */
const large = 12;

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
              data-tone={value === "asks" && amount ? "warning" : undefined}
            >
              {amount}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function Zoom({ zoom, onZoom }: { readonly zoom: number; readonly onZoom: (to: number) => void }) {
  const step = zooms.indexOf(zoom);
  return (
    <span className={css.stepper} role="group" aria-label="Zoom">
      <button
        type="button"
        aria-label="Zoom out"
        disabled={step <= 0}
        onClick={() => onZoom(zooms[step - 1] ?? 1)}
      >
        <Icon name="minus" />
      </button>
      <button
        type="button"
        aria-label="Zoom in"
        disabled={step >= zooms.length - 1}
        onClick={() => onZoom(zooms[step + 1] ?? 1)}
      >
        <Icon name="plus" />
      </button>
    </span>
  );
}

export function Foreman(props: {
  readonly board: Board;
  /** The board as last read. After a change it is newer than what is drawn. */
  readonly read: () => Board;
  readonly busy: boolean;
  readonly send: Send;
  readonly opener: Opener | undefined;
  readonly threadId: string | undefined;
  readonly wake: WakeChat | undefined;
}) {
  const { board, busy, opener, threadId, wake } = props;
  const now = useNow();
  const view = useMemo(() => survey(board, now), [board, now]);
  const going = useGoing(threadId, props.read, props.send, wake);
  const { root, layout } = useLayout();
  const [chosen, setChosen] = useState<{ readonly id: string; readonly opened?: true }>();
  const [options, setOptions] = useState(false);
  const [full, setFull] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const [scope, setScope] = useState<Scope>(() => (view.needs ? "asks" : "working"));
  const [shown, setShown] = useState<"map" | "list">("map");
  const [query, setQuery] = useState("");
  const [zoom, setZoom] = useState(1);

  // The first question opens by itself. It then stays, so a new one cannot take its place mid-answer.
  // Once someone else settles it, the next one may. A plan that stopped comes before any question.
  const task = findTask(board, chosen?.id);
  const [first] = view.left.length ? [] : view.questions;
  const settled = chosen?.opened && task && !view.questions.includes(task);
  if (!options && (settled || (!task && first))) setChosen(first && { id: first.id, opened: true });

  const select = (id: string | undefined) => {
    setReceipt(undefined);
    setOptions(false);
    if (id === undefined) setFull(false);
    setChosen(id === undefined ? undefined : { id });
  };
  useEffect(() => {
    if (!receipt || going.waiting) return;
    const timer = setTimeout(() => setReceipt(undefined), receiptStays);
    return () => clearTimeout(timer);
  }, [receipt, going.waiting]);
  const show = (next: Scope) => {
    setScope(next);
    // The details must show what the tab is about, not what was open before.
    if (options || (next !== "all" && task && view.state(task) !== next)) select(undefined);
  };

  const runs = board.coordinator?.threadId;
  const place: Place =
    !threadId || !wake
      ? "nowhere"
      : !runs
        ? "free"
        : runs === threadId
          ? "runs"
          : worksFor(board, threadId)
            ? "worker"
            : "other";
  const phone = layout === "phone";
  const big = board.tasks.length > large;
  const shape = `${css.root} ${threadId ? "" : css.page}`;
  const common: Shared = { view, opener, busy, going, place, threadId, onSelect: select };
  const shared = { view, selected: options ? undefined : task, onSelect: select, query };
  const working = view.phase === "running" || view.phase === "stopped";

  if (!board.tasks.length && !view.left.length) {
    const planning = view.phase === "planning";
    return (
      <div ref={root} className={shape} data-layout={layout}>
        <div className={css.calm} role="status">
          <Icon name={planning ? "working" : "map"} />
          <b>{planning ? "Making a plan" : "No plan yet"}</b>
          <p>
            {planning
              ? "Tasks appear here as the agent adds them. Nothing starts until you say so."
              : `Say what you want done in ${threadId ? "the" : "a"} thread. Foreman turns it into a plan and starts nothing until you say so.`}
          </p>
        </div>
      </div>
    );
  }
  return (
    <div
      ref={root}
      className={shape}
      data-layout={layout}
      data-cover={(phone && full && !options && task !== undefined) || undefined}
    >
      <div className={css.main}>
        <header className={css.head}>
          <h1>{board.title}</h1>
          <Status view={view} />
          {view.phase !== "done" && (
            <button
              type="button"
              className={css.button}
              data-kind={phone ? undefined : "quiet"}
              aria-pressed={options}
              onClick={() => {
                setReceipt(undefined);
                setOptions(!options);
              }}
            >
              <Icon name={board.paused ? "pause" : "options"} />
              {board.paused ? "Paused" : "Options"}
            </button>
          )}
        </header>
        {phone && working && (
          <div className={css.tabs}>
            <Switch
              label="Show"
              value={scope}
              options={[
                ["asks", "Needs you", view.needs],
                ["working", "Working", view.withState("working").length],
                ["all", "All", board.tasks.length],
              ]}
              onChange={show}
            />
          </div>
        )}
        <div className={css.frame}>
          {!phone && big && (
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
              {shown === "map" && <Zoom zoom={zoom} onZoom={setZoom} />}
              <Switch
                label="View"
                value={shown}
                options={[
                  ["map", "Map"],
                  ["list", "List"],
                ]}
                onChange={setShown}
              />
            </div>
          )}
          {shown === "list" && big && !phone ? (
            <WorkList {...shared} />
          ) : (
            <WorkMap
              {...shared}
              query={phone || !big ? "" : query}
              scope={phone && !working ? "all" : phone ? scope : big ? "working" : "all"}
              beside={!phone}
              zoom={phone || !big ? 1 : zoom}
            />
          )}
        </div>
      </div>
      <aside className={css.detail} aria-label="Details">
        {receipt && !options && <Sent receipt={receipt} going={going} />}
        {options ? (
          <Options {...common} onClose={() => setOptions(false)} />
        ) : task ? (
          <TaskDetail
            {...common}
            key={task.id}
            task={task}
            size={phone ? (full ? "full" : "peek") : undefined}
            onSize={() => setFull(!full)}
            onSent={(past) => {
              // The next question opens by itself, below the map that shows what this one unlocked.
              setReceipt({ past, title: task.title });
              setChosen(undefined);
              setFull(false);
            }}
            onClose={() => select(undefined)}
          />
        ) : (
          <Overview {...common} />
        )}
      </aside>
    </div>
  );
}
