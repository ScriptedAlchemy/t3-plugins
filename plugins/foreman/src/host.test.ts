import { expect, it } from "@rstest/core";
import * as Effect from "effect/Effect";
import { heardFrom, readThread } from "./host.ts";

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

const revision = "snapshot";
const read = (delivery: string, run?: { status: string; queueHeld?: boolean }) => {
  const items = run === undefined ? [] : [{ id: "wake", runId: null, characters: 0 }];
  return Effect.runPromise(readThread({
    query: () => Effect.succeed({ revision, watermark: 0, items, nextCursor: null, completeness: "complete" }),
    readRecords: ({ kind }) => {
      const [id, value] = kind === "run"
        ? ["wake", run]
        : ["worker", { status: "completed", completionDelivery: { state: delivery } }];
      const json = JSON.stringify(value);
      return Effect.succeed({ revision, records: [{ id, json, characters: json.length }], omitted: [] });
    },
  }, [], ["worker"]));
};

it("reads a finished worker without assuming its claimed delivery starts another turn", async () => {
  for (const state of ["pending", "claimed", "delivered"])
    expect(await read(state)).toMatchObject({ over: new Set(["worker"]), busy: false });
});

it("distinguishes a turn waiting to start from one in progress or held by T3", async () => {
  expect(await read("claimed", { status: "queued" })).toMatchObject({ busy: true, queuedOnly: true });
  expect(await read("claimed", { status: "running" })).toMatchObject({ busy: true, queuedOnly: false });
  expect(await read("claimed", { status: "queued", queueHeld: true })).toMatchObject({ busy: false, queuedOnly: false });
});
