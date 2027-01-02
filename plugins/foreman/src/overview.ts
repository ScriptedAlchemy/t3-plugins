import type { Survey } from "./board.ts";
import { lacksMachine } from "./lists.ts";
import type { Task } from "./model.ts";

/** What one agent does now, or what it does next. */
export type Slot =
  /** "Ended": the worker is finished and has not been reported yet, so it still holds its place. */
  | { readonly is: "working" | "ended"; readonly task: Task }
  /** Free, and this task starts there: by itself, or once the person has answered. */
  | { readonly is: "next" | "answer"; readonly task: Task }
  /** Free, and nothing can start there yet. */
  | { readonly is: "free"; readonly amount: number };

/** One slot for each agent that the plan may use: tasks at work, then free ones with what starts there next. */
export function slots(view: Survey): readonly Slot[] {
  const { board, busy, next, questions } = view;
  const ended = (task: Task) => view.workerActivity(task) === "ended";
  const used = [...busy]
    .sort((a, b) => Number(ended(a)) - Number(ended(b)))
    .map((task): Slot => ({ is: ended(task) ? "ended" : "working", task }));
  const answers = questions.filter(
    (task) => task.progress.is === "todo" && !view.waits(task).length && !lacksMachine(task),
  );
  // The person may allow fewer agents than are at work.
  const free = Math.max(0, view.most - used.length);
  const coming: Slot[] = [
    ...next.map((task) => ({ is: "next", task }) as const),
    ...answers.map((task) => ({ is: "answer", task }) as const),
  ].slice(0, free);
  const amount = free - coming.length;
  return [...used, ...coming, ...(amount > 0 ? [{ is: "free", amount } as const] : [])];
}
/** Results that are being checked, or accepted and being brought in. They use no agent. */
export const results = ({ board, state }: Survey) =>
  board.tasks.filter((task) => task.progress.is === "reported" && state(task) === "working");

export interface Coming {
  readonly task: Task;
  /** All of it is at work or nearly done. Empty when the task only waits for a free agent. */
  readonly waits: readonly Task[];
}
/** What starts when something that runs now ends. */
export function upNext(view: Survey): readonly Coming[] {
  const { board, now, busy, next } = view;
  const later = board.at !== null && Date.parse(board.at) > Date.parse(now);
  if (!board.going || board.paused || board.planning || later) return [];
  const running = new Set([...busy, ...results(view)]);
  return board.tasks
    .filter((task) => task.progress.is === "todo" && view.state(task) === "todo")
    .filter((task) => !next.includes(task) && !lacksMachine(task))
    .map((task) => ({ task, waits: view.waits(task) }))
    .filter(({ task, waits }) =>
      // Work that the person has to allow first does not start when an agent is free.
      waits.length ? waits.every((other) => running.has(other)) : !task.outside || task.allowed,
    )
    .sort((a, b) => a.waits.length - b.waits.length);
}

/** What a question holds back: the tasks right after it, and how many more come after those. */
export function heldBack(view: Survey, task: Task) {
  const held = view.held(task);
  const direct = held.filter(({ needs }) => needs.includes(task.id));
  return { direct, more: held.length - direct.length };
}

/** A long list with its middle left out, so that its start and its end still show. */
export function ends<Item>(items: readonly Item[], most: number, last: number) {
  return items.length <= most
    ? { first: items, left: 0, last: [] }
    : {
        first: items.slice(0, most - last - 1),
        left: items.length - most + 1,
        last: items.slice(items.length - last),
      };
}
