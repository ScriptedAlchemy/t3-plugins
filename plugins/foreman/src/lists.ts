import type { Board, Task, Todo } from "./model.ts";

/*
 * Everything that says how a plan stands comes from two lists: `todo`, what the coordinator can do now
 * without waiting for anyone, and `asks`, what only the person can do.
 */

const since = (iso: string | undefined, now: string) =>
  iso === undefined ? Infinity : Date.parse(now) - Date.parse(iso);

const isDone = ({ progress }: Task) => progress.is === "done";
const isBusy = ({ progress }: Task) => progress.is === "starting" || progress.is === "working";
const isOpen = ({ question }: Task) => question !== undefined && !question.answer;
const isForbidden = ({ progress, outside, allowed }: Task) =>
  progress.is === "todo" && outside !== undefined && allowed === undefined;

/** What the board asks by itself before work that leaves this machine. */
export const permissionText = (outside: string) => `May an agent do this? ${outside}`.slice(0, 300);

/** What the person holds back: those tasks and everything that needs them. Nothing else has to wait. */
function heldByPerson(board: Board): ReadonlySet<string> {
  const open = board.tasks.filter((task) => !isDone(task) && (isOpen(task) || isForbidden(task)));
  const held = new Set(open.map(({ id }) => id));
  // A Set visits the members added while it is being walked.
  for (const id of held)
    for (const task of board.tasks) if (!isDone(task) && task.needs.includes(id)) held.add(task.id);
  return held;
}

/**
 * The unfinished work a task waits for: what it needs, and everything in earlier stages. A later stage
 * does not wait for work that a question holds back, unless it needs that work.
 */
export function blockers(board: Board, task: Task) {
  const order = new Map(board.waves.map(({ id }, index) => [id, index]));
  const place = ({ waveId }: Task) => order.get(waveId) ?? 0;
  const open = board.tasks.filter((other) => !isDone(other) && other.id !== task.id);
  const needs = open.filter(({ id }) => task.needs.includes(id));
  const before = open.filter((other) => place(other) < place(task) && !needs.includes(other));
  const held = before.length ? heldByPerson(board) : undefined;
  return { needs, earlier: before.filter(({ id }) => !held?.has(id)) };
}
export const isBlocked = (board: Board, task: Task) => {
  const { needs, earlier } = blockers(board, task);
  return needs.length + (task.progress.is === "todo" ? earlier.length : 0) > 0;
};

/** The person accepted this result. Until its commits are in, it is not done. */
export const isApproved = ({ progress, decision }: Task) =>
  progress.is === "reported" && decision?.accepted === true;

/** What a task asks the person now: a stored question, a permission, or whether to accept its result. */
export function asksFor(
  board: Board,
  task: Task,
): "question" | "permission" | "result" | undefined {
  if (isDone(task)) return undefined;
  if (isOpen(task)) return "question";
  if (isBlocked(board, task)) return undefined;
  // A refusal is the coordinator's to act on. If it keeps the task as it was, the person is asked again.
  const { outside, question } = task;
  const refused = outside && question?.text === permissionText(outside) && !question.answer?.acted;
  if (isForbidden(task) && !refused) return "permission";
  const undecided = task.progress.is === "reported" && !isApproved(task);
  return undecided && board.reviews === "user" ? "result" : undefined;
}

/** Why a task cannot start now, or null when it can. */
export function refusal(board: Board, task: Task, now: string): string | null {
  const { id, attempt, progress } = task;
  if (progress.is === "starting")
    return `Attempt ${attempt} of ${id} was launched and not confirmed. Link its receipt or redo it.`;
  if (progress.is !== "todo") return `${id} is ${progress.is}.`;
  if (board.paused) return "The user paused new work.";
  if (board.at !== null && !(since(board.at, now) >= 0)) return `Work starts at ${board.at}.`;
  const { needs, earlier } = blockers(board, task);
  const [first] = [...needs, ...earlier];
  if (first) return `${id} waits for ${first.id} to be accepted.`;
  if (isOpen(task)) return `${id} waits for the user's answer.`;
  if (isForbidden(task)) return `${id} waits for the user's permission: ${task.outside}`;
  return board.tasks.filter(isBusy).length < board.capacity
    ? null
    : `All ${board.capacity} agents are busy.`;
}

/** What could start now, in the order of the stages, as many as there are free agents. */
export function ready(board: Board, now: string): readonly Task[] {
  const order = board.waves.map(({ id }) => id);
  const free = board.capacity - board.tasks.filter(isBusy).length;
  return board.tasks
    .filter((task) => refusal(board, task, now) === null)
    .sort((a, b) => order.indexOf(a.waveId) - order.indexOf(b.waveId))
    .slice(0, Math.max(0, free));
}

/** What the coordinator can do now without waiting for anyone, most urgent first. */
export function todo(board: Board, now: string): readonly Todo[] {
  const list: Todo[] = [];
  const add = (what: "act" | "link" | "report" | "decide" | "dispatch", tasks: readonly Task[]) => {
    for (const { id, attempt } of tasks) list.push({ do: what, taskId: id, attempt });
  };
  const { tasks } = board;
  const answered = tasks.filter(
    (task) => !isDone(task) && task.question?.answer && !task.question.answer.acted,
  );
  add("act", answered);
  add(
    "link",
    tasks.filter(({ progress }) => progress.is === "starting"),
  );
  add(
    "report",
    tasks.filter(({ progress }) => progress.is === "working" && progress.ended !== undefined),
  );
  add(
    "decide",
    tasks.filter(
      (task) =>
        task.progress.is === "reported" &&
        !answered.includes(task) &&
        !isBlocked(board, task) &&
        !asksFor(board, task),
    ),
  );
  // Nothing starts from a plan that may be half changed, or before the person said go.
  if (board.planning) list.push({ do: "complete-plan" });
  else if (board.going) add("dispatch", ready(board, now));
  const later = board.at !== null && since(board.at, now) < 0;
  if (later && !board.paused && !board.scheduleReceipt) list.push({ do: "claimSchedule" });
  return list;
}

/** The last thing that happened: to the plan, to the coordinator or to a worker. */
function lastSign({ coordinator, history, tasks }: Board): string {
  const ends = tasks.map(({ progress }) =>
    progress.is === "working" ? progress.ended : undefined,
  );
  return [coordinator?.at, coordinator?.ended, history.at(-1)?.at, ...ends]
    .filter((iso) => iso !== undefined)
    .reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b), "1970-01-01T00:00:00.000Z");
}

/** What is left to do. Nobody is sent after it while a plan waits for its go or the person paused it. */
const left = (board: Board, now: string) =>
  board.paused || !(board.going || board.planning) ? [] : todo(board, now);

/**
 * Which thread has to go on, while work is left. The key names what is waiting and since when, so a
 * second wake for the same thing does nothing.
 */
export function dueWake(board: Board, now: string) {
  const { coordinator } = board;
  if (!coordinator || !left(board, now).length) return undefined;
  const { threadId, at } = coordinator;
  return { threadId, key: `${at}/${lastSign(board)}` } as const;
}

/** T3 itself wakes the coordinator within seconds when a worker is done. */
const patience = 2 * 60_000;
/** A worker's run can end while what it left running goes on, and T3 then wakes the coordinator later. */
const workerPatience = 10 * 60_000;
/** For a coordinator whose end T3 never reports, such as one in a deleted thread. */
const silence = 30 * 60_000;

/** The work that is left although nobody is at it. */
export function stopped(board: Board, now: string): readonly Todo[] {
  const rest = left(board, now);
  const { ended, halted } = board.coordinator ?? {};
  // The person knows that they stopped it.
  if (halted) return rest;
  const expected = rest.every((item) => item.do === "report") ? workerPatience : patience;
  return since(lastSign(board), now) < (ended ? expected : silence) ? [] : rest;
}

export type Ask =
  | { readonly is: NonNullable<ReturnType<typeof asksFor>>; readonly task: Task }
  | { readonly is: "stopped"; readonly left: readonly Todo[] };

/** How much unfinished work cannot start until this task is done. */
function heldBy(board: Board, task: Task) {
  const seen = new Set([task]);
  for (const current of seen)
    for (const other of board.tasks)
      if (!isDone(other) && other.needs.includes(current.id)) seen.add(other);
  return seen.size - 1;
}

/** What only the person can do. The answer that frees the most work comes first. */
export function asks(board: Board, now: string): readonly Ask[] {
  const questions = board.tasks.flatMap((task): Ask[] => {
    const is = asksFor(board, task);
    return is ? [{ is, task }] : [];
  });
  const weight = (ask: Ask) => (ask.is === "stopped" ? 0 : heldBy(board, ask.task));
  questions.sort((a, b) => weight(b) - weight(a));
  const rest = stopped(board, now);
  return rest.length ? [{ is: "stopped", left: rest }, ...questions] : questions;
}
