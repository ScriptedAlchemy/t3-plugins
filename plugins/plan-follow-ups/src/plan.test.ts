import { expect, test } from "@rstest/core";
import { implementPlan } from "./plan.ts";
import { textFor } from "./text.ts";

const plan = { id: "plan-1", title: "Ship $& it", markdown: "# Ship $& it\n\n- step 1\n" };

test("implements the plan in build mode and names the plan it completes", () => {
  expect(implementPlan(plan, textFor("en"), false)).toEqual({
    text: "PLEASE IMPLEMENT THIS PLAN:\n# Ship $& it\n\n- step 1",
    interactionMode: "default",
    implementsPlanId: "plan-1",
  });
});

test("titles the new thread after the plan", () => {
  const text = textFor("en");
  expect(implementPlan(plan, text, true).newThread).toEqual({ title: "Implement Ship $& it" });
  expect(implementPlan({ ...plan, title: null }, text, true).newThread).toEqual({
    title: "Implement plan",
  });
});
