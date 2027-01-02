import { afterEach, beforeEach, expect, it, rs } from "@rstest/core";
import type { Board } from "./model.ts";
import { deliver, want, type WakeChat } from "./run.ts";
import { runEnded } from "./rules.ts";
import * as T from "./testing.ts";
import { as, going, lead, plan, you } from "./testing.ts";

beforeEach(() => void rs.useFakeTimers());
afterEach(() => void rs.useRealTimers());

/** One chat with the board beside it. Every message it takes makes it busy. */
function chat(board: Board = going, busy = false) {
  const room = { board, busy, sent: [] as string[], tries: 0 };
  const wake: WakeChat = async ({ text }) => {
    room.tries++;
    if (room.busy) return { refused: "busy" };
    room.sent.push(text);
    room.busy = true;
    return "started";
  };
  const panel = (signal = new AbortController().signal) =>
    deliver(
      lead,
      () => room.board,
      wake,
      signal,
      () => {},
    );
  return Object.assign(room, { panel });
}
const wait = (ms: number) => rs.advanceTimersByTimeAsync(ms);

it("sends once for what the person did, in a free chat", async () => {
  const room = chat();
  want(lead);
  expect(await room.panel()).toBe("started");
  room.busy = false;
  expect(await room.panel()).toBeUndefined();
  expect(room.sent).toEqual(["$foreman:run Go on with the plan."]);
});

it("waits for a busy chat and then sends once, from two panels on one page too", async () => {
  const room = chat(going, true);
  want(lead);
  const both = [room.panel(), room.panel()];
  await wait(9_500);
  expect(room.sent).toEqual([]);
  room.busy = false;
  await wait(3_000);
  room.busy = false;
  await wait(60_000);
  expect((await Promise.all(both)).filter(Boolean)).toEqual(["started"]);
  expect(room.sent).toHaveLength(1);
});

it("lets go when the work is done, or when the person paused the plan or stopped the chat", async () => {
  for (const board of [
    runEnded(going, lead, T.after(1), "interrupted")!,
    as(lead, going, ...T.launch("a"), ...T.launch("b")),
    as(you, going, { type: "pause", paused: true }),
  ]) {
    const room = chat(going, true);
    want(lead);
    const done = room.panel();
    await wait(100);
    Object.assign(room, { board, busy: false });
    await wait(3_000);
    expect(await done).toBeUndefined();
    expect(room.sent).toEqual([]);
  }
});

it("goes on in the next panel when this one closes", async () => {
  const room = chat(going, true);
  const first = new AbortController();
  want(lead);
  const closed = room.panel(first.signal);
  await wait(100);
  first.abort();
  expect(await closed).toBeUndefined();
  room.busy = false;
  expect(await room.panel()).toBe("started");
});

it("sends nothing for a plan that waits for its go, and finishes one that was left half written", async () => {
  const room = chat(plan);
  want(lead);
  expect(await room.panel()).toBeUndefined();
  const half = chat(as(lead, plan, T.task("c")));
  want(lead);
  await half.panel();
  expect(half.sent).toEqual(["$foreman:plan Finish the plan."]);
});

it("says so when T3 does not send it, and does not try again", async () => {
  want(lead);
  const lost = () => Promise.reject(new Error("offline"));
  const signal = new AbortController().signal;
  expect(
    await deliver(
      lead,
      () => going,
      lost,
      signal,
      () => {},
    ),
  ).toBe("failed");
  const room = chat();
  expect(await room.panel()).toBeUndefined();
});
