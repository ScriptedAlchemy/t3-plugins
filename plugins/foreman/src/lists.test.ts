import { describe, expect, it } from "@rstest/core";
import { asks, heldBy, todo } from "./lists.ts";
import type { Board } from "./model.ts";
import { initial } from "./rules.ts";
import * as T from "./testing.ts";
import { after, as, going, lead, noon, plan, worker, you } from "./testing.ts";

const doing = (board: Board, now = noon) =>
  todo(board, now).map((item) => ("taskId" in item ? `${item.do} ${item.taskId}` : item.do));
const asking = (board: Board, now = noon) =>
  asks(board, now).map((ask) => (ask.is === "stopped" ? "stopped" : `${ask.is} ${ask.task.id}`));

describe("what the coordinator can do", () => {
  it("follows the work from launch to the end", () => {
    expect(doing(plan)).toEqual([]);
    expect(doing(going)).toEqual(["dispatch a", "dispatch b"]);
    let board = as(lead, going, T.dispatch("a"));
    expect(doing(board)).toEqual(["dispatch a", "dispatch b"]);
    board = as(lead, board, T.link("a"), ...T.launch("b"));
    expect(doing(board)).toEqual([]);
    board = T.ended(board, worker("a"), after(1));
    expect(doing(board)).toEqual(["report a"]);
    board = as(lead, board, T.report("a"));
    expect(doing(board)).toEqual(["decide a"]);
    board = as(lead, board, T.accept("a"), T.report("b"), T.accept("b"));
    expect(doing(board)).toEqual(["dispatch z", "dispatch y"]);
    expect(doing(as(lead, board, ...T.finish("z"), ...T.finish("y")))).toEqual([]);
  });

  it("starts nothing from a plan that is not complete, or while the person paused it", () => {
    const begun = as(lead, initial, { type: "planning", on: true });
    expect(doing(begun)).toEqual(["complete-plan"]);
    // An agent that never said it was planning still has to say when it is done.
    expect(doing(as(lead, plan, T.task("c")))).toEqual(["complete-plan"]);
    const paused = as(you, as(lead, going, ...T.launch("a"), T.report("a")), {
      ...{ type: "pause", paused: true },
    } as const);
    expect(doing(paused)).toEqual(["decide a"]);
  });

  it("goes on once a question is answered, and looks again at what was built on work that is done again", () => {
    const asked = as(lead, going, ...T.launch("b"), T.report("b"), T.ask("a"));
    expect(doing(asked)).toEqual(["decide b"]);
    expect(doing(as(lead, asked, T.answered("a")))).toEqual(["decide b", "dispatch a"]);
    const built = as(lead, going, ...["a", "b", "z"].flatMap((id) => T.finish(id)));
    const again = as(you, built, T.redo("a"));
    expect(doing(again)).toEqual(["dispatch a"]);
    expect(doing(as(lead, again, ...T.finish("a", 2)))).toEqual(["decide z", "dispatch y"]);
  });
});

describe("what needs the person", () => {
  it("walks duplicate dependencies once and updates the held set on a new board", () => {
    const more = as(lead, going, T.task("x", "two", ["z", "z"]), T.complete);
    const root = T.get(more, "a");
    expect(heldBy(more, root).map(({ id }) => id)).toEqual(["z", "x"]);
    const finished = as(lead, more, ...T.finish("a"), ...T.finish("b"), ...T.finish("z"), ...T.finish("x"));
    expect(heldBy(finished, T.get(finished, "a"))).toEqual([]);
    const again = as(you, finished, T.redo("a"));
    expect(heldBy(again, T.get(again, "a")).map(({ id }) => id)).toEqual(["z", "x"]);
  });

  it("is a question, never a result, a check or a launch", () => {
    const busy = as(lead, going, ...T.launch("a"), T.report("a"), ...T.launch("b"));
    expect(asking(busy)).toEqual([]);
    const two = as(lead, plan, T.ask("b"), T.ask("a"));
    // The answer that frees the most work comes first.
    expect(asking(two)).toEqual(["question a", "question b"]);
    // Until the coordinator has asked, the person has nothing to answer.
    const mine = as(you, busy, { type: "reviews", by: "user" });
    expect([asking(mine), doing(mine)]).toEqual([[], ["ask a"]]);
  });

  it("is asked for permission only when the work could start, and again after the plan changed", () => {
    const push = { outside: "Pushes main to GitHub" };
    const words = "May an agent do this? Pushes main to GitHub";
    const board = as(lead, going, T.task("p", "two", ["a"], push), T.complete);
    expect(doing(board)).toEqual(["dispatch a", "dispatch b"]);
    const near = as(lead, board, ...T.finish("a"), ...T.finish("b"));
    expect(doing(near)[0]).toBe("ask p");
    const asked = as(lead, near, T.ask("p", words));
    expect([asking(asked), doing(asked)[0]]).toEqual([["question p"], "dispatch z"]);
    const denied = T.recorded(asked, "p", "Do not allow");
    expect([asking(denied), doing(denied)[0]]).toEqual([[], "act p"]);
    const kept = as(lead, denied, T.task("p", "two", ["a"], push), T.complete);
    expect(doing(kept)[0]).toBe("ask p");
  });
});

it("never leaves open work that nobody can move", () => {
  // From every step of a plan with a question and a permission, someone has something to do.
  const push = { outside: "Pushes main to GitHub" };
  let board = as(lead, going, T.task("p", "two", ["z"], push), T.complete);
  for (let steps = 0; steps < 60; steps++) {
    if (board.tasks.every(({ progress }) => progress.is === "done")) return;
    const [item] = todo(board, noon);
    const [ask] = asks(board, noon);
    const running = board.tasks.find(({ progress }) => progress.is === "working");
    if (item && "taskId" in item) {
      const { taskId: id, attempt: n } = item;
      const first = id === "a" && n === 1;
      const step = {
        act: T.task("a"),
        ask: T.ask(id, item.do === "ask" ? item.question : ""),
        report: T.report(id, n),
        decide: first ? T.redo(id) : T.accept(id, n),
        dispatch: board.tasks.some((one) => one.id === id && one.progress.is === "starting")
          ? T.link(id, n)
          : T.dispatch(id),
      }[item.do];
      board = as(lead, board, step);
      if (first && item.do === "decide") board = as(lead, board, T.ask("a"));
    } else if (item) board = as(lead, board, T.complete);
    else if (running) board = T.ended(board, worker(running.id));
    else if (ask && ask.is !== "stopped")
      board = T.recorded(board, ask.task.id, "Allow");
    else throw new Error("Nobody can go on.");
  }
  throw new Error("The plan never ends.");
});
