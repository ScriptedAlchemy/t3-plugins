import type { ThreadWake } from "t3_api/feature-domain";
import { hear, type Heard } from "./answers.ts";
import { wakeText } from "./coordinator.ts";
import { left, maxIdle } from "./lists.ts";
import type { Action, Board } from "./model.ts";
import { runEnded, type Ended } from "./rules.ts";

interface Next {
  /** What is saved together with the wake. */
  readonly board: Board;
  readonly wakes: readonly ThreadWake[];
}
/**
 * One more turn for the thread that runs the plan, if work is left and nobody is at it. The key names the
 * saved board, so one board wakes at most once. A second wake is harmless, because every turn starts from
 * the board.
 */
function wakeFor(board: Board, now: string, revision: number): Next {
  const { coordinator } = board;
  if (!coordinator?.ended || coordinator.stopped || coordinator.idle > maxIdle)
    return { board, wakes: [] };
  if (!left(board, now).length) return { board, wakes: [] };
  const { threadId } = coordinator;
  return {
    board: { ...board, woken: { threadId, at: now } },
    wakes: [
      {
        type: "thread.wake",
        threadId: threadId as ThreadWake["threadId"],
        key: `r${revision}`,
        summary: "Foreman has work left",
        text: wakeText(board),
      },
    ],
  };
}

/** After what the person pressed. Half a plan is finished only when they ask for that. */
export const afterPress = (
  board: Board,
  actions: readonly Action[],
  now: string,
  revision: number,
): Next =>
  board.going || actions.some(({ type }) => type === "start")
    ? wakeFor(board, now, revision)
    : { board, wakes: [] };

const nothing: ReadonlyMap<string, Heard> = new Map();
/**
 * After any run in the project, with what T3 recorded for the questions that its thread asked. Undefined
 * when the run has nothing to do with the plan.
 */
export function afterRun(
  before: Board,
  run: Ended,
  now: string,
  revision: number,
  heard = nothing,
): Next | undefined {
  const answered = hear(before, run.threadId, heard, now);
  const board = answered ?? before;
  const ended = runEnded(board, run, now) ?? answered;
  if (!ended) return undefined;
  // An answer is news, so the turns before it no longer count.
  const next: Board =
    answered && ended.coordinator
      ? { ...ended, coordinator: { ...ended.coordinator, idle: 0 } }
      : ended;
  const { coordinator, going, tasks, woken } = next;
  const lead = coordinator?.threadId;
  // T3 can report the end of a turn late, even after the next one is over. A turn that Foreman asked for since
  // then does what was left, and T3 may not list it yet.
  const asked =
    woken !== undefined &&
    woken.threadId === lead &&
    Date.parse(run.endedAt) <= Date.parse(woken.at);
  // The end of that turn decides, or T3 itself wakes the thread that launched the worker.
  const comes =
    run.threadId === lead
      ? run.busy || asked
      : tasks.some(
          ({ progress }) =>
            progress.is === "working" &&
            progress.threadId === run.threadId &&
            progress.claim?.threadId === lead,
        );
  return going && !comes ? wakeFor(next, now, revision) : { board: next, wakes: [] };
}
