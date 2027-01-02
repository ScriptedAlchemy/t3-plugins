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

type System = NonNullable<Task["system"]>;
export const systemName = (system: System) => systems[system].name;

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
  /** Missing when the task runs here, or nowhere yet. */
  readonly machine?: Machine;
  /** A machine that could do it has no room now. */
  readonly waits?: true;
  /** No machine can do it before the person does something. */
  readonly missing?: true;
}
/** What the board knows of the machines' systems, with what they say now. */
export function systemsOf(board: Board, machines: readonly Machine[]) {
  const known = new Map(Object.entries(board.systems ?? {}));
  for (const { environmentId, os } of machines) if (os) known.set(environmentId, os);
  return Object.fromEntries([...known].slice(-64));
}
const list = (labels: readonly string[]) => labels.join(", ");
/** Why nothing can take a task that needs this system, in words that say what to do. */
function without(system: System, fitting: readonly Machine[], silent: readonly Machine[]): Choice {
  const name = systemName(system);
  const change = "change what this task needs";
  const unfit = fitting.filter((one) => one.unfit);
  if (unfit.length < fitting.length)
    return { reason: `Waits for a free ${name} machine.`, waits: true };
  if (unfit.length)
    return {
      reason: `${unfit.map(({ label, unfit: why }) => `${label} cannot do this task: ${why!.replace(/\.$/, "")}.`).join(" ")} Fix that, link another ${name} machine, or ${change}.`,
      missing: true,
    };
  const unknown = silent.length
    ? ` ${list(silent.map(({ label }) => label))} did not answer, so its system is not known.`
    : "";
  return { reason: `No ${name} machine is linked.${unknown} Link one, or ${change}.`, missing: true };
}
/**
 * Here, unless this machine has not got the system that the task needs, or the task is heavy and another
 * machine has more room. A task never runs on another system than the one it needs, but heavy is only a wish. `machines` is what the Machines plugin reported, with the most free one first.
 */
export function choose(
  board: Board,
  task: Task,
  machines: readonly Machine[],
  here: string | undefined,
): Choice {
  const { system: needed } = task;
  const system = needed && systems[needed];
  if (!machines.length)
    return system
      ? {
          reason: `The Machines plugin is not installed, so no ${system.name} machine can be found. Install it on your machines, or change what this task needs.`,
          missing: true,
        }
      : { reason: "The Machines plugin is not there, so no other machine was looked at." };
  const own = machines.find(({ environmentId }) => environmentId === here);
  if (!own && !system) return { reason: "The load of the machines is not known." };
  const known = systemsOf(board, machines);
  const fits = ({ environmentId }: Machine) => !system || known[environmentId] === system.os;
  const load = own?.verdict === "busy" || own?.verdict === "overloaded" ? own.verdict : undefined;
  const lacks = !own || !fits(own);
  if (!lacks && !(task.heavy && load))
    return { reason: system ? `This machine has ${system.name}.` : "This machine has room." };
  const why = lacks
    ? `The task needs ${system!.name}, which this machine does not have.`
    : `The task is heavy, and this machine is ${load}.`;
  const [machine] = machines
    .filter((one) => one !== own && !one.unfit && rank(one) < verdicts.length && fits(one))
    // What is as busy as this machine gains nothing, unless only it has what the task needs.
    .filter((one) => lacks || rank(one) < rank(own!))
    .map((one) => ({ one, workers: workersOn(board, one.environmentId) }))
    .filter(({ workers }) => workers < mostElsewhere)
    // The sort keeps the reported order among equals.
    .sort((a, b) => rank(a.one) - rank(b.one) || a.workers - b.workers)
    .map(({ one }) => one);
  if (!machine && lacks) {
    const others = machines.filter((one) => one !== own);
    return without(
      needed!,
      others.filter(fits),
      others.filter(({ environmentId }) => !known[environmentId]),
    );
  }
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
export const placeWords = ({ machine, reason, waits, missing }: Place) =>
  waits || missing ? reason : `${machine ? machine.label : "This machine"}. ${reason}`;
