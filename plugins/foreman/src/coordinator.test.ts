import { describe, expect, it } from "@rstest/core";
import { requestFor, standing } from "./coordinator.ts";
import { guide, skills } from "./skills.ts";
import * as T from "./testing.ts";
import { as, going, lead, noon, plan, worker, you } from "./testing.ts";

const launched = (...actions: Parameters<typeof as>[2][]) => {
  const board = as(lead, going, ...actions, T.dispatch("a"));
  const request = requestFor(board, { type: "dispatch", taskId: "a" });
  if (!request) throw new Error("No request");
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

  it("ends with a report that a person can read", () => {
    expect(launched().args.task).toMatch(/report that the user can read. Begin with what changed/);
  });

  it("is the same when the launch is asked for again", () => {
    const first = as(lead, going, T.dispatch("a"));
    const dispatch = { type: "dispatch", taskId: "a" } as const;
    expect(requestFor(as(lead, first, dispatch), dispatch)).toEqual(requestFor(first, dispatch));
    expect(standing(first, noon)).toMatch(/Finish the launch of a “Do a”.*Dispatch it again/);
    expect(standing(as(you, first, T.go("next")), noon)).toMatch(/Another thread launched it/);
  });

  it("includes why the last attempt came back and what the person decided", () => {
    const back = [...T.launch("a"), T.report("a"), T.redo("a", 1, "The Linux build fails.")];
    expect(launched(...back).args.task).toContain("sent back: The Linux build fails.");
    const asked = as(lead, going, T.ask("a"));
    const board = as(lead, asked, T.answered("a"), T.dispatch("a"));
    const request = requestFor(board, { type: "dispatch", taskId: "a" });
    expect(JSON.stringify(request)).toContain("Decided: Which name? Two");
    const push = T.task("a", "one", [], { outside: "Pushes main" });
    const words = "May an agent do this? Pushes main";
    const allowed = T.recorded(as(lead, going, push, T.complete, T.ask("a", words)), "a", "Allow");
    const started = as(lead, allowed, T.dispatch("a"));
    const order = JSON.stringify(requestFor(started, { type: "dispatch", taskId: "a" }));
    expect(order).toContain("nothing beyond it: Pushes main");
    expect(order).not.toContain("Decided");
  });
});

describe("where a worker works", () => {
  const readOnly = T.task("a", "one", [], { readOnly: true });

  it("is a checkout of its own, whose commits it names", () => {
    const { args } = launched();
    expect(args.isolation).toBe("worktree");
    expect(args.task).toMatch(/checkout of your own.*Commit/s);
    expect(args.task).toMatch(/name each commit/);
  });

  it("is the user's checkout only for a task that changes no file, until the plan says otherwise", () => {
    const { args } = launched(readOnly, T.complete);
    expect(args).not.toHaveProperty("isolation");
    expect(args.task).toMatch(/Change no file/);
    expect(launched(readOnly, T.task("a"), T.complete).args.isolation).toBe("worktree");
  });

  it("is what every turn says about a result, because a compaction takes the guide", () => {
    const told = (...actions: Parameters<typeof as>[2][]) =>
      standing(as(lead, going, ...actions, ...T.launch("a"), T.report("a")), noon);
    expect(told()).toMatch(/Bring its commits in only to accept it/);
    expect(told(readOnly, T.complete)).not.toMatch(/commits/);
  });

  it("is left to the coordinator when the person accepted the result", () => {
    const mine = as(lead, going, { type: "reviews", by: "user" }, ...T.launch("a"), T.report("a"));
    const asked = as(lead, mine, T.ask("a", "Accept the result of “Do a”?"));
    expect(standing(asked, noon)).toMatch(/just answered about a “Do a”, end your turn/);
    expect(standing(T.recorded(asked, "a", "Accept"), noon)).toMatch(
      /- The user accepted a “Do a”, attempt 1. Bring its commits in, then accept it/,
    );
  });

  it("is in the guide, with what to do about files that the user has not committed", () => {
    for (const rule of [
      /before any of it is brought in.*In the worker's checkout.*rerun the cheapest check/,
      /git merge --ff-only/,
      /To send it back, bring nothing in/,
      /does not see.*not committed/,
      /Never stash, discard or commit the user's own changes/,
      /worktreePath.*of that task's own worker.*status --porcelain.*is empty.*--is-ancestor/,
      /Leave the checkout and the branch of every attempt that was not accepted/,
      /never in an installed app/,
      /kind:"commit",sha,title/,
    ])
      expect(guide).toMatch(rule);
    expect(skills.plan).toMatch(/readOnly/);
    // Nothing on the user's branch is ever undone, so no command for that may come back.
    expect(guide).not.toMatch(/git reset|ORIG_HEAD|git stash|git clean|git checkout --/);
  });
});

describe("what the coordinator is told each turn", () => {
  const reported = T.ended(
    as(lead, going, ...T.launch("a"), T.report("a"), ...T.launch("b")),
    worker("b"),
  );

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

  it("does not go on by itself after the person's Stop", () => {
    const halted = T.ended(going, lead, noon, "interrupted");
    expect(standing(halted, noon)).toMatch(/user stopped this plan. Go on only if they ask/);
    expect(standing(reported, noon)).not.toMatch(/stopped/);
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

it("asks the person last, through T3, and goes on meanwhile", () => {
  for (const rule of [
    "Try to settle it first",
    "pick one, say so and go on",
    "Call `ask_user`, never a question tool that waits",
    '{type:"ask",taskId,requestId,text}',
    '{type:"answered",taskId,requestId,choice}',
    "withdraw",
    "Only T3's own record that a person answered counts",
  ])
    expect(guide).toContain(rule);
});
