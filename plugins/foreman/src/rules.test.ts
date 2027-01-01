import { describe, expect, it } from "@rstest/core";
import * as S from "effect/Schema";
import { Action, Board } from "./model.ts";
import { decide, initial, ready } from "./rules.ts";

const now = "2027-01-01T12:00:00.000Z";
const later = "2027-01-01T13:00:00.000Z";

function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}

const attempt = (board: Board, action: Action, at = now) =>
  freeze(decide(freeze(board), S.decodeUnknownSync(Action)(action), at));
function apply(board: Board, ...actions: Action[]): Board {
  for (const action of actions) {
    const result = attempt(board, action);
    if (!result.ok) throw new Error(`${action.type}: ${result.error}`);
    board = S.decodeUnknownSync(Board)(result.board);
  }
  return board;
}
function refuses(board: Board, action: Action, at = now) {
  expect(attempt(board, action, at)).toEqual({ ok: false, error: expect.stringMatching(/\S/) });
}
const get = (board: Board, id: string) => {
  const task = board.tasks.find((candidate) => candidate.id === id);
  if (!task) throw new Error(`No task ${id}`);
  return task;
};
const messages = (board: Board) => board.history.map(({ message }) => message).join("\n");

const wave = (id: string): Action => ({ type: "wave", id, title: `Wave ${id}` });
const task = (id: string, waveId = "one", needs: string[] = []): Action => ({
  type: "task",
  id,
  waveId,
  title: `Task ${id}`,
  brief: "Do it.",
  owner: "author",
  needs,
});
const dispatch = (taskId: string): Action => ({ type: "dispatch", taskId });
const link = (taskId: string, n = 1, receipt = `${taskId}-${n}`): Action => ({
  type: "link",
  taskId,
  attempt: n,
  receipt,
});
const report = (taskId: string, n = 1, evidence = `proof ${taskId}-${n}`): Action => ({
  type: "report",
  taskId,
  attempt: n,
  evidence,
});
const verify = (taskId: string, n = 1, decision: "accept" | "reject" = "accept"): Action => ({
  type: "verify",
  taskId,
  attempt: n,
  reviewer: "reviewer",
  decision,
  reason: `${decision} because`,
});
const replace = (taskId: string, n = 1): Action => ({
  type: "replace",
  taskId,
  attempt: n,
  owner: "second",
  reason: "no answer",
});
const start = (id: string) => [dispatch(id), link(id)];
const finish = (id: string) => [...start(id), report(id), verify(id)];

const two = apply(initial, wave("one"), wave("two"), task("a"), task("b"), task("z", "two"));

describe("program", () => {
  it("starts empty with three slots", () => {
    expect(S.decodeUnknownSync(Board)(initial)).toMatchObject({
      title: "Foreman",
      capacity: 3,
      waves: [],
      tasks: [],
    });
  });

  it("keeps waves in the order they were added, even when one is renamed", () => {
    const board = apply(two, { type: "wave", id: "one", title: "First" });
    expect(board.waves).toEqual([
      { id: "one", title: "First" },
      { id: "two", title: "Wave two" },
    ]);
  });

  it("starts nothing while paused", () => {
    const paused = apply(two, { type: "pause", paused: true });
    expect(ready(paused, get(paused, "a"), now)).toBe(false);
    refuses(paused, dispatch("a"));
    apply(paused, { type: "pause", paused: false }, dispatch("a"));
  });

  it("counts unconfirmed and running work against the slots, but not work in review", () => {
    const full = apply(two, { type: "configure", title: "Small", capacity: 1 }, dispatch("a"));
    refuses(full, dispatch("b"));
    const running = apply(full, link("a"));
    expect(ready(running, get(running, "b"), now)).toBe(false);
    refuses(running, dispatch("b"));
    apply(running, report("a"), dispatch("b"));
  });
});

describe("schedule", () => {
  const scheduled = apply(two, { type: "schedule", at: later });

  it("holds work until the time is reached", () => {
    expect(ready(scheduled, get(scheduled, "a"), now)).toBe(false);
    refuses(scheduled, dispatch("a"));
    expect(ready(scheduled, get(scheduled, "a"), later)).toBe(true);
    expect(attempt(scheduled, dispatch("a"), later).ok).toBe(true);
    apply(scheduled, { type: "schedule", at: null }, dispatch("a"));
  });

  it("compares moments, not text, across time zones", () => {
    const offset = apply(two, { type: "schedule", at: "2027-01-01T13:30:00+02:00" });
    expect(ready(offset, get(offset, "a"), now)).toBe(true);
  });

  it.each(["tomorrow", "2027-01-01", "2027-01-01T13:00:00", "2027-13-01T13:00:00Z"])(
    "refuses %s",
    (at) => {
      refuses(two, { type: "schedule", at });
    },
  );

  it("confirms only the current time, once", () => {
    const confirm = (at: string, receipt: string): Action => ({ type: "scheduled", at, receipt });
    refuses(two, confirm(later, "s1"));
    refuses(scheduled, confirm(now, "s1"));
    const confirmed = apply(scheduled, confirm(later, "s1"));
    expect(confirmed.scheduleReceipt).toBe("s1");
    expect(apply(confirmed, confirm(later, "s1"))).toEqual(confirmed);
    refuses(confirmed, confirm(later, "s2"));
    const moved = apply(confirmed, { type: "schedule", at: "2027-01-02T00:00:00Z" });
    expect(moved.scheduleReceipt).toBeNull();
    expect(messages(moved)).toContain("replaces s1");
  });
});

describe("plan", () => {
  it("waits for earlier waves and for needs", () => {
    const board = apply(two, task("b", "one", ["a"]));
    refuses(board, dispatch("b"));
    refuses(board, dispatch("z"));
    const first = apply(board, ...finish("a"));
    refuses(first, dispatch("z"));
    apply(first, ...finish("b"), dispatch("z"));
  });

  it("refuses unknown waves, unknown needs, cycles and needs in a later wave", () => {
    refuses(two, task("c", "nowhere"));
    refuses(two, task("c", "one", ["ghost"]));
    refuses(two, task("a", "one", ["a"]));
    refuses(two, task("a", "one", ["z"]));
    const chain = apply(two, task("b", "one", ["a"]), task("c", "one", ["b"]));
    refuses(chain, task("a", "one", ["c"]));
    refuses(chain, task("a", "two"));
  });

  it("edits waiting tasks only", () => {
    const edit = { ...task("a"), title: "Better" } as Action;
    expect(get(apply(two, edit), "a")).toMatchObject({
      title: "Better",
      attempt: 0,
      status: "waiting",
    });
    const steps = finish("a");
    steps.forEach((_, index) => refuses(apply(two, ...steps.slice(0, index + 1)), edit));
  });

  it("keeps the attempt count when rejected work is edited", () => {
    const board = apply(
      two,
      ...start("a"),
      report("a"),
      verify("a", 1, "reject"),
      task("a"),
      dispatch("a"),
    );
    expect(get(board, "a").attempt).toBe(2);
  });

  it("refuses new or moved work in front of a later wave that has started", () => {
    const started = apply(two, ...finish("a"), ...finish("b"), task("y", "two"), dispatch("z"));
    refuses(started, task("c", "one"));
    refuses(started, task("y", "one"));
    apply(started, task("c", "two"));
  });
});

describe("attempts", () => {
  it("goes from dispatch to accepted", () => {
    let board = apply(two, dispatch("a"));
    expect(get(board, "a")).toMatchObject({ status: "unconfirmed", attempt: 1, receipt: null });
    board = apply(board, link("a"));
    expect(get(board, "a")).toMatchObject({ status: "running", receipt: "a-1" });
    board = apply(board, report("a"));
    expect(get(board, "a")).toMatchObject({ status: "review", evidence: "proof a-1" });
    board = apply(board, verify("a"));
    expect(get(board, "a")).toMatchObject({
      status: "accepted",
      receipt: "a-1",
      evidence: "proof a-1",
    });
    expect(messages(board)).toMatch(/proof a-1[^]*accept because/);
  });

  it("never dispatches again without an explicit replacement", () => {
    const steps = finish("a");
    steps.forEach((_, index) => refuses(apply(two, ...steps.slice(0, index + 1)), dispatch("a")));
    const board = apply(two, dispatch("a"), replace("a"), dispatch("a"));
    expect(get(board, "a")).toMatchObject({ status: "unconfirmed", attempt: 2, owner: "second" });
  });

  it("accepts a repeated receipt and refuses a conflicting or borrowed one", () => {
    const board = apply(two, ...start("a"), dispatch("b"));
    expect(apply(board, link("a"))).toEqual(board);
    refuses(board, link("a", 1, "other"));
    refuses(board, link("b", 1, "a-1"));
    const review = apply(board, report("a"));
    expect(apply(review, link("a"), report("a"))).toEqual(review);
  });

  it("refuses steps out of order and attempts that never happened", () => {
    for (const action of [link("a", 0), report("a"), verify("a"), replace("a"), link("ghost")])
      refuses(two, action);
    const dispatched = apply(two, dispatch("a"));
    for (const action of [report("a"), verify("a"), link("a", 2)]) refuses(dispatched, action);
    refuses(apply(two, ...finish("a")), replace("a"));
  });

  it("needs a reviewer other than the owner", () => {
    const board = apply(two, ...start("a"), report("a"));
    for (const reviewer of ["author", "Author"])
      refuses(board, { ...verify("a"), reviewer } as Action);
    apply(board, verify("a"));
  });

  it("returns rejected work to waiting and keeps the evidence and reason", () => {
    const board = apply(two, ...start("a"), report("a"), verify("a", 1, "reject"));
    expect(get(board, "a")).toMatchObject({
      status: "waiting",
      receipt: null,
      evidence: null,
      owner: "author",
    });
    expect(messages(board)).toMatch(/proof a-1[^]*reject because/);
  });

  it.each([1, 2, 3])("replaces active work after %i steps and keeps the reason", (steps) => {
    const board = apply(two, ...finish("a").slice(0, steps), replace("a"));
    expect(get(board, "a")).toMatchObject({
      status: "waiting",
      owner: "second",
      receipt: null,
      evidence: null,
    });
    expect(messages(board)).toContain("no answer");
    if (steps > 1) expect(board.history.at(-1)?.message).toContain("a-1");
  });

  it("records late receipts and reports once without moving the task", () => {
    const waiting = apply(two, dispatch("a"), replace("a"));
    for (const board of [
      waiting,
      apply(waiting, dispatch("a")),
      apply(waiting, dispatch("a"), link("a", 2)),
    ]) {
      const after = apply(board, link("a", 1, "orphan"), report("a", 1, "old proof"));
      expect(after.tasks).toEqual(board.tasks);
      expect(messages(after)).toMatch(/orphan[^]*old proof/);
      expect(apply(after, link("a", 1, "orphan"), report("a", 1, "old proof"))).toEqual(after);
      refuses(after, verify("a", 1));
      refuses(after, replace("a", 1));
    }
  });

  it("keeps a second report out of the evidence under review", () => {
    const board = apply(two, ...start("a"), report("a"), report("a", 1, "another proof"));
    expect(get(board, "a")).toMatchObject({ status: "review", evidence: "proof a-1" });
    expect(messages(board)).toContain("another proof");
  });
});

it("runs 118 tasks in four waves within the slots and bounds the history", () => {
  const ids = Array.from({ length: 118 }, (_, index) => `t${index}`);
  const waveOf = (index: number) => Math.floor(index / 30);
  let board = apply(
    initial,
    { type: "configure", title: "Large", capacity: 7 },
    ...["w0", "w1", "w2", "w3"].map(wave),
  );
  ids.forEach((id, index) => {
    board = apply(board, task(id, `w${waveOf(index)}`, index % 30 > 9 ? [`t${index - 10}`] : []));
  });

  const order: number[] = [];
  let widest = 0;
  while (order.length < ids.length) {
    const started: string[] = [];
    for (const { id } of board.tasks) {
      if (!ready(board, get(board, id), now)) continue;
      board = apply(board, ...start(id));
      started.push(id);
    }
    if (started.length === 0) throw new Error("The program is stuck.");
    widest = Math.max(widest, started.length);
    for (const id of started) {
      board = apply(board, report(id), verify(id));
      order.push(waveOf(ids.indexOf(id)));
    }
  }

  expect(widest).toBe(7);
  expect(order).toEqual(order.toSorted());
  expect(board.tasks.map(({ id, status }) => [id, status])).toEqual(
    ids.map((id) => [id, "accepted"]),
  );
  expect(board.history).toHaveLength(200);
  expect(board.history.at(-1)).toMatchObject({ at: now, taskId: "t117" });
});

describe("one coordinator per launch", () => {
  const claim = { type: "claim", taskId: "a", attempt: 1, threadId: "first" } as const;
  const other = { ...claim, threadId: "second" };

  it("claims a reservation only once and keeps the previous receipt on replacement", () => {
    const reserved = apply(two, dispatch("a"));
    const first = decide(reserved, claim, now, "launch1");
    if (!first.ok) throw Error(first.error);
    expect(get(first.board, "a").claim).toEqual({ key: "launch1", threadId: "first" });
    expect(decide(first.board, other, now, "launch2").ok).toBe(false);
    const next = apply(first.board, link("a"), replace("a"), dispatch("a"));
    expect(get(next, "a").claim).toBeUndefined();
    expect(get(next, "a").priorReceipts).toEqual(["a-1"]);
    expect(decide(next, claim, now, "launch3").ok).toBe(false);
    refuses(next, link("a", 2, "a-1"));
  });

  it("claims a direct dispatch atomically and honors a paused UI reservation", () => {
    const first = decide(two, { type: "dispatch", taskId: "a", threadId: "first" }, now, "launch1");
    if (!first.ok) throw Error(first.error);
    expect(decide(first.board, other, now, "launch2").ok).toBe(false);
    const paused = apply(two, dispatch("a"), { type: "pause", paused: true });
    expect(decide(paused, claim, now, "launch1").ok).toBe(false);
  });

  it("serializes scheduler claims and clears them on a new schedule", () => {
    const plan = apply(two, { type: "schedule", at: later });
    const request = { type: "claimSchedule", at: later, threadId: "first" } as const;
    const first = decide(plan, request, now, "schedule1");
    if (!first.ok) throw Error(first.error);
    expect(decide(first.board, { ...request, threadId: "second" }, now, "schedule2").ok).toBe(
      false,
    );
    const cleared = apply(first.board, { type: "schedule", at: null });
    expect(cleared.scheduleClaim).toBeUndefined();
    const restored = apply(cleared, { type: "schedule", at: later });
    refuses(restored, { type: "scheduled", at: later, key: "schedule1", receipt: "old" });
    expect(decide(cleared, request, now, "schedule3").ok).toBe(false);
  });

  it("keeps the verdict after the event leaves recent history", () => {
    const board = apply(two, ...finish("a"));
    expect(get({ ...board, history: [] }, "a").verdict).toMatchObject({
      reviewer: "reviewer",
      decision: "accept",
      attempt: 1,
      at: now,
    });
  });
});
