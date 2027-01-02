import {
  asks,
  blockersIn,
  heldBy,
  isApproved,
  isBusy,
  isBusyHere,
  isOpen,
  lacksMachine,
  ready,
  stopped,
} from "./lists.ts";
import type { Artifact, Board, Task, Todo } from "./model.ts";
import { elsewhere, systemName } from "./place.ts";

/** All a person has to tell apart. One plain line below a task says the rest. */
export const looks = {
  asks: { label: "Needs you", tone: "warning" },
  working: { label: "Working", tone: "info" },
  todo: { label: "To do", tone: "muted" },
  done: { label: "Done", tone: "success" },
} as const;
export type State = keyof typeof looks;
export const states = ["asks", "working", "todo", "done"] as const satisfies readonly State[];
/** Finished first, so a stage's bar fills from the left. */
export const progress = ["done", "working", "asks", "todo"] as const satisfies readonly State[];

export const tasksIn = (board: Board, waveId: string) =>
  board.tasks.filter((task) => task.waveId === waveId);
export const findTask = (board: Board, id: string | undefined) =>
  board.tasks.find((task) => task.id === id);
export const findWave = (board: Board, id: string) => board.waves.find((wave) => wave.id === id);
export const dependents = (board: Board, id: string) =>
  board.tasks.filter((task) => task.needs.includes(id));
const isDone = ({ progress: at }: Task) => at.is === "done";

export const count = (amount: number, word: string) =>
  `${amount} ${word}${amount === 1 ? "" : "s"}`;
export function list(names: readonly string[]) {
  const shown = names.length > 2 ? [names[0]!, `${names.length - 1} more`] : names;
  return shown.length < 2
    ? (shown[0] ?? "")
    : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}
const titles = (tasks: readonly Task[]) => list(tasks.map(({ title }) => `“${title}”`));

/**
 * "claude_nas/claude-sonnet-5-6" names the exact agent to start. People read "Sonnet 5.6", as in T3's
 * model menu.
 */
export function agentName(owner: string) {
  const slug = owner.slice(owner.lastIndexOf("/") + 1).trim() || owner;
  if (/^gpt-\d/i.test(slug))
    return slug
      .replace(/^gpt/i, "GPT")
      .replace(/-([a-z])/g, (_, letter) => `-${letter.toUpperCase()}`);
  if (!/^(claude-[a-z]+|gemini|grok|composer)-\d/i.test(slug)) return slug;
  return slug
    .replace(/^claude-/i, "")
    .replace(/-\d{8}$/, "")
    .replace(/^([a-z]+-\d+)-(\d{1,2})(?=-|\[|$)/i, "$1.$2")
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Every agent in the plan with its name. Two that read the same also say where they run. */
function nameAgents(board: Board) {
  const owners = [...new Set(board.tasks.map(({ owner }) => owner))];
  const short = owners.map(agentName);
  return new Map(
    owners.map((owner, index) => {
      const name = short[index]!;
      const shared = short.filter((other) => other === name).length > 1;
      return [
        owner,
        shared ? `${name} (${owner.slice(0, owner.lastIndexOf("/")) || owner})` : name,
      ];
    }),
  );
}

/** How long ago that was, such as "5m". Empty in the first minute and for what is no time. */
export function age(iso: string, now: string) {
  const minutes = Math.round((Date.parse(now) - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return "";
  if (minutes < 60) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
}
export function ago(iso: string, now: string) {
  if (Number.isNaN(Date.parse(iso))) return "";
  const time = age(iso, now);
  return time ? `${time} ago` : "just now";
}
export function clock(iso: string, now: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return iso;
  const sameDay = date.toDateString() === new Date(now).toDateString();
  return date.toLocaleString(undefined, {
    ...(sameDay ? {} : { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** That a result came back stays visible, also once the next one is accepted. */
const cameBack = ({ sentBack }: Task) =>
  sentBack ? `came back ${sentBack.times === 1 ? "once" : `${sentBack.times} times`}` : "";

/** How a line names other work and time: in full, or as briefly as a card on the map needs. */
interface Say {
  readonly tasks: (tasks: readonly Task[]) => string;
  readonly stages: (titles: readonly string[]) => string;
  readonly start: (at: string) => string;
  readonly since: (at: string | undefined) => string;
}
/** The map draws a line to each task, so a number is enough there. No word here changes with the clock alone. */
const briefly: Say = {
  tasks: (tasks) => String(tasks.length),
  stages: () => "for its turn",
  start: () => "later",
  since: () => "working",
};

/** What is true about a task beyond its state, in one short line. Empty when there is nothing to add. */
function standingOf(
  board: Board, task: Task, now: string, free: boolean, say: Say, blockedBy: ReturnType<typeof blockersIn>,
): string {
  const { progress: at, since } = task;
  if (isOpen(task) && at.is !== "done") return "question";
  switch (at.is) {
    case "done":
      return "";
    case "starting":
      return "starting";
    case "working":
      if (at.ended) return "finished, to be checked";
      return say.since(since);
    case "reported": {
      const { needs } = blockedBy(task);
      if (needs.length) return `checked again after ${say.tasks(needs)}`;
      return isApproved(task) ? "accepted, being brought in" : "being checked";
    }
    case "todo": {
      const { needs, earlier } = blockedBy(task);
      if (needs.length) return `waits for ${say.tasks(needs)}`;
      if (earlier.length) {
        const waves = board.waves.filter(({ id }) => earlier.some(({ waveId }) => waveId === id));
        return `waits ${say.stages(waves.map(({ title }) => title))}`;
      }
      if (!board.going) return "";
      if (board.paused) return "new work is paused";
      if (board.planning) return "starts when the plan is complete";
      if (task.system && lacksMachine(task))
        return `${task.place?.missing ? "needs a" : "waits for a free"} ${systemName(task.system)} machine`;
      if (task.outside && !task.allowed) return "needs your permission";
      if (board.at !== null && Date.parse(board.at) > Date.parse(now))
        return `starts ${say.start(board.at)}`;
      return free ? "starts next" : "starts when an agent is free";
    }
  }
}

/**
 * The longest run of unfinished tasks that need one another. However many agents there are, the plan takes
 * at least that many steps.
 */
function longestChain(board: Board) {
  const open = new Map(board.tasks.flatMap((task) => (isDone(task) ? [] : [[task.id, task]])));
  const unlocks = new Map<string, string[]>([...open.keys()].map((id) => [id, []]));
  for (const { id, needs } of open.values()) for (const need of needs) unlocks.get(need)?.push(id);
  const reach = (next: (id: string) => readonly string[]) => {
    const known = new Map<string, number>();
    return function steps(id: string): number {
      if (!open.has(id)) return 0;
      const had = known.get(id);
      if (had !== undefined) return had;
      // The rules let no task need itself. If a saved board does, this ends all the same.
      known.set(id, 1);
      const most = 1 + Math.max(0, ...next(id).map(steps));
      known.set(id, most);
      return most;
    };
  };
  const before = reach((id) => open.get(id)!.needs);
  const after = reach((id) => unlocks.get(id)!);
  const length = Math.max(0, ...[...open.keys()].map((id) => before(id) + after(id) - 1));
  const run: Task[] = [];
  const starts = [...open.values()].filter(({ id }) => before(id) === 1 && after(id) === length);
  let at = starts.find(({ progress: now }) => now.is !== "todo") ?? starts[0];
  while (at) {
    run.push(at);
    const rest = after(at.id) - 1;
    const next = unlocks.get(at.id)!.find((id) => after(id) === rest);
    at = next === undefined ? undefined : open.get(next);
  }
  return {
    /** One such run, from its first task to its last. It starts with work that is under way, if any does. */
    tasks: run as readonly Task[],
    /** How many tasks are in it. */
    length,
    /** Whether `task`, which needs `need`, comes right after it in such a run. Several can be the longest. */
    joins: (need: string, task: string) =>
      open.has(need) && open.get(task)?.needs.includes(need) === true &&
      before(need) + after(task) === length,
  };
}

export type Survey = ReturnType<typeof survey>;
/** Everything the screens say about a board at one moment, from what is left and what is asked. */
export function survey(board: Board, now: string, time = clock) {
  const { tasks } = board;
  const waiting = asks(board, now);
  const questions = waiting.flatMap((ask) => (ask.is === "stopped" ? [] : [ask.task]));
  const left: readonly Todo[] = stopped(board, now);
  const next = ready(board, now).filter((task) => !lacksMachine(task));
  const phase = left.length
    ? "stopped"
    : board.planning && !board.going
      ? "planning"
      : !tasks.length
        ? "empty"
        : tasks.every(isDone) && !board.planning
          ? "done"
          : board.going
            ? "running"
            : // The thread that wrote the plan is still at it, and may say more about it.
              board.coordinator && !board.coordinator.ended
              ? "planning"
              : "ready";
  const unfinished = new Set(tasks.filter((task) => !isDone(task)).map(({ id }) => id));
  const state = (task: Task): State => {
    if (isDone(task)) return "done";
    if (isOpen(task)) return "asks";
    const status = task.progress.is;
    return status === "todo" || (status === "reported" && task.needs.some((id) => unfinished.has(id)))
      ? "todo"
      : "working";
  };
  const names = nameAgents(board);
  const name = ({ owner }: Task) => names.get(owner) ?? owner;
  const on = (task: Task) => (elsewhere(task) ? `on ${elsewhere(task)!.label}` : "");
  const fully: Say = {
    tasks: titles,
    stages: (names) => `until ${list(names.map((title) => `“${title}”`))} is done`,
    start: (at) => time(at, now),
    since: (at) => (at ? ago(at, now) : ""),
  };
  const blockedBy = blockersIn(board);
  const standing = (task: Task, say: Say) => standingOf(board, task, now, next.includes(task), say, blockedBy);
  const brief = (task: Task) => standing(task, briefly);
  const scheduledBriefs: readonly string[] = ["starts later", "starts next", "starts when an agent is free"];
  let readyAtStart: readonly Task[] | undefined;
  const briefAlternatives = (task: Task, current: string): readonly string[] => {
    if (board.at === null || !scheduledBriefs.includes(current)) return [];
    readyAtStart ??= Date.parse(now) < Date.parse(board.at) ? ready(board, board.at) : next;
    const due = readyAtStart.includes(task) ? "starts next" : "starts when an agent is free";
    return [current === due ? "starts later" : due];
  };
  const detail = (task: Task) =>
    [standing(task, fully), cameBack(task)]
      .filter(Boolean)
      .join(" · ");
  return {
    board,
    now,
    phase,
    state,
    detail,
    /** The same with the reason why it came back, where there is room for more than one line. */
    story: (task: Task) =>
      detail(task) + (task.sentBack ? `: “${task.sentBack.reason}”` : ""),
    /** The same for a card on the map, which shows with lines what it waits for. */
    brief,
    /** What the clock can change this status line to without any change to the board. */
    briefAlternatives,
    /** A result waiting for work, the person, or integration is not being checked. */
    checking: (task: Task) =>
      task.progress.is === "reported" && !isApproved(task) && state(task) === "working",
    /** The activity of a worker whose slot is still reserved. */
    workerActivity: ({ progress: at }: Task): "starting" | "running" | "ended" | undefined => {
      if (at.is === "starting") return "starting";
      if (at.is === "working") return at.ended ? "ended" : "running";
      return undefined;
    },
    /** How long an agent has been at it, such as "5m", or nothing. */
    age: ({ progress: at, since }: Task) =>
      at.is === "working" && !at.ended && since ? age(since, now) : "",
    /** The unfinished work that has to be done before this task can start. */
    waits: (task: Task): readonly Task[] => {
      const { needs, earlier } = blockedBy(task);
      return task.progress.is === "todo" ? [...needs, ...earlier] : needs;
    },
    /** The scheduler's reserved slots, including workers that ended but have not reported. */
    busy: tasks.filter(isBusy),
    /** How many agents the plan may have now: those the person allows here, and those at work elsewhere. */
    most: board.capacity + tasks.filter((task) => isBusy(task) && !isBusyHere(task)).length,
    /** The unfinished work that a question about this task holds back, near and far. */
    held: (task: Task) => heldBy(board, task),
    /** What decides how soon the plan can end. */
    chain: longestChain(board),
    withState: (one: State) => tasks.filter((task) => state(task) === one),
    /** Questions for the person, the one that frees the most work first. */
    questions,
    /** What is left although nobody is at it. */
    left,
    /** How many things need the person. */
    needs: waiting.length,
    /** What could start now. */
    next,
    /** The agent, and its machine when that is not this one. */
    name: (task: Task) => [name(task), on(task)].filter(Boolean).join(" "),
    /** The same, or nothing when one agent does everything here and the name tells no tasks apart. */
    who: (task: Task) => (names.size > 1 || on(task) ? [name(task), on(task)].filter(Boolean).join(" ") : ""),
    agents: [...names.values()],
  } as const;
}

/** One line that says how the plan stands, and whether it waits for a person. */
export function statusLine({ board, phase, questions, left, withState }: Survey) {
  const { tasks } = board;
  const total = tasks.length;
  const finished = `${withState("done").length} of ${total} done`;
  const paused = board.paused ? " · paused" : "";
  const some = questions.length;
  const need = [left.length && "stopped", some && `${some} need${some === 1 ? "s" : ""} you`]
    .filter(Boolean)
    .join(" · ");
  switch (phase) {
    case "empty":
      return { text: "No plan yet", need };
    case "planning":
      return { text: total ? `${count(total, "task")} so far` : "Making a plan", need };
    case "ready":
      return {
        text: tasks.some(({ attempt }) => attempt > 0)
          ? `${finished} · waits for your go${paused}`
          : `${count(total, "task")} · not started${paused}`,
        need,
      };
    case "done":
      return { text: `All ${total} done`, need };
    default:
      return { text: finished + paused, need };
  }
}

/** Why nobody is at it, in one plain line. */
export function stopReason({ coordinator, going }: Board) {
  if (coordinator?.stopped) return "You stopped it.";
  return going ? "Three turns in a row changed nothing." : "The thread ended its turn.";
}

/** What doing a task again means for what was built on it. */
export function redoEffect(board: Board, task: Task) {
  const built = new Set([task.id]);
  // A Set visits the members added while it is being walked.
  for (const id of built) for (const other of dependents(board, id)) built.add(other.id);
  const again = board.tasks.filter(
    (other) => other !== task && isDone(other) && built.has(other.id),
  );
  return `An agent does it again with your reason.${again.length ? ` ${titles(again)} ${again.length === 1 ? "is" : "are"} checked again after that.` : ""}`;
}

/** Who decided on a result, and who else looked. */
export function decidedBy({ decision }: Task) {
  if (!decision) return "";
  const who = decision.by === "user" ? "You" : "The coordinator";
  return decision.checkedBy ? `${who}, after ${agentName(decision.checkedBy)} looked at it` : who;
}

export const matches = (view: Survey, task: Task, query: string) =>
  [task.id, task.title, task.owner, view.name(task), looks[view.state(task)].label]
    .join(" ")
    .toLowerCase()
    .includes(query.trim().toLowerCase());

/** A commit's name as Git shortens it. */
export const shortSha = ({ sha }: { readonly sha: string }) => sha.slice(0, 7);
/** Everything that finished work left behind. */
export const madeBy = (board: Board) =>
  board.tasks.flatMap((task): { item: Artifact; task: Task }[] =>
    task.progress.is === "done" ? (task.progress.made ?? []).map((item) => ({ item, task })) : [],
  );
