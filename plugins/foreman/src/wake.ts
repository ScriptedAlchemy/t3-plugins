import { wakeText } from "./coordinator.ts";
import type { ThreadWake } from "./host.ts";
import { left, maxIdle } from "./lists.ts";
import type { Action, Board } from "./model.ts";
import { runEnded, type Ended } from "./rules.ts";

/**
 * One more turn for the thread that runs the plan, if work is left and nobody is at it. The key names the
 * saved board, so one board wakes at most once. A second wake is harmless, because every turn starts from
 * the board.
 */
function wakeFor(board: Board, now: string, revision: number): readonly ThreadWake[] {
  const { coordinator } = board;
  if (!coordinator?.ended || coordinator.stopped || coordinator.idle > maxIdle) return [];
  if (!left(board, now).length) return [];
  return [
    {
      type: "thread.wake",
      threadId: coordinator.threadId,
      key: `r${revision}`,
      summary: "Foreman has work left",
      text: wakeText(board),
    },
  ];
}

/** After what the person pressed. Half a plan is finished only when they ask for that. */
export const afterPress = (
  board: Board,
  actions: readonly Action[],
  now: string,
  revision: number,
) =>
  board.going || actions.some(({ type }) => type === "start") ? wakeFor(board, now, revision) : [];

/** After any run in the project. Undefined when the run has nothing to do with the plan. */
export function afterRun(board: Board, run: Ended, now: string, revision: number) {
  const next = runEnded(board, run, now);
  if (!next) return undefined;
  const { coordinator, going, tasks } = next;
  // T3 itself wakes the thread that launched a worker. It cannot tell a turn that had just ended by then.
  const passedOn = tasks.some(
    ({ progress }) =>
      progress.is === "working" &&
      progress.threadId === run.threadId &&
      progress.claim?.threadId === coordinator?.threadId &&
      !(coordinator?.ended && Date.parse(coordinator.ended) > Date.parse(run.endedAt)),
  );
  return { board: next, wakes: going && !passedOn ? wakeFor(next, now, revision) : [] };
}
