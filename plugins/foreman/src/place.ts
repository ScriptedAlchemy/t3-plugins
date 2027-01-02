import { isBusy } from "./lists.ts";
import type { Board, Machine, Place, Task } from "./model.ts";

/*
 * Where a task's worker runs. The plan says only what a task needs, because load changes by the minute. The
 * coordinator reads the machines when it starts the task, and this picks one from what it saw.
 */

/** Another machine takes at most this many workers of a plan. Here, the person's own limit counts. */
export const mostElsewhere = 2;

const systems = {
  macos: { name: "macOS", os: "darwin" },
  linux: { name: "Linux", os: "linux" },
  windows: { name: "Windows", os: "win32" },
} as const;

/** The machine that has this task's worker, or nothing when it is this one. */
export const elsewhere = ({ place }: Task) => place?.machine;

/** Best first. A machine with any other verdict never gets a worker from here. */
const verdicts = ["free", "busy"];
const rank = ({ verdict }: Machine) => {
  const at = verdicts.indexOf(verdict);
  return at < 0 ? verdicts.length : at;
};
const workersOn = (board: Board, environmentId: string) =>
  board.tasks.filter((task) => isBusy(task) && elsewhere(task)?.environmentId === environmentId)
    .length;

export interface Choice {
  readonly reason: string;
  /** Missing when the task runs here. */
  readonly machine?: Machine;
}
/**
 * Here, unless this machine has not got what the task needs, or the task is heavy and another machine has
 * more room. `machines` is what the Machines plugin reported, with the most free one first.
 */
export function choose(
  board: Board,
  task: Task,
  machines: readonly Machine[],
  here: string | undefined,
): Choice {
  const own = machines.find(({ environmentId }) => environmentId === here);
  if (!own) return { reason: "The load of the machines is not known." };
  const system = task.system && systems[task.system];
  const fits = ({ os }: Machine) => !system || os === system.os;
  const load = own.verdict === "busy" || own.verdict === "overloaded" ? own.verdict : undefined;
  const lacks = !fits(own);
  if (!lacks && !(task.heavy && load))
    return { reason: system ? `This machine has ${system.name}.` : "This machine has room." };
  const why = lacks
    ? `The task needs ${system!.name}, which this machine does not have.`
    : `The task is heavy, and this machine is ${load}.`;
  const [machine] = machines
    .filter((one) => one !== own && rank(one) < verdicts.length && fits(one))
    // What is as busy as this machine gains nothing, unless only it has what the task needs.
    .filter((one) => lacks || rank(one) < rank(own))
    .map((one) => ({ one, workers: workersOn(board, one.environmentId) }))
    .filter(({ workers }) => workers < mostElsewhere)
    // The sort keeps the reported order among equals.
    .sort((a, b) => rank(a.one) - rank(b.one) || a.workers - b.workers)
    .map(({ one }) => one);
  return machine ? { reason: why, machine } : { reason: `${why} No other machine can take it now.` };
}

/**
 * The start of every branch name that this plan uses on the shared remote. It stays the same once used, also
 * if the title changed between the push and the start.
 */
export function sharedName(board: Board, thread: string, used?: string) {
  if (board.shared) return board.shared;
  const title = board.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-|-$/g, "");
  // Two plans with one title, maybe on two machines, must not share a branch.
  const own = thread.replace(/[^a-zA-Z0-9]/g, "").slice(-8).toLowerCase();
  const earlier = new RegExp(`^(foreman/[a-z0-9-]+-${own})/plan$`).exec(used ?? "")?.[1];
  return earlier ?? `foreman/${title || "plan"}-${own}`;
}
/** Git cannot have a branch `x` beside `x/y`, so the plan's own branch is one level down too. */
export const planBranch = (shared: string) => `${shared}/plan`;
export const resultBranch = (shared: string, { id }: Task, attempt: number) =>
  `${shared}/${id}-${attempt}`;

/** In words for the person. */
export const placeWords = ({ machine, reason }: Place) =>
  `${machine ? machine.label : "This machine"}. ${reason}`;
