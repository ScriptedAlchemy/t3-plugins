import { sentBack } from "./board.ts";
import type { Action, Board } from "./model.ts";
import { release } from "./release.ts";

/** What the chat shows. T3 expands the skill for the agent, so its instructions stay out of the thread. */
export const handoff = "$foreman:run Start the next ready work.";

export const planPrefix = "$foreman:plan ";
/** The command as T3 lists it. */
export const runTitle = release.contributions.find(
  ({ localId }) => localId === "coordinate",
)?.title;

export function requestFor(board: Board, action: Action) {
  if (action.type === "claimSchedule" && board.scheduleClaim) {
    const clientRequestId = board.scheduleClaim.key;
    return {
      tool: "schedule_task" as const,
      args: {
        clientRequestId,
        schedule: { type: "once" as const, runAt: action.at },
        bindToCurrentThread: true as const,
        // T3 expands skills only in messages a person sends, so a wake reads the guide itself.
        prompt: `Scheduled Foreman start for ${action.at}, claim ${clientRequestId}. Stop if superseded.\nCall t3_p_t3__foreman_board with input {"guide":true} and follow its guide.`,
      },
    };
  }
  if (action.type === "claim" || action.type === "dispatch") {
    const task = board.tasks.find((t) => t.id === action.taskId);
    if (task?.claim) {
      const returned = sentBack(task);
      return {
        tool: "delegate_task" as const,
        owner: task.owner,
        attempt: task.attempt,
        args: {
          clientRequestId: task.claim.key,
          title: task.title,
          task: `Foreman assignment ${task.id}, attempt ${task.attempt}. Return what you checked and links to anything you made, for independent review.\n${task.brief}${returned ? `\n\nThe last attempt was sent back: ${returned.reason}` : ""}`,
        },
      };
    }
  }
  return null;
}
