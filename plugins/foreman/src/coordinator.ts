import { asks, isApproved, isBusy, isOfficial, isPicky, todo } from "./lists.ts";
import type { Action, Board, Task, Todo } from "./model.ts";
import { elsewhere } from "./place.ts";
import { release } from "./release.ts";

/*
 * Every text that Foreman puts before an agent. They hold facts and the next step. T3 itself says who a
 * message is from and what it may authorize, so none of that is repeated here.
 */

/**
 * What the person's own command sends in the chat, the first time and later. T3 gives a command no way to
 * read the board. It expands the skill, so the skill's text stays out of sight.
 */
export const runPlan = "$foreman:run Run the plan.";
export const planPrefix = "$foreman:plan ";
/** The command as T3 lists it. */
export const runTitle = release.contributions.find(
  ({ localId }) => localId === "coordinate",
)?.title;

const named = ({ id, title }: Task) => `${id} “${title}”`;

/** The checkout in which the coordinator looks at a result. */
const fetched = (task: Task) => {
  const machine = elsewhere(task);
  return machine
    ? `a checkout that you make here of the branch ${machine.branch} on origin`
    : "its own checkout";
};

function step(board: Board, item: Todo): string {
  if (!("taskId" in item))
    return item.do === "complete-plan"
      ? "Finish writing the plan, then say that it is complete."
      : `Ask T3 to wake this thread at ${item.do === "look-again" ? `${item.at}, to look for a machine again` : board.at}, and record it.`;
  const task = board.tasks.find(({ id }) => id === item.taskId)!;
  switch (item.do) {
    case "act":
      if (task.place?.missing)
        return `The user answered that ${named(task)} has no machine: ${task.asked?.choice}. If there may be one now, start it again. Otherwise drop it, or change what it needs as they said.`;
      return task.progress.is === "reported"
        ? `The user did not accept ${named(task)}, attempt ${item.attempt}: ${task.asked?.choice}. Send it back with what they want.`
        : `The user did not allow ${named(task)}: ${task.asked?.choice}. Drop it, or change the plan so that it is not needed.`;
    case "ask":
      return `Ask the user about ${named(task)}, in these words: ${item.question}`;
    case "report":
      return `Report ${named(task)}, attempt ${item.attempt}. Its worker's run is over.`;
    case "decide":
      if (isApproved(task))
        return `The user accepted ${named(task)}, attempt ${item.attempt}. Bring its commits in, then accept it.`;
      return `Check the result of ${named(task)}, attempt ${item.attempt}, and decide. The worker's report is not verified.${task.readOnly ? "" : ` Check it in ${fetched(task)}. Bring its commits in only to accept it.`}`;
    case "dispatch":
      if (task.progress.is !== "starting")
        return `Start ${named(task)}.${isPicky(task) ? " Read machine_load first and send its rows as machines." : ""}`;
      return [
        `Finish the launch of ${named(task)}, attempt ${item.attempt}, which T3 never confirmed here.`,
        task.progress.claim.threadId === board.coordinator?.threadId
          ? "Dispatch it again, and T3 returns the worker that it already started."
          : "Another thread launched it. Link its worker, or redo it if there is none.",
      ].join(" ");
  }
}
/** The next round. What does not fit comes up once some of it is done. */
const nextSteps = (board: Board, now: string) =>
  todo(board, now)
    .slice(0, 8)
    .map((item) => `- ${step(board, item)}`);

/** How each turn of the coordinator ends. */
const closing =
  "Do this, read `todo` again and repeat until it is empty. Then end your turn. T3 wakes this thread when a worker finishes.";

/**
 * What the thread that runs the plan should know at the start of every turn, whoever started it. T3 adds
 * it fresh each time, so neither a compaction nor a wake without a skill loses it.
 */
export function standing(board: Board, now: string): string {
  const done = board.tasks.filter(({ progress }) => progress.is === "done").length;
  const steps = nextSteps(board, now);
  const waiting = asks(board, now).flatMap((ask) => (ask.is === "stopped" ? [] : [ask.task]));
  const official = waiting.filter((task) => isOfficial(task, task.asked!.text));
  const away = board.tasks.filter((task) => isBusy(task) && elsewhere(task));
  const ready = !board.going && !board.planning && board.tasks.length > 0;
  return [
    `This thread coordinates the plan “${board.title}” on this project's Foreman board. It hands out the work, answers the workers, checks each result itself and decides. ${done} of ${board.tasks.length} tasks are done.`,
    ready && "The user has not said go. Start nothing new before they do.",
    board.paused && "The user paused new work.",
    board.coordinator?.stopped &&
      "The user stopped this plan. Go on only if they ask for it, and then send start first.",
    waiting.length > 0 &&
      `The user has to answer about ${waiting.map(named).join(", ")}. The rest goes on.`,
    official.length > 0 &&
      `If they just answered about ${official.map(named).join(", ")}, end your turn once the rest is done. Foreman then reads the answer from T3 and wakes you.`,
    away.length > 0 &&
      `At work on other machines: ${away.map((task) => `${task.id} on ${elsewhere(task)!.label}`).join(", ")}. Call t3_environment_links in this turn. If one of them does not answer or its link expired, its worker is lost: stop it with task_cancel if this thread started it, and send redo.`,
    steps.length > 0 && ["Next:", ...steps, "", closing].join("\n"),
    "Before you change the board, read it with t3_p_t3__foreman_board. Input {guide:true} adds the rules.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The message of a wake. The list of what is left comes with the standing text, fresh at that moment. */
export const wakeText = ({ planning, title }: Board) =>
  planning
    ? `The plan “${title}” is not complete. Finish it, then say that it is complete.`
    : `Work is left on the plan “${title}”. Read the board and go on.`;

/** What the next worker should know from the last attempt and from the person. */
function background(task: Task): string[] {
  const { decision, asked, outside } = task;
  return [
    decision && !decision.accepted && `The last attempt was sent back: ${decision.reason}`,
    asked?.choice && !isOfficial(task, asked.text) && `Decided: ${asked.text} ${asked.choice}`,
    outside && `Allowed for this task, and nothing beyond it: ${outside}`,
  ].filter((line) => typeof line === "string");
}

/** Where the worker works and how its commits get back. */
function workplace(task: Task) {
  const machine = elsewhere(task);
  if (!machine)
    return task.readOnly
      ? "Change no file. You work in the user's own checkout."
      : "You work in a Git checkout of your own. It starts from the last commit, without files that the user has not committed. Commit your work here, do not merge it, and name each commit in your answer. If something you need is missing, say so.";
  const { from, branch } = machine;
  const fetch = `git fetch origin ${from.branch}`;
  return [
    "You work on another machine than the thread that gave you this, in a Git checkout of your own there. It does not have the plan's code yet. Before anything else, run this in it. If origin is not this repository's shared remote, use the one that is.",
    task.readOnly
      ? [fetch, `git switch --detach ${from.commit}`].join("\n")
      : [fetch, `git switch -c ${branch} ${from.commit}`].join("\n"),
    "If that fails, change nothing and say what failed.",
    task.readOnly
      ? "Change no file."
      : `Commit your work on that branch, do not merge it, and name each commit in your answer. Before you end your turn, push it with this command, never with force:\n\ngit push origin ${branch}\n\nYou may push this branch and nothing else. Work that you do not push is lost, so if the push fails, say so.`,
  ].join("\n\n");
}

const assignment = (task: Task) =>
  [
    `Foreman task ${task.id}, attempt ${task.attempt}: ${task.title}`,
    task.brief,
    ...background(task),
    workplace(task),
    "If you are unsure or blocked, do not guess and do not ask the user. Ask the thread that gave you this: use your question tool, or end your turn with one clear question. The answer comes back here.",
    "Do nothing that cannot be undone or that leaves this machine, such as a push, a publish or a message, unless it is allowed above.",
    "End with a report that the user can read. Begin with what changed, not with who asked for it. Then say how you checked it, and what you did not test. Link what you made. The thread that gave you this checks it before it counts as done.",
  ].join("\n\n");

/** What the agent should send to T3 to start a worker, argument for argument. */
export function requestFor(board: Board, action: Action) {
  const task =
    action.type === "dispatch" ? board.tasks.find(({ id }) => id === action.taskId) : undefined;
  if (task?.progress.is !== "starting") return null;
  const machine = elsewhere(task);
  return {
    tool: "delegate_task" as const,
    owner: task.owner,
    attempt: task.attempt,
    args: {
      clientRequestId: task.progress.claim.key,
      title: task.title,
      task: assignment(task),
      // The shared folder of another machine is that machine's own, at any commit.
      ...((!task.readOnly || machine) && { isolation: "worktree" as const }),
      ...(machine && { target: { environmentId: machine.environmentId } }),
    },
  };
}
