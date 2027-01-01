import type { Board, Task, Wave } from "./model.ts";
import { ready } from "./rules.ts";

export type Status = Task["status"];
export const statuses = ["accepted", "running", "review", "unconfirmed", "waiting"] as const;
export const statusLabel: Readonly<Record<Status, string>> = {
  accepted: "Verified",
  running: "Running",
  review: "In review",
  unconfirmed: "Unconfirmed",
  waiting: "Waiting",
};

export type Focus =
  | { readonly kind: "program" }
  | { readonly kind: "wave"; readonly id: string }
  | { readonly kind: "task"; readonly id: string };

export const tasksIn = (board: Board, waveId: string) =>
  board.tasks.filter((task) => task.waveId === waveId);
export const withStatus = (tasks: readonly Task[], status: Status) =>
  tasks.filter((task) => task.status === status);
export const findTask = (board: Board, id: string) => board.tasks.find((task) => task.id === id);
export const findWave = (board: Board, id: string) => board.waves.find((wave) => wave.id === id);
export const isOpen = (task: Task) => task.status !== "accepted" && task.status !== "waiting";

export const currentWave = (board: Board): Wave | undefined =>
  board.waves.find((wave) => tasksIn(board, wave.id).some((task) => task.status !== "accepted")) ??
  board.waves[0];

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

/** The same words on the map, the list and the phone, so a state never has two names. */
export const stateLabel = (board: Board, task: Task, now = new Date().toISOString()) =>
  task.status === "waiting" && ready(board, task, now) ? "Ready" : statusLabel[task.status];

export function waitingReason(board: Board, task: Task, starts: (iso: string) => string) {
  const { needs, earlier } = blockers(board, task);
  if (board.paused) return "New work is paused.";
  if (needs.length) return `Waiting for ${needs.map(({ id }) => id).join(", ")} to be verified.`;
  if (earlier.length)
    return `Waiting for ${earlier.length} ${earlier.length === 1 ? "task" : "tasks"} in earlier waves to be verified.`;
  if (board.at && Date.parse(board.at) > Date.now())
    return `The program starts ${starts(board.at)}.`;
  return "All worker slots are in use. Unconfirmed launches also hold a slot.";
}

export const dependents = (board: Board, id: string) =>
  board.tasks.filter((task) => task.needs.includes(id));

export function downstreamCount(board: Board, id: string) {
  const seen = new Set([id]);
  // A Set visits the members added while it is being walked.
  for (const current of seen) for (const task of dependents(board, current)) seen.add(task.id);
  return seen.size - 1;
}

export const matches = (board: Board, task: Task, query: string) =>
  [task.id, task.title, task.owner, findWave(board, task.waveId)?.title ?? "", task.receipt ?? ""]
    .join(" ")
    .toLowerCase()
    .includes(query.trim().toLowerCase());

export function nextId(prefix: string, items: readonly { readonly id: string }[]) {
  const used = items.map(({ id }) => (id.startsWith(prefix) ? Number(id.slice(prefix.length)) : 0));
  return `${prefix}${Math.max(0, ...used.filter(Number.isSafeInteger)) + 1}`;
}

export function localTime(iso: string, only?: "time") {
  const date = new Date(iso);
  return Number.isNaN(date.valueOf())
    ? iso
    : date.toLocaleString(undefined, {
        ...(only ? {} : { dateStyle: "medium" as const }),
        timeStyle: "short",
      });
}
