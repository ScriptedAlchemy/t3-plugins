import { describe, expect, it } from "@rstest/core";
import { agentName, decidedBy, redoEffect, statusLine, survey } from "./board.ts";
import type { Board } from "./model.ts";
import { initial } from "./rules.ts";
import * as T from "./testing.ts";
import { after, as, get, going, lead, noon, plan, you } from "./testing.ts";

const seen = (board: Board, now = noon) => {
  const view = survey(board, now);
  return Object.fromEntries(
    board.tasks.map((task) => [task.id, `${view.state(task)}: ${view.detail(task)}`]),
  );
};

describe("what a person sees", () => {
  it("is one of four states, with one plain line for the rest", () => {
    const board = as(lead, going, ...T.launch("a"), T.report("a"), ...T.launch("b"));
    expect(seen(board, after(3))).toEqual({
      a: "working: being checked",
      b: "working: 3m ago",
      z: "todo: waits for “Do a”",
      y: "todo: waits until “Stage one” is done",
    });
    const asked = as(lead, board, T.accept("a"), T.ask("z"));
    expect(seen(asked)).toMatchObject({ a: "done: ", z: "asks: question" });
    const again = as(
      you,
      as(lead, board, T.accept("a"), T.report("b"), T.accept("b"), ...T.finish("z")),
      T.redo("a"),
    );
    expect(seen(again)).toMatchObject({
      a: "todo: starts next · came back once",
      z: "todo: checked again after “Do a”",
    });
  });

  it("keeps starting and running dependents working after an upstream redo, unless asked", () => {
    const ready = as(lead, going, ...T.finish("a"), ...T.finish("b"), T.dispatch("z"));
    const live = as(lead, ready, T.link("z"));
    for (const board of [ready, live]) {
      const again = as(you, board, T.redo("a"));
      expect(survey(again, noon).state(get(again, "z"))).toBe("working");
      const asked = as(lead, again, T.ask("z"));
      expect(survey(asked, noon).state(get(asked, "z"))).toBe("asks");
    }
  });

  it("says that a worker is finished as soon as T3 does", () => {
    const working = as(lead, going, ...T.launch("a"));
    expect(seen(T.ended(working, T.worker("a"), after(1)), after(2))).toMatchObject({
      a: "working: finished, to be checked",
    });
  });

  it("keeps saying that a result came back, and why where there is room", () => {
    const back = as(lead, going, ...T.launch("a"), T.report("a"), T.redo("a", 1, "It crashes."));
    expect(seen(back)).toMatchObject({ a: "todo: starts next · came back once" });
    const done = as(lead, back, ...T.finish("a", 2));
    expect(seen(done)).toMatchObject({ a: "done: came back once" });
    expect(survey(done, noon).story(get(done, "a"))).toBe("came back once: “It crashes.”");
  });

  it("is being checked only while nothing else has to come first", () => {
    const checking = (board: Board) =>
      board.tasks.filter(survey(board, noon).checking).map(({ id }) => id);
    const working = as(lead, going, ...T.launch("a"), ...T.launch("b"));
    expect(checking(T.ended(working, T.worker("a"), after(1)))).toEqual([]);
    const board = as(lead, working, T.report("a"));
    expect(checking(board)).toEqual(["a"]);
    expect(checking(as(lead, board, T.ask("a")))).toEqual([]);
    expect(checking(as(lead, board, T.accept("a")))).toEqual([]);
    const userReviews = as(you, board, { type: "reviews", by: "user" });
    const asked = as(lead, userReviews, T.ask("a", "Accept the result of “Do a”?"));
    const approved = T.recorded(asked, "a", "Accept");
    const view = survey(approved, noon);
    expect(view.brief(get(approved, "a"))).toBe("accepted, being brought in");
    expect(view.checking(get(approved, "a"))).toBe(false);
    // z was built on a, so its result waits until a is done again.
    const done = as(lead, board, T.accept("a"), T.report("b"), T.accept("b"), ...T.finish("z"));
    expect(checking(as(you, done, T.redo("a")))).toEqual([]);
  });

  it("counts the agents at work as the rules do", () => {
    const busy = (board: Board) => survey(board, noon).busy.map(({ id }) => id);
    const full = as(lead, going, ...T.launch("a"), T.dispatch("b"));
    expect(busy(full)).toEqual(["a", "b"]);
    const asked = as(lead, full, T.ask("a"));
    const ended = T.ended(asked, T.worker("a"));
    expect(busy(ended)).toEqual(["a", "b"]);
    const activity = (board: Board) => {
      const view = survey(board, noon);
      return view.busy.map(view.workerActivity);
    };
    expect(activity(asked)).toEqual(["running", "starting"]);
    expect(activity(ended)).toEqual(["ended", "starting"]);
    // A result that is being checked uses no agent, so the next task can start.
    expect(busy(as(lead, full, T.report("a")))).toEqual(["b"]);
  });

  it("knows what a question holds back, near and far", () => {
    const more = [T.task("x", "two", ["z"]), T.complete];
    const board = as(lead, going, ...more, T.ask("a"));
    const view = survey(board, noon);
    expect(view.held(get(board, "a")).map(({ id }) => id)).toEqual(["z", "x"]);
    expect(view.held(get(board, "b"))).toEqual([]);
  });

  it("finds the longest chain that is left", () => {
    const more = [T.task("x", "two", ["z"]), T.task("w", "two", ["b"]), T.complete];
    const board = as(lead, going, ...more);
    const { chain } = survey(board, noon);
    expect(chain.length).toBe(3);
    expect([chain.joins("a", "z"), chain.joins("z", "x"), chain.joins("b", "w")]).toEqual([
      ...[true, true, false],
    ]);
    // Once a is done, the chain is as long as the one from b, and both count.
    const later = survey(as(lead, board, ...T.finish("a")), noon).chain;
    expect([later.length, later.joins("a", "z"), later.joins("z", "x")]).toEqual([2, false, true]);
    expect(later.joins("b", "w")).toBe(true);
    expect(later.joins("b", "x")).toBe(false); // Same chain length, but no edge.
    const all = ["a", "b", "z", "y", "x", "w"].flatMap((id) => T.finish(id));
    expect(survey(as(lead, board, ...all), noon).chain.length).toBe(0);
  });

  it("says it briefly on the map, in words that the clock leaves alone", () => {
    const brief = (board: Board, now = noon) => {
      const view = survey(board, now);
      return Object.fromEntries(board.tasks.map((task) => [task.id, view.brief(task)]));
    };
    const board = as(lead, going, ...T.launch("a"), T.report("a"), ...T.launch("b"));
    expect(brief(board)).toEqual({
      ...{ a: "being checked", b: "working", z: "waits for 1", y: "waits for its turn" },
    });
    expect(brief(board, after(300))).toEqual(brief(board));
    const held = as(you, going, { type: "schedule", at: after(60) });
    expect(brief(held)).toMatchObject({ a: "starts later" });
    expect(brief(held, after(61))).toMatchObject({ a: "starts next" });
    const single = as(you, held, { type: "configure", title: held.title, capacity: 1 });
    const next = survey(single, noon), due = survey(single, after(61));
    const b = get(single, "b");
    expect(next.briefAlternatives(b, next.brief(b))).toEqual(["starts when an agent is free"]);
    expect(due.briefAlternatives(b, due.brief(b))).toEqual(["starts later"]);
  });

  it("is ready only once the turn that writes the plan is over", () => {
    const writing = as(lead, plan, T.task("c"), T.complete);
    expect(survey(writing, noon).phase).toBe("planning");
    expect(survey(T.ended(writing), noon).phase).toBe("ready");
  });

  it("names the first of many things that a task waits for, and how many more", () => {
    const needs = ["a", "b", "z"];
    const board = as(lead, plan, T.task("last", "two", needs));
    expect(seen(board)).toMatchObject({ last: "todo: waits for “Do a” and 2 more" });
  });

  it("follows the plan from the first task to the last", () => {
    const phase = (board: Board, now = noon) => survey(board, now).phase;
    const begun = as(lead, initial, { type: "planning", on: true });
    expect([phase(initial), phase(begun)]).toEqual(["empty", "planning"]);
    const half = as(lead, begun, T.wave("one"), T.task("a"));
    expect(statusLine(survey(half, noon))).toEqual({ text: "1 task so far", need: "" });
    expect([phase(half), phase(plan), phase(going)]).toEqual(["planning", "ready", "running"]);
    expect(survey(plan, noon).next.map(({ id }) => id)).toEqual(["a", "b"]);
    const stopped = T.ended(going, lead, noon, "interrupted");
    expect(phase(stopped)).toBe("stopped");
    expect(statusLine(survey(stopped, noon))).toEqual({ text: "0 of 4 done", need: "stopped" });
    const all = ["a", "b", "z", "y"].flatMap((id) => T.finish(id));
    const done = as(lead, going, ...all);
    expect(phase(done)).toBe("done");
    // More work after that waits for the next go.
    const more = T.ended(as(lead, done, T.task("c", "two"), T.complete));
    expect([phase(more), statusLine(survey(more, noon)).text]).toEqual([
      "ready",
      "4 of 5 done · waits for your go",
    ]);
  });
});

it("says what doing finished work again means for the rest", () => {
  const board = as(lead, going, ...["a", "b", "z"].flatMap((id) => T.finish(id)));
  expect(redoEffect(board, get(board, "a"))).toBe(
    "An agent does it again with your reason. “Do z” is checked again after that.",
  );
  expect(get(as(you, board, T.redo("a")), "z").progress.is).toBe("reported");
});

describe("names", () => {
  it("reads agents as people do and leaves the exact target alone", () => {
    const names = {
      "claude_nas/claude-sonnet-5-6": "Sonnet 5.6",
      "claude-opus-4-1-20250805": "Opus 4.1",
      "codex_nas/gpt-6.3-astra": "GPT-6.3-Astra",
      "opencode/nas-cpa/DeepSeek-V4.1-Flash-1214": "DeepSeek-V4.1-Flash-1214",
      "gemini-3-pro": "Gemini 3 Pro",
      Ada: "Ada",
    };
    expect(Object.keys(names).map(agentName)).toEqual(Object.values(names));
    const own = (id: string, waveId: string, needs: string[], owner: string) =>
      T.task(id, waveId, needs, { owner });
    const sonnet = "x/claude-sonnet-5-6";
    const same = as(
      lead,
      plan,
      own("a", "one", [], sonnet),
      own("b", "one", [], sonnet),
      own("z", "two", ["a"], sonnet),
      own("y", "two", [], sonnet),
    );
    const alone = survey(same, noon);
    expect([alone.name(get(same, "a")), alone.who(get(same, "a"))]).toEqual(["Sonnet 5.6", ""]);
    const both = as(lead, same, own("b", "one", [], "y/claude-sonnet-5-6"));
    expect(survey(both, noon).agents).toEqual(["Sonnet 5.6 (x)", "Sonnet 5.6 (y)"]);
    expect(get(both, "a").owner).toBe(sonnet);
  });

  it("says who decided, and who else looked", () => {
    const board = as(lead, going, ...T.launch("a"), T.report("a"));
    const checked = { ...T.accept("a"), checkedBy: "codex_nas/gpt-6.3-astra" } as ReturnType<
      typeof T.accept
    >;
    expect(decidedBy(get(as(lead, board, checked), "a"))).toBe(
      "The coordinator, after GPT-6.3-Astra looked at it",
    );
  });
});
