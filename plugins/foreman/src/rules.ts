import type { Action, Board, Task } from "./model.ts";

type Decision = { ok: true; board: Board } | { ok: false; error: string };
type Of<Type extends Action["type"]> = Extract<Action, { type: Type }>;

const historyLimit = 200;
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

const fail = (error: string): Decision => ({ ok: false, error });
const unchanged = (board: Board): Decision => ({ ok: true, board });

function change(
  board: Board,
  now: string,
  message: string,
  patch: Partial<Board>,
  taskId: string | null = null,
): Decision {
  const history = [...board.history, { at: now, message, taskId }].slice(-historyLimit);
  return { ok: true, board: { ...board, ...patch, history } };
}

function changeTask(
  board: Board,
  now: string,
  message: string,
  task: Task,
  patch: Partial<Task>,
): Decision {
  const tasks = board.tasks.map((other) => {
    if (other.id !== task.id) return other;
    // A task that waits again keeps nothing of the attempt that ended.
    const { claim: _, threadId: __, made: ___, ...fresh } = other;
    return {
      ...(patch.status === "waiting" ? fresh : other),
      ...(patch.status && patch.status !== other.status && { since: now }),
      ...patch,
    };
  });
  return change(board, now, message, { tasks }, task.id);
}

const waveOrder = (board: Board) => new Map(board.waves.map(({ id }, index) => [id, index]));

function blocker(board: Board, task: Task, now: string): string | null {
  if (task.status === "unconfirmed") {
    return `Attempt ${task.attempt} of ${task.id} is unconfirmed. Link its receipt or replace it.`;
  }
  if (task.status !== "waiting") return `${task.id} is ${task.status}, not waiting.`;
  if (board.paused) return "The program is paused.";
  if (board.at !== null && !(Date.parse(board.at) <= Date.parse(now)))
    return `Work starts at ${board.at}.`;

  const order = waveOrder(board);
  const wave = order.get(task.waveId) ?? 0;
  const pending = board.tasks.find(
    (other) =>
      other.status !== "accepted" &&
      (task.needs.includes(other.id) || (order.get(other.waveId) ?? 0) < wave),
  );
  if (pending) return `${task.id} waits for ${pending.id} to be accepted.`;

  const busy = board.tasks.filter(
    ({ status }) => status === "unconfirmed" || status === "running",
  ).length;
  return busy < board.capacity ? null : `All ${board.capacity} slots are in use.`;
}

export const ready = (board: Board, task: Task, now: string): boolean =>
  blocker(board, task, now) === null;

function defineTask(board: Board, { type: _, ...fields }: Of<"task">, now: string): Decision {
  const existing = board.tasks.find(({ id }) => id === fields.id);
  if (existing && existing.status !== "waiting") {
    return fail(`${fields.id} is ${existing.status}. Only waiting tasks can be edited.`);
  }
  const order = waveOrder(board);
  const wave = order.get(fields.waveId);
  if (wave === undefined) return fail(`There is no wave ${fields.waveId}.`);
  const isLater = (task: Task) => (order.get(task.waveId) ?? 0) > wave;

  const started = board.tasks.find((task) => task.status !== "waiting" && isLater(task));
  if (started) return fail(`${fields.id} would block ${started.id}, which has already started.`);

  const byId = new Map(board.tasks.map((task) => [task.id, task]));
  for (const need of fields.needs) {
    const needed = byId.get(need);
    if (!needed) return fail(`There is no task ${need}.`);
    if (isLater(needed)) {
      return fail(`${fields.id} cannot need ${need}, which is in a later wave.`);
    }
  }
  const stranded = board.tasks.find(
    (task) =>
      task.id !== fields.id &&
      task.needs.includes(fields.id) &&
      (order.get(task.waveId) ?? 0) < wave,
  );
  if (stranded) return fail(`${stranded.id} needs ${fields.id} and is in an earlier wave.`);

  // The graph had no cycle before, so a new one must pass through this task.
  const upstream = new Set(fields.needs);
  for (const id of upstream) for (const need of byId.get(id)?.needs ?? []) upstream.add(need);
  if (upstream.has(fields.id)) return fail(`The needs of ${fields.id} lead back to itself.`);

  if (existing) return changeTask(board, now, `Edited ${fields.id}.`, existing, fields);
  const task: Task = { ...fields, attempt: 0, status: "waiting", receipt: null, evidence: null };
  return change(board, now, `Added ${task.id}.`, { tasks: [...board.tasks, task] }, task.id);
}

function retain(board: Board, now: string, message: string, task: Task): Decision {
  const known = board.history.some(
    (entry) => entry.taskId === task.id && entry.message === message,
  );
  return known ? unchanged(board) : change(board, now, message, {}, task.id);
}

function requeue(task: Task): Partial<Task> {
  const prior = task.priorReceipts ?? [];
  return {
    status: "waiting",
    receipt: null,
    evidence: null,
    priorReceipts: task.receipt ? [...prior, task.receipt] : prior,
  };
}

function decideAttempt(
  board: Board,
  action: Of<"link" | "report" | "verify" | "replace">,
  now: string,
): Decision {
  const task = board.tasks.find(({ id }) => id === action.taskId);
  if (!task) return fail(`There is no task ${action.taskId}.`);
  const label = `attempt ${action.attempt} of ${task.id}`;
  if (action.attempt < 1 || action.attempt > task.attempt) return fail(`There was no ${label}.`);
  const current = action.attempt === task.attempt && task.status !== "waiting";

  switch (action.type) {
    case "link": {
      if (!current) return retain(board, now, `Late receipt for ${label}: ${action.receipt}`, task);
      if (task.receipt === action.receipt) return unchanged(board);
      if (task.receipt !== null)
        return fail(`The ${label} already has the receipt ${task.receipt}.`);
      const holder = board.tasks.find(
        ({ receipt, priorReceipts }) =>
          receipt === action.receipt || priorReceipts?.includes(action.receipt),
      );
      if (holder) return fail(`The receipt ${action.receipt} belongs to ${holder.id}.`);
      return changeTask(board, now, `Started ${label}: ${action.receipt}`, task, {
        status: "running",
        receipt: action.receipt,
        ...(action.threadId && { threadId: action.threadId }),
      });
    }
    case "report": {
      if (current && task.status === "unconfirmed")
        return fail(`Link the receipt for ${label} first.`);
      if (current && task.status === "running") {
        return changeTask(board, now, `Report for ${label}: ${action.evidence}`, task, {
          status: "review",
          evidence: action.evidence,
          ...(action.made && { made: action.made }),
        });
      }
      if (current && task.evidence === action.evidence) return unchanged(board);
      return retain(board, now, `Late report for ${label}: ${action.evidence}`, task);
    }
    case "verify": {
      if (!current || task.status !== "review") return fail(`The ${label} is not in review.`);
      if (action.reviewer.toLowerCase() === task.owner.toLowerCase()) {
        return fail(`${task.owner} did this work, so someone else must review it.`);
      }
      const { reviewer, reason, decision, attempt } = action;
      const verdict = { reviewer, reason, decision, attempt, at: now };
      return decision === "accept"
        ? changeTask(board, now, `${action.reviewer} accepted ${label}: ${action.reason}`, task, {
            status: "accepted",
            verdict,
          })
        : changeTask(board, now, `${action.reviewer} rejected ${label}: ${action.reason}`, task, {
            ...requeue(task),
            verdict,
          });
    }
    case "replace": {
      if (!current || task.status === "accepted") return fail(`The ${label} is not active.`);
      // The replaced agent may still run, so its receipt must stay findable.
      const previous = `${task.owner}, ${task.receipt ?? "no receipt"}`;
      return changeTask(
        board,
        now,
        `Replaced ${label} (${previous}) with ${action.owner}: ${action.reason}`,
        task,
        { ...requeue(task), owner: action.owner },
      );
    }
  }
}

export function decide(board: Board, action: Action, now: string, key?: string): Decision {
  switch (action.type) {
    case "configure": {
      const { title, capacity } = action;
      if (title === board.title && capacity === board.capacity) return unchanged(board);
      return change(board, now, `Set the title to ${title} with ${capacity} slots.`, {
        title,
        capacity,
      });
    }
    case "pause": {
      const { paused } = action;
      if (paused === board.paused) return unchanged(board);
      return change(board, now, paused ? "Paused." : "Resumed.", { paused });
    }
    case "wave": {
      const { id, title } = action;
      const existing = board.waves.find((wave) => wave.id === id);
      if (existing?.title === title) return unchanged(board);
      return existing
        ? change(board, now, `Renamed wave ${id} to ${title}.`, {
            waves: board.waves.map((wave) => (wave.id === id ? { id, title } : wave)),
          })
        : change(board, now, `Added wave ${id}: ${title}`, {
            waves: [...board.waves, { id, title }],
          });
    }
    case "task":
      return defineTask(board, action, now);
    case "schedule": {
      const { at } = action;
      if (at === board.at) return unchanged(board);
      if (at !== null && !(timestamp.test(at) && Number.isFinite(Date.parse(at)))) {
        return fail(`${at} is not an ISO timestamp with a time zone.`);
      }
      // The old schedule still exists in T3 until the caller cancels it, so its receipt must stay findable.
      const previous =
        board.scheduleReceipt === null ? "" : ` This replaces ${board.scheduleReceipt}.`;
      const { scheduleClaim: _, ...cleared } = board;
      return change(
        cleared,
        now,
        (at === null ? "Cleared the schedule." : `Scheduled for ${at}.`) + previous,
        {
          at,
          scheduleReceipt: null,
        },
      );
    }
    case "claimSchedule": {
      if (
        board.paused ||
        !key ||
        board.at !== action.at ||
        Date.parse(action.at) <= Date.parse(now)
      )
        return fail("No matching future start is available.");
      if (board.scheduleReceipt || board.scheduleClaim)
        return fail("Already claimed. Reconcile the existing schedule.");
      const scheduleClaim = { threadId: action.threadId, key };
      return change(board, now, `Schedule claimed by ${action.threadId}.`, { scheduleClaim });
    }
    case "scheduled": {
      const { at, receipt } = action;
      if (at !== board.at) return fail(`The program is not scheduled for ${at}.`);
      if (action.key !== board.scheduleClaim?.key)
        return fail("This claim no longer owns the schedule.");
      if (receipt === board.scheduleReceipt) return unchanged(board);
      if (board.scheduleReceipt !== null) {
        return fail(`The schedule already has the receipt ${board.scheduleReceipt}.`);
      }
      return change(board, now, `Confirmed the schedule for ${at}: ${receipt}`, {
        scheduleReceipt: receipt,
      });
    }
    case "claim": {
      const task = board.tasks.find((candidate) => candidate.id === action.taskId);
      if (!key || !task || task.status !== "unconfirmed" || task.attempt !== action.attempt)
        return fail("The reservation is no longer current.");
      if (board.paused || (board.at && Date.parse(board.at) > Date.parse(now)))
        return fail("Dispatch is on hold.");
      if (task.claim) return fail("Already claimed. Reconcile with the original coordinator.");
      return changeTask(board, now, `Launch claimed by ${action.threadId}.`, task, {
        claim: { threadId: action.threadId, key },
      });
    }
    case "dispatch": {
      const task = board.tasks.find(({ id }) => id === action.taskId);
      if (!task) return fail(`There is no task ${action.taskId}.`);
      const reason = blocker(board, task, now);
      if (reason !== null) return fail(reason);
      if (action.threadId && !key) return fail("Missing launch key.");
      const attempt = task.attempt + 1;
      return changeTask(
        board,
        now,
        `Dispatched attempt ${attempt} of ${task.id} to ${task.owner}.`,
        task,
        {
          ...(action.threadId && key && { claim: { threadId: action.threadId, key } }),
          status: "unconfirmed",
          attempt,
        },
      );
    }
    default:
      return decideAttempt(board, action, now);
  }
}
