import { describe, expect, it } from "@rstest/core";
import { requestFor, standing } from "./coordinator.ts";
import { runEnded } from "./rules.ts";
import { guide, skills } from "./skills.ts";
import * as T from "./testing.ts";
import { as, going, lead, noon, plan, worker, you } from "./testing.ts";

const launched = (...actions: Parameters<typeof as>[2][]) => {
  const board = as(lead, going, ...actions, T.dispatch("a"));
  const request = requestFor(board, { type: "dispatch", taskId: "a" });
  if (request?.tool !== "delegate_task") throw new Error("No request");
  return request;
};

describe("what a worker is told", () => {
  it("is its task, whom to ask and what to bring back", () => {
    const { owner, args } = launched();
    expect([owner, args.title, args.clientRequestId]).toEqual(["Ada", "Do a", "key"]);
    for (const text of ["Build it.", "do not ask the user", "one clear question", "did not test"])
      expect(args.task).toContain(text);
    expect(args.task).not.toContain("sent back");
  });

  it("includes why the last attempt came back and what the person decided", () => {
    const back = [...T.launch("a"), T.report("a"), T.redo("a", 1, "The Linux build fails.")];
    expect(launched(...back).args.task).toContain("sent back: The Linux build fails.");
    const asked = as(lead, going, T.ask("a"));
    const board = as(lead, as(you, asked, T.answer(asked, "a", "Two")), T.dispatch("a"));
    const request = requestFor(board, { type: "dispatch", taskId: "a" });
    expect(JSON.stringify(request)).toContain("Decided: Which name? Two");
    expect(
      launched(T.task("a", "one", [], { outside: "Pushes main", allowed: "Yes" }), T.complete).args
        .task,
    ).toContain("nothing beyond it: Pushes main");
  });
});

describe("what the coordinator is told each turn", () => {
  const reported = runEnded(
    as(lead, going, ...T.launch("a"), T.report("a"), ...T.launch("b")),
    worker("b"),
    noon,
  )!;

  it("is its role, how far the plan is and what comes next", () => {
    const text = standing(reported, noon);
    expect(text).toContain("This thread coordinates the plan “Release”");
    expect(text).toContain("0 of 4 tasks are done");
    expect(text).toMatch(/- Report b “Do b”.*\n- Check the result of a “Do a”.*not verified/);
    expect(text).toContain("Then end your turn");
  });

  it("starts nothing before the person said go, and names what waits for them", () => {
    expect(standing(plan, noon)).toContain("Start nothing new before they do");
    expect(standing(plan, noon)).not.toContain("Next:");
    const asked = as(lead, going, T.ask("a"));
    expect(standing(asked, noon)).toMatch(/has to answer about a “Do a”. The rest goes on/);
  });

  it("leaves it to T3 to say who a message is from and what it may authorize", () => {
    expect(standing(reported, noon)).not.toMatch(/\$foreman|from the user|authori/i);
  });

  it("stays small on a large plan", () => {
    const many = Array.from({ length: 30 }, (_, i) => T.task(`n${i}`));
    const board = as(
      lead,
      as(you, going, { type: "configure", title: "Big", capacity: 32 }),
      ...many,
      T.complete,
    );
    expect(standing(board, noon).split("\n- ")).toHaveLength(9);
  });
});

it("plans with the project's own model evaluations, and the person's choice first", () => {
  for (const rule of [
    "Use the model the user named",
    "modelGuidance",
    "not a ranking",
    "fits its strengths",
    "names a weakness",
    "prompt advice",
    "one short line per model why you chose it",
    "there is no guidance",
  ])
    expect(skills.plan).toContain(rule);
  expect(guide).toMatch(/move it to another model.*guidance and the failure point the same way/);
  expect(skills.run).toContain(guide);
});

it("asks the person last, and only for what the board accepts", () => {
  for (const rule of [
    "Try to settle it first",
    "`choice`",
    "`stuck`",
    "`stop`",
    "pick one, say so and go on",
  ])
    expect(guide).toContain(rule);
});
