import type { Board, Task } from "./model.ts";
import { ready } from "./rules.ts";

/** What a person reads on the map, the list and the phone, so a state never has two names. */
export const looks = {
  result: { label: "Needs you", tone: "warning", why: "result to check" },
  unsure: { label: "Needs you", tone: "warning", why: "may not have started" },
  working: { label: "Working", tone: "info" },
  starting: { label: "Starting", tone: "info" },
  queued: { label: "Queued", tone: "muted" },
  waiting: { label: "Waiting", tone: "muted" },
  done: { label: "Done", tone: "success" },
} as const;
export type State = keyof typeof looks;
export const states = [
  "unsure",
  "result",
  "working",
  "starting",
  "queued",
  "waiting",
  "done",
] as const satisfies readonly State[];

/** Finished first, so a stage's bar fills from the left. */
export const progress = [
  "done",
  "working",
  "starting",
  "result",
  "unsure",
  "queued",
  "waiting",
] as const satisfies readonly State[];

/** T3 confirms a launch within seconds. Calling it lost any sooner would alarm on every start. */
const launchGrace = 2 * 60_000;

export const tasksIn = (board: Board, waveId: string) =>
  board.tasks.filter((task) => task.waveId === waveId);
export const findTask = (board: Board, id: string | undefined) =>
  board.tasks.find((task) => task.id === id);
export const findWave = (board: Board, id: string) => board.waves.find((wave) => wave.id === id);
export const dependents = (board: Board, id: string) =>
  board.tasks.filter((task) => task.needs.includes(id));

/** The unfinished work a task waits for: what it needs, and everything in earlier stages. */
export function blockers(board: Board, task: Task) {
  const order = board.waves.map((wave) => wave.id);
  const position = order.indexOf(task.waveId);
  const open = board.tasks.filter((other) => other.status !== "accepted" && other.id !== task.id);
  const needs = open.filter((other) => task.needs.includes(other.id));
  const earlier = open.filter(
    (other) => order.indexOf(other.waveId) < position && !needs.includes(other),
  );
  return { needs, earlier };
}

const isBlocked = (board: Board, task: Task) => {
  const { needs, earlier } = blockers(board, task);
  return needs.length + earlier.length > 0;
};

function stateOf(board: Board, task: Task, now: string): State {
  switch (task.status) {
    case "accepted":
      return "done";
    case "running":
      return "working";
    case "review":
      return "result";
    case "unconfirmed":
      return task.since && Date.parse(now) - Date.parse(task.since) < launchGrace
        ? "starting"
        : "unsure";
    case "waiting":
      return isBlocked(board, task) ? "waiting" : "queued";
  }
}

/** How much unfinished work cannot start until this task is accepted. */
function heldBy(board: Board, task: Task) {
  const order = board.waves.map((wave) => wave.id);
  const later = (other: Task) => order.indexOf(other.waveId) > order.indexOf(task.waveId);
  const seen = new Set<Task>([task]);
  // A Set visits the members added while it is being walked.
  for (const current of seen)
    for (const other of board.tasks)
      if (other.status !== "accepted" && (other.needs.includes(current.id) || later(other)))
        seen.add(other);
  return seen.size - 1;
}

/** The tasks that stop waiting once this one is accepted. */
export function unlockedBy(board: Board, task: Task) {
  const tasks = board.tasks.map((other) =>
    other.id === task.id ? { ...other, status: "accepted" as const } : other,
  );
  const next = { ...board, tasks };
  return board.tasks.filter(
    (other) =>
      other.status === "waiting" &&
      other.id !== task.id &&
      isBlocked(board, other) &&
      !isBlocked(next, other),
  );
}

export type Survey = ReturnType<typeof survey>;
/** Everything the screens say about a board at one moment. */
export function survey(board: Board, now: string) {
  const { tasks } = board;
  const state = new Map(tasks.map((task) => [task.id, stateOf(board, task, now)]));
  const withState = (...wanted: readonly State[]) =>
    tasks.filter(({ id }) => wanted.some((one) => state.get(id) === one));
  const order = board.waves.map((wave) => wave.id);
  const queued = withState("queued").sort(
    (a, b) => order.indexOf(a.waveId) - order.indexOf(b.waveId),
  );
  const used = tasks.filter(({ status }) => status === "running" || status === "unconfirmed");
  const free = Math.max(0, board.capacity - used.length);
  const holds = new Map(tasks.map((task) => [task.id, 0]));
  const needs = withState("result", "unsure");
  for (const task of needs) holds.set(task.id, heldBy(board, task));
  needs.sort((a, b) => (holds.get(b.id) ?? 0) - (holds.get(a.id) ?? 0));
  const phase = !tasks.length
    ? "empty"
    : tasks.every(({ status }) => status === "accepted")
      ? "done"
      : tasks.every(({ attempt }) => attempt === 0)
        ? "planned"
        : "active";
  return {
    board,
    now,
    phase,
    state: (task: Task): State => state.get(task.id) ?? "waiting",
    withState,
    /** What waits on a person, with the answer that frees the most work first. */
    needs,
    queued,
    /** What the next Run Foreman starts. */
    startable: queued.filter((task) => ready(board, task, now)).slice(0, free),
    free,
    later: board.at !== null && Date.parse(board.at) > Date.parse(now) ? board.at : null,
  } as const;
}

export const count = (amount: number, word: string) =>
  `${amount} ${word}${amount === 1 ? "" : "s"}`;
const needYou = (amount: number) => `${amount} need${amount === 1 ? "s" : ""} you`;

/** One line that says how the plan stands, and whether it waits for a person. */
export function statusLine({ board, phase, needs, withState }: Survey) {
  const total = board.tasks.length;
  const paused = board.paused ? " · paused" : "";
  switch (phase) {
    case "empty":
      return { text: "No plan yet", need: "" };
    case "planned":
      return { text: `${count(total, "task")} planned · nothing started${paused}`, need: "" };
    case "done":
      return { text: `All ${total} done`, need: "" };
    case "active":
      return {
        text: `${withState("done").length} of ${total} done${paused}`,
        need: needs.length ? needYou(needs.length) : "",
      };
  }
}

export function list(names: readonly string[]) {
  const shown = names.length > 4 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return shown.length < 2
    ? (shown[0] ?? "")
    : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}
const titles = (tasks: readonly Task[]) => list(tasks.map(({ title }) => title));

export function waitingReason(view: Survey, task: Task, starts: (iso: string) => string) {
  const { needs, earlier } = blockers(view.board, task);
  if (needs.length) return `Waits for ${titles(needs)}.`;
  if (earlier.length) {
    const { waves } = view.board;
    const stages = waves.filter(({ id }) => earlier.some(({ waveId }) => waveId === id));
    return `Waits until ${list(stages.map(({ title }) => title))} is done.`;
  }
  if (view.board.paused) return "New work is paused.";
  if (view.later) return `Starts ${starts(view.later)}.`;
  return view.free
    ? "An agent can take it now."
    : `All ${view.board.capacity} agents are busy, so it starts when one reports.`;
}

/** What accepting a task does, in words, before anyone presses it. */
export function acceptEffect(board: Board, task: Task) {
  const unlocked = unlockedBy(board, task);
  const waiting = dependents(board, task.id).filter(
    (other) => other.status === "waiting" && !unlocked.includes(other),
  ).length;
  const still = `still ${waiting === 1 ? "waits" : "wait"} for other work.`;
  if (unlocked.length)
    return `Unlocks ${titles(unlocked)}.${waiting ? ` ${waiting} more ${still}` : ""}`;
  if (waiting) return `Marks it done. ${count(waiting, "task")} ${still}`;
  const open = board.tasks.some(({ id, status }) => id !== task.id && status !== "accepted");
  return open ? "Marks it done. Nothing waits for it." : "Finishes the plan.";
}

export interface Receipt {
  readonly title: string;
  readonly text: string;
}
/** What an answer did, for the line that replaces the question. */
export function receiptFor(board: Board, task: Task, accepted: boolean): Receipt {
  if (!accepted)
    return {
      title: "Sent back.",
      text: `${task.owner} gets your reason when Foreman runs next.`,
    };
  const unlocked = unlockedBy(board, task);
  const last = board.tasks.every(({ id, status }) => id === task.id || status === "accepted");
  return {
    title: "Accepted.",
    text: unlocked.length
      ? `${titles(unlocked)} ${unlocked.length === 1 ? "is" : "are"} queued now.`
      : last
        ? "That was the last one."
        : "Nothing else was waiting only for this.",
  };
}

/** Who answered, in the records. Agents read it there. */
const person = "The user";
const noReason = "Accepted without a note.";
/** The same answer from the map and from a phone screen. */
export const verdict = (task: Task, accepted: boolean, reason: string) =>
  ({
    type: "verify",
    taskId: task.id,
    attempt: task.attempt,
    reviewer: person,
    decision: accepted ? "accept" : "reject",
    reason: reason.trim() || noReason,
  }) as const;

/** Why an earlier attempt came back, while the task has no newer answer. */
export const sentBack = ({ status, verdict: last }: Task) =>
  status !== "accepted" && last?.decision === "reject" ? last : undefined;

export const matches = (view: Survey, task: Task, query: string) =>
  [task.id, task.title, task.owner, looks[view.state(task)].label]
    .join(" ")
    .toLowerCase()
    .includes(query.trim().toLowerCase());

/** Everything accepted work left behind. */
export const madeBy = (board: Board) =>
  board.tasks.flatMap((task) =>
    task.status === "accepted" ? (task.made ?? []).map((item) => ({ item, task })) : [],
  );

export function ago(iso: string, now: string) {
  const minutes = Math.round((Date.parse(now) - Date.parse(iso)) / 60_000);
  if (Number.isNaN(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  return minutes < 48 * 60
    ? `${Math.round(minutes / 60)}h ago`
    : `${Math.round(minutes / 1440)}d ago`;
}

export function clock(iso: string, now: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return iso;
  const sameDay = date.toDateString() === new Date(now).toDateString();
  return date.toLocaleString(undefined, {
    ...(sameDay ? {} : { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
  });
}
