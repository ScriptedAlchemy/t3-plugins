import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { findTask, matches, statusLine, survey, type Survey } from "./board.ts";
import {
  Options,
  Overview,
  TaskDetail,
  type Opener,
  type Send,
  type Shared,
} from "./Detail.tsx";
import css from "./foreman.module.css";
import { Icon } from "./icons.tsx";
import { zoomed } from "./map.ts";
import type { Board } from "./model.ts";
import { slots } from "./overview.ts";
import { WorkList, WorkMap, type Scope, type Zoom } from "./WorkMap.tsx";

/** Ages and start times move on without a change to the board. */
function useNow() {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 20_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** T3 opens its side panel narrow. The details sit beside the map only when it can still flow sideways. */
type Layout = "phone" | "stacked" | "wide";
function useLayout() {
  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>("stacked");
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      setLayout(width < 460 ? "phone" : width < 1000 ? "stacked" : "wide");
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

/** One mark for each agent that the plan may use. */
function Agents({ view }: { readonly view: Survey }) {
  const { capacity } = view.board;
  const marks = slots(view).flatMap((slot) =>
    slot.is === "free" ? Array<"free">(slot.amount).fill("free") : slot.is,
  );
  return (
    <p className={css.agents}>
      <span className={css.marks} aria-hidden="true">
        {marks.map((is, at) => (
          <i key={at} data-is={is} />
        ))}
      </span>
      {view.busy.length} of {capacity} agents in use
    </p>
  );
}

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

function Stepper(props: { readonly zoom: Zoom; readonly onZoom: (to: Zoom) => void }) {
  const { zoom, onZoom } = props;
  const now = zoom === "fit" ? 1 : zoom;
  const [out, closer] = [zoomed(now, -1), zoomed(now, 1)];
  return (
    <span className={css.stepper} role="group" aria-label="Zoom">
      <button
        type="button"
        aria-label="Zoom out"
        disabled={out === undefined}
        onClick={() => onZoom(out ?? now)}
      >
        <Icon name="minus" />
      </button>
      <button
        type="button"
        aria-label="Zoom in"
        disabled={closer === undefined}
        onClick={() => onZoom(closer ?? now)}
      >
        <Icon name="plus" />
      </button>
      <button
        type="button"
        aria-label="Fit the map"
        title="Show the whole plan"
        onClick={() => onZoom("fit")}
      >
        <Icon name="fit" />
      </button>
    </span>
  );
}

export function Foreman(props: {
  readonly board: Board;
  readonly busy: boolean;
  readonly send: Send;
  readonly opener: Opener | undefined;
  readonly threadId: string | undefined;
}) {
  const { board, busy, send, opener, threadId } = props;
  const now = useNow();
  const view = useMemo(() => survey(board, now), [board, now]);
  const { root, layout } = useLayout();
  const [chosen, setChosen] = useState<string>();
  const [options, setOptions] = useState(false);
  const [full, setFull] = useState(false);
  const [scope, setScope] = useState<Scope>("all");
  const [shown, setShown] = useState<"map" | "list">("map");
  const [query, setQuery] = useState("");
  const [zoom, setZoom] = useState<Zoom>(1);
  const [stages, setStages] = useState<ReadonlyMap<string, boolean>>(new Map());
  const putStage = useCallback(
    (id: string, open: boolean) => setStages((old) => new Map(old).set(id, open)),
    [],
  );

  const task = findTask(board, chosen);
  const select = (id: string | undefined) => {
    setOptions(false);
    if (id === undefined) setFull(false);
    setChosen(id);
  };
  const show = (next: Scope) => {
    setScope(next);
    // The details must show what the tab is about, not what was open before.
    if (options || (next !== "all" && task && view.state(task) !== next)) select(undefined);
  };

  const phone = layout === "phone";
  const shape = `${css.root} ${threadId ? "" : css.page}`;
  const common: Shared = { view, opener, busy, send, threadId, onSelect: select };
  const shared = { view, selected: options ? undefined : task, onSelect: select, query };
  const found = board.tasks.filter((one) => matches(view, one, query)).length;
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
          <div className={css.counts}>
            <Status view={view} />
            {working && <Agents view={view} />}
          </div>
          {view.phase !== "done" && (
            <button
              type="button"
              className={css.button}
              data-kind={phone ? undefined : "quiet"}
              aria-pressed={options}
              onClick={() => setOptions(!options)}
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
              {query.trim() && <small role="status">{found || "None"}</small>}
            </label>
            {/* A phone's map always has the width of the screen, and its buttons need the room. */}
            {shown === "map" && !phone && <Stepper zoom={zoom} onZoom={setZoom} />}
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
          {shown === "list" ? (
            <WorkList {...shared} scope={phone && working ? scope : "all"} />
          ) : (
            <WorkMap
              {...shared}
              scope={phone && working ? scope : "all"}
              zoom={phone ? 1 : zoom}
              onZoom={setZoom}
              stages={stages}
              onStage={putStage}
              phone={phone}
            />
          )}
        </div>
      </div>
      <aside className={css.detail} aria-label="Details">
        {options ? (
          <Options {...common} onClose={() => setOptions(false)} />
        ) : task ? (
          <TaskDetail
            {...common}
            key={task.id}
            task={task}
            size={phone ? (full ? "full" : "peek") : undefined}
            onSize={() => setFull(!full)}
            onClose={() => select(undefined)}
          />
        ) : (
          <Overview {...common} />
        )}
      </aside>
    </div>
  );
}
