import { describe, expect, it } from "@rstest/core";
import { agentName, decidedBy, statusLine, survey } from "./board.ts";
import { cardFor, redoCard } from "./choices.ts";
import type { Board } from "./model.ts";
import { initial, runEnded } from "./rules.ts";
import * as T from "./testing.ts";
import { after, as, get, going, lead, noon, plan, worker, you } from "./testing.ts";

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
      a: "todo: starts next",
      z: "todo: checked again after “Do a”",
    });
  });

  it("follows the plan from the first task to the last", () => {
    const phase = (board: Board, now = noon) => survey(board, now).phase;
    const begun = as(lead, initial, { type: "planning", on: true });
    expect([phase(initial), phase(begun)]).toEqual(["empty", "planning"]);
    const half = as(lead, begun, T.wave("one"), T.task("a"));
    expect(statusLine(survey(half, noon))).toEqual({ text: "1 task so far", need: "" });
    expect([phase(half), phase(plan), phase(going)]).toEqual(["planning", "ready", "running"]);
    expect(survey(plan, noon).next.map(({ id }) => id)).toEqual(["a", "b"]);
    const stopped = runEnded(going, lead, noon)!;
    expect(phase(stopped, after(2))).toBe("stopped");
    expect(statusLine(survey(stopped, after(2)))).toEqual({ text: "0 of 4 done", need: "stopped" });
    const all = ["a", "b", "z", "y"].flatMap((id) => T.finish(id));
    const done = as(lead, going, ...all);
    expect(phase(done)).toBe("done");
    // More work after that waits for the next go.
    const more = as(lead, done, T.task("c", "two"), T.complete);
    expect([phase(more), statusLine(survey(more, noon)).text]).toEqual([
      "ready",
      "4 of 5 done · waits for your go",
    ]);
  });
});

describe("the one card", () => {
  it("holds the question, why it is the person's, and what each answer leads to", () => {
    const board = as(lead, going, T.ask("a"));
    const card = cardFor(board, get(board, "a"))!;
    expect(card).toMatchObject({ title: "Which name?", why: "It is taste." });
    expect(
      card.choices.map(({ label, recommended, needs }) => [label, !!recommended, !!needs]),
    ).toEqual([
      ["One", true, false],
      ["Two", false, false],
      ["Something else", false, true],
    ]);
    const said = as(you, board, card.choices[2]!.act(" Call it Bo. "));
    expect(get(said, "a").question?.answer).toMatchObject({
      choice: "Something else",
      note: "Call it Bo.",
    });
    expect(cardFor(said, get(said, "a"))).toBeUndefined();
  });

  it("is the same for a permission and for a result that the person checks", () => {
    const push = as(lead, going, T.task("p", "one", [], { outside: "Pushes main" }), T.complete);
    const card = cardFor(push, get(push, "p"))!;
    expect(card.title).toBe("May an agent do this? Pushes main");
    expect(get(as(you, push, card.choices[0]!.act("")), "p").allowed).toBe("Allowed");
    const mine = as(you, as(lead, going, ...T.finish("b"), ...T.launch("a"), T.report("a")), {
      ...{ type: "reviews", by: "user" },
    } as const);
    const [accept, back] = cardFor(mine, get(mine, "a"))!.choices;
    expect(accept!.leads).toBe("Unlocks “Do z” and “Do y”.");
    const yes = as(you, mine, accept!.act(""));
    expect(seen(yes)).toMatchObject({ a: "working: accepted, being brought in" });
    expect(get(as(lead, yes, T.accept("a")), "a").progress.is).toBe("done");
    expect(get(as(you, mine, back!.act("Too long.")), "a").decision?.reason).toBe("Too long.");
  });

  it("says what doing finished work again means for the rest", () => {
    const board = as(lead, going, ...["a", "b", "z"].flatMap((id) => T.finish(id)));
    const redo = redoCard(board, get(board, "a"));
    expect(redo.leads).toBe(
      "An agent does it again with your reason. “Do z” is checked again after that.",
    );
    expect(get(as(you, board, redo.act("It broke.")), "z").progress.is).toBe("reported");
  });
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
    expect(runEnded(board, worker("a"), noon)).toBeUndefined();
  });
});
