import { useEffect, useReducer, useRef, useState } from "react";

import {
  currentWave,
  findTask,
  isOpen,
  matches,
  statuses,
  statusLabel,
  tasksIn,
  withStatus,
  type Focus,
  type Status,
} from "./board.ts";
import { DispatchForm, ProgramForm, ScheduleForm, TaskForm, WaveForm } from "./forms.tsx";
import { planPrefix } from "./coordinator.ts";
import type { Board, Task } from "./model.ts";
import {
  Claim,
  Icon,
  IconButton,
  paged,
  Pager,
  Prompt,
  RunHint,
  State,
  Time,
  type IconName,
} from "./parts.tsx";
import { TaskDetail, type Commands } from "./TaskDetail.tsx";
import { WorkMap } from "./WorkMap.tsx";
import css from "./foreman.module.css";

const tabs = [
  ["Map", "map"],
  ["List", "list"],
  ["Agents", "agents"],
  ["Schedule", "calendar"],
  ["History", "history"],
] as const satisfies readonly (readonly [string, IconName])[];
type Tab = (typeof tabs)[number][0];
type Drawer =
  | { readonly kind: "program" | "wave" | "dispatch" }
  | { readonly kind: "task"; readonly waveId: string | undefined };
const drawerTitle = {
  program: "Program settings",
  wave: "Add a wave",
  dispatch: "Dispatch work",
  task: "Add a task",
};

const rowsPerPage = 10;
const maxTimer = 2 ** 31 - 1;

function useStartTime(at: string | null) {
  const [turn, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const left = at === null ? NaN : Date.parse(at) - Date.now();
    if (!(left > 0)) return;
    const timer = setTimeout(tick, Math.min(left + 50, maxTimer));
    return () => clearTimeout(timer);
  }, [at, turn]);
}

function initialFocus(board: Board): Focus {
  const lost = board.tasks.find(({ status }) => status === "unconfirmed");
  if (lost) return { kind: "task", id: lost.id };
  const wave = board.tasks.length ? currentWave(board) : undefined;
  return wave ? { kind: "wave", id: wave.id } : { kind: "program" };
}

function Rows(
  props: Commands & {
    readonly tasks: readonly Task[];
    readonly empty: string;
    readonly byOwner?: boolean;
    readonly onMap: (id: string) => void;
    readonly onHistory: (id: string) => void;
  },
) {
  const { board, tasks } = props;
  const [wanted, setPage] = useState(0);
  const [openId, setOpenId] = useState<string>();
  const { page, shown } = paged(tasks, wanted, rowsPerPage);
  // An open row stays when a live change moves it out of this list, so unsaved entries survive.
  const moved =
    openId && !shown.some(({ id }) => id === openId) ? findTask(board, openId) : undefined;
  if (!tasks.length && !moved) return <p className={css.empty}>{props.empty}</p>;
  return (
    <>
      <ul className={css.rows}>
        {(moved ? [...shown, moved] : shown).map((task) => {
          const open = openId === task.id;
          return (
            <li key={task.id}>
              <button
                type="button"
                className={css.row}
                data-by={props.byOwner ? "owner" : "title"}
                aria-expanded={open}
                onClick={() => setOpenId(open ? undefined : task.id)}
              >
                <span className={css.mono}>{task.id}</span>
                <span className={css.clip}>{props.byOwner ? task.owner : task.title}</span>
                <span className={`${css.clip} ${css.secondary}`}>
                  {props.byOwner ? task.title : task.owner}
                </span>
                <State board={board} task={task} />
                <Icon name={open ? "down" : "right"} />
              </button>
              {open && (
                <TaskDetail {...props} task={task}>
                  <button type="button" className={css.button} onClick={() => props.onMap(task.id)}>
                    <Icon name="map" />
                    Show on map
                  </button>
                  <button
                    type="button"
                    className={css.button}
                    onClick={() => props.onHistory(task.id)}
                  >
                    <Icon name="history" />
                    View history
                  </button>
                </TaskDetail>
              )}
            </li>
          );
        })}
      </ul>
      <Pager
        page={page}
        size={rowsPerPage}
        total={tasks.length}
        onPage={(next) => {
          setOpenId(undefined);
          setPage(next);
        }}
      />
    </>
  );
}

function WaveBars(props: {
  readonly board: Board;
  readonly waveId: string;
  readonly onWave: (waveId: string) => void;
}) {
  const { board, waveId, onWave } = props;
  const largest = Math.max(1, ...board.waves.map(({ id }) => tasksIn(board, id).length));
  return (
    <section className={css.panel} aria-label="Waves">
      {board.waves.map(({ id, title }, index) => {
        const tasks = tasksIn(board, id);
        return (
          <button
            key={id}
            type="button"
            className={css.wave}
            aria-pressed={id === waveId}
            onClick={() => onWave(id === waveId ? "" : id)}
          >
            <span className={css.mono}>{String(index + 1).padStart(2, "0")}</span>
            <span className={css.clip}>{title}</span>
            <span className={css.track}>
              <span className={css.bar} style={{ width: `${(tasks.length / largest) * 100}%` }}>
                {statuses.map((status) => {
                  const count = withStatus(tasks, status).length;
                  return (
                    count > 0 && <i key={status} data-status={status} style={{ flex: count }} />
                  );
                })}
              </span>
            </span>
            <span className={css.mono}>
              {withStatus(tasks, "accepted").length}/{tasks.length}
            </span>
          </button>
        );
      })}
    </section>
  );
}

function Legend(props: {
  readonly board: Board;
  readonly selected: Status | "";
  readonly onStatus: (status: Status) => void;
}) {
  return (
    <div className={css.legend} role="group" aria-label="Filter by state">
      {statuses.map((status) => (
        <button
          key={status}
          type="button"
          data-status={status}
          aria-pressed={props.selected === status}
          onClick={() => props.onStatus(status)}
        >
          <i className={css.dot} />
          <b>{withStatus(props.board.tasks, status).length}</b> {statusLabel[status]}
        </button>
      ))}
    </div>
  );
}

const day = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.valueOf())
    ? iso
    : date.toLocaleDateString(undefined, { dateStyle: "full" });
};

function History(props: {
  readonly board: Board;
  readonly taskId: string | undefined;
  readonly onAll: () => void;
}) {
  const { board, taskId } = props;
  const [wanted, setPage] = useState(0);
  const events = board.history.filter((entry) => !taskId || entry.taskId === taskId).toReversed();
  const { page, shown } = paged(events, wanted, 20);
  return (
    <section aria-label="History">
      {taskId && (
        <div className={`${css.line} ${css.note}`}>
          <b>
            {taskId} · {findTask(board, taskId)?.title}
          </b>
          <button type="button" className={css.button} onClick={props.onAll}>
            All events
          </button>
        </div>
      )}
      {!events.length && <p className={css.empty}>No events yet.</p>}
      {[...Map.groupBy(shown, ({ at }) => day(at))].map(([date, entries]) => (
        <section key={date} aria-label={date}>
          <h3 className={css.day}>{date}</h3>
          <ol className={css.events}>
            {entries.map((entry, index) => (
              <li key={index}>
                <Time iso={entry.at} only="time" />
                <div>
                  <b>{(entry.taskId && findTask(board, entry.taskId)?.title) || board.title}</b>
                  <span className={css.prose}>{entry.message}</span>
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}
      <Pager page={page} size={20} total={events.length} onPage={setPage} />
    </section>
  );
}

export type ForemanProps = Commands;

export function Foreman(props: ForemanProps) {
  const { board, busy, apply, handoff } = props;
  useStartTime(board.at);
  const [tab, setTab] = useState<Tab>("Map");
  const [focus, setFocus] = useState(() => initialFocus(board));
  const [mapTurn, remountMap] = useReducer((count: number) => count + 1, 0);
  const [drawer, setDrawer] = useState<Drawer>();
  const [query, setQuery] = useState("");
  const [waveId, setWaveId] = useState("");
  const [status, setStatus] = useState<Status | "">("");
  const [owner, setOwner] = useState("");
  const [historyTask, setHistoryTask] = useState<string>();
  const panel = useRef<HTMLElement>(null);
  const trigger = useRef<Element>(null);

  useEffect(() => {
    if (!drawer) return;
    panel.current?.scrollIntoView({ block: "nearest" });
    panel.current?.focus({ preventScroll: true });
  }, [drawer]);

  const open = (next: Drawer) => {
    trigger.current = document.activeElement;
    setDrawer(next);
  };
  const close = () => {
    setDrawer(undefined);
    if (trigger.current instanceof HTMLElement) trigger.current.focus({ preventScroll: true });
  };
  const showOnMap = (id: string) => {
    setFocus({ kind: "task", id });
    setTab("Map");
    remountMap();
  };
  const showHistory = (id: string | undefined) => {
    setHistoryTask(id);
    setTab("History");
  };
  const showList = (wave: string, state: Status | "") => {
    setQuery("");
    setWaveId(wave);
    setStatus(state);
    setTab("List");
  };

  const verified = withStatus(board.tasks, "accepted").length;
  const lost = withStatus(board.tasks, "unconfirmed");
  const [firstLost] = lost;
  const used = lost.length + withStatus(board.tasks, "running").length;
  const future = board.at !== null && Date.parse(board.at) > Date.now();
  const active = board.tasks.filter(isOpen);
  const owners = [...new Set(active.map((task) => task.owner))].sort();
  const chosenOwner = owners.includes(owner) ? owner : "";
  const filtered = board.tasks.filter(
    (task) =>
      (!waveId || task.waveId === waveId) &&
      (!status || task.status === status) &&
      matches(board, task, query),
  );
  const navigation = { onMap: showOnMap, onHistory: showHistory };
  const common = { board, busy, apply };
  const coordinator = (
    <Prompt text={handoff()}>
      <RunHint />
    </Prompt>
  );
  const planned = board.tasks.length > 0;

  return (
    <div className={css.root}>
      <header className={css.head}>
        <div className={css.brand}>
          <Icon name="mark" />
          <h1>{board.title}</h1>
          <IconButton label="Edit program" icon="edit" onClick={() => open({ kind: "program" })} />
        </div>
        {board.waves.length > 0 && (
          <div className={css.ops}>
            <button
              type="button"
              className={css.button}
              aria-label={board.paused ? "Resume dispatch" : "Pause dispatch"}
              disabled={busy}
              onClick={() => void apply({ type: "pause", paused: !board.paused })}
            >
              <Icon name={board.paused ? "play" : "pause"} />
              {board.paused ? "Resume" : "Pause"}
            </button>
            <button
              type="button"
              className={css.button}
              onClick={() =>
                open({
                  kind: "task",
                  waveId: focus.kind === "wave" ? focus.id : currentWave(board)?.id,
                })
              }
            >
              <Icon name="plus" />
              Add task
            </button>
            {planned && (
              <button
                type="button"
                className={css.primary}
                onClick={() => open({ kind: "dispatch" })}
              >
                Dispatch
              </button>
            )}
          </div>
        )}
      </header>

      {planned && (
        <div className={css.facts}>
          <span className={board.paused ? css.gold : css.teal}>
            {board.paused ? "New work paused" : future ? "Waiting for start time" : "Open for work"}
          </span>
          <span>
            <b>{verified}</b> of {board.tasks.length} verified
          </span>
          <span className={css.capacity}>
            <meter min={0} max={board.capacity} value={used} aria-label="Worker slots in use" />
            <span>
              <b>{used}</b> of {board.capacity} slots in use
            </span>
          </span>
          {board.at && (
            <span>
              {future ? "Starts" : "Start time"} <Time iso={board.at} />
              {!board.scheduleReceipt && " · not scheduled in T3"}
            </span>
          )}
        </div>
      )}

      {firstLost && (
        <button type="button" className={css.attention} onClick={() => showOnMap(firstLost.id)}>
          <Icon name="unconfirmed" />
          <span>
            {lost.length} {lost.length === 1 ? "launch is" : "launches are"} unconfirmed
          </span>
          <Icon name="right" />
        </button>
      )}

      {drawer && (
        <section
          ref={panel}
          tabIndex={-1}
          className={css.panel}
          aria-label={drawerTitle[drawer.kind]}
        >
          <div className={css.line}>
            <h2>{drawerTitle[drawer.kind]}</h2>
            <IconButton label="Close" icon="close" onClick={close} />
          </div>
          {drawer.kind === "program" && <ProgramForm {...common} onDone={close} />}
          {drawer.kind === "wave" && <WaveForm {...common} onDone={close} />}
          {drawer.kind === "task" && (
            <TaskForm key={drawer.waveId} {...common} waveId={drawer.waveId} onDone={close} />
          )}
          {drawer.kind === "dispatch" && (
            <DispatchForm
              {...common}
              onReserved={(task) => {
                setDrawer(undefined);
                showOnMap(task.id);
              }}
            />
          )}
        </section>
      )}

      {board.waves.length > 0 && (
        <nav className={css.tabs} aria-label="Foreman views">
          {tabs.map(([name, icon]) => (
            <button
              key={name}
              type="button"
              aria-current={tab === name ? "page" : undefined}
              onClick={() => {
                setHistoryTask(undefined);
                setTab(name);
              }}
            >
              <Icon name={icon} />
              {name}
            </button>
          ))}
        </nav>
      )}

      {!board.waves.length && !drawer && (
        <section className={css.start} aria-label="Set up program">
          <Icon name="map" />
          <h2>Nothing planned yet</h2>
          <p>
            Foreman splits a goal into tasks, runs a few agents at a time and holds every result
            until someone reviews it.
          </p>
          <div className={css.panel}>
            <h2>Ask an agent to plan it</h2>
            <Prompt text={`${planPrefix}Describe what you want done`}>
              Send this in a thread. The agent adds waves and tasks here without starting them.
            </Prompt>
          </div>
          <div className={css.panel}>
            <h2>Or start it yourself</h2>
            <WaveForm {...common} />
          </div>
        </section>
      )}
      {tab === "Map" && board.waves.length > 0 && (
        <>
          <WorkMap
            key={mapTurn}
            {...props}
            focus={focus}
            onFocus={setFocus}
            onAddWave={() => open({ kind: "wave" })}
            onAddTask={(wave) => open({ kind: "task", waveId: wave })}
            onList={showList}
            onHistory={showHistory}
          >
            <Legend board={board} selected="" onStatus={(next) => showList("", next)} />
          </WorkMap>
          {!board.tasks.length && !drawer && (
            <section className={css.panel} aria-label="Add the first task">
              <h2>Add the first task</h2>
              <TaskForm {...common} />
            </section>
          )}
          {board.tasks.length > 0 && focus.kind === "program" && (
            <section className={css.panel} aria-label="Program">
              <h2>{board.title}</h2>
              {coordinator}
            </section>
          )}
        </>
      )}

      {tab === "List" && (
        <>
          {board.waves.length > 0 && <WaveBars board={board} waveId={waveId} onWave={setWaveId} />}
          <Legend
            board={board}
            selected={status}
            onStatus={(next) => setStatus(next === status ? "" : next)}
          />
          <div className={css.filters}>
            <input
              type="search"
              aria-label="Search work"
              placeholder="Find task or worker"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {(query || waveId || status) && (
              <button type="button" className={css.button} onClick={() => showList("", "")}>
                Clear filters
              </button>
            )}
          </div>
          <Rows
            key={`${waveId}:${status}:${query}`}
            {...props}
            {...navigation}
            tasks={filtered}
            empty={board.tasks.length ? "No matching tasks." : "No tasks yet."}
          />
        </>
      )}

      {tab === "Agents" && (
        <>
          <p className={css.note}>
            Workers named on reserved, running and in-review tasks. Foreman does not check whether
            they are online.
          </p>
          {owners.length > 1 && (
            <div className={css.ops} role="group" aria-label="Filter by worker">
              {owners.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={css.button}
                  aria-pressed={name === chosenOwner}
                  onClick={() => setOwner(name === chosenOwner ? "" : name)}
                >
                  {name} <b>{active.filter((task) => task.owner === name).length}</b>
                </button>
              ))}
            </div>
          )}
          <Rows
            key={chosenOwner}
            {...props}
            {...navigation}
            byOwner
            tasks={active.filter((task) => !chosenOwner || task.owner === chosenOwner)}
            empty="No work is assigned to an agent right now."
          />
        </>
      )}

      {tab === "Schedule" && (
        <>
          <section className={css.panel} aria-label="Start time">
            <div className={css.line}>
              <h2>Program start time</h2>
              {board.at && (
                <span className={board.scheduleReceipt ? css.hint : css.gold}>
                  {board.scheduleReceipt ? "Receipt recorded" : "No receipt recorded"}
                </span>
              )}
            </div>
            <p className={css.hint}>
              No task can be dispatched before this time. A T3 agent creates the schedule that
              starts the coordinator.
            </p>
            {board.scheduleReceipt && (
              <div className={css.facts}>
                <span>
                  Unverified receipt <span className={css.mono}>{board.scheduleReceipt}</span>
                </span>
                <span>
                  Supplied by a user or agent. Changing the time does not cancel the schedule in T3.
                </span>
              </div>
            )}
            {board.scheduleClaim && (
              <div className={css.facts}>
                <Claim claim={board.scheduleClaim} />
                {!board.scheduleReceipt && (
                  <span>
                    The schedule may already exist in T3. Check that thread before creating another.
                  </span>
                )}
              </div>
            )}
            <ScheduleForm {...common} />
            {coordinator}
          </section>
          <h2 className={css.section}>Not dispatched</h2>
          <Rows
            {...props}
            {...navigation}
            tasks={withStatus(board.tasks, "waiting")}
            empty="No tasks are waiting."
          />
        </>
      )}

      {tab === "History" && (
        <History
          key={historyTask}
          board={board}
          taskId={historyTask}
          onAll={() => setHistoryTask(undefined)}
        />
      )}
    </div>
  );
}
