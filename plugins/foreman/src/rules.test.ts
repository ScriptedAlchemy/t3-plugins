import { describe, expect, it } from "@rstest/core";
import * as S from "effect/Schema";
import { stopReason } from "./board.ts";
import { refusal as cannotStart, todo } from "./lists.ts";
import { Board, type Action } from "./model.ts";
import { initial, runEnded } from "./rules.ts";
import * as T from "./testing.ts";
import {
  after,
  as,
  at,
  get,
  going,
  is,
  lead,
  noon,
  plan,
  refusal,
  worker,
  you,
} from "./testing.ts";

const reported = as(lead, going, ...T.launch("a"), T.report("a"));
const can = (board: Board, id: string, now = noon) =>
  cannotStart(board, get(board, id), now) === null;

describe("the plan", () => {
  it("waits for earlier stages and for needs, within the number of agents", () => {
    expect([can(plan, "a"), can(plan, "z"), can(plan, "y")]).toEqual([true, false, false]);
    const full = as(lead, going, ...T.launch("a"), T.dispatch("b"));
    expect(refusal(as(lead, full, T.task("c")), lead, T.dispatch("c"))).toMatch(/agents are busy/);
    // A result that is being checked uses no agent.
    expect(can(as(lead, full, T.report("a"), T.task("c"), T.complete), "c")).toBe(true);
  });

  it("refuses unknown waves, unknown needs, cycles and needs in a later wave", () => {
    for (const bad of [
      T.task("c", "nowhere"),
      T.task("c", "one", ["ghost"]),
      T.task("a", "one", ["a"]),
      T.task("a", "one", ["z"]),
      T.task("a", "two"),
    ])
      expect(refusal(as(lead, plan, T.task("b", "one", ["a"])), lead, bad)).toBeTruthy();
    const chain = as(lead, plan, T.task("b", "one", ["a"]), T.task("c", "one", ["b"]));
    expect(refusal(chain, lead, T.task("a", "one", ["c"]))).toMatch(/lead back/);
  });

  it("changes only work that has not started, and puts nothing in front of what has", () => {
    const board = as(lead, going, ...T.finish("a"), ...T.finish("b"), T.dispatch("z"));
    expect(refusal(board, lead, T.task("a"))).toBeTruthy();
    expect(refusal(board, lead, T.task("c", "one"))).toMatch(/would block z/);
    expect(refusal(board, lead, T.task("c", "two"))).toBeUndefined();
  });

  it("drops open work that nothing else needs", () => {
    expect(refusal(plan, lead, { type: "drop", taskId: "a", reason: "No." })).toMatch(/z needs a/);
    expect(as(lead, plan, { type: "drop", taskId: "y", reason: "No." }).tasks).toHaveLength(3);
  });

  it("holds work until its start time, in any time zone", () => {
    const later = (time: string | null): Action => ({ type: "schedule", at: time });
    const board = as(you, plan, later("2027-01-01T15:00:00+02:00"));
    expect([can(board, "a"), can(board, "a", after(60))]).toEqual([false, true]);
    for (const bad of ["tomorrow", "2027-01-01T13:00:00", "2027-13-01T13:00:00Z"])
      expect(refusal(plan, you, later(bad))).toMatch(/time zone/);
    const claimed = as(lead, board, { type: "claimSchedule", at: "2027-01-01T15:00:00+02:00" });
    expect(refusal(claimed, lead, { type: "claimSchedule", at: board.at! })).toMatch(/Already/);
    const done = { type: "scheduled", at: board.at!, receipt: "s1" } as const;
    expect(refusal(claimed, lead, done)).toMatch(/no longer owns/);
    expect(as(lead, claimed, { ...done, key: "key" }).scheduleReceipt).toBe("s1");
  });
});

describe("who writes", () => {
  it("is one thread, from the plan to the last result, without one click", () => {
    const done = as(lead, going, ...["a", "b", "z", "y"].flatMap((id) => T.finish(id)));
    expect(S.decodeUnknownSync(Board)(done).tasks.every((one) => one.progress.is === "done")).toBe(
      true,
    );
    expect(get(done, "a").decision).toMatchObject({
      by: "coordinator",
      checked: expect.any(String),
    });
  });

  it("is never the worker, another thread or the person in the coordinator's place", () => {
    for (const thread of [worker("a"), "stranger", you]) {
      for (const action of [T.accept("a"), T.dispatch("b"), T.ask("a"), T.task("c")])
        expect(refusal(reported, thread, action)).toBeTruthy();
      if (thread) expect(refusal(reported, thread, T.redo("a"))).toBeTruthy();
    }
    expect(refusal(reported, "stranger", T.accept("a"))).toMatch(/Thread lead runs this plan/);
    // Nobody can do a task and then judge it.
    const started = as(lead, going, T.dispatch("a"));
    expect(refusal(started, lead, { ...T.link("a"), threadId: lead } as Action)).toMatch(
      /Another thread/,
    );
  });

  it("says what it checked, and sends a result back twice at most before the person decides", () => {
    const { checked: _, ...bare } = T.accept("a") as Extract<Action, { type: "accept" }>;
    expect(refusal(reported, lead, bare)).toMatch(/checked/);
    const twice = as(
      lead,
      reported,
      ...[1, 2].flatMap((n) => [T.redo("a", n), ...T.launch("a", n + 1), T.report("a", n + 1)]),
    );
    expect(refusal(twice, lead, T.redo("a", 3))).toMatch(/Ask the user/);
    const asked = as(lead, twice, T.ask("a", { because: "stuck" }));
    expect(refusal(as(you, asked, T.answer(asked, "a")), lead, T.redo("a", 3))).toBeUndefined();
  });

  it("is the person for every result once they ask for that", () => {
    const mine = as(lead, reported, { type: "reviews", by: "user" });
    for (const action of [
      T.accept("a"),
      T.redo("a"),
      { type: "reviews", by: "coordinator" } as const,
    ])
      expect(refusal(mine, lead, action)).toMatch(/user/);
    const say = (choice: string, more = {}) =>
      ({ type: "answer", taskId: "a", asked: "result-1", choice, ...more }) as const;
    const yes = { decision: { by: "user", accepted: true } };
    // The worker's commits are not in yet, so its work is not done and nothing starts from it.
    const said = as(you, mine, say("Accept"));
    expect(get(said, "a")).toMatchObject({ ...yes, progress: { is: "reported" } });
    expect(refusal(said, you, say("Accept"))).toMatch(/no longer open/);
    expect(todo(said, noon)[0]).toEqual({ do: "decide", taskId: "a", attempt: 1 });
    expect(get(as(lead, said, T.accept("a")), "a")).toMatchObject({
      progress: { is: "done", evidence: "Did a." },
      decision: { by: "user", checked: expect.any(String) },
    });
    // The coordinator may still find that it does not fit, and then the person is asked anew.
    const again = as(lead, said, T.redo("a"), ...T.launch("a", 2), T.report("a", 2));
    expect(refusal(again, lead, T.accept("a", 2))).toMatch(/waits for the user/);
    expect(refusal(mine, you, say("Send back"))).toMatch(/what has to change/);
    const back = as(you, mine, say("Send back", { note: "Too long." }));
    expect(get(back, "a")).toMatchObject({
      progress: { is: "todo" },
      decision: { reason: "Too long." },
    });
  });
});

describe("one attempt", () => {
  it("keeps its receipt for good", () => {
    const started = as(lead, going, ...T.launch("a"), T.dispatch("b"));
    expect(refusal(started, lead, T.link("b", 1, "a-1"))).toMatch(/belongs to a/);
    expect(
      refusal(started, lead, { ...T.link("a", 1, "other"), threadId: "else" } as Action),
    ).toMatch(/already has/);
    const again = as(lead, started, T.redo("a"), T.dispatch("a"));
    expect(refusal(again, lead, T.link("a", 2, "a-1"))).toMatch(/belongs/);
    // The same worker goes on under a new receipt after the coordinator answered it.
    const on = as(lead, runEnded(started, worker("a"), noon)!, T.link("a", 1, "a-1b"));
    expect(get(on, "a").progress).toEqual({
      is: "working",
      receipt: "a-1b",
      threadId: worker("a"),
    });
  });

  it("writes late receipts and reports down once and changes nothing else", () => {
    const again = as(lead, going, ...T.launch("a"), T.redo("a"), ...T.launch("a", 2));
    const late = [T.link("a", 1, "orphan"), T.report("a", 1, "Old.")];
    const noted = as(lead, again, ...late, ...late);
    expect(noted.tasks).toEqual(again.tasks);
    expect(noted.history.slice(again.history.length)).toHaveLength(2);
    expect(refusal(noted, lead, T.accept("a", 1))).toBeTruthy();
  });

  it("refuses steps out of order and attempts that never happened", () => {
    for (const action of [T.link("a"), T.report("a"), T.accept("a"), T.redo("a"), T.link("ghost")])
      expect(refusal(plan, lead, action)).toBeTruthy();
    const started = as(lead, going, T.dispatch("a"));
    for (const action of [T.report("a"), T.accept("a"), T.link("a", 2), T.dispatch("a")])
      expect(refusal(started, lead, action)).toBeTruthy();
  });
});

describe("questions", () => {
  it("hold back only what needs the answer, in later stages too", () => {
    const asked = as(lead, going, T.ask("a"), ...T.finish("b"));
    expect([can(asked, "a"), can(asked, "z"), can(asked, "y")]).toEqual([false, false, true]);
    // The task can still be changed once the later stage runs.
    const ahead = as(lead, asked, ...T.launch("y"), T.task("a", "one", [], { title: "New" }));
    expect(get(ahead, "a").title).toBe("New");
  });

  it("are answered once, by the person or in their words", () => {
    const asked = as(lead, going, T.ask("a"));
    const said = as(you, asked, T.answer(asked, "a", "Two"));
    expect(refusal(said, you, T.answer(asked, "a"))).toMatch(/no longer open/);
    const relayed = as(lead, asked, T.answer(asked, "a", "Two"));
    expect(get(relayed, "a").question?.answer).toMatchObject({ relayed: true });
    expect(get(as(lead, said, T.dispatch("a")), "a").question?.answer).toMatchObject({
      choice: "Two",
      acted: true,
    });
    expect(refusal(plan, lead, T.ask("a", { recommend: "Three" }))).toMatch(/one of the options/);
  });

  it("come before anything that leaves this machine", () => {
    const push = { outside: "Pushes main to GitHub" };
    const board = as(lead, going, T.task("p", "one", [], push), T.complete);
    expect(refusal(board, lead, T.dispatch("p"))).toMatch(/permission/);
    expect(can(as(lead, board, ...T.finish("a"), ...T.finish("b")), "y")).toBe(true);
    const allowed = as(you, board, T.answer(board, "p", "Allow"));
    expect(can(allowed, "p")).toBe(true);
    // Permission covers what the person read.
    const more = as(lead, allowed, T.task("p", "one", [], { outside: "Deletes the repository" }));
    expect(can(more, "p")).toBe(false);
    const denied = as(you, board, T.answer(board, "p", "Do not allow"));
    expect(can(denied, "p")).toBe(false);
    expect(as(lead, denied, { type: "drop", taskId: "p", reason: "No." }).tasks).toHaveLength(4);
  });
});

describe("doing work again", () => {
  it("asks the person anew about what was built on it, if they decide on results", () => {
    const own = as(lead, going, { type: "reviews", by: "user" });
    const yes = (board: Board, id: string, n = 1) =>
      as(you, board, { type: "answer", taskId: id, asked: `result-${n}`, choice: "Accept" });
    let board = own;
    for (const id of ["a", "b", "z"])
      board = as(lead, yes(as(lead, board, ...T.launch(id), T.report(id)), id), T.accept(id));
    board = as(lead, as(you, board, T.redo("a")), ...T.launch("a", 2), T.report("a", 2));
    board = as(lead, yes(board, "a", 2), T.accept("a", 2));
    expect(refusal(board, lead, T.accept("z"))).toMatch(/waits for the user/);
  });

  it("decides once more on what was built on it, after it is done", () => {
    const built = as(
      lead,
      going,
      ...["a", "b", "z"].flatMap((id) => T.finish(id)),
      ...T.launch("y"),
    );
    const again = as(you, built, T.redo("a"));
    expect(["a", "b", "z", "y"].map((id) => is(again, id))).toEqual([
      ...["todo", "done", "reported", "working"],
    ]);
    expect(refusal(again, lead, T.accept("z"))).toMatch(/builds on a/);
    const redone = as(lead, again, ...T.finish("a", 2), T.accept("z"));
    expect([is(redone, "a"), is(redone, "z")]).toEqual(["done", "done"]);
  });
});

describe("saying go", () => {
  it("comes before the first launch, and no agent's launch stands in for it", () => {
    expect(refusal(plan, lead, T.dispatch("a"))).toMatch(/has not said go/);
    expect(refusal(going, lead, T.dispatch("a"))).toBeUndefined();
  });

  it("is the person's, and lasts until the plan is done", () => {
    expect(plan.going).toBeUndefined();
    expect(as(you, plan, T.go()).going).toBe(true);
    // In the thread, the person says it in words, and the coordinator passes it on.
    expect(as(lead, plan, { type: "start" }).going).toBe(true);
    expect(refusal(plan, lead, T.go("else"))).toMatch(/Only the user/);
    expect(refusal(plan, "stranger", T.go("stranger"))).toMatch(/runs this plan/);
    expect(as(you, plan, { type: "schedule", at: after(60) }).going).toBe(true);
    // Continue on half a plan gets it finished. The person still reads it before anything starts.
    const half = as(lead, plan, T.task("c"));
    expect(as(you, half, T.go()).going).toBeUndefined();
    expect(refusal(half, lead, { type: "start" })).toMatch(/complete first/);
    const done = as(lead, going, ...["a", "b", "z", "y"].flatMap((id) => T.finish(id)));
    expect(as(lead, done, T.task("new", "two")).going).toBeUndefined();
    expect(as(lead, as(lead, going, ...T.launch("a")), T.task("new", "two")).going).toBe(true);
  });

  it("in another thread moves the plan there, with one coordinator and no result lost", () => {
    const moved = as(you, as(lead, reported, ...T.launch("b")), T.go("next"));
    expect(moved.coordinator).toMatchObject({ threadId: "next" });
    expect(refusal(moved, lead, T.accept("a"))).toMatch(/Thread next runs this plan/);
    expect(runEnded(moved, lead, after(1))).toBeUndefined();
    // T3 never wakes the new thread for the old one's workers.
    expect(get(moved, "b").progress).toMatchObject({ is: "working", ended: noon });
    expect(is(as("next", moved, T.accept("a")), "a")).toBe("done");
    expect(refusal(reported, you, T.go(worker("a")))).toMatch(/cannot judge/);
  });

  it("is not needed to plan anew from another thread once everything is done", () => {
    const done = as(lead, going, ...["a", "b", "z", "y"].flatMap((id) => T.finish(id)));
    expect(refusal(done, "stranger", T.redo("a"))).toBeTruthy();
    expect(as("stranger", done, { type: "planning", on: true }).coordinator?.threadId).toBe(
      "stranger",
    );
  });
});

describe("the end of a run", () => {
  it("is kept until the coordinator writes again, and never counts against a newer run", () => {
    const ended = runEnded(going, lead, after(1))!;
    expect(ended.coordinator?.ended).toBe(after(1));
    expect(runEnded(ended, lead, after(1))).toBeUndefined();
    // A later turn that changed nothing here ended too.
    const halted = runEnded(ended, lead, after(2), "interrupted")!;
    expect(halted.coordinator).toMatchObject({ ended: after(2), halted: true });
    expect(runEnded(halted, lead, after(3))?.coordinator).not.toHaveProperty("halted");
    expect(as(you, halted, T.go()).coordinator).not.toHaveProperty("halted");
    const again = at(after(3))(lead, ended, T.dispatch("a"));
    expect(again.coordinator).toEqual({ threadId: lead, at: after(3) });
    expect(runEnded(again, lead, after(2))).toBeUndefined();
    expect(runEnded(plan, "stranger", after(1))).toBeUndefined();
  });

  it("means that the person stopped it only when T3 says interrupted", () => {
    // A restart of T3 ends a run as cancelled, and a crash of the agent as failed.
    for (const status of ["cancelled", "failed", "completed"] as const) {
      const ended = runEnded(going, lead, after(1), status)!;
      expect(ended.coordinator).toEqual({ threadId: lead, at: noon, ended: after(1) });
      expect(stopReason(ended)).not.toMatch(/You/);
    }
    expect(stopReason(runEnded(going, lead, after(1), "interrupted")!)).toBe("You stopped it.");
  });

  it("of a worker says that there is something to report", () => {
    const working = as(lead, going, ...T.launch("a"));
    expect(get(runEnded(working, worker("a"), after(1))!, "a").progress).toMatchObject({
      ended: after(1),
    });
    expect(runEnded(working, worker("a"), after(-1))).toBeUndefined();
  });
});

it("runs 118 tasks in four waves within the slots and bounds the history", () => {
  const ids = Array.from({ length: 118 }, (_, index) => `t${index}`);
  const waveOf = (index: number) => Math.floor(index / 30);
  const large = as(
    lead,
    initial,
    { type: "configure", title: "Large", capacity: 7 },
    ...["w0", "w1", "w2", "w3"].map(T.wave),
    ...ids.map((id, i) => T.task(id, `w${waveOf(i)}`, i % 30 > 9 ? [`t${i - 10}`] : [])),
    T.complete,
  );
  let board = as(you, large, T.go());
  const order: number[] = [];
  let widest = 0;
  while (order.length < ids.length) {
    const started: string[] = [];
    for (const { id } of board.tasks) {
      if (!can(board, id)) continue;
      board = as(lead, board, ...T.launch(id));
      started.push(id);
    }
    if (!started.length) throw new Error("The plan is stuck.");
    widest = Math.max(widest, started.length);
    for (const id of started) {
      board = as(lead, board, T.report(id), T.accept(id));
      order.push(waveOf(ids.indexOf(id)));
    }
  }
  expect(widest).toBe(7);
  expect(order).toEqual(order.toSorted());
  expect(board.history).toHaveLength(200);
});
