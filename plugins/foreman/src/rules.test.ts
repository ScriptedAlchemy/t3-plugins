import { describe, expect, it } from "@rstest/core";
import * as S from "effect/Schema";
import { hear } from "./answers.ts";
import { refusal as cannotStart, todo } from "./lists.ts";
import { Action, Board } from "./model.ts";
import { initial } from "./rules.ts";
import * as T from "./testing.ts";
import {
  after,
  ended,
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
/** T3 recorded an answer to another question, or has no such question at all. */
const other = (board: Board) => {
  const replies = [{ question: "Is the name right?", answer: "Allow" }];
  return hear(board, lead, new Map([["q-p", { is: "answered", byPerson: true, replies }]]), noon)!;
};
const unknown = (board: Board) => hear(board, lead, new Map([["q-p", { is: "unknown" }]]), noon)!;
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
    const done = { type: "scheduled", at: board.at!, receipt: "s1" } as const;
    expect(todo(board, noon)).toContainEqual({ do: "schedule" });
    const set = as(lead, board, done);
    expect(todo(set, noon)).not.toContainEqual({ do: "schedule" });
    expect(refusal(set, lead, { ...done, receipt: "s2" })).toMatch(/already has the receipt s1/);
    expect(refusal(board, lead, { ...done, at: after(9) })).toMatch(/not scheduled/);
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
    const asked = as(lead, twice, T.ask("a"));
    expect(refusal(asked, lead, T.redo("a", 3))).toMatch(/waits for the user/);
    expect(refusal(as(lead, asked, T.answered("a")), lead, T.redo("a", 3))).toBeUndefined();
  });

  it("is the person for every result once they ask for that", () => {
    const mine = as(lead, reported, { type: "reviews", by: "user" });
    for (const action of [
      T.accept("a"),
      T.redo("a"),
      { type: "reviews", by: "coordinator" } as const,
    ])
      expect(refusal(mine, lead, action)).toMatch(/user/);
    const question = { do: "ask", taskId: "a", attempt: 1, question: "Accept the result of “Do a”?" };
    expect(todo(mine, noon)[0]).toEqual(question);
    const asked = as(lead, mine, T.ask("a", question.question));
    // The worker's commits are not in yet, so its work is not done and nothing starts from it.
    const said = T.recorded(asked, "a", "Accept");
    expect(get(said, "a")).toMatchObject({
      decision: { by: "user", accepted: true },
      progress: { is: "reported" },
    });
    expect(todo(said, noon)[0]).toEqual({ do: "decide", taskId: "a", attempt: 1 });
    expect(get(as(lead, said, T.accept("a")), "a")).toMatchObject({
      progress: { is: "done", evidence: "Did a." },
      decision: { by: "user", checked: expect.any(String) },
    });
    // The coordinator may still find that it does not fit, and then the person is asked anew.
    const again = as(lead, said, T.redo("a"), ...T.launch("a", 2), T.report("a", 2));
    expect(refusal(again, lead, T.accept("a", 2))).toMatch(/waits for the user/);
    expect(refusal(again, lead, T.ask("a", question.question, "q2"))).toMatch(/attempt 2/);
  });

  it("is the person also when the coordinator carries out their no", () => {
    const mine = as(lead, reported, { type: "reviews", by: "user" });
    const asked = as(lead, mine, T.ask("a", "Accept the result of “Do a”?"));
    const no = T.recorded(asked, "a", "It is too long.");
    expect(todo(no, noon)[0]).toEqual({ do: "act", taskId: "a", attempt: 1 });
    expect(refusal(no, lead, T.accept("a"))).toMatch(/waits for the user/);
    const back = as(lead, no, T.redo("a", 1, "Too long."));
    expect(get(back, "a")).toMatchObject({
      progress: { is: "todo" },
      returns: 0,
      decision: { by: "user", reason: "Too long." },
    });
    expect(get(back, "a")).not.toHaveProperty("asked");
  });
});

describe("one attempt", () => {
  it("is launched once, however often the coordinator asks", () => {
    const started = as(lead, ended(going), T.dispatch("a"));
    // The turn was cut between the launch and its receipt. Asking again is no news either.
    const cut = ended(started);
    const again = as(lead, cut, T.dispatch("a"));
    expect(again).toBe(cut);
    expect(todo(cut, noon)[0]).toEqual({ do: "dispatch", taskId: "a", attempt: 1 });
    expect(is(as(lead, again, T.link("a")), "a")).toBe("working");
    // T3 would start a second worker for another thread.
    const moved = as(you, started, T.go("next"));
    expect(refusal(moved, "next", T.dispatch("a"))).toMatch(/Thread lead asked T3/);
    expect(refusal(moved, "next", T.link("a"))).toBeUndefined();
    expect(refusal(moved, "next", T.redo("a"))).toBeUndefined();
  });

  it("keeps its receipt while it runs", () => {
    const started = as(lead, going, ...T.launch("a"), T.dispatch("b"));
    expect(refusal(started, lead, T.link("b", 1, "a-1"))).toMatch(/belongs to a/);
    expect(
      refusal(started, lead, { ...T.link("a", 1, "other"), threadId: "else" } as Action),
    ).toMatch(/already has/);
    // The same worker goes on under a new receipt after the coordinator answered it.
    const on = as(lead, T.ended(started, worker("a")), T.link("a", 1, "a-1b"));
    expect(get(on, "a").progress).toEqual({
      is: "working",
      claim: { threadId: lead, key: "key" },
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
    for (const action of [T.report("a"), T.accept("a"), T.link("a", 2)])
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

  it("are answered once, in the person's words, about the question that is open", () => {
    const asked = as(lead, going, T.ask("a"));
    expect(refusal(asked, lead, T.answered("a", "Two", "q-else"))).toMatch(/no such open question/);
    expect(refusal(asked, you, T.answered("a"))).toBeTruthy();
    const said = as(lead, asked, T.answered("a", "Two"));
    expect(get(said, "a").asked).toMatchObject({ requestId: "q-a", choice: "Two" });
    expect(can(said, "a")).toBe(true);
    expect(refusal(said, lead, T.answered("a", "One"))).toMatch(/no such open question/);
    // A repeated call changes nothing, and a new question waits for a new answer.
    expect(as(lead, said, T.ask("a")).history).toEqual(said.history);
    expect(can(as(lead, said, T.ask("a", "Which colour?", "q2")), "a")).toBe(false);
  });

  it("come before anything that leaves this machine", () => {
    const push = { outside: "Pushes main to GitHub" };
    const words = "May an agent do this? Pushes main to GitHub";
    const board = as(lead, going, T.task("p", "one", [], push), T.complete);
    expect(todo(board, noon)[0]).toEqual({ do: "ask", taskId: "p", attempt: 0, question: words });
    expect(refusal(board, lead, T.dispatch("p"))).toMatch(/permission/);
    expect(can(as(lead, board, ...T.finish("a"), ...T.finish("b")), "y")).toBe(true);
    // Permission covers what the person read, so they have to read exactly this.
    expect(refusal(board, lead, T.ask("p", "Shall I go on?"))).toMatch(/exactly this/);
    const asked = as(lead, board, T.ask("p", words));
    const allowed = T.recorded(asked, "p", "Allow");
    expect([can(asked, "p"), can(allowed, "p")]).toEqual([false, true]);
    const more = as(lead, allowed, T.task("p", "one", [], { outside: "Deletes it" }), T.complete);
    expect(can(more, "p")).toBe(false);
    expect(todo(more, noon)[0]).toMatchObject({ do: "ask", taskId: "p" });
    const denied = T.recorded(asked, "p", "Do not allow");
    expect([can(denied, "p"), todo(denied, noon)[0]!.do]).toEqual([false, "act"]);
    expect(as(lead, denied, { type: "drop", taskId: "p", reason: "No." }).tasks).toHaveLength(4);
  });

  it("give a permission only through T3's record of a person's answer", () => {
    const words = "May an agent do this? Pushes main";
    // T3 reads each action by its schema, and an agent has no field to write a permission in.
    const push = S.decodeUnknownSync(Action)(
      T.task("p", "one", [], { outside: "Pushes main", allowed: "They said yes." }),
    );
    const board = as(lead, going, push, T.complete);
    const asked = as(lead, board, T.ask("p", words));
    expect(refusal(asked, lead, T.answered("p", "Allow", "q-p"))).toMatch(/Only T3's record/);
    for (const board of [T.recorded(asked, "p", "Allow", false), other(asked), unknown(asked)]) {
      expect(can(board, "p")).toBe(false);
      // So the person is asked again.
      expect(todo(board, noon)[0]).toMatchObject({ do: "ask", taskId: "p" });
    }
    // One answer allows one thing.
    const two = as(lead, asked, T.task("r", "one", [], { outside: "Pushes main" }), T.complete);
    expect(refusal(two, lead, T.ask("r", words, "q-p"))).toMatch(/was about p/);
  });

  it("end when T3 says that no answer comes", () => {
    const asked = as(lead, going, T.ask("a"));
    const gone = hear(asked, lead, new Map([["q-a", { is: "dismissed", byPerson: true }]]), noon)!;
    expect(can(gone, "a")).toBe(true);
    const words = "May an agent do this? Pushes main";
    const push = T.task("p", "one", [], { outside: "Pushes main" });
    const permission = as(lead, going, push, T.complete, T.ask("p", words));
    const by = (byPerson: boolean) =>
      hear(permission, lead, new Map([["q-p", { is: "dismissed", byPerson }]]), noon)!;
    // A person who waves it away said no. An agent that took it back has to ask again.
    expect([true, false].map((who) => todo(by(who), noon)[0]!.do)).toEqual(["act", "ask"]);
    expect(hear(asked, "stranger", new Map([["q-a", { is: "unknown" }]]), noon)).toBeUndefined();
    expect(hear(asked, lead, new Map(), noon)).toBeUndefined();
  });
});

describe("doing work again", () => {
  it("asks the person anew about what was built on it, if they decide on results", () => {
    const own = as(lead, going, { type: "reviews", by: "user" });
    const yes = (board: Board, id: string, n = 1) => {
      const words = `Accept the result of “Do ${id}”?${n > 1 ? ` This is attempt ${n}.` : ""}`;
      return T.recorded(as(lead, board, T.ask(id, words, `q-${id}-${n}`)), id, "Accept");
    };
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

describe("a result that came back", () => {
  it("stays on record after the next one is accepted, with the last reason", () => {
    const back = as(lead, reported, T.redo("a", 1, "It crashes."));
    expect(get(back, "a").sentBack).toEqual({ times: 1, reason: "It crashes." });
    const done = as(lead, back, ...T.finish("a", 2));
    expect(get(done, "a")).toMatchObject({
      progress: { is: "done" },
      decision: { accepted: true },
      sentBack: { times: 1, reason: "It crashes." },
    });
    expect(get(as(you, done, T.redo("a", 2, "Slow.")), "a").sentBack).toEqual({
      ...{ times: 2, reason: "Slow." },
    });
  });

  it("is none when the worker never brought one", () => {
    const cut = as(lead, going, ...T.launch("a"), T.redo("a", 1, "Its run was interrupted."));
    expect(get(cut, "a")).not.toHaveProperty("sentBack");
  });
});

it("lists what bringing a result in added, beside what the worker made", () => {
  const merge = { kind: "commit", sha: "08a1e39", title: "Merge the work" } as const;
  const accept = { ...T.accept("a"), made: [merge] } as Action;
  expect(get(as(lead, reported, accept), "a").progress).toMatchObject({
    made: [{ kind: "file", path: "a.md" }, merge],
  });
  const many = { ...accept, made: Array(8).fill(merge) } as Action;
  expect(refusal(reported, lead, many)).toMatch(/at most eight/);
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
    expect(moved.coordinator).toMatchObject({ threadId: "next", idle: 0 });
    expect(refusal(moved, lead, T.accept("a"))).toMatch(/Thread next runs this plan/);
    expect(T.ended(moved, lead, after(1))).toBe(moved);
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
  it("is kept until the coordinator writes again", () => {
    const over = T.ended(as(lead, going, T.dispatch("b")), lead, after(1));
    expect(over.coordinator).toEqual({ threadId: lead, idle: 0, ended: after(1) });
    const again = at(after(3))(lead, over, T.dispatch("a"));
    expect(again.coordinator).toEqual({ threadId: lead, idle: 0 });
    expect(T.ended(plan, "stranger")).toBe(plan);
  });

  it("is the person's Stop until they say go again, and no other run undoes it", () => {
    const halted = T.ended(going, lead, after(1), "interrupted");
    expect(halted.coordinator).toMatchObject({ stopped: true });
    expect(T.ended(halted, lead, after(2)).coordinator).toMatchObject({ stopped: true });
    expect(as(you, halted, T.go()).coordinator).not.toHaveProperty("stopped");
    // They may also say it in the thread, which passes it on. Nothing else that it does undoes the Stop.
    expect(refusal(halted, lead, T.dispatch("a"))).toMatch(/stopped this plan/);
    expect(as(lead, halted, T.ask("a")).coordinator).toMatchObject({ stopped: true });
    const told = as(lead, halted, { type: "start" }, T.dispatch("a"));
    expect(told.coordinator).toEqual({ threadId: lead, idle: 0 });
    const quiet = as(you, halted, { type: "pause", paused: true });
    expect(quiet.coordinator).toMatchObject({ stopped: true });
  });

  it("of a worker says that there is something to report", () => {
    const working = as(lead, going, ...T.launch("a"));
    expect(get(T.ended(working, worker("a"), after(1)), "a").progress).toMatchObject({
      ended: after(1),
    });
    // That was an earlier run of the same worker.
    expect(T.ended(working, worker("a"), after(-1))).toBe(working);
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
