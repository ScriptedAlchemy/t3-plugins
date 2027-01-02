import { describe, expect, it } from "@rstest/core";
import { asks, dueWake, stopped, todo } from "./lists.ts";
import type { Board } from "./model.ts";
import { initial, runEnded } from "./rules.ts";
import * as T from "./testing.ts";
import { after, as, at, going, lead, noon, plan, worker, you } from "./testing.ts";

const doing = (board: Board, now = noon) =>
  todo(board, now).map((item) => ("taskId" in item ? `${item.do} ${item.taskId}` : item.do));
const asking = (board: Board, now = noon) =>
  asks(board, now).map((ask) => (ask.is === "stopped" ? "stopped" : `${ask.is} ${ask.task.id}`));
const ended = (board: Board, minutes = 0) => runEnded(board, lead, after(minutes)) ?? board;

describe("what the coordinator can do", () => {
  it("follows the work from launch to the end", () => {
    expect(doing(plan)).toEqual([]);
    expect(doing(going)).toEqual(["dispatch a", "dispatch b"]);
    let board = as(lead, going, T.dispatch("a"));
    expect(doing(board)).toEqual(["link a", "dispatch b"]);
    board = as(lead, board, T.link("a"), ...T.launch("b"));
    expect(doing(board)).toEqual([]);
    board = runEnded(board, worker("a"), after(1))!;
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

  it("acts on answers first, and looks again at what was built on work that is done again", () => {
    const asked = as(lead, going, ...T.launch("b"), T.report("b"), T.ask("a"));
    expect(doing(asked)).toEqual(["decide b"]);
    expect(doing(as(you, asked, T.answer(asked, "a")))).toEqual([
      "act a",
      "decide b",
      "dispatch a",
    ]);
    const built = as(lead, going, ...["a", "b", "z"].flatMap((id) => T.finish(id)));
    const again = as(you, built, T.redo("a"));
    expect(doing(again)).toEqual(["dispatch a"]);
    expect(doing(as(lead, again, ...T.finish("a", 2)))).toEqual(["decide z", "dispatch y"]);
  });
});

describe("what needs the person", () => {
  it("is a question, never a result, a check or a launch", () => {
    const busy = as(lead, going, ...T.launch("a"), T.report("a"), ...T.launch("b"));
    expect(asking(busy)).toEqual([]);
    const two = as(lead, plan, T.ask("b"), T.ask("a"));
    // The answer that frees the most work comes first.
    expect(asking(two)).toEqual(["question a", "question b"]);
    const mine = as(you, busy, { type: "reviews", by: "user" });
    expect(asking(mine)).toEqual(["result a"]);
  });

  it("asks for permission only when the work could start, and again if a refusal is ignored", () => {
    const push = { outside: "Pushes main to GitHub" };
    const board = as(lead, going, T.task("p", "two", ["a"], push), T.complete);
    expect(asking(board)).toEqual([]);
    const near = as(lead, board, ...T.finish("a"), ...T.finish("b"));
    expect(asking(near)).toEqual(["permission p"]);
    const denied = as(you, near, T.answer(near, "p", "Do not allow"));
    expect([asking(denied), doing(denied)[0]]).toEqual([[], "act p"]);
    const kept = as(lead, denied, T.task("p", "two", ["a"], push), T.complete);
    expect(asking(kept)).toEqual(["permission p"]);
  });
});

describe("a plan that stopped", () => {
  const reported = as(lead, going, ...T.launch("a"), T.report("a"), ...T.launch("b"));

  it("has work left and nobody at it", () => {
    expect(asking(reported, after(29))).toEqual([]);
    expect(asking(ended(reported), after(1))).toEqual([]);
    expect(asking(ended(reported), after(2))).toEqual(["stopped"]);
    expect(stopped(ended(reported), after(2))).toEqual([{ do: "decide", taskId: "a", attempt: 1 }]);
    // T3 does not report the end of a thread that was deleted.
    expect(asking(reported, after(30))).toEqual(["stopped"]);
  });

  it("is not one whose workers still run, which waits for an answer, or which nobody began", () => {
    const working = as(lead, going, ...T.launch("a"), ...T.launch("b"));
    expect(asking(ended(working), after(600))).toEqual([]);
    const waiting = as(lead, going, T.ask("a"), ...T.launch("b"));
    expect(asking(ended(waiting), after(600))).toEqual(["question a"]);
    expect(asking(ended(plan), after(600))).toEqual([]);
  });

  it("covers a half-written plan, a lost start and a finished worker that nobody heard", () => {
    const half = as(lead, initial, { type: "planning", on: true }, T.wave("one"), T.task("a"));
    expect(asking(ended(half), after(2))).toEqual(["stopped"]);
    const pressed = as(you, ended(plan), T.go());
    expect([asking(pressed), asking(pressed, after(2))]).toEqual([[], ["stopped"]]);
    const working = ended(as(lead, going, ...T.launch("a"), ...T.launch("b")));
    const silent = runEnded(working, worker("a"), noon)!;
    expect([asking(silent, after(9)), asking(silent, after(10))]).toEqual([[], ["stopped"]]);
  });

  it("says so at once after the person stopped it, and not at all while it is paused", () => {
    const halted = ended(reported);
    const byYou = {
      ...halted,
      coordinator: { ...halted.coordinator!, halted: true as const },
    };
    expect(asking(byYou)).toEqual(["stopped"]);
    expect(asking(as(you, byYou, { type: "pause", paused: true }), after(600))).toEqual([]);
    // The next thing the coordinator writes clears it.
    expect(asking(as(lead, byYou, T.accept("a")))).toEqual([]);
  });
});

describe("the wake", () => {
  const reported = ended(as(lead, going, ...T.launch("a"), T.report("a"), ...T.launch("b")));

  it("has one key for the same work left, and a new one once anything happened", () => {
    const due = dueWake(reported, noon);
    expect(due).toMatchObject({ threadId: lead });
    expect(dueWake(reported, after(5))).toEqual(due);
    const pressed = at(after(6))(you, reported, T.go());
    expect(dueWake(pressed, after(6))?.key).not.toBe(due?.key);
  });

  it("is due for the plan's own thread only, and never for the person's part", () => {
    expect(dueWake(ended(plan), noon)).toBeUndefined();
    expect(dueWake(as(you, ended(plan), T.go()), noon)).toBeDefined();
    expect(dueWake(as(you, reported, { type: "pause", paused: true }), noon)).toBeUndefined();
    const waiting = ended(as(lead, going, T.ask("a"), ...T.launch("b")));
    expect(dueWake(waiting, noon)).toBeUndefined();
    expect(dueWake(as(you, waiting, T.answer(waiting, "a")), noon)).toBeDefined();
    const half = as(lead, initial, { type: "planning", on: true });
    expect(dueWake(ended(half), noon)).toBeDefined();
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
        link: T.link(id, n),
        report: T.report(id, n),
        decide: first ? T.redo(id) : T.accept(id, n),
        dispatch: T.dispatch(id),
      }[item.do];
      board = as(lead, board, step);
      if (first && item.do === "decide") board = as(lead, board, T.ask("a"));
    } else if (item) board = as(lead, board, T.complete);
    else if (running) board = runEnded(board, worker(running.id), noon)!;
    else if (ask && ask.is !== "stopped")
      board = as(
        you,
        board,
        T.answer(board, ask.task.id, ask.is === "permission" ? "Allow" : "One"),
      );
    else throw new Error("Nobody can go on.");
  }
  throw new Error("The plan never ends.");
});
