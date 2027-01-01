import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import {
  currentWave,
  dependents,
  findTask,
  findWave,
  matches,
  stateLabel,
  statuses,
  statusLabel,
  tasksIn,
  withStatus,
  type Focus,
  type Status,
} from "./board.ts";
import type { Board, Task } from "./model.ts";
import { Icon, IconButton, paged, Pager, StateMark } from "./parts.tsx";
import { TaskDetail, type Commands } from "./TaskDetail.tsx";
import css from "./foreman.module.css";

const pageSize = 5;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

type Tone = "wire" | "steel" | "blue" | "gold" | "teal";
type Edge = { from: string; to: string; tone: Tone; strong?: boolean; dashed?: boolean };
type Line = readonly [x: number, y: number, X: number, Y: number];

const sameLines = (a: readonly (Line | undefined)[], b: readonly (Line | undefined)[]) =>
  a.length === b.length &&
  a.every((line, i) => line === b[i] || line?.every((value, j) => value === b[i]?.[j]));

function Wires({ edges, arrows }: { readonly edges: readonly Edge[]; readonly arrows: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const [lines, setLines] = useState<readonly (Line | undefined)[]>([]);
  const draw = useEffectEvent(() => {
    const scene = svg.current?.parentElement;
    if (!scene) return;
    const box = scene.getBoundingClientRect();
    const scale = box.width / scene.offsetWidth || 1;
    const nodes = new Map(
      [...scene.querySelectorAll<HTMLElement>("[data-node]")]
        .filter((node) => node.offsetWidth)
        .map((node) => [node.dataset.node, node.getBoundingClientRect()]),
    );
    const at = (value: number, origin: number) => Math.round(((value - origin) / scale) * 2) / 2;
    const next = edges.map((edge): Line | undefined => {
      const from = nodes.get(edge.from);
      const to = nodes.get(edge.to);
      if (!from || !to) return;
      const x = at(from.right, box.left);
      const y = at(from.top + from.height / 2, box.top);
      const X = at(to.left, box.left);
      const Y = at(to.top + to.height / 2, box.top);
      return X > x ? [x, y, X, Y] : undefined;
    });
    setLines((current) => (sameLines(current, next) ? current : next));
  });
  // Any render can move a node. An unchanged result does not render again.
  useLayoutEffect(() => draw());
  useEffect(() => {
    const scene = svg.current?.parentElement;
    if (!scene) return;
    const observer = new ResizeObserver(() => draw());
    observer.observe(scene);
    return () => observer.disconnect();
  }, []);
  return (
    <svg ref={svg} className={css.wires} aria-hidden="true">
      {edges.map(({ from, to, tone, strong, dashed }, index) => {
        const line = lines[index];
        if (!line) return null;
        const [x, y, X, Y] = line;
        const bend = (X - x) * 0.56;
        return (
          <g key={`${from}>${to}`} data-tone={tone}>
            <path
              d={`M${x} ${y} C${x + bend} ${y} ${X - bend} ${Y} ${X} ${Y}`}
              strokeWidth={strong ? 2 : 1.25}
              strokeDasharray={dashed ? "4 4" : undefined}
            />
            <circle cx={x} cy={y} r={strong ? 3 : 2.2} />
            {arrows ? (
              <path className={css.arrowhead} d={`M${X} ${Y}l-7 -3.5v7z`} />
            ) : (
              <circle cx={X} cy={Y} r={2.2} />
            )}
          </g>
        );
      })}
    </svg>
  );
}

function Column(props: {
  readonly title: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className={css.column} role="group" aria-label={props.title}>
      <div className={css.columnHead}>
        <span>{props.title}</span>
        {props.action}
      </div>
      {props.children}
    </div>
  );
}

const Mini = ({ tasks }: { readonly tasks: readonly Task[] }) => (
  <span className={css.mini}>
    {statuses.map((status) => {
      const count = withStatus(tasks, status).length;
      return count > 0 && <i key={status} data-status={status} style={{ flex: count }} />;
    })}
  </span>
);

const groupHint: Readonly<Record<Status, string>> = {
  accepted: "Evidence accepted",
  running: "Receipt recorded",
  review: "Needs a verdict",
  unconfirmed: "No receipt yet",
  waiting: "Not dispatched",
};

function folds(tasks: readonly Task[], status: Status) {
  const count = withStatus(tasks, status).length;
  return tasks.length > pageSize && count > (status === "unconfirmed" ? 2 : 1);
}

type Move = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";
const moves: Readonly<Record<Move, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

function nearestNode(scene: HTMLElement, from: HTMLElement, [dx, dy]: readonly [number, number]) {
  const center = (node: HTMLElement) => {
    const box = node.getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  };
  const [x, y] = center(from);
  let best: HTMLElement | undefined;
  let bestScore = Infinity;
  for (const node of scene.querySelectorAll<HTMLElement>("[data-node]")) {
    if (!node.offsetWidth) continue;
    const [u, v] = center(node);
    const along = (u - x) * dx + (v - y) * dy;
    const score = along + 2 * Math.abs((u - x) * dy + (v - y) * dx);
    if (along > 1 && score < bestScore) [best, bestScore] = [node, score];
  }
  return best;
}

const home = { scale: 1, x: 0, y: 0 };
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

export function WorkMap(
  props: Commands & {
    readonly focus: Focus;
    readonly onFocus: (focus: Focus) => void;
    readonly onAddWave: () => void;
    readonly onAddTask: (waveId: string) => void;
    readonly onList: (waveId: string, status: Status | "") => void;
    readonly onHistory: (taskId: string) => void;
    readonly children: ReactNode;
  },
) {
  const { board, focus, onFocus } = props;
  const focused = focus.kind === "task" ? findTask(board, focus.id) : undefined;
  const [lastWave, setLastWave] = useState(focused?.waveId ?? currentWave(board)?.id);
  const waveId = focus.kind === "wave" ? focus.id : (focused?.waveId ?? lastWave);
  const wave = (waveId && findWave(board, waveId)) || currentWave(board);
  const local = wave ? tasksIn(board, wave.id) : [];

  const place = (task: Task | undefined) => {
    const tasks = task ? tasksIn(board, task.waveId) : [];
    if (!task || !folds(tasks, task.status)) return { group: undefined, page: 0 };
    const index = withStatus(tasks, task.status).findIndex(({ id }) => id === task.id);
    return { group: task.status, page: Math.floor(index / pageSize) };
  };
  const [opened, setOpened] = useState<{ group: Status | undefined; page: number }>(() =>
    place(focused),
  );
  const [centerId, setCenterId] = useState<string>();
  const [pages, setPages] = useState({ before: 0, after: 0 });
  const center = centerId === undefined ? undefined : findTask(board, centerId);

  const [view, setView] = useState(home);
  const chosenWave = center ? undefined : wave?.id;
  const stage = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number }>(undefined);
  const [query, setQuery] = useState("");
  // On a narrow page the waves are a strip that scrolls sideways, and the chosen one can start outside it.
  useLayoutEffect(() => {
    const node = scene.current?.querySelector<HTMLElement>(
      `[data-node="wave:${CSS.escape(chosenWave ?? "")}"]`,
    );
    const strip = node?.parentElement;
    if (node && strip && strip.scrollWidth > strip.clientWidth)
      strip.scrollLeft = node.offsetLeft - (strip.clientWidth - node.offsetWidth) / 2;
  }, [chosenWave]);

  const pan = (next: typeof home) => {
    const width = scene.current?.offsetWidth ?? 0;
    const height = scene.current?.offsetHeight ?? 0;
    const spare = Math.abs(next.scale - 1);
    setView({
      scale: next.scale,
      x: clamp(next.x, width * (0.32 + spare)),
      y: clamp(next.y, height * (0.38 + spare)),
    });
  };
  const zoom = (delta: number) => {
    const scale = Math.min(2.4, Math.max(0.65, view.scale + delta));
    const ratio = scale / view.scale;
    const width = stage.current?.offsetWidth ?? 0;
    const height = stage.current?.offsetHeight ?? 0;
    pan({
      scale,
      x: view.x * ratio + (width * (1 - ratio)) / 2,
      y: view.y * ratio + (height * (1 - ratio)) / 2,
    });
  };

  const showWave = (id: string, group?: Status) => {
    setLastWave(id);
    setOpened({ group, page: 0 });
    onFocus({ kind: "wave", id });
  };
  const reveal = (task: Task) => {
    setCenterId(undefined);
    setLastWave(task.waveId);
    setOpened(place(task));
    onFocus({ kind: "task", id: task.id });
    setView(home);
  };
  const trace = (task: Task | undefined) => {
    if (!task) return;
    setCenterId(task.id);
    setPages({ before: 0, after: 0 });
    onFocus({ kind: "task", id: task.id });
    setView(home);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (event.metaKey || event.ctrlKey || event.altKey || target.closest("input")) return;
    if (event.key === "0") setView(home);
    else if (event.key === "+" || event.key === "=") zoom(0.15);
    else if (event.key === "-") zoom(-0.15);
    else {
      const node = target.closest<HTMLElement>("[data-node]");
      const move = moves[event.key as Move];
      if (!node || !move || !scene.current || !stage.current) return;
      const next = nearestNode(scene.current, node, move);
      if (next) {
        next.focus({ preventScroll: true });
        const box = next.getBoundingClientRect();
        const frame = stage.current.getBoundingClientRect();
        pan({
          scale: view.scale,
          x:
            view.x +
            Math.max(0, frame.left - box.left + 5) -
            Math.max(0, box.right - frame.right + 5),
          y:
            view.y +
            Math.max(0, frame.top - box.top + 5) -
            Math.max(0, box.bottom - frame.bottom + 5),
        });
        next.scrollIntoView({ block: "nearest" });
      }
    }
    event.preventDefault();
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button || (event.target as HTMLElement).closest("button")) return;
    drag.current = { id: event.pointerId, x: event.clientX - view.x, y: event.clientY - view.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start?.id === event.pointerId)
      pan({ scale: view.scale, x: event.clientX - start.x, y: event.clientY - start.y });
  };
  const endDrag = () => {
    drag.current = undefined;
  };

  const leaf = (task: Task, extra?: string) => (
    <button
      key={task.id}
      type="button"
      data-node={`task:${task.id}`}
      data-status={task.status}
      className={css.node}
      aria-pressed={focused?.id === task.id}
      onClick={() => onFocus({ kind: "task", id: task.id })}
    >
      <span className={css.nodeTop}>
        <StateMark className={css.kind} board={board} task={task} />
        <span className={css.mono}>{task.id}</span>
      </span>
      <b>{task.title}</b>
      <span className={css.label}>{extra ?? task.owner}</span>
    </button>
  );

  const edges: Edge[] = [];
  let columns: ReactNode;
  if (center) {
    const before = board.tasks.filter(({ id }) => center.needs.includes(id));
    const after = dependents(board, center.id);
    const middle = `task:${center.id}`;
    for (const { id, status } of before) {
      const met = status === "accepted";
      edges.push({
        from: `task:${id}`,
        to: middle,
        tone: met ? "teal" : "gold",
        strong: true,
        dashed: !met,
      });
    }
    for (const { id } of after) {
      const met = center.status === "accepted";
      edges.push({
        from: middle,
        to: `task:${id}`,
        tone: met ? "teal" : "steel",
        strong: true,
        dashed: !met,
      });
    }
    const side = (title: string, tasks: readonly Task[], key: "before" | "after", none: string) => {
      const { page, shown } = paged(tasks, pages[key], pageSize);
      return (
        <Column title={title}>
          {shown.map((task) =>
            leaf(task, `${task.owner} · ${findWave(board, task.waveId)?.title ?? ""}`),
          )}
          {!tasks.length && <div className={css.void}>{none}</div>}
          <Pager
            page={page}
            size={pageSize}
            total={tasks.length}
            onPage={(next) => setPages({ ...pages, [key]: next })}
          />
        </Column>
      );
    };
    columns = (
      <>
        {side("Prerequisites", before, "before", "No prerequisites")}
        <Column title="Current task">{leaf(center, findWave(board, center.waveId)?.title)}</Column>
        {side("Dependents", after, "after", "No dependent tasks")}
      </>
    );
  } else {
    const verified = withStatus(board.tasks, "accepted").length;
    const percent = board.tasks.length ? Math.floor((verified / board.tasks.length) * 100) : 0;
    const open = opened.group && folds(local, opened.group) ? opened.group : undefined;
    const members = open ? withStatus(local, open) : [];
    const { page, shown } = paged(members, opened.page, pageSize);
    for (const { id } of board.waves) {
      const chosen = id === wave?.id;
      edges.push({
        from: "program",
        to: `wave:${id}`,
        tone: chosen ? "blue" : "wire",
        strong: chosen,
      });
    }
    if (wave) {
      const from = `wave:${wave.id}`;
      for (const { id, status } of local) {
        const chosen = id === focused?.id;
        const dashed = status === "unconfirmed";
        edges.push({
          from,
          to: `task:${id}`,
          tone: dashed ? "gold" : chosen ? "blue" : "steel",
          strong: chosen,
          dashed,
        });
      }
      for (const status of statuses) edges.push({ from, to: `group:${status}`, tone: "steel" });
    }
    columns = (
      <>
        <Column title="Program">
          <button
            type="button"
            data-node="program"
            className={`${css.node} ${css.sum}`}
            aria-pressed={focus.kind === "program"}
            onClick={() => onFocus({ kind: "program" })}
          >
            <span
              className={css.ring}
              style={{ backgroundImage: `conic-gradient(var(--teal) ${percent}%, var(--line) 0)` }}
            >
              <b>{percent}%</b>
            </span>
            <b>
              {verified} of {board.tasks.length} verified
            </b>
            <span className={css.label}>{plural(board.waves.length, "wave")}</span>
          </button>
        </Column>
        <Column
          title="Waves"
          action={
            <button type="button" onClick={props.onAddWave}>
              Add wave
            </button>
          }
        >
          {board.waves.map(({ id, title }, index) => {
            const tasks = tasksIn(board, id);
            const lost = withStatus(tasks, "unconfirmed").length;
            return (
              <button
                key={id}
                type="button"
                data-node={`wave:${id}`}
                className={css.node}
                aria-pressed={id === wave?.id && focus.kind !== "program"}
                onClick={() => showWave(id)}
              >
                <span className={css.nodeTop}>
                  <b>
                    <span className={css.order}>{String(index + 1).padStart(2, "0")}</span> {title}
                  </b>
                  <span className={css.mono}>
                    {withStatus(tasks, "accepted").length}/{tasks.length}
                  </span>
                </span>
                <Mini tasks={tasks} />
                {lost > 0 && (
                  <span className={css.band}>
                    <Icon name="unconfirmed" />
                    {lost} unconfirmed
                  </span>
                )}
              </button>
            );
          })}
        </Column>
        <Column
          title={open ? statusLabel[open] : "Assignments"}
          action={
            open ? (
              <button type="button" onClick={() => setOpened({ group: undefined, page: 0 })}>
                Collapse
              </button>
            ) : (
              wave && (
                <button type="button" onClick={() => props.onAddTask(wave.id)}>
                  Add here
                </button>
              )
            )
          }
        >
          {open
            ? shown.map((task) => leaf(task))
            : statuses.toReversed().flatMap((status) => {
                const bucket = withStatus(local, status);
                if (!folds(local, status)) return bucket.map((task) => leaf(task));
                return (
                  <button
                    key={status}
                    type="button"
                    data-node={`group:${status}`}
                    data-status={status}
                    className={css.node}
                    aria-expanded={false}
                    onClick={() => wave && showWave(wave.id, status)}
                  >
                    <span className={css.nodeTop}>
                      <span className={css.kind}>
                        <Icon name={status} />
                        <b>{statusLabel[status]}</b>
                      </span>
                      <span className={css.stackmark}>{bucket.length}</span>
                    </span>
                    <span className={css.label}>{groupHint[status]}</span>
                  </button>
                );
              })}
          {!local.length && <div className={css.void}>No tasks in this wave</div>}
          <Pager
            page={page}
            size={pageSize}
            total={members.length}
            onPage={(next) => setOpened({ group: open, page: next })}
          />
        </Column>
      </>
    );
  }

  const found = query.trim()
    ? board.tasks.filter((task) => matches(board, task, query)).slice(0, 12)
    : [];
  const pick = (task: Task | undefined) => {
    if (!task) return;
    setQuery("");
    reveal(task);
  };

  return (
    <>
      <section className={css.board} aria-label="Work map" onKeyDown={onKeyDown}>
        <div className={css.controls}>
          <div
            className={css.find}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setQuery("");
            }}
          >
            <Icon name="search" />
            <input
              type="search"
              autoComplete="off"
              placeholder="Find task or worker"
              aria-label="Find task or worker"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setQuery("");
                if (event.key === "Enter") pick(found[0]);
              }}
            />
            {query.trim() && (
              <div className={css.results} role="group" aria-label="Search results">
                {found.map((task) => (
                  // Safari does not focus a clicked button, so the press must not blur the field first.
                  <button
                    key={task.id}
                    type="button"
                    onPointerDown={(event) => event.preventDefault()}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pick(task)}
                  >
                    <span className={css.mono}>{task.id}</span>
                    <span className={css.clip}>{task.title}</span>
                    <span className={css.state} data-status={task.status}>
                      {stateLabel(board, task)}
                    </span>
                  </button>
                ))}
                {!found.length && <p className={css.empty}>No matches</p>}
              </div>
            )}
          </div>
          <div className={css.switcher} role="group" aria-label="Map view">
            <button
              type="button"
              aria-pressed={!center}
              onClick={() => (focused ? reveal(focused) : setCenterId(undefined))}
            >
              Waves
            </button>
            <button
              type="button"
              aria-pressed={!!center}
              disabled={!board.tasks.length}
              onClick={() =>
                trace(
                  focused ??
                    local.find(({ status }) => status !== "accepted") ??
                    local[0] ??
                    board.tasks[0],
                )
              }
            >
              Dependencies
            </button>
          </div>
          <div className={css.zoom}>
            <IconButton label="Zoom out" icon="minus" onClick={() => zoom(-0.15)} />
            <span className={css.mono}>{Math.round(view.scale * 100)}%</span>
            <IconButton label="Zoom in" icon="plus" onClick={() => zoom(0.15)} />
            <IconButton label="Fit map" icon="fit" onClick={() => setView(home)} />
          </div>
        </div>
        <div
          ref={stage}
          className={css.stage}
          data-zoomed={view.scale > 1}
          style={{
            backgroundPosition: `${view.x}px ${view.y}px`,
            backgroundSize: `${20 * view.scale}px ${20 * view.scale}px`,
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        >
          <div
            ref={scene}
            className={css.scene}
            data-mode={center ? "dependencies" : "waves"}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          >
            <Wires edges={edges} arrows={!!center} />
            {columns}
          </div>
        </div>
        {props.children}
      </section>
      {focused ? (
        <TaskDetail {...props} task={focused}>
          <button
            type="button"
            className={css.button}
            onClick={() => (center?.id === focused.id ? reveal(focused) : trace(focused))}
          >
            <Icon name="map" />
            {center?.id === focused.id ? "Back to waves" : "Trace dependencies"}
          </button>
          <button type="button" className={css.button} onClick={() => props.onHistory(focused.id)}>
            <Icon name="history" />
            View history
          </button>
        </TaskDetail>
      ) : (
        focus.kind === "wave" &&
        wave && (
          <WaveDetail
            title={wave.title}
            tasks={local}
            onList={(status) => props.onList(wave.id, status)}
          />
        )
      )}
    </>
  );
}

function WaveDetail(props: {
  readonly title: string;
  readonly tasks: readonly Task[];
  readonly onList: (status: Status | "") => void;
}) {
  return (
    <section className={css.panel} aria-label={`Wave ${props.title}`}>
      <div className={css.line}>
        <h2>{props.title}</h2>
        <button type="button" className={css.button} onClick={() => props.onList("")}>
          View task list
        </button>
      </div>
      <div className={css.ops}>
        {statuses.map((status) => {
          const count = withStatus(props.tasks, status).length;
          return (
            count > 0 && (
              <button
                key={status}
                type="button"
                className={css.button}
                data-status={status}
                onClick={() => props.onList(status)}
              >
                <Icon name={status} />
                {count} {statusLabel[status].toLowerCase()}
              </button>
            )
          );
        })}
      </div>
    </section>
  );
}
