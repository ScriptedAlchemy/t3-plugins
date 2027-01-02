import type { Action, Board, Task } from "./model.ts";

export type Outcome = { ok: true; board: Board } | { ok: false; error: string };
export type Of<Type extends Action["type"]> = Extract<Action, { type: Type }>;
/** When, and for an agent's call its own thread as T3 reports it, never as the agent says. */
export interface Call {
  readonly now: string;
  readonly key: string | undefined;
  readonly thread: string | undefined;
}

const historyLimit = 200;

export const fail = (error: string): Outcome => ({ ok: false, error });
export const keep = (board: Board): Outcome => ({ ok: true, board });
export function without<Key extends "going" | "planning" | "reviews" | "scheduleClaim">(
  board: Board,
  key: Key,
): Omit<Board, Key> & Board {
  const { [key]: _, ...rest } = board;
  return rest as Omit<Board, Key> & Board;
}

export function change(
  board: Board,
  { now }: Call,
  message: string,
  patch: Partial<Board>,
  taskId: string | null = null,
): Outcome {
  const history = [...board.history, { at: now, message, taskId }].slice(-historyLimit);
  return keep({ ...board, ...patch, history });
}

/** Puts a task in place of its old self. */
export const changeTask = (board: Board, call: Call, message: string, next: Task): Outcome =>
  change(
    board,
    call,
    message,
    { tasks: board.tasks.map((task) => (task.id === next.id ? next : task)) },
    next.id,
  );

/** The coordinator did something about the answer. */
export function acted(task: Task): Task {
  const { question } = task;
  if (!question?.answer) return task;
  return { ...task, question: { ...question, answer: { ...question.answer, acted: true } } };
}

/** Something about an attempt that is over. It is written down once and changes nothing. */
export function retain(board: Board, call: Call, message: string, task: Task): Outcome {
  const known = board.history.some(
    (entry) => entry.taskId === task.id && entry.message === message,
  );
  return known ? keep(board) : change(board, call, message, {}, task.id);
}
