import { describe, expect, it } from "@rstest/core";
import { stopReason } from "./board.ts";
import { asks } from "./lists.ts";
import type { Board } from "./model.ts";
import { initial } from "./rules.ts";
import * as T from "./testing.ts";
import { after, as, going, lead, noon, plan, worker, you } from "./testing.ts";
import { afterPress, afterRun } from "./wake.ts";

type Status = Parameters<typeof afterRun>[1]["status"];
/** What T3 is told after a run ended, and the board that is saved with it. */
const ends = (board: Board, threadId = lead, minutes = 1, status: Status = "completed") =>
  afterRun(board, { threadId, endedAt: after(minutes), status }, after(minutes), 7) ?? {
    board,
    wakes: [],
  };
const keys = ({ wakes }: { wakes: readonly { threadId: string; key: string }[] }) =>
  wakes.map(({ threadId, key }) => `${threadId} ${key}`);
const isStopped = (board: Board) => asks(board, noon).some(({ is }) => is === "stopped");
/** The coordinator ends turn after turn and changes nothing on the board. */
const idle = (board: Board, turns: number) =>
  Array.from({ length: turns }).reduce<Board>((last, _, n) => ends(last, lead, n + 2).board, board);

const pause = (paused: boolean) => ({ type: "pause", paused }) as const;
const working = as(lead, going, ...T.launch("a"), ...T.launch("b"));

describe("the end of the coordinator's run", () => {
  it("wakes it while work is left, whatever ended the run, unless the person stopped it", () => {
    for (const status of ["completed", "failed", "cancelled"] as const)
      expect(keys(ends(going, lead, 1, status))).toEqual(["lead r7"]);
    const halted = ends(going, lead, 1, "interrupted");
    expect([keys(halted), isStopped(halted.board)]).toEqual([[], true]);
    expect(stopReason(halted.board)).toBe("You stopped it.");
  });

  it("leaves it to the next turn when T3 has one already", () => {
    const run = { threadId: lead, endedAt: after(1), status: "completed" } as const;
    const next = afterRun(going, { ...run, busy: true }, after(1), 7)!;
    expect(keys(next)).toEqual([]);
    expect(keys(ends(next.board, lead, 2))).toEqual(["lead r7"]);
    // That turn is the coordinator's only. The thread that runs the plan now does not have it.
    const moved = as(you, working, T.go("next"));
    const old = { threadId: worker("a"), endedAt: after(1), status: "completed" } as const;
    expect(keys(afterRun(moved, { ...old, busy: true }, after(1), 7)!)).toEqual(["next r7"]);
  });

  it("asks for one turn, also when T3 reports the turns before it late and out of order", () => {
    const report = (board: Board, endedAt: string, now: string) =>
      afterRun(board, { threadId: lead, endedAt, status: "completed" }, now, 7)!;
    // Two turns are over, and T3 reports both only now.
    for (const [one, other] of [
      [after(1), after(2)],
      [after(2), after(1)],
    ] as const) {
      const first = report(going, one, after(3));
      expect(keys(first)).toEqual(["lead r7"]);
      expect(keys(report(first.board, other, after(3)))).toEqual([]);
      // The turn that was asked for decides for itself when it ends, whatever it wrote in between.
      expect(keys(report(first.board, after(4), after(4)))).toEqual(["lead r7"]);
      const wrote = as(lead, first.board, T.dispatch("a"));
      expect(keys(report(wrote, other, after(5)))).toEqual([]);
      expect(keys(report(wrote, after(6), after(6)))).toEqual(["lead r7"]);
    }
    const pressed = afterPress(as(you, ends(plan).board, T.go()), [T.go()], after(3), 7);
    expect(keys(pressed)).toEqual(["lead r7"]);
    expect(keys(report(pressed.board, after(2), after(4)))).toEqual([]);
    // Another thread that runs the plan now was not asked.
    const moved = as(you, pressed.board, T.go("next"));
    expect(keys(ends(moved, "next", 2))).toEqual(["next r7"]);
  });

  it("asks again at the end of a later turn when T3 dropped a wake, so no plan gets stuck", () => {
    const first = ends(going);
    expect(keys(first)).toEqual(["lead r7"]);
    // That turn never came. The person wrote in the thread instead, and its turn ends with work left.
    const later = ends(first.board, lead, 2);
    expect(keys(later)).toEqual(["lead r7"]);
    // The same after a turn that did some of it.
    const wrote = as(lead, first.board, T.dispatch("a"));
    expect(keys(ends(wrote, lead, 3))).toEqual(["lead r7"]);
  });

  it("wakes nobody for what only a worker or the person can do next", () => {
    expect(keys(ends(working))).toEqual([]);
    expect(keys(ends(as(lead, going, T.ask("a"), ...T.launch("b"))))).toEqual([]);
    expect(keys(ends(as(you, going, pause(true))))).toEqual([]);
    expect(keys(ends(plan))).toEqual([]);
    const all = ["a", "b", "z", "y"].flatMap((id) => T.finish(id));
    expect(keys(ends(as(lead, going, ...all)))).toEqual([]);
    expect(keys(ends(going, "stranger"))).toEqual([]);
  });

  it("gives up after three turns in a row that changed nothing, until the person goes on", () => {
    expect(keys(ends(idle(going, 1), lead, 9))).toEqual(["lead r7"]);
    expect(isStopped(idle(going, 2))).toBe(false);
    expect(keys(ends(idle(going, 2), lead, 9))).toEqual([]);
    const over = idle(going, 3);
    expect(isStopped(over)).toBe(true);
    expect(stopReason(over)).toMatch(/Three turns in a row/);
    expect(isStopped(as(you, over, T.go()))).toBe(false);
  });

  it("does not take a repeated launch for progress", () => {
    const launched = ends(as(lead, going, T.dispatch("a"))).board;
    const again = (board: Board) => ends(as(lead, board, T.dispatch("a"))).board;
    expect(isStopped(again(again(launched)))).toBe(false);
    expect(isStopped(again(again(again(launched))))).toBe(true);
  });

  it("counts from zero again after any change, and never counts a turn with nothing to do", () => {
    const wrote = as(lead, idle(going, 2), T.dispatch("a"));
    // The turn that wrote, and two that did not.
    expect(isStopped(idle(wrote, 3))).toBe(false);
    expect(isStopped(idle(wrote, 4))).toBe(true);
    // While the workers are busy, the person may talk with the thread as often as they like.
    expect(keys(ends(ends(idle(working, 9), worker("a"), 20).board, lead, 21))).toEqual(["lead r7"]);
  });
});

describe("the answer to a question", () => {
  const push = T.task("a", "one", [], { outside: "Pushes main" });
  const words = "May an agent do this? Pushes main";
  const asked = as(lead, going, push, T.complete, T.ask("a", words), ...T.launch("b"));
  const replies = [{ question: words, answer: "Allow" }];
  const heard = new Map([["q-a", { is: "answered", byPerson: true, replies }]] as const);
  const run = { threadId: lead, endedAt: after(1), status: "completed" } as const;

  it("is read at the end of the turn it started, and the thread goes on with it", () => {
    const next = afterRun(asked, run, after(1), 7, heard)!;
    expect(next.board.tasks[0]).toMatchObject({ allowed: "Allowed" });
    expect(keys(next)).toEqual(["lead r7"]);
    expect(keys(afterRun(asked, run, after(1), 7)!)).toEqual([]);
    // Turns before the answer that changed nothing do not count against it.
    expect(keys(afterRun(idle(asked, 9), run, after(1), 7, heard)!)).toEqual(["lead r7"]);
  });

  it("reaches the thread that runs the plan now, also when the old one had asked", () => {
    const moved = as(you, asked, T.go("next"));
    expect(keys(afterRun(moved, run, after(1), 7, heard)!)).toEqual(["next r7"]);
  });

  it("starts nothing after the person's Stop", () => {
    const halted = { ...run, status: "interrupted" } as const;
    expect(keys(afterRun(asked, halted, after(1), 7, heard)!)).toEqual([]);
  });
});

describe("the end of a worker's run", () => {
  it("is T3's to pass on, unless another thread started it", () => {
    const waiting = ends(working).board;
    const done = ends(waiting, worker("a"), 2);
    expect(done.board.tasks[0]!.progress).toMatchObject({ ended: after(2) });
    expect(keys(done)).toEqual([]);
    // T3 wakes the thread that started it, which no longer runs the plan.
    const moved = as(you, working, T.go("next"));
    expect(keys(ends(moved, worker("a"), 2))).toEqual(["next r7"]);
    expect(keys(ends(moved, lead, 2))).toEqual([]);
  });

  it("is also read from T3 when the coordinator's turn ends, so a quick worker is never lost", () => {
    // It was over before its launch was written down, and T3 had told the thread by then.
    const run = { threadId: lead, endedAt: after(1), status: "completed" } as const;
    const next = afterRun(working, { ...run, over: new Set(["a-1"]) }, after(1), 7)!;
    expect(next.board.tasks[0]!.progress).toMatchObject({ is: "working", ended: after(1) });
    expect(next.board.tasks[1]!.progress).not.toHaveProperty("ended");
    expect(keys(next)).toEqual(["lead r7"]);
  });

  it("wakes again if the turn that repaired a cut launch ended without picking up the result", () => {
    const oneTask = { ...going, tasks: going.tasks.slice(0, 1) };
    const cut = ends(as(lead, oneTask, T.dispatch("a")), lead, 1, "failed");
    expect(keys(cut)).toEqual(["lead r7"]);
    const linked = as(lead, cut.board, T.link("a"));
    const run = {
      threadId: lead,
      endedAt: after(2),
      status: "completed",
      over: new Set(["a-1"]),
      busy: false,
    } as const;
    const next = afterRun(linked, run, after(2), 8)!;
    expect(next.board.tasks[0]!.progress).toMatchObject({ is: "working", ended: after(2) });
    expect(keys(next)).toEqual(["lead r8"]);
    expect(keys(afterRun(next.board, run, after(3), 9)!)).toEqual([]);
    expect(keys(afterRun(linked, { ...run, busy: true }, after(2), 8)!)).toEqual([]);
    expect(keys(afterRun(linked, { ...run, over: new Set() }, after(2), 8)!)).toEqual([]);
  });

  it("wakes nobody after the person's Stop", () => {
    const halted = ends(as(you, working, T.go("next")), "next", 1, "interrupted").board;
    expect(keys(ends(halted, worker("a"), 2))).toEqual([]);
  });
});

describe("what the person presses", () => {
  const presses = (board: Board, ...actions: Parameters<typeof as>[2][]) =>
    keys(afterPress(as(you, board, ...actions), actions, noon, 7));

  it("gets the coordinator going from any screen: Start, Continue, Resume and Do it again", () => {
    expect(presses(ends(plan).board, T.go())).toEqual(["lead r7"]);
    expect(presses(plan, T.go("next"))).toEqual(["next r7"]);
    const halted = ends(going, lead, 1, "interrupted").board;
    expect(presses(halted, T.go())).toEqual(["lead r7"]);
    const paused = as(you, ends(going).board, pause(true));
    expect(presses(paused, pause(false))).toEqual(["lead r7"]);
    const done = as(lead, going, ...["a", "b", "z", "y"].flatMap((id) => T.finish(id)));
    expect(presses(ends(done).board, T.redo("a"))).toEqual(["lead r7"]);
    expect(presses(ends(done, lead, 1, "interrupted").board, T.redo("a"))).toEqual(["lead r7"]);
  });

  it("wakes nobody when nothing is left, the plan is paused, or the turn still goes on", () => {
    expect(presses(ends(working).board, T.go())).toEqual([]);
    expect(presses(ends(going).board, pause(true))).toEqual([]);
    expect(presses(ends(plan).board, { type: "configure", title: "New", capacity: 3 })).toEqual([]);
    const busy = as(lead, going, T.dispatch("a"));
    expect(presses(busy, { type: "configure", title: "New", capacity: 3 })).toEqual([]);
    expect(presses(ends(busy).board, { type: "configure", title: "New", capacity: 3 })).toEqual([
      "lead r7",
    ]);
  });

  it("gets half a plan finished only when the person asks for it", () => {
    const half = ends(as(lead, initial, { type: "planning", on: true }, T.wave("one")));
    // The thread may have ended its turn to ask what the goal is.
    expect([keys(half), isStopped(half.board)]).toEqual([[], true]);
    expect(presses(half.board, { type: "configure", title: "New", capacity: 3 })).toEqual([]);
    expect(presses(half.board, T.go())).toEqual(["lead r7"]);
  });
});
