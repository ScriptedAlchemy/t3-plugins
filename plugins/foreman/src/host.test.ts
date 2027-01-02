import { expect, it } from "@rstest/core";
import { heardFrom, isComing, workerFrom } from "./host.ts";

/** Records as T3 stores them (runtime request and its item in the chat). */
const item = JSON.stringify({
  type: "user_input_request",
  questions: [{ id: "0", header: "Push", question: "May an agent do this? Pushes main", options: [] }],
});
const record = (more: object) =>
  JSON.stringify({ kind: "user_input", status: "resolved", resolvedAt: "x", ...more });

it("tells a person's answer from an agent's and from one that T3 cannot name", () => {
  const answers = { "0": "Allow" };
  const replies = [{ question: "May an agent do this? Pushes main", answer: "Allow" }];
  for (const [respondedBy, byPerson] of [
    [{ type: "person" }, true],
    [{ type: "agent", thread: { threadId: "lead" } }, false],
    [undefined, false],
  ] as const)
    expect(heardFrom(record({ answers, respondedBy }), item)).toEqual({
      ...{ is: "answered", byPerson, replies },
    });
  // Without the words of the question nobody knows what the answer allows.
  expect(heardFrom(record({ answers, respondedBy: { type: "person" } }), undefined)).toMatchObject({
    replies: [],
  });
});

it("says nothing about an open question, and tells a dismissal from an answer", () => {
  expect(heardFrom(record({ status: "pending" }), item)).toBeUndefined();
  expect(heardFrom("not json", item)).toBeUndefined();
  const cancelled = { decision: "cancel", respondedBy: { type: "person" } };
  expect(heardFrom(record(cancelled), item)).toEqual({ is: "dismissed", byPerson: true });
  const several = { answers: { "0": ["One", "Two"] }, respondedBy: { type: "person" } };
  expect(heardFrom(record(several), item)).toMatchObject({ replies: [{ answer: "One, Two" }] });
});

it("counts only a turn that starts by itself as one that comes", () => {
  const run = (more: object) => JSON.stringify({ id: "r", status: "queued", ...more });
  expect([run({}), run({ queueHeld: false }), run({ status: "running" })].map(isComing)).toEqual([
    ...[true, true, true],
  ]);
  // T3 holds the queue after a turn that failed, and nothing but a new message frees it.
  expect([run({ queueHeld: true }), "not json"].map(isComing)).toEqual([false, false]);
});

it("knows that T3 still has to tell the thread about a worker that is over", () => {
  const worker = (status: string, state?: string) =>
    workerFrom(JSON.stringify({ status, ...(state && { completionDelivery: { state } }) }));
  expect(worker("completed", "claimed")).toEqual({ over: true, owed: true });
  expect(worker("failed", "pending")).toEqual({ over: true, owed: true });
  // The thread has the message, or read the result itself, or a person's Stop ended the matter.
  for (const state of ["delivered", "acknowledged", "disposed", undefined])
    expect(worker("completed", state)).toEqual({ over: true, owed: false });
  // Every worker starts as pending.
  expect(worker("running", "pending")).toEqual({ over: false, owed: false });
  expect(workerFrom("not json")).toEqual({ over: false, owed: false });
});
