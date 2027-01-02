import { launch, link, scheduled } from "./launch.ts";
import {
  blockers,
  isApproved,
  isBusy,
  isOfficial,
  isOpen,
  left,
  officialQuestion,
  waitsForPerson,
} from "./lists.ts";
import type { Action, Artifact, Board, Decision, Task } from "./model.ts";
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

/** The coordinator may send a result back this often before the person decides. */
const maxReturns = 2;
// Without an offset, the same text would mean a different moment on each machine.
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export const initial: Board = {
  title: "Foreman",
  capacity: 3,
  paused: false,
  at: null,
  scheduleReceipt: null,
  waves: [],
  tasks: [],
  history: [],
};

export const worksFor = (board: Board, thread: string) =>
  board.tasks.some(({ progress }) => "threadId" in progress && progress.threadId === thread);

const planEdits: readonly Action["type"][] = ["planning", "configure", "wave", "task"];
const coordinatorOnly: readonly Action["type"][] = [
  ...["planning", "wave", "task", "drop", "dispatch", "link"],
  ...["scheduled", "report", "accept", "ask", "answered"],
] as Action["type"][];

/** Two parties write here: the person, and the one thread that runs the plan. */
function refusedCaller(board: Board, action: Action, { thread }: Call): string | undefined {
  if (!thread)
    return coordinatorOnly.includes(action.type)
      ? "Only the thread that runs the plan does this."
      : undefined;
  if (action.type === "start" && action.threadId && action.threadId !== thread)
    return "Only the user moves the plan to another thread, in Foreman.";
  if (action.type === "reviews" && action.by === "coordinator" && board.reviews)
    return "Only the user can hand the results back to you, in Foreman.";
  if (worksFor(board, thread))
    return "This thread did work for the plan, so it changes nothing here. Tell the thread that gave you the work.";
  const { coordinator } = board;
  // With nothing left to decide, a new plan may come from anywhere.
  const over = board.tasks.every(({ progress }) => progress.is === "done");
  if (!coordinator || coordinator.threadId === thread || (over && planEdits.includes(action.type)))
    return undefined;
  return `Thread ${coordinator.threadId} runs this plan. To go on here, the user presses Continue in Foreman beside this thread. Change nothing until then.`;
}

function defineTask(board: Board, { type: _, ...fields }: Of<"task">, call: Call): Outcome {
  const old = board.tasks.find(({ id }) => id === fields.id);
  if (old && old.progress.is !== "todo")
    return fail(
      `${fields.id} is ${old.progress.is}. Only work that has not started can be edited.`,
    );
  const order = new Map(board.waves.map(({ id }, index) => [id, index]));
  const wave = order.get(fields.waveId);
  if (wave === undefined) return fail(`There is no wave ${fields.waveId}.`);
  const isLater = (task: Task) => (order.get(task.waveId) ?? 0) > wave;

  // An edit in place blocks nothing new. A later stage may run while this task waits for the person.
  const started =
    old?.waveId !== fields.waveId &&
    board.tasks.find((task) => task.progress.is !== "todo" && isLater(task));
  if (started) return fail(`${fields.id} would block ${started.id}, which has already started.`);

  const byId = new Map(board.tasks.map((task) => [task.id, task]));
  for (const need of fields.needs) {
    const needed = byId.get(need);
    if (!needed) return fail(`There is no task ${need}.`);
    if (isLater(needed)) return fail(`${fields.id} cannot need ${need}, which is in a later wave.`);
  }
  const stranded = board.tasks.find(
    (task) => task.needs.includes(fields.id) && (order.get(task.waveId) ?? 0) < wave,
  );
  if (stranded) return fail(`${stranded.id} needs ${fields.id} and is in an earlier wave.`);

  // The graph had no cycle before, so a new one must pass through this task.
  const upstream = new Set(fields.needs);
  for (const id of upstream) for (const need of byId.get(id)?.needs ?? []) upstream.add(need);
  if (upstream.has(fields.id)) return fail(`The needs of ${fields.id} lead back to itself.`);

  if (!old) {
    // Branches of the earlier attempts may still be there, so no number is used twice.
    const attempt = board.dropped?.[fields.id] ?? 0;
    const task: Task = { ...fields, attempt, progress: { is: "todo" }, since: call.now };
    return change(board, call, `Added ${task.id}.`, { tasks: [...board.tasks, task] }, task.id);
  }
  // Unless this edit says so again, the task may change files and needs no machine of its own.
  const { readOnly: _r, system: _s, heavy: _h, place: _p, allowed, asked, ...kept } = old;
  // Permission covers what the person read, not what the task says now. After a no, the changed task asks anew.
  const same = fields.outside === undefined || fields.outside === old.outside;
  const stale =
    asked && (isOfficial(old, asked.text) ? !same || asked.choice : old.place?.missing === true);
  const next = {
    ...kept,
    ...(same && allowed && { allowed }),
    ...(asked && !stale && { asked }),
    ...fields,
    since: call.now,
  };
  return changeTask(board, call, `Edited ${fields.id}.`, next);
}

/** Done or not, the attempt is over. */
function requeue(task: Task, decision: Decision, now: string): Task {
  const { asked, place: _, ...rest } = task;
  const { progress } = task;
  const aboutResult = asked && progress.is === "reported" && isOfficial(task, asked.text);
  return {
    ...rest,
    // A question about a result that is gone has no answer. What the person decided still holds.
    ...(asked?.choice && !aboutResult && { asked }),
    progress: { is: "todo" },
    since: now,
    decision,
  };
}

/**
 * Work that was built on a task keeps its result, but nobody trusts it unseen. Once the task is done
 * again, the coordinator decides once more on what was built on it. Work that still runs goes on.
 */
function recheckAfter(board: Board, id: string): Board {
  const built = new Set([id]);
  // A Set visits the members added while it is being walked.
  for (const one of built)
    for (const task of board.tasks) if (task.needs.includes(one)) built.add(task.id);
  const tasks = board.tasks.map((task): Task => {
    // Its commits are here, wherever they were made, so this is where it is looked at again.
    const { progress, decision: _, place: __, ...rest } = task;
    return built.has(task.id) && progress.is === "done"
      ? { ...rest, progress: { ...progress, is: "reported" } }
      : task;
  });
  return { ...board, tasks };
}

function redo(board: Board, task: Task, action: Omit<Of<"redo">, "type">, call: Call): Outcome {
  const { progress } = task;
  const { reason, owner, attempt } = action;
  // The coordinator carries out what the person said about a result.
  const { asked } = task;
  const refused = asked?.choice !== undefined && asked.text === officialQuestion(board, task);
  const byUser = call.thread === undefined || refused;
  if (progress.is === "todo" || attempt !== task.attempt)
    return fail(`Attempt ${attempt} of ${task.id} is not open.`);
  let returns = byUser ? 0 : (task.returns ?? 0);
  if (!byUser && progress.is === "reported") {
    if (waitsForPerson(board, task)) return fail(`${task.id} waits for the user.`);
    if (returns >= maxReturns)
      return fail(`${task.id} came back ${maxReturns} times already. Ask the user, or drop it.`);
    returns += 1;
  }
  const by = byUser ? "user" : "coordinator";
  // A run that ended without a result brought nothing that could come back.
  const sentBack = progress.is === "reported" || progress.is === "done";
  const next = {
    ...requeue(task, { by, accepted: false, reason, at: call.now }, call.now),
    returns,
    ...(sentBack && { sentBack: { times: (task.sentBack?.times ?? 0) + 1, reason } }),
    ...(owner && { owner }),
  };
  const message = `Attempt ${attempt} of ${task.id} (${task.owner}) is done again: ${reason}`;
  const outcome = changeTask(board, call, message, next);
  return outcome.ok && progress.is === "done"
    ? keep(recheckAfter(outcome.board, task.id))
    : outcome;
}

function accept(
  board: Board,
  task: Task,
  decision: Omit<Decision, "accepted" | "at">,
  brought: readonly Artifact[],
  call: Call,
): Outcome {
  const { progress } = task;
  if (progress.is !== "reported") return fail(`${task.id} has no result to accept.`);
  const [first] = blockers(board, task).needs;
  if (first) return fail(`${task.id} builds on ${first.id}, which is not done.`);
  const made = [...(progress.made ?? []), ...brought];
  if (made.length > 8) return fail("List at most eight things that were made.");
  const next: Task = {
    ...task,
    progress: { ...progress, is: "done", ...(made.length > 0 && { made }) },
    since: call.now,
    decision: { ...decision, accepted: true, at: call.now },
  };
  return changeTask(board, call, `Accepted attempt ${task.attempt} of ${task.id}.`, next);
}

/** The coordinator asked the person in T3, with the tool that does not stop its turn. */
function ask(board: Board, task: Task, { requestId, text }: Of<"ask">, call: Call): Outcome {
  if (task.progress.is === "done") return fail(`${task.id} is done.`);
  if (task.asked?.requestId === requestId) return keep(board);
  const question = officialQuestion(board, task);
  if (question !== undefined && question !== text)
    return fail(`Withdraw that question and ask the user exactly this: ${question}`);
  const other = board.tasks.find(({ asked }) => asked?.requestId === requestId);
  // One answer allows one thing.
  if (question !== undefined && other)
    return fail(`That question was about ${other.id}. Ask about ${task.id} on its own.`);
  const asked = { threadId: call.thread!, requestId, text, at: call.now };
  return changeTask(board, call, `Asked about ${task.id}: ${text}`, { ...task, asked });
}

function answered(board: Board, task: Task, action: Of<"answered">, call: Call): Outcome {
  const { asked } = task;
  const { requestId, choice } = action;
  if (!asked || !isOpen(task) || asked.requestId !== requestId)
    return fail(`${task.id} has no such open question.`);
  if (isOfficial(task, asked.text))
    return fail(
      `Only T3's record of the user's answer counts for this permission or result. Foreman reads it when your turn ends, and wakes you.`,
    );
  const message = `The user answered ${task.id}: ${choice}`;
  return changeTask(board, call, message, { ...task, asked: { ...asked, choice }, returns: 0 });
}

/** Go, in this thread. From then on, it alone runs the plan. A plan that is half written is finished first. */
function start(board: Board, action: Of<"start">, call: Call): Outcome {
  const { coordinator, planning } = board;
  const threadId = call.thread ?? action.threadId;
  if (!threadId) return fail("Say in which thread the work goes on.");
  if (call.thread && planning) return fail("Say that the plan is complete first.");
  if (coordinator?.threadId !== threadId && worksFor(board, threadId))
    return fail("That thread did work for this plan, so it cannot judge the results.");
  // T3 gives the turns that the other thread asked for to that one.
  const { look: _, ...rest } = board;
  const moved = coordinator && coordinator.threadId !== threadId ? rest : board;
  // Whatever its last run is doing, the person wants it to go on from here.
  return change(moved, call, `The user said go in ${threadId}.`, {
    ...(!planning && { going: true as const }),
    coordinator: { threadId, idle: 0, ended: call.now },
  });
}

function report(board: Board, task: Task, action: Of<"report">, call: Call): Outcome {
  const { progress } = task;
  const { evidence, made, attempt } = action;
  if (attempt === task.attempt) {
    if (progress.is === "starting") return fail(`Link the receipt of ${task.id} first.`);
    if (progress.is === "working") {
      const { ended: _, claim: __, ...run } = progress;
      return changeTask(board, call, `${task.id} reported: ${evidence}`, {
        ...task,
        progress: { ...run, is: "reported", evidence, ...(made && { made }) },
        since: call.now,
      });
    }
    if ("evidence" in progress && progress.evidence === evidence) return keep(board);
  }
  return retain(board, call, `Late report for attempt ${attempt} of ${task.id}: ${evidence}`, task);
}

function onTask(
  board: Board,
  action: Extract<Action, { readonly taskId: string }>,
  call: Call,
): Outcome {
  const task = board.tasks.find(({ id }) => id === action.taskId);
  if (!task) return fail(`There is no task ${action.taskId}.`);
  if ("attempt" in action && (action.attempt < 1 || action.attempt > task.attempt))
    return fail(`${task.id} has had no attempt ${action.attempt}.`);
  switch (action.type) {
    case "dispatch":
      return launch(board, task, action, call);
    case "link":
      return link(board, task, action, call);
    case "report":
      return report(board, task, action, call);
    case "accept": {
      if (action.attempt !== task.attempt) return fail(`That attempt of ${task.id} is over.`);
      if (waitsForPerson(board, task)) return fail(`${task.id} waits for the user.`);
      if (!action.checked) return fail("Say in checked what you looked at and ran yourself.");
      const { type: _, taskId: __, attempt: ___, made = [], ...check } = action;
      const said = isApproved(task) ? task.decision : undefined;
      return accept(board, task, { by: "coordinator", ...said, ...check }, made, call);
    }
    case "redo":
      return redo(board, task, action, call);
    case "ask":
      return ask(board, task, action, call);
    case "answered":
      return answered(board, task, action, call);
    case "drop": {
      if (task.progress.is !== "todo" && task.progress.is !== "reported")
        return fail(`${task.id} is ${task.progress.is}. Only open work that nobody does can go.`);
      const needed = board.tasks.find(({ needs }) => needs.includes(task.id));
      if (needed) return fail(`${needed.id} needs ${task.id}. Change or drop it first.`);
      const tasks = board.tasks.filter((other) => other !== task);
      const message = `Dropped ${task.id} (${task.title}): ${action.reason}`;
      const dropped = { ...board.dropped, [task.id]: task.attempt };
      return change(board, call, message, { tasks, ...(task.attempt > 0 && { dropped }) }, task.id);
    }
  }
}

function carryOut(board: Board, action: Action, call: Call): Outcome {
  if ("taskId" in action) return onTask(board, action, call);
  const { thread } = call;
  switch (action.type) {
    case "start":
      return start(board, action, call);
    case "planning":
      if (!action.on)
        return board.planning
          ? change(without(board, "planning"), call, "The plan is complete.", {})
          : keep(board);
      return change(board, call, "Planning.", { planning: true });
    case "configure": {
      const { title, capacity } = action;
      if (title === board.title && capacity === board.capacity) return keep(board);
      const message = `Set the title to ${title} with ${capacity} agents at once.`;
      return change(board, call, message, { title, capacity });
    }
    case "pause": {
      const { paused } = action;
      if (paused === board.paused) return keep(board);
      return change(board, call, paused ? "Paused." : "Resumed.", { paused });
    }
    case "reviews": {
      if (action.by === "user") return keep({ ...board, reviews: "user" });
      return keep(without(board, "reviews"));
    }
    case "wave": {
      const { id, title } = action;
      const old = board.waves.find((wave) => wave.id === id);
      if (old?.title === title) return keep(board);
      const waves = old
        ? board.waves.map((wave) => (wave.id === id ? { id, title } : wave))
        : [...board.waves, { id, title }];
      return change(board, call, `${old ? "Renamed" : "Added"} wave ${id}: ${title}`, { waves });
    }
    case "task":
      return defineTask(board, action, call);
    case "schedule": {
      const { at } = action;
      if (at === board.at) return keep(board);
      if (at !== null && !(timestamp.test(at) && Number.isFinite(Date.parse(at))))
        return fail(`${at} is not an ISO timestamp with a time zone.`);
      // The old schedule still exists in T3 until the caller cancels it, so its receipt must stay findable.
      const previous =
        board.scheduleReceipt === null ? "" : ` This replaces ${board.scheduleReceipt}.`;
      const message = (at === null ? "Cleared the schedule." : `Scheduled for ${at}.`) + previous;
      // A start time is a go for later.
      const going = at !== null && !thread && { going: true as const };
      return change(board, call, message, { at, scheduleReceipt: null, ...going });
    }
    case "scheduled":
      return scheduled(board, action, call);
  }
}

const workers = ({ tasks }: Board) => tasks.filter(isBusy).length;
/** A worker ended, so another machine may have room for what found none before. */
function retry(before: Board, board: Board, now: string): Board {
  if (workers(board) >= workers(before)) return board;
  const tasks = board.tasks.map((task): Task => {
    const { place, ...rest } = task;
    if (!place || place.missing || task.progress.is !== "todo") return task;
    return place.waits ? { ...rest, place: { ...place, waits: { ...place.waits, again: now } } } : rest;
  });
  return { ...board, tasks };
}

/** What the person does, besides Start, to have the work go on. It undoes their Stop. */
const goesOn = (action: Action) =>
  action.type === "redo" ||
  (action.type === "pause" && !action.paused) ||
  (action.type === "schedule" && action.at !== null);

export function decide(
  board: Board,
  action: Action,
  now: string,
  key?: string,
  thread?: string,
  here?: string,
): Outcome {
  const call = { now, key, thread, here };
  const refused = refusedCaller(board, action, call);
  if (refused) return fail(refused);
  const outcome = carryOut(board, action, call);
  if (!outcome.ok) return outcome;
  let next = retry(board, outcome.board, now);
  // Whatever the thread changes shows that it is at work. To repeat something changes nothing. The person's
  // Stop holds until the thread says that they want it to go on.
  if (thread && next !== board) {
    const stopped = action.type !== "start" && board.coordinator?.stopped;
    next = { ...next, coordinator: { threadId: thread, idle: 0, ...(stopped && { stopped }) } };
  }
  if (!thread && goesOn(action) && next.coordinator) {
    const { stopped: _, ...coordinator } = next.coordinator;
    next = { ...next, coordinator: { ...coordinator, idle: 0 } };
  }
  if (
    action.type === "wave" ||
    action.type === "task" ||
    (action.type === "planning" && action.on)
  ) {
    // Any change to the plan shows that it is not complete, until the coordinator says so.
    next = { ...next, planning: true };
    // After the end of a plan, the next one waits for its own go.
    if (board.tasks.every(({ progress }) => progress.is === "done")) next = without(next, "going");
  }
  return keep(next);
}

/** A run that is over, as T3 reports it. A person's Stop interrupts it, and a restart of T3 cancels it. */
export interface Ended {
  readonly threadId: string;
  readonly endedAt: string;
  readonly status: "completed" | "interrupted" | "failed" | "cancelled";
  /** Receipts of the thread's own workers that are over, as T3 has it. */
  readonly over?: ReadonlySet<string>;
  /** T3 has another turn of the thread already. */
  readonly busy?: boolean;
}
/** What the end of a run changes here. Undefined when it was neither the coordinator's nor a worker's. */
export function runEnded(board: Board, run: Ended, now: string): Board | undefined {
  const { threadId, endedAt, status, over } = run;
  const { coordinator } = board;
  if (coordinator?.threadId === threadId) {
    const { idle, ended, stopped } = coordinator;
    // A worker can be over before its launch is linked, and T3 told the thread of it during this run.
    const tasks = board.tasks.map((task): Task => {
      const { progress } = task;
      return progress.is === "working" && !progress.ended && over?.has(progress.receipt)
        ? { ...task, progress: { ...progress, ended: endedAt } }
        : task;
    });
    // Without `ended`, it has written since its last run.
    const idled = ended !== undefined && left({ ...board, tasks }, now).length > 0;
    return {
      ...board,
      tasks,
      coordinator: {
        threadId,
        idle: idled ? idle + 1 : 0,
        ended: endedAt,
        ...((stopped || status === "interrupted") && { stopped: true as const }),
      },
    };
  }
  let changed = false;
  const tasks = board.tasks.map((task): Task => {
    const { progress, since } = task;
    if (progress.is !== "working" || progress.ended) return task;
    // T3 tells the thread that launched a worker elsewhere, also when another one runs the plan now.
    const told = progress.claim?.threadId === threadId && over?.has(progress.receipt);
    if (progress.threadId !== threadId && !told) return task;
    // T3 may report an earlier run of a worker that the coordinator has sent on since.
    if (since && Date.parse(since) > Date.parse(endedAt)) return task;
    changed = true;
    return { ...task, progress: { ...progress, ended: endedAt } };
  });
  return changed ? { ...board, tasks } : undefined;
}
