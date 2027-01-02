import { asks, isApproved, todo } from "./lists.ts";
import type { Action, Board, Task, Todo } from "./model.ts";
import { release } from "./release.ts";

/*
 * Every text that Foreman puts before an agent. They hold facts and the next step. T3 itself says who a
 * message is from and what it may authorize, so none of that is repeated here.
 */

/** What the person's own command sends in the chat. T3 expands the skill, so its text stays out of sight. */
export const goOn = "$foreman:run Go on with the plan.";
export const planPrefix = "$foreman:plan ";
/** The command as T3 lists it. */
export const runTitle = release.contributions.find(
  ({ localId }) => localId === "coordinate",
)?.title;

const named = ({ id, title }: Task) => `${id} “${title}”`;

function step(board: Board, item: Todo): string {
  if (!("taskId" in item))
    return item.do === "complete-plan"
      ? "Finish writing the plan, then say that it is complete."
      : `Ask T3 to wake this thread at ${board.at}.`;
  const task = board.tasks.find(({ id }) => id === item.taskId)!;
  const answer = task.question?.answer;
  switch (item.do) {
    case "act":
      return `Act on the answer about ${named(task)}: ${task.question?.text} ${[answer?.choice, answer?.note].filter(Boolean).join(". ")}`;
    case "link":
      return `Link the launch of ${named(task)}, attempt ${item.attempt}. T3 never confirmed it here.`;
    case "report":
      return `Report ${named(task)}, attempt ${item.attempt}. Its worker's run is over.`;
    case "decide":
      if (isApproved(task))
        return `The user accepted ${named(task)}, attempt ${item.attempt}. Bring its commits in, then accept it.`;
      return `Check the result of ${named(task)}, attempt ${item.attempt}, and decide. The worker's report is not verified.${task.readOnly ? "" : " Bring its commits in only to accept it."}`;
    case "dispatch":
      return `Start ${named(task)}.`;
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
  const waiting = asks(board, now).flatMap((ask) =>
    ask.is === "stopped" ? [] : [named(ask.task)],
  );
  const ready = !board.going && !board.planning && board.tasks.length > 0;
  return [
    `This thread coordinates the plan “${board.title}” on this project's Foreman board. It hands out the work, answers the workers, checks each result itself and decides. ${done} of ${board.tasks.length} tasks are done.`,
    ready && "The user has not said go. Start nothing new before they do.",
    board.paused && "The user paused new work.",
    board.coordinator?.stopped && "The user stopped this plan. Go on only if they ask for it.",
    waiting.length > 0 && `The user has to answer about ${waiting.join(", ")}. The rest goes on.`,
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
function background({ decision, question, outside }: Task): string[] {
  const answer = question?.answer;
  return [
    decision && !decision.accepted && `The last attempt was sent back: ${decision.reason}`,
    answer &&
      `Decided: ${question.text} ${[answer.choice, answer.note].filter(Boolean).join(". ")}`,
    outside && `Allowed for this task, and nothing beyond it: ${outside}`,
  ].filter((line) => typeof line === "string");
}

const assignment = (task: Task) =>
  [
    `Foreman task ${task.id}, attempt ${task.attempt}: ${task.title}`,
    task.brief,
    ...background(task),
    task.readOnly
      ? "Change no file. You work in the user's own checkout."
      : "You work in a Git checkout of your own. It starts from the last commit, without files that the user has not committed. Commit your work here, do not merge it, and name each commit in your answer. If something you need is missing, say so.",
    "If you are unsure or blocked, do not guess and do not ask the user. Ask the thread that gave you this: use your question tool, or end your turn with one clear question. The answer comes back here.",
    "Do nothing that cannot be undone or that leaves this machine, such as a push, a publish or a message, unless it is allowed above.",
    "End with what you changed, what you checked, what you did not test and links to what you made. The thread that gave you this checks it before it counts as done.",
  ].join("\n\n");

/** What the agent should send to T3 after a claim, argument for argument. */
export function requestFor(board: Board, action: Action) {
  if (action.type === "claimSchedule" && board.scheduleClaim) {
    return {
      tool: "schedule_task" as const,
      args: {
        clientRequestId: board.scheduleClaim.key,
        schedule: { type: "once" as const, runAt: action.at },
        bindToCurrentThread: true as const,
        prompt: `The start time of the Foreman plan “${board.title}” has come. Read the board with t3_p_t3__foreman_board and input {"guide":true}, and go on with the plan.`,
      },
    };
  }
  if (action.type === "dispatch") {
    const task = board.tasks.find(({ id }) => id === action.taskId);
    if (task?.progress.is === "starting")
      return {
        tool: "delegate_task" as const,
        owner: task.owner,
        attempt: task.attempt,
        args: {
          clientRequestId: task.progress.claim.key,
          title: task.title,
          task: assignment(task),
          ...(!task.readOnly && { isolation: "worktree" as const }),
        },
      };
  }
  return null;
}
