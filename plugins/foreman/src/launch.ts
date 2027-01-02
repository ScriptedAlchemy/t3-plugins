import { isFullHere, isPicky, lacksMachine, refusal } from "./lists.ts";
import type { Board, Place, Task } from "./model.ts";
import {
  change,
  changeTask,
  fail,
  keep,
  retain,
  without,
  type Call,
  type Of,
  type Outcome,
} from "./outcome.ts";
import { choose, elsewhere, planBranch, resultBranch, sharedName, systemsOf } from "./place.ts";

/*
 * The coordinator starts the workers with `delegate_task` and tells the board what T3 answered. Nothing
 * else knows about claims, keys or receipts, apart from their place in a task's progress.
 */

const minute = 60_000;
/**
 * When to look for a machine again: soon at first, and less often the longer it takes. Tasks that wait look
 * in the same turn, and that is the one which T3 was asked for.
 */
function waitFrom({ look }: Board, { place }: Task, now: string): NonNullable<Place["waits"]> {
  const since = place?.waits?.since ?? now;
  const at = Date.parse(now);
  const next = at + Math.min(30 * minute, Math.max(3 * minute, at - Date.parse(since)));
  const coming = look ? Date.parse(look.at) : 0;
  return { since, again: new Date(coming > at && coming < next ? coming : next).toISOString() };
}

/** Where the next attempt runs, or what the coordinator has to do before that can be said. */
function placeFor(
  board: Board,
  task: Task,
  { machines, pushed, unshared }: Of<"dispatch">,
  thread: string,
  { here, now }: Call,
): { readonly place?: Place; readonly shared?: string } | string {
  if (!isPicky(task)) return {};
  if (!machines)
    return `${task.id} needs a machine. Call the T3 tool ending in machine_load, and dispatch again with its rows as machines, or with [] if there is no such tool.`;
  const { machine, reason, waits, missing } = choose(board, task, machines, here);
  if (waits) return { place: { reason, waits: waitFrom(board, task, now) } };
  if (!machine) return { place: { reason, ...(missing && { missing }) } };
  const { environmentId, label } = machine;
  if (unshared) {
    const why = `${label} cannot get the code: ${unshared}`;
    const systems = systemsOf(board, machines);
    // What only that machine can do does not run here instead.
    return task.system && systems[here ?? ""] !== systems[environmentId]
      ? { place: { reason: `${why} Give this project a remote that both can use, or change what this task needs.`, missing: true } }
      : { place: { reason: `${reason} ${why}` } };
  }
  const shared = sharedName(board, thread, pushed?.branch);
  const branch = planBranch(shared);
  if (pushed?.branch !== branch)
    return [
      `${task.id} goes to ${label} (${environmentId}). ${reason}`,
      `If that machine has no project for this repository or not the model of ${task.owner}, dispatch again with unfit on its row, saying why.`,
      `Otherwise run git push origin HEAD:refs/heads/${branch} and dispatch again with the same machines and pushed: {branch: "${branch}", commit}, where commit is the full git rev-parse HEAD.`,
      "If there is no shared remote or the push fails, say why in unshared instead.",
    ].join(" ");
  const attempt = task.attempt + 1;
  return {
    shared,
    place: {
      reason,
      machine: { environmentId, label, from: pushed, branch: resultBranch(shared, task, attempt) },
    },
  };
}

/**
 * Holds a place for one launch. Asked again by the same thread, it is the same launch: T3 returns the worker
 * that it already started, so a turn cut short between the two loses nothing.
 */
export function launch(board: Board, task: Task, action: Of<"dispatch">, call: Call): Outcome {
  const { now, key, thread } = call;
  const { progress } = task;
  if (progress.is === "starting" && progress.claim.threadId === thread) return keep(board);
  const reason = refusal(board, task, now);
  if (reason !== null) return fail(reason);
  if (!board.going) return fail("The user has not said go yet.");
  if (board.coordinator?.stopped)
    return fail("The user stopped this plan. If they asked you to go on, send start first.");
  if (!key || !thread) return fail("Missing launch key.");
  const chosen = placeFor(board, task, action, thread, call);
  if (typeof chosen === "string") return fail(chosen);
  const { place, shared } = chosen;
  const systems = action.machines?.length && systemsOf(board, action.machines);
  if (systems && JSON.stringify(systems) !== JSON.stringify(board.systems)) board = { ...board, systems };
  // An answer about a missing machine has done its work.
  const { asked: _, ...unasked } = task;
  const own = place && lacksMachine(task) && task.place?.missing ? unasked : task;
  if (place?.waits || place?.missing) {
    const next = { ...own, place };
    // Looking in vain again is no news.
    return task.place?.reason === place.reason && place.waits
      ? keep({ ...board, tasks: board.tasks.map((one) => (one.id === task.id ? next : one)) })
      : changeTask(board, call, `${task.id} has not started. ${place.reason}`, next);
  }
  if (place && !place.machine && isFullHere(board)) {
    const reason = `${place.reason} It waits for a free agent here.`;
    return changeTask(board, call, `${task.id} waits. ${reason}`, { ...own, place: { reason } });
  }
  const attempt = task.attempt + 1;
  const where = place?.machine ? ` on ${place.machine.label}` : "";
  const message = `Launched attempt ${attempt} of ${task.id}${where}.${place ? ` ${place.reason}` : ""}`;
  const next = { ...without(board, "planning"), ...(shared && { shared }) };
  return changeTask(next, call, message, {
    ...own,
    ...(place && { place }),
    attempt,
    progress: { is: "starting", claim: { threadId: thread, key } },
    since: now,
  });
}

/** T3 took a launch, or the same worker goes on. */
export function link(board: Board, task: Task, action: Of<"link">, call: Call): Outcome {
  const { progress } = task;
  const { receipt } = action;
  const label = `attempt ${action.attempt} of ${task.id}`;
  const threadId = action.threadId ?? ("threadId" in progress ? progress.threadId : undefined);
  const next: Task = {
    ...task,
    progress: {
      is: "working",
      ...("claim" in progress && { claim: progress.claim }),
      receipt,
      ...(threadId && { threadId }),
    },
    since: call.now,
  };
  if (action.threadId && action.threadId === call.thread)
    return fail("You hand the work out and decide on it. Another thread must do it.");
  const holder = board.tasks.find(
    (other) => other !== task && "receipt" in other.progress && other.progress.receipt === receipt,
  );
  const current = action.attempt === task.attempt;
  if (!current || (progress.is !== "starting" && progress.is !== "working"))
    return retain(board, call, `Late receipt for ${label}: ${receipt}`, task);
  if (holder) return fail(`The receipt ${receipt} belongs to ${holder.id}.`);
  if (progress.is === "starting") {
    const machine = elsewhere(task);
    // The worker's orders fit only the machine that they were written for.
    const runsOn = action.environmentId === call.here ? undefined : action.environmentId;
    if (runsOn !== machine?.environmentId)
      return fail(
        `The ${label} was to run ${machine ? `on ${machine.label}` : "here"}, and T3 says otherwise. Link it with the environmentId of its remoteChild. If it does run in the wrong place, stop it with task_cancel and send redo.`,
      );
    return changeTask(board, call, `Started ${label}.`, next);
  }
  // The same worker goes on, after an answer or because T3 says that it still runs.
  if (progress.receipt === receipt) return changeTask(board, call, `${task.id} goes on.`, next);
  if (!action.threadId || action.threadId !== progress.threadId)
    return fail(`The ${label} already has the receipt ${progress.receipt}.`);
  return changeTask(board, call, `${task.id} goes on.`, next);
}

export function scheduled(board: Board, action: Of<"scheduled">, call: Call): Outcome {
  const { at, receipt } = action;
  if (at !== board.at && board.tasks.some(({ place }) => place?.waits?.again === at))
    return keep({ ...board, look: { at, receipt } });
  if (at !== board.at) return fail(`The program is not scheduled for ${at}.`);
  if (receipt === board.scheduleReceipt) return keep(board);
  if (board.scheduleReceipt !== null)
    return fail(`The schedule already has the receipt ${board.scheduleReceipt}.`);
  const message = `Confirmed the schedule for ${at}: ${receipt}`;
  return change(board, call, message, { scheduleReceipt: receipt });
}
