import { asks, asksFor, blockers, isApproved, isBlocked, ready, stopped } from "./lists.ts";
import type { Artifact, Board, Task, Todo } from "./model.ts";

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
  const shown = names.length > 4 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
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

export function ago(iso: string, now: string) {
  const minutes = Math.round((Date.parse(now) - Date.parse(iso)) / 60_000);
  if (Number.isNaN(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  return minutes < 48 * 60
    ? `${Math.round(minutes / 60)}h ago`
    : `${Math.round(minutes / 1440)}d ago`;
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

const kinds = {
  question: "question",
  permission: "permission",
  result: "result to accept",
} as const;

/** What is true about a task beyond its state, in one short line. Empty when there is nothing to add. */
function detail(board: Board, task: Task, now: string, free: boolean, time: typeof clock): string {
  const asked = asksFor(board, task);
  if (asked) return kinds[asked];
  const { progress: at, since } = task;
  switch (at.is) {
    case "done":
      return "";
    case "starting":
      return "starting";
    case "working":
      return since ? ago(since, now) : "";
    case "reported": {
      const { needs } = blockers(board, task);
      if (needs.length) return `checked again after ${titles(needs)}`;
      return isApproved(task) ? "accepted, being brought in" : "being checked";
    }
    case "todo": {
      const { needs, earlier } = blockers(board, task);
      if (needs.length) return `waits for ${titles(needs)}`;
      if (earlier.length) {
        const waves = board.waves.filter(({ id }) => earlier.some(({ waveId }) => waveId === id));
        return `waits until ${list(waves.map(({ title }) => `“${title}”`))} is done`;
      }
      if (task.question?.answer && !task.question.answer.acted) return "answered";
      if (!board.going) return "";
      if (board.paused) return "new work is paused";
      if (board.planning) return "starts when the plan is complete";
      if (board.at !== null && Date.parse(board.at) > Date.parse(now))
        return `starts ${time(board.at, now)}`;
      return free ? "starts next" : "starts when an agent is free";
    }
  }
}

export type Survey = ReturnType<typeof survey>;
/** Everything the screens say about a board at one moment, from what is left and what is asked. */
export function survey(board: Board, now: string, time = clock) {
  const { tasks } = board;
  const waiting = asks(board, now);
  const questions = waiting.flatMap((ask) => (ask.is === "stopped" ? [] : [ask.task]));
  const left: readonly Todo[] = stopped(board, now);
  const next = ready(board, now);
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
            : "ready";
  const state = (task: Task): State => {
    if (isDone(task)) return "done";
    if (questions.includes(task)) return "asks";
    return task.progress.is === "todo" || isBlocked(board, task) ? "todo" : "working";
  };
  const names = nameAgents(board);
  const name = ({ owner }: Task) => names.get(owner) ?? owner;
  return {
    board,
    now,
    phase,
    state,
    detail: (task: Task) => detail(board, task, now, next.includes(task), time),
    withState: (one: State) => tasks.filter((task) => state(task) === one),
    /** Questions for the person, the one that frees the most work first. */
    questions,
    /** What is left although nobody is at it. */
    left,
    /** How many things need the person. */
    needs: waiting.length,
    /** What could start now. */
    next,
    name,
    /** The same, or nothing when one agent does everything and the name tells no tasks apart. */
    who: (task: Task) => (names.size > 1 ? name(task) : ""),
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
export function stopReason({ coordinator }: Board, refused?: "failed" | "elsewhere") {
  if (refused === "failed") return "T3 did not send the message.";
  if (coordinator?.halted) return "You stopped it.";
  return "This T3 Code cannot wake the thread by itself.";
}

/** The tasks that stop waiting once this one is done. */
function unlockedBy(board: Board, task: Task) {
  const tasks = board.tasks.map((other): Task =>
    other === task && other.progress.is === "reported"
      ? { ...other, progress: { ...other.progress, is: "done" } }
      : other,
  );
  const next = { ...board, tasks };
  return board.tasks.filter(
    (other) =>
      other !== task && !isDone(other) && isBlocked(board, other) && !isBlocked(next, other),
  );
}
/** What accepting a result does, in words, before anyone presses it. */
export function acceptEffect(board: Board, task: Task) {
  const unlocked = unlockedBy(board, task);
  if (unlocked.length) return `Unlocks ${titles(unlocked)}.`;
  const open = board.tasks.some((other) => other !== task && !isDone(other));
  return open ? "Marks it done." : "Finishes the plan.";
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
