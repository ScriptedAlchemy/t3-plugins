import { expect, it } from "@rstest/core";
import * as Effect from "effect/Effect";
import { heardFrom, isComing, readThread } from "./host.ts";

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

it("reads a finished worker without assuming its claimed delivery starts another turn", async () => {
  const revision = "snapshot";
  const read = (delivery: string, queueHeld?: boolean) => {
    const items = queueHeld === undefined ? [] : [{ id: "wake", runId: null, characters: 0 }];
    return Effect.runPromise(readThread({
      query: () => Effect.succeed({ revision, watermark: 0, items, nextCursor: null, completeness: "complete" }),
      readRecords: ({ kind }) => {
        const [id, value] = kind === "run"
          ? ["wake", { status: "queued", queueHeld }]
          : ["worker", { status: "completed", completionDelivery: { state: delivery } }];
        const json = JSON.stringify(value);
        return Effect.succeed({ revision, records: [{ id, json, characters: json.length }], omitted: [] });
      },
    }, [], ["worker"]));
  };
  for (const state of ["pending", "claimed", "delivered"])
    expect(await read(state)).toMatchObject({ over: new Set(["worker"]), busy: false });
  expect((await read("claimed", true)).busy).toBe(false);
  expect((await read("claimed", false)).busy).toBe(true);
});
