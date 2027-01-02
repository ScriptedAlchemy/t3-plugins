import { describe, expect, it } from "@rstest/core";
import { age, survey } from "./board.ts";
import { board16 } from "./examples.ts";
import type { Board } from "./model.ts";
import { ends, heldBack, results, slots, upNext } from "./overview.ts";
import * as T from "./testing.ts";
import { after, as, get, going, lead, noon, plan, you } from "./testing.ts";

const told = (board: Board, now = noon) =>
  slots(survey(board, now)).map((slot) =>
    slot.is === "free" ? `free ${slot.amount}` : `${slot.is} ${slot.task.id}`,
  );
const next = (board: Board, now = noon) =>
  upNext(survey(board, now)).map(({ task, waits }) => [task.id, ...waits.map(({ id }) => id)]);
const size = (capacity: number) => ({ type: "configure", title: "Release", capacity }) as const;

describe("one slot for each agent", () => {
  it("shows what is at work, then what starts there next, then what is free", () => {
    expect(told(going)).toEqual(["next a", "next b"]);
    const one = as(lead, going, ...T.launch("a"));
    expect(told(one)).toEqual(["working a", "next b"]);
    expect(told(as(lead, one, size(5)))).toEqual(["working a", "next b", "free 3"]);
  });
  it("keeps the slot of a worker that ended, and gives none to a result being checked", () => {
    const both = as(lead, going, ...T.launch("a"), ...T.launch("b"));
    const over = T.ended(both, T.worker("a"), after(1));
    // The one that still runs comes first.
    expect(told(over)).toEqual(["working b", "ended a"]);
    const checked = as(lead, over, T.report("a"));
    expect(told(checked)).toEqual(["working b", "free 1"]);
    expect(results(survey(checked, noon)).map(({ id }) => id)).toEqual(["a"]);
    expect(results(survey(over, noon))).toEqual([]);
  });
  it("goes by what the worker does, whatever is asked about its task", () => {
    const both = as(lead, going, ...T.launch("a"), T.dispatch("b"));
    // b is only being started, and that holds a place as well.
    expect(told(both)).toEqual(["working a", "working b"]);
    expect(told(as(lead, both, T.ask("a")))).toEqual(["working a", "working b"]);
    const over = T.ended(as(lead, both, T.ask("a")), T.worker("a"), after(1));
    expect(told(over)).toEqual(["working b", "ended a"]);
  });
  it("offers a free slot to the task that only waits for an answer", () => {
    const asked = as(lead, going, T.ask("a"), ...T.launch("b"));
    expect(told(asked)).toEqual(["working b", "answer a"]);
    // z needs a, so an answer about z starts nothing yet.
    expect(told(as(lead, going, T.ask("z"), ...T.launch("a")))).toEqual(["working a", "next b"]);
    expect(told(as(lead, asked, size(1)))).toEqual(["working b"]);
  });
  it("has as many as there are agents, in the plan of 16", () => {
    expect(told(board16)).toEqual(["working replay", "working queries", "answer window", "free 1"]);
  });
  it("starts nothing in a plan that is paused", () => {
    expect(told(as(you, going, { type: "pause", paused: true }))).toEqual(["free 2"]);
  });
});

describe("what comes next", () => {
  it("is what starts when something that runs now ends, and what it waits for", () => {
    expect(next(board16)).toEqual([["staging", "replay", "queries", "failover"]]);
    const one = as(lead, going, ...T.launch("a"), ...T.launch("b"));
    expect(next(one)).toEqual([
      ["z", "a", "b"],
      ["y", "a", "b"],
    ]);
  });
  it("names a task that only waits for an agent first", () => {
    const one = as(lead, going, size(1), ...T.launch("a"));
    // y and z also wait for b, which does not run yet.
    expect(next(one)).toEqual([["b"]]);
  });
  it("is empty before the go, while paused and until the plan may start", () => {
    expect(next(plan)).toEqual([]);
    const running = as(lead, going, ...T.launch("a"), ...T.launch("b"));
    expect(next(as(you, running, { type: "pause", paused: true }))).toEqual([]);
    const later = as(you, running, { type: "schedule", at: after(60) });
    expect([next(later).length, next(later, after(61)).length]).toEqual([0, 2]);
  });
  it("leaves out work that the person has to allow first", () => {
    const outside = { outside: "Pushes main" };
    const board = as(lead, going, size(1), T.task("c", "one", [], outside), T.complete);
    expect(next(as(lead, board, ...T.launch("a")))).toEqual([["b"]]);
  });
});

it("says what a question holds back, and how much comes after that", () => {
  const view = survey(board16, noon);
  const { direct, more } = heldBack(view, get(board16, "window"));
  expect([direct.map(({ id }) => id), more]).toEqual([["canary"], 3]);
});

it("names one longest chain from the work under way to the end", () => {
  const { chain } = survey(board16, noon);
  expect(chain.tasks.map(({ id }) => id)).toEqual([
    ...["replay", "staging", "canary", "observe", "expand", "close"],
  ]);
  expect(chain.tasks).toHaveLength(chain.length);
  const all = ["a", "b", "z", "y"].flatMap((id) => T.finish(id));
  expect(survey(as(lead, going, ...all), noon).chain.tasks).toEqual([]);
});

it("shortens a long list in the middle", () => {
  const list = (length: number) => Array.from({ length }, (_, at) => at);
  expect(ends(list(8), 8, 2)).toEqual({ first: list(8), left: 0, last: [] });
  expect(ends(list(20), 8, 2)).toEqual({ first: list(5), left: 13, last: [18, 19] });
  expect(ends(list(6), 4, 0)).toEqual({ first: list(3), left: 3, last: [] });
});

it("says how long an agent has been at it, once that is worth saying", () => {
  const times = [0, 5, 59, 60, 47 * 60, 72 * 60].map((minutes) => age(noon, after(minutes)));
  expect(times).toEqual(["", "5m", "59m", "1h", "47h", "3d"]);
  expect([age("never", noon), age(after(5), noon)]).toEqual(["", ""]);
  const working = as(lead, going, ...T.launch("a"));
  expect(survey(working, after(4)).age(get(working, "a"))).toBe("4m");
  const over = T.ended(working, T.worker("a"), after(1));
  expect(survey(over, after(4)).age(get(over, "a"))).toBe("");
});
