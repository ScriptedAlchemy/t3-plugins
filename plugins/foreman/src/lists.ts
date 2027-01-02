import type { Board, Task, Todo } from "./model.ts";

/*
 * Everything that says how a plan stands comes from two lists: `todo`, what the coordinator can do now
 * without waiting for anyone, and `asks`, what only the person can do.
 */

const isLater = (iso: string, now: string) => Date.parse(iso) > Date.parse(now);

const isDone = ({ progress }: Task) => progress.is === "done";
/** An agent is at it. A result that is being checked uses none. */
export const isBusy = ({ progress }: Task) =>
  progress.is === "starting" || progress.is === "working";
/** The person has not answered yet. */
export const isOpen = ({ asked }: Task) => asked !== undefined && asked.choice === undefined;
/** It may not start before the person allows what it does. */
export const isForbidden = ({ progress, outside, allowed }: Task) =>
  progress.is === "todo" && outside !== undefined && allowed === undefined;

/** The two questions that only a person may answer, in the words that they have to be asked in. */
export const permissionText = (outside: string) => `May an agent do this? ${outside}`;
const resultText = ({ title, attempt }: Task) =>
  `Accept the result of “${title}”?${attempt > 1 ? ` This is attempt ${attempt}.` : ""}`;
/** Whether this is such a question, and not one that the coordinator thought of. */
export const isOfficial = (task: Task, text: string) =>
  text === (task.outside && permissionText(task.outside)) || text === resultText(task);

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

/** What the person has to say before this task can go on, if anything. */
export function officialQuestion(board: Board, task: Task): string | undefined {
  if (isDone(task) || isBlocked(board, task)) return undefined;
  if (isForbidden(task)) return permissionText(task.outside!);
  const undecided = task.progress.is === "reported" && !isApproved(task);
  return undecided && board.reviews === "user" ? resultText(task) : undefined;
}

/** The person has to say something before anyone may decide about this task. */
export const waitsForPerson = (board: Board, task: Task) =>
  isOpen(task) || officialQuestion(board, task) !== undefined;

/** Why a task cannot start now, or null when it can. */
export function refusal(board: Board, task: Task, now: string): string | null {
  const { id, attempt, progress } = task;
  if (progress.is === "starting")
    return `Thread ${progress.claim.threadId} asked T3 for attempt ${attempt} of ${id} and never confirmed it. Link its worker, or redo it if there is none.`;
  if (progress.is !== "todo") return `${id} is ${progress.is}.`;
  if (board.paused) return "The user paused new work.";
  if (board.at !== null && isLater(board.at, now)) return `Work starts at ${board.at}.`;
  const { needs, earlier } = blockers(board, task);
  const [first] = [...needs, ...earlier];
  if (first) return `${id} waits for ${first.id} to be accepted.`;
  if (isOpen(task)) return `${id} waits for the user's answer.`;
  if (isForbidden(task))
    return `${id} waits for the user's permission: ${task.outside}. Only T3's record of their answer gives it, and Foreman reads that when your turn ends.`;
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
  const add = (what: "act" | "report" | "decide" | "dispatch", tasks: readonly Task[]) => {
    for (const { id, attempt } of tasks) list.push({ do: what, taskId: id, attempt });
  };
  const { tasks } = board;
  const official = tasks.flatMap((task) => {
    const question = isOpen(task) ? undefined : officialQuestion(board, task);
    return question === undefined ? [] : [{ task, question }];
  });
  const isAnswered = ({ task, question }: (typeof official)[number]) =>
    task.asked?.text === question;
  // The person said no, or something else than yes.
  add(
    "act",
    official.filter(isAnswered).map(({ task }) => task),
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
        !isBlocked(board, task) &&
        !waitsForPerson(board, task),
    ),
  );
  // T3 took this launch or never saw it. Sent again, it is the same one.
  add(
    "dispatch",
    tasks.filter(({ progress }) => progress.is === "starting"),
  );
  // Nothing starts from a plan that may be half changed, or before the person said go.
  if (board.planning) list.push({ do: "complete-plan" });
  else if (board.going) {
    for (const one of official)
      if (!isAnswered(one)) {
        const { task, question } = one;
        list.push({ do: "ask", taskId: task.id, attempt: task.attempt, question });
      }
    add("dispatch", ready(board, now));
  }
  const later = board.at !== null && isLater(board.at, now);
  if (later && !board.paused && !board.scheduleReceipt) list.push({ do: "schedule" });
  return list;
}

/** What is left to do. Nobody is sent after it while a plan waits for its go or the person paused it. */
export const left = (board: Board, now: string) =>
  board.paused || !(board.going || board.planning) ? [] : todo(board, now);

/** Three turns in a row that change nothing mean that a fourth would not help either. */
export const maxIdle = 2;

/** The work that is left although nobody is at it, and nobody will be before the person goes on. */
export function stopped(board: Board, now: string): readonly Todo[] {
  const { coordinator, going } = board;
  const over = going
    ? coordinator?.stopped || (coordinator?.idle ?? 0) > maxIdle
    : coordinator?.ended !== undefined;
  return over ? left(board, now) : [];
}

export type Ask =
  | { readonly is: "question"; readonly task: Task }
  | { readonly is: "stopped"; readonly left: readonly Todo[] };

/** The unfinished work that cannot start until this task is done. */
export function heldBy(board: Board, task: Task): readonly Task[] {
  const seen = new Set([task]);
  for (const current of seen)
    for (const other of board.tasks)
      if (!isDone(other) && other.needs.includes(current.id)) seen.add(other);
  return [...seen].slice(1);
}

/** What only the person can do. The answer that frees the most work comes first. */
export function asks(board: Board, now: string): readonly Ask[] {
  const questions = board.tasks.flatMap((task): Ask[] =>
    isOpen(task) && !isDone(task) ? [{ is: "question", task }] : [],
  );
  const weight = (ask: Ask) => (ask.is === "stopped" ? 0 : heldBy(board, ask.task).length);
  questions.sort((a, b) => weight(b) - weight(a));
  const rest = stopped(board, now);
  return rest.length ? [{ is: "stopped", left: rest }, ...questions] : questions;
}
