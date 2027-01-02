import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { looks, matches, progress, states, tasksIn, type State, type Survey } from "./board.ts";
import css from "./foreman.module.css";
import { Icon } from "./icons.tsx";
import type { Task, Wave } from "./model.ts";

/** Phones show the map under three tabs, as T3's workflow runs do. */
export type Scope = "asks" | "working" | "all";

type MapProps = {
  readonly view: Survey;
  readonly selected: Task | undefined;
  readonly onSelect: (id: string) => void;
  readonly scope: Scope;
  readonly query: string;
  /** Stages sit beside their tasks when there is room, and above them when there is not. */
  readonly beside: boolean;
  readonly zoom: number;
};

/** A stage with more tasks than this folds the ones nobody asked about. */
const crowded = 6;

function toggled(set: ReadonlySet<string>, key: string) {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
}

const Bar = ({ tasks, view }: { readonly tasks: readonly Task[]; readonly view: Survey }) => (
  <span className={css.bar} aria-hidden="true">
    {tasks
      .map(view.state)
      .toSorted((a, b) => progress.indexOf(a) - progress.indexOf(b))
      .map((state, index) => (
        <i key={index} data-state={state} data-tone={looks[state].tone} />
      ))}
  </span>
);

function Node(props: {
  readonly task: Task;
  readonly view: Survey;
  readonly selected: boolean;
  readonly related: boolean;
  readonly onSelect: (id: string) => void;
}) {
  const { task, view } = props;
  const state = view.state(task);
  const look = looks[state];
  const asks = state === "asks";
  const detail = view.detail(task);
  // What a task waits for says more than that it waits.
  const word = state === "todo" && detail ? "" : look.label;
  const line = [view.who(task), !asks && word, !asks && view.story(task)]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      className={css.node}
      data-task={task.id}
      data-state={state}
      data-tone={look.tone}
      data-related={props.related || undefined}
      aria-pressed={props.selected}
      onClick={() => props.onSelect(task.id)}
    >
      <span className={css.nodeRow}>
        <Icon name={state} />
        <span>
          <b>{task.title}</b>
          {line && <small title={line}>{line.charAt(0).toUpperCase() + line.slice(1)}</small>}
        </span>
      </span>
      {asks && (
        <span className={css.warn}>
          <Icon name="alert" />
          {look.label} · {detail}
        </span>
      )}
    </button>
  );
}

type Row =
  | { readonly kind: "task"; readonly task: Task }
  | {
      readonly kind: "stack";
      readonly key: string;
      readonly state: State;
      readonly amount: number;
      readonly open: boolean;
    };

/** The lines between stages, tasks and what the chosen task needs and unlocks, measured from the page. */
function useWires(beside: boolean, selected: Task | undefined, tasks: readonly Task[]) {
  const root = useRef<HTMLDivElement>(null);
  const [wires, setWires] = useState({ tree: "", waiting: "", done: "", open: "", ends: "" });
  const draw = useCallback(() => {
    const wrap = root.current;
    if (!wrap) return;
    const box = (element: HTMLElement) => {
      let left = 0;
      let top = 0;
      for (
        let at: Element | null = element;
        at instanceof HTMLElement && at !== wrap;
        at = at.offsetParent
      ) {
        left += at.offsetLeft;
        top += at.offsetTop;
      }
      const { offsetWidth: width, offsetHeight: height } = element;
      return {
        left,
        top,
        right: left + width,
        bottom: top + height,
        x: left + width / 2,
        y: top + height / 2,
      };
    };
    const next = { tree: "", waiting: "", done: "", open: "", ends: "" };
    let previous: ReturnType<typeof box> | undefined;
    for (const stage of wrap.querySelectorAll<HTMLElement>("[data-stage]")) {
      const head = stage.querySelector<HTMLElement>("[data-stage-head]");
      if (!head) continue;
      const from = box(head);
      const rail = beside ? from.x : from.left + 13;
      if (previous) next.tree += `M${rail} ${previous.bottom}V${from.top}`;
      for (const row of stage.querySelectorAll<HTMLElement>("[data-row]")) {
        const to = box(row);
        const middle = (from.right + to.left) / 2;
        const path = beside
          ? `M${from.right} ${from.y}C${middle} ${from.y} ${middle} ${to.y} ${to.left} ${to.y}`
          : `M${rail} ${from.bottom}V${to.y - 6}Q${rail} ${to.y} ${rail + 6} ${to.y}H${to.left}`;
        if (row.dataset["needs"]) next.waiting += path;
        else next.tree += path;
      }
      previous = from;
    }
    const at = (id: string) =>
      [...wrap.querySelectorAll<HTMLElement>("[data-task]")].find(
        ({ dataset }) => dataset["task"] === id,
      );
    if (selected)
      for (const from of tasks)
        for (const to of tasks) {
          const joined = to.needs.includes(from.id);
          if (!joined || (from.id !== selected.id && to.id !== selected.id)) continue;
          const [start, end] = [at(from.id), at(to.id)];
          if (!start || !end) continue;
          const [a, b] = [box(start), box(end)];
          const bend = Math.max(a.right, b.right) + Math.min(20, 8 + Math.abs(b.y - a.y) / 10);
          const path = `M${a.right} ${a.y}C${bend} ${a.y} ${bend} ${b.y} ${b.right} ${b.y}`;
          next[from.progress.is === "done" ? "done" : "open"] += path;
          next.ends += `M${b.right} ${b.y}h0`;
        }
    setWires((old) =>
      (["tree", "waiting", "done", "open", "ends"] as const).every((key) => old[key] === next[key])
        ? old
        : next,
    );
  }, [beside, selected, tasks]);

  // Any change on the map can move a row, so every render measures again.
  useLayoutEffect(draw);
  useLayoutEffect(() => {
    const wrap = root.current;
    if (!wrap) return;
    const observer = new ResizeObserver(draw);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [draw]);
  return { root, wires };
}

export function WorkMap(props: MapProps) {
  const { view, selected, onSelect, scope, query, beside, zoom } = props;
  const { board } = view;
  /** Stages that the person opened or closed by hand. */
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const [openStacks, setOpenStacks] = useState<ReadonlySet<string>>(new Set());
  const { root, wires } = useWires(beside, selected, board.tasks);
  const scroller = useRef<HTMLDivElement>(null);
  const id = selected?.id;

  useLayoutEffect(() => {
    const area = scroller.current;
    if (!area) return;
    const reveal = () => {
      const node = area.querySelector('[data-task][aria-pressed="true"]');
      if (!node) return;
      const [inner, outer] = [node.getBoundingClientRect(), area.getBoundingClientRect()];
      const room = Math.max(0, Math.min(40, (outer.height - inner.height) / 2));
      if (inner.top < outer.top) area.scrollTop -= outer.top - inner.top + room;
      else if (inner.bottom > outer.bottom) area.scrollTop += inner.bottom - outer.bottom + room;
    };
    reveal();
    // The details below take their room after the map is drawn, and the keyboard takes more.
    const observer = new ResizeObserver(reveal);
    observer.observe(area);
    return () => observer.disconnect();
  }, [id, beside, scope]);

  const related = (task: Task) =>
    !!selected && (selected.needs.includes(task.id) || task.needs.includes(selected.id));
  const pinned = (task: Task) => task.id === id || related(task) || view.state(task) === "asks";
  const searching = query.trim() !== "";

  function stage(wave: Wave) {
    const tasks = tasksIn(board, wave.id);
    const whole = !searching && (scope === "all") !== flipped.has(wave.id);
    const rows: Row[] = [];
    for (const state of states) {
      const members = tasks.filter((task) => view.state(task) === state);
      const one = (task: Task): Row => ({ kind: "task", task });
      if (!whole) {
        const shown = (task: Task) =>
          searching
            ? matches(view, task, query)
            : pinned(task) || (scope !== "asks" && state === "working");
        rows.push(...members.filter(shown).map(one));
        continue;
      }
      const rest = members.filter((task) => !pinned(task));
      rows.push(...members.filter(pinned).map(one));
      if (tasks.length <= crowded || rest.length < 2) {
        rows.push(...rest.map(one));
        continue;
      }
      const key = `${wave.id} ${state}`;
      const open = openStacks.has(key);
      rows.push({ kind: "stack", key, state, amount: rest.length, open });
      if (open) rows.push(...rest.map(one));
    }
    const needs = tasks.filter((task) => view.state(task) === "asks").length;
    const done = tasks.filter((task) => view.state(task) === "done").length;
    return (
      <section key={wave.id} className={css.stage} data-stage aria-label={wave.title}>
        <button
          type="button"
          className={css.stageHead}
          data-stage-head
          aria-expanded={whole}
          onClick={() => setFlipped((set) => toggled(set, wave.id))}
        >
          <b>{wave.title}</b>
          <Icon name="chevron" />
          <small>
            {done} of {tasks.length} done
            {needs > 0 && (
              <span className={css.badge} data-tone="warning">
                {needs}
                <span className={css.hidden}> need you</span>
              </span>
            )}
          </small>
          <Bar tasks={tasks} view={view} />
        </button>
        {rows.length > 0 && (
          <div className={css.rows}>
            {rows.map((row) =>
              row.kind === "task" ? (
                <div
                  key={row.task.id}
                  data-row
                  data-needs={view.state(row.task) === "asks" || undefined}
                >
                  <Node
                    task={row.task}
                    view={view}
                    selected={row.task.id === id}
                    related={related(row.task)}
                    onSelect={onSelect}
                  />
                </div>
              ) : (
                <button
                  key={row.key}
                  type="button"
                  className={css.stack}
                  data-row
                  data-tone={looks[row.state].tone}
                  aria-expanded={row.open}
                  onClick={() => setOpenStacks((set) => toggled(set, row.key))}
                >
                  <Icon name={row.state} />
                  {row.amount} {looks[row.state].label.toLowerCase()}
                  <Icon name="chevron" />
                </button>
              ),
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <div ref={scroller} className={css.map} role="region" aria-label="Work map">
      <div
        ref={root}
        className={css.canvas}
        data-beside={beside}
        style={zoom === 1 ? undefined : { zoom }}
      >
        <svg className={css.wires} aria-hidden="true">
          <path d={wires.tree} />
          <path d={wires.waiting} data-tone="warning" />
          <path d={wires.done} data-link="done" />
          <path d={wires.open} data-link="open" />
          <path d={wires.ends} data-link="end" />
        </svg>
        {board.waves.map(stage)}
      </div>
    </div>
  );
}

export function WorkList(props: Pick<MapProps, "view" | "selected" | "onSelect" | "query">) {
  const { view, selected, onSelect, query } = props;
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  return (
    <div className={css.list} role="region" aria-label="Work list">
      {view.board.waves.map((wave) => {
        const tasks = tasksIn(view.board, wave.id);
        const shown = tasks.filter((task) => matches(view, task, query));
        const open = !closed.has(wave.id);
        return (
          <section key={wave.id} aria-label={wave.title}>
            <button
              type="button"
              className={css.listHead}
              aria-expanded={open}
              onClick={() => setClosed((set) => toggled(set, wave.id))}
            >
              {wave.title}
              <small>
                {tasks.filter((task) => view.state(task) === "done").length} of {tasks.length} done
              </small>
              <Icon name="chevron" />
            </button>
            {open &&
              shown.map((task) => {
                const state = view.state(task);
                return (
                  <button
                    key={task.id}
                    type="button"
                    className={css.row}
                    data-tone={looks[state].tone}
                    aria-pressed={task.id === selected?.id}
                    onClick={() => onSelect(task.id)}
                  >
                    <Icon name={state} />
                    <span>
                      {task.title}
                      {view.who(task) && <small> · {view.who(task)}</small>}
                    </span>
                    <small>
                      {[looks[state].label, view.detail(task)].filter(Boolean).join(" · ")}
                    </small>
                  </button>
                );
              })}
          </section>
        );
      })}
    </div>
  );
}
