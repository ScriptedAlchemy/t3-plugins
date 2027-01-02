import type { Board, Task, Todo } from "./model.ts";

/*
 * Everything that says how a plan stands comes from two lists: `todo`, what the coordinator can do now
 * without waiting for anyone, and `asks`, what only the person can do.
 */

const isLater = (iso: string, now: string) => Date.parse(iso) > Date.parse(now);

const isDone = ({ progress }: Task) => progress.is === "done";
/** A scheduler slot is reserved until the worker reports, even if its run has already ended. */
export const isBusy = ({ progress }: Task) =>
  progress.is === "starting" || progress.is === "working";
/** It takes one of the agents that the person allows here. Other machines have a limit of their own. */
export const isBusyHere = (task: Task) => isBusy(task) && !task.place?.machine;
export const isFullHere = (board: Board) => board.tasks.filter(isBusyHere).length >= board.capacity;
/** Whether the machines have to be read before this task can start. */
export const isPicky = ({ system, heavy }: Task) => system !== undefined || heavy === true;
/** It waits for a machine with the system that it needs, or for the person to provide one. */
export const lacksMachine = ({ progress, place }: Task) =>
  progress.is === "todo" && (place?.waits !== undefined || place?.missing === true);
/** It may start elsewhere although no agent is free here. */
const mayLeave = (task: Task) => isPicky(task) && (!task.place || lacksMachine(task));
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

function waitingOn(board: Board): ReadonlyMap<string, readonly Task[]> {
  const links = new Map<string, Task[]>();
  for (const task of board.tasks) if (!isDone(task)) {
    for (const id of new Set(task.needs)) {
      const next = links.get(id) ?? [];
      next.push(task);
      links.set(id, next);
    }
  }
  return links;
}

/** What the person or a missing machine holds back, and everything that needs it. Nothing else has to wait. */
function heldOutside(board: Board): ReadonlySet<string> {
  const open = board.tasks.filter(
    (task) => !isDone(task) && (isOpen(task) || isForbidden(task) || lacksMachine(task)),
  );
  const held = new Set(open.map(({ id }) => id));
  if (held.size) {
    const links = waitingOn(board);
    // A Set visits the members added while it is being walked.
    for (const id of held) for (const task of links.get(id) ?? []) held.add(task.id);
  }
  return held;
}

/**
 * The unfinished work a task waits for: what it needs, and everything in earlier stages. A later stage
 * does not wait for work that a question or a missing machine holds back, unless it needs that work.
 */
export function blockersIn(board: Board) {
  const order = new Map(board.waves.map(({ id }, index) => [id, index]));
  const place = ({ waveId }: Task) => order.get(waveId) ?? 0;
  const open = board.tasks.filter((task) => !isDone(task));
  let held: ReadonlySet<string> | undefined;
  return (task: Task) => {
    const ownNeeds = new Set(task.needs);
    const needs: Task[] = [], before: Task[] = [];
    const stage = place(task);
    for (const other of open) {
      if (other.id === task.id) continue;
      if (ownNeeds.has(other.id)) needs.push(other);
      else if (place(other) < stage) before.push(other);
    }
    if (before.length) held ??= heldOutside(board);
    return { needs, earlier: before.filter(({ id }) => !held?.has(id)) };
  };
}
type Blockers = ReturnType<typeof blockersIn>;
export const blockers = (board: Board, task: Task) => blockersIn(board)(task);
const blocked = (task: Task, get: Blockers) => {
  const { needs, earlier } = get(task);
  return needs.length + (task.progress.is === "todo" ? earlier.length : 0) > 0;
};
export const isBlocked = (board: Board, task: Task) => blocked(task, blockersIn(board));

/** The person accepted this result. Until its commits are in, it is not done. */
export const isApproved = ({ progress, decision }: Task) =>
  progress.is === "reported" && decision?.accepted === true;

/** What the person has to say before this task can go on, if anything. */
export function officialQuestion(board: Board, task: Task): string | undefined {
  return questionFor(board, task, blockersIn(board));
}
function questionFor(board: Board, task: Task, get: Blockers): string | undefined {
  if (isDone(task) || blocked(task, get)) return undefined;
  if (isForbidden(task)) return permissionText(task.outside!);
  const undecided = task.progress.is === "reported" && !isApproved(task);
  return undecided && board.reviews === "user" ? resultText(task) : undefined;
}

/** The person has to say something before anyone may decide about this task. */
export const waitsForPerson = (board: Board, task: Task) =>
  isOpen(task) || officialQuestion(board, task) !== undefined;

/** Why a task cannot start now, or null when it can. */
export function refusal(board: Board, task: Task, now: string): string | null {
  return refusalFor(board, task, now, blockersIn(board), board.tasks.filter(isBusyHere).length);
}
function refusalFor(board: Board, task: Task, now: string, get: Blockers, busy: number): string | null {
  const { id, attempt, progress } = task;
  if (progress.is === "starting")
    return `Thread ${progress.claim.threadId} asked T3 for attempt ${attempt} of ${id} and never confirmed it. Link its worker, or redo it if there is none.`;
  if (progress.is !== "todo") return `${id} is ${progress.is}.`;
  if (board.paused) return "The user paused new work.";
  if (board.at !== null && isLater(board.at, now)) return `Work starts at ${board.at}.`;
  const { needs, earlier } = get(task);
  const [first] = [...needs, ...earlier];
  if (first) return `${id} waits for ${first.id} to be accepted.`;
  if (isOpen(task)) return `${id} waits for the user's answer.`;
  if (isForbidden(task))
    return `${id} waits for the user's permission: ${task.outside}. Only T3's record of their answer gives it, and Foreman reads that when your turn ends.`;
  const { place, asked } = task;
  if (place?.missing && asked?.choice === undefined) return `${id} waits for the user. ${place.reason}`;
  if (place?.waits && isLater(place.waits.again, now))
    return `${id} waits for a machine. Look again at ${place.waits.again}.`;
  // Another machine may have room for it. It is tried once each time a worker ends.
  return busy < board.capacity || mayLeave(task)
    ? null
    : `All ${board.capacity} agents are busy.`;
}

/**
 * What could start now, in the order of the stages: as many as there are free agents here, and work that
 * another machine may take.
 */
export function ready(board: Board, now: string): readonly Task[] {
  const order = board.waves.map(({ id }) => id);
  const busy = board.tasks.filter(isBusyHere).length;
  const get = blockersIn(board);
  return board.tasks
    .filter((task) => !task.place?.missing && refusalFor(board, task, now, get, busy) === null)
    .sort((a, b) => order.indexOf(a.waveId) - order.indexOf(b.waveId))
    .filter((task, at) => at < board.capacity - busy || mayLeave(task));
}

/** What the coordinator can do now without waiting for anyone, most urgent first. */
export function todo(board: Board, now: string): readonly Todo[] {
  const list: Todo[] = [];
  const add = (what: "act" | "report" | "decide" | "dispatch", tasks: readonly Task[]) => {
    for (const { id, attempt } of tasks) list.push({ do: what, taskId: id, attempt });
  };
  const { tasks } = board;
  const get = blockersIn(board);
  const official = tasks.flatMap((task) => {
    const question = isOpen(task) ? undefined : questionFor(board, task, get);
    return question === undefined ? [] : [{ task, question }];
  });
  const isAnswered = ({ task, question }: (typeof official)[number]) =>
    task.asked?.text === question;
  // The person said no, or something else than yes.
  add(
    "act",
    official.filter(isAnswered).map(({ task }) => task),
  );
  const missing = tasks.filter((task) => lacksMachine(task) && task.place?.missing);
  add(
    "act",
    missing.filter(({ asked }) => asked?.choice !== undefined),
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
        !blocked(task, get) &&
        !isOpen(task) && questionFor(board, task, get) === undefined,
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
    for (const { id, attempt, place, asked } of missing)
      if (!asked) list.push({ do: "ask", taskId: id, attempt, question: place!.reason });
    add("dispatch", ready(board, now));
    const again = tasks
      .flatMap((task) => (lacksMachine(task) ? (task.place?.waits?.again ?? []) : []))
      .filter((at) => isLater(at, now))
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    if (again && !(board.look && isLater(board.look.at, now)))
      list.push({ do: "look-again", at: again });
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
  return heldThrough(task, waitingOn(board));
}
function heldThrough(task: Task, links: ReadonlyMap<string, readonly Task[]>): readonly Task[] {
  const seen = new Set([task.id]);
  const held: Task[] = [];
  for (const id of seen) for (const other of links.get(id) ?? []) {
    if (seen.has(other.id)) continue;
    seen.add(other.id);
    held.push(other);
  }
  return held;
}

/** What only the person can do. The answer that frees the most work comes first. */
export function asks(board: Board, now: string): readonly Ask[] {
  let links: ReadonlyMap<string, readonly Task[]> | undefined;
  const questions = board.tasks.flatMap((task) => {
    if (!isOpen(task) || isDone(task)) return [];
    links ??= waitingOn(board);
    return [{ is: "question" as const, task, weight: heldThrough(task, links).length }];
  });
  questions.sort((a, b) => b.weight - a.weight);
  const ordered: Ask[] = questions.map(({ is, task }) => ({ is, task }));
  const rest = stopped(board, now);
  return rest.length ? [{ is: "stopped", left: rest }, ...ordered] : ordered;
}
