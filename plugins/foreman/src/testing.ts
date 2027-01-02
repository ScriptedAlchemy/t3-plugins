import { decide, initial, runEnded, type Ended } from "./rules.ts";
import type { Action, Board, Task } from "./model.ts";

/** Shared by the unit tests. Nothing that ships imports it. */
export const lead = "lead";
export const you = undefined;
export const worker = (id: string) => `worker-${id}`;
export const noon = "2027-01-01T12:00:00.000Z";
export const after = (minutes: number) =>
  new Date(Date.parse(noon) + minutes * 60_000).toISOString();

function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}
/** Why `thread` may not do this, or undefined when it may. Without a thread, the person does it. */
export function refusal(board: Board, thread: string | undefined, action: Action, now = noon) {
  const result = decide(freeze(board), action, now, "key", thread);
  return result.ok ? undefined : result.error;
}
export const at = (now: string) =>
  function as(thread: string | undefined, board: Board, ...actions: readonly Action[]): Board {
    return actions.reduce((current, action) => {
      const result = decide(freeze(current), action, now, "key", thread);
      if (!result.ok) throw new Error(`${action.type}: ${result.error}`);
      return result.board;
    }, board);
  };
export const as = at(noon);

export const get = (board: Board, id: string): Task => {
  const found = board.tasks.find((task) => task.id === id);
  if (!found) throw new Error(`No task ${id}`);
  return found;
};
export const is = (board: Board, id: string) => get(board, id).progress.is;

export const wave = (id: string): Action => ({ type: "wave", id, title: `Stage ${id}` });
export const task = (id: string, waveId = "one", needs: string[] = [], more = {}): Action => ({
  ...{ type: "task", id, waveId, title: `Do ${id}`, brief: "Build it.", owner: "Ada", needs },
  ...more,
});
const one = (taskId: string, attempt: number) => ({ taskId, attempt });
export const complete: Action = { type: "planning", on: false };
export const dispatch = (taskId: string): Action => ({ type: "dispatch", taskId });
export const link = (id: string, n = 1, receipt = `${id}-${n}`): Action => ({
  ...{ type: "link", ...one(id, n), receipt, threadId: worker(id) },
});
export const report = (id: string, n = 1, evidence = `Did ${id}.`): Action => ({
  ...{ type: "report", ...one(id, n), evidence },
  made: [{ kind: "file", path: `${id}.md` }],
});
export const accept = (id: string, n = 1): Action => ({
  ...{ type: "accept", ...one(id, n), checked: "Read the diff and ran the tests." },
});
export const redo = (id: string, n = 1, reason = "Not right."): Action => ({
  ...{ type: "redo", ...one(id, n), reason },
});
export const launch = (id: string, n = 1) => [dispatch(id), link(id, n)];
export const finish = (id: string, n = 1) => [...launch(id, n), report(id, n), accept(id, n)];
export const ask = (taskId: string, more = {}): Action => ({
  ...{ type: "ask", taskId, because: "choice", text: "Which name?", why: "It is taste." },
  options: [{ label: "One", leads: "Short." }, { label: "Two" }],
  recommend: "One",
  ...more,
});
export const go = (threadId = lead): Action => ({ type: "start", threadId });
export const answer = (board: Board, taskId: string, choice = "One", more = {}): Action => ({
  ...{ type: "answer", taskId, asked: get(board, taskId).question?.at ?? "permission", choice },
  ...more,
});

/** Two stages. `z` needs `a`, and `y` only comes later. */
export const plan = as(
  lead,
  initial,
  { type: "configure", title: "Release", capacity: 2 },
  ...[wave("one"), wave("two"), task("a"), task("b"), task("z", "two", ["a"]), task("y", "two")],
  complete,
);
/** The same plan once the person said go. */
export const going = as(you, plan, go());
/** The board after T3 reported that a run is over. */
export const ended = (
  board: Board,
  threadId = lead,
  endedAt = noon,
  status: Ended["status"] = "completed",
) => runEnded(board, { threadId, endedAt, status }, endedAt) ?? board;
