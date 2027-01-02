import { refusal } from "./lists.ts";
import type { Board, Task } from "./model.ts";
import {
  acted,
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

/*
 * UNDECIDED. Everything in this file assumes that the coordinator's model starts the workers with
 * `delegate_task` and tells the board what T3 answered. If the plugin starts them itself, this file goes,
 * and with it the actions dispatch, link, claimSchedule and scheduled. Nothing else knows about claims,
 * keys or receipts, apart from their place in a task's progress.
 */

/** Holds a place for one launch. Only the thread that holds it may ask T3 for the worker. */
export function launch(board: Board, task: Task, call: Call): Outcome {
  const { now, key, thread } = call;
  const reason = refusal(board, task, now);
  if (reason !== null) return fail(reason);
  if (!board.going) return fail("The user has not said go yet.");
  if (!key || !thread) return fail("Missing launch key.");
  const attempt = task.attempt + 1;
  const message = `Launched attempt ${attempt} of ${task.id}.`;
  return changeTask(without(board, "planning"), call, message, {
    ...acted(task),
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
    ...acted(task),
    progress: { is: "working", receipt, ...(threadId && { threadId }) },
    since: call.now,
  };
  if (action.threadId && action.threadId === call.thread)
    return fail("You hand the work out and decide on it. Another thread must do it.");
  const holder = board.tasks.find(
    (other) =>
      other.priorReceipts?.includes(receipt) ||
      (other !== task && "receipt" in other.progress && other.progress.receipt === receipt),
  );
  const current = action.attempt === task.attempt;
  if (!current || (progress.is !== "starting" && progress.is !== "working"))
    return retain(board, call, `Late receipt for ${label}: ${receipt}`, task);
  if (holder) return fail(`The receipt ${receipt} belongs to ${holder.id}.`);
  if (progress.is === "starting") return changeTask(board, call, `Started ${label}.`, next);
  // The same worker goes on, after an answer or because T3 says that it still runs.
  if (progress.receipt === receipt) return changeTask(board, call, `${task.id} goes on.`, next);
  if (!action.threadId || action.threadId !== progress.threadId)
    return fail(`The ${label} already has the receipt ${progress.receipt}.`);
  const priorReceipts = [...(task.priorReceipts ?? []), progress.receipt];
  return changeTask(board, call, `${task.id} goes on.`, { ...next, priorReceipts });
}

export function claimSchedule(board: Board, action: Of<"claimSchedule">, call: Call): Outcome {
  const { now, key, thread } = call;
  if (board.paused || !key || !thread || board.at !== action.at)
    return fail("No matching future start is available.");
  if (Date.parse(action.at) <= Date.parse(now)) return fail("That start time has passed.");
  if (board.scheduleReceipt || board.scheduleClaim)
    return fail("Already claimed. Reconcile the existing schedule.");
  const scheduleClaim = { threadId: thread, key };
  return change(board, call, `Asked T3 to wake ${thread}.`, { scheduleClaim });
}

export function scheduled(board: Board, action: Of<"scheduled">, call: Call): Outcome {
  const { at, receipt } = action;
  if (at !== board.at) return fail(`The program is not scheduled for ${at}.`);
  if (action.key !== board.scheduleClaim?.key)
    return fail("This claim no longer owns the schedule.");
  if (receipt === board.scheduleReceipt) return keep(board);
  if (board.scheduleReceipt !== null)
    return fail(`The schedule already has the receipt ${board.scheduleReceipt}.`);
  const message = `Confirmed the schedule for ${at}: ${receipt}`;
  return change(board, call, message, { scheduleReceipt: receipt });
}
