import { expect, it } from "@rstest/core";
import { receiptFor, statusLine, survey, unlockedBy, verdict } from "./board.ts";
import { requestFor } from "./coordinator.ts";
import type { Action, Board } from "./model.ts";
import { decide, initial } from "./rules.ts";

const start = "2027-01-01T12:00:00.000Z";
const after = (minutes: number) => new Date(Date.parse(start) + minutes * 60_000).toISOString();

function run(board: Board, ...actions: readonly Action[]) {
  let next = board;
  for (const action of actions) {
    const result = decide(next, action, start, "key");
    if (!result.ok) throw new Error(result.error);
    next = result.board;
  }
  return next;
}
const task = (id: string, waveId: string, ...needs: string[]): Action => ({
  type: "task",
  id,
  waveId,
  title: `Do ${id}`,
  owner: "Ada",
  brief: "Build it",
  needs,
});
const dispatch = (taskId: string): Action => ({ type: "dispatch", taskId, threadId: "lead" });
const link = (taskId: string, attempt = 1): Action => ({
  type: "link",
  taskId,
  attempt,
  receipt: `${taskId}-${attempt}`,
  threadId: `thread-${taskId}-${attempt}`,
});
const report = (taskId: string): Action => ({
  type: "report",
  taskId,
  attempt: 1,
  evidence: "Passed",
  made: [{ kind: "file", path: "report.md" }],
});
const find = (board: Board, id: string) => {
  const found = board.tasks.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`No task ${id}`);
  return found;
};
const ids = (tasks: readonly { readonly id: string }[]) => tasks.map(({ id }) => id);

const plan = run(
  initial,
  { type: "configure", title: "Release", capacity: 2 },
  { type: "wave", id: "one", title: "Build" },
  { type: "wave", id: "two", title: "Check" },
  task("a", "one"),
  task("b", "one"),
  task("c", "one", "b"),
  task("z", "two"),
);

it("gives a launch two minutes before it asks a person about it", () => {
  const launched = run(plan, dispatch("a"));
  const early = survey(launched, after(1));
  expect(early.state(find(launched, "a"))).toBe("starting");
  expect(early.needs).toEqual([]);
  expect(ids(survey(launched, after(3)).needs)).toEqual(["a"]);
  // A board saved before launches had a time cannot prove that one is recent.
  const old = { ...launched, tasks: launched.tasks.map(({ since: _, ...rest }) => rest) };
  expect(ids(survey(old, start).needs)).toEqual(["a"]);
});

it("asks first about the answer that frees the most work", () => {
  const both = run(plan, ...["a", "b"].flatMap((id) => [dispatch(id), link(id), report(id)]));
  const view = survey(both, start);
  expect(ids(view.needs)).toEqual(["b", "a"]);
  expect(statusLine(view)).toEqual({ text: "0 of 4 done", need: "2 need you" });
});

it("calls work queued when only a free agent is missing, and lists no more than fits", () => {
  const busy = survey(run(plan, dispatch("a"), link("a")), start);
  expect(ids(busy.queued)).toEqual(["b"]);
  expect(ids(busy.startable)).toEqual(["b"]);
  const full = run(plan, dispatch("a"), link("a"), dispatch("b"), link("b"));
  expect(survey(full, start).startable).toEqual([]);
  expect(survey(plan, start)).toMatchObject({ phase: "planned", free: 2 });
});

it("predicts exactly what accepting a result unlocks", () => {
  let board = plan;
  for (const id of ["b", "a", "c", "z"]) {
    board = run(board, dispatch(id), link(id), report(id));
    const current = find(board, id);
    const before = new Set(ids(survey(board, start).queued));
    const predicted = ids(unlockedBy(board, current));
    board = run(board, verdict(current, true, ""));
    expect(predicted).toEqual(ids(survey(board, start).queued).filter((one) => !before.has(one)));
  }
  expect(survey(board, start).phase).toBe("done");
});

it("tells the next agent why the last attempt came back", () => {
  const review = run(plan, dispatch("a"), link("a"), report("a"));
  expect(find(review, "a")).toMatchObject({ threadId: "thread-a-1", since: start });
  expect(receiptFor(review, find(review, "a"), false).title).toBe("Sent back.");
  const back = run(review, verdict(find(review, "a"), false, "The Linux build fails."));
  // Nothing of the old attempt may pass for the new one's.
  expect(find(back, "a")).not.toHaveProperty("threadId");
  expect(find(back, "a")).not.toHaveProperty("made");
  const again = run(back, dispatch("a"));
  const request = requestFor(again, { type: "dispatch", taskId: "a" });
  expect(JSON.stringify(request)).toContain("sent back: The Linux build fails.");
  const other = run(back, dispatch("b"));
  expect(JSON.stringify(requestFor(other, { type: "dispatch", taskId: "b" }))).not.toContain(
    "sent back",
  );
});
