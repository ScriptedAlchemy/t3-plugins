import { expect, it } from "@rstest/core";
import * as S from "effect/Schema";
import { asks, todo } from "./lists.ts";
import { Board } from "./model.ts";
import { read, StoredBoard, write } from "./stored.ts";
import * as T from "./testing.ts";
import { as, get, going, lead, noon, you } from "./testing.ts";
import { afterRun } from "./wake.ts";

const decode = S.decodeUnknownSync(StoredBoard);
/** A task as foreman-v1 and v2 saved it. */
const old = (id: string, status: string, more = {}) => ({
  ...{ id, waveId: "w", title: id, brief: "Do it.", owner: "Ada", needs: [] },
  ...{ attempt: status === "waiting" ? 0 : 1, status, receipt: null, evidence: null },
  ...more,
});
const saved = (...tasks: object[]) => ({
  ...{ title: "Old", capacity: 3, paused: false, at: null, scheduleReceipt: null },
  ...{ waves: [{ id: "w", title: "W" }], history: [], tasks },
});

it("keeps every step of a plan through saving and reading", () => {
  const push = { outside: "Pushes main" };
  const steps = [T.task("p", "two", [], push), ...T.launch("a"), T.report("a"), T.redo("a")];
  const more = [...T.launch("a", 2), T.report("a", 2), T.accept("a", 2), T.ask("b")];
  let board = going;
  for (const action of [...steps, ...more]) {
    board = as(lead, board, action);
    expect(read(decode(write(board)))).toEqual(board);
  }
  const said = as(lead, board, T.answered("b"));
  expect(S.decodeUnknownSync(Board)(read(decode(write(said))))).toEqual(said);
});

it("keeps where a worker runs, and reads boards that never had machines", () => {
  const needs = T.task("a", "one", [], { heavy: true, system: "linux" });
  const rows = [T.machine("big", "free"), T.machine(T.here, "busy")];
  const sent = as(lead, going, needs, T.complete, T.dispatchTo("a", rows), T.linkTo("big", "a"));
  expect(read(decode(write(sent)))).toEqual(sent);
  expect(get(sent, "a").place?.machine?.label).toBe("big");
  const mac = T.task("a", "one", [], { system: "macos" });
  const full = [T.machine("studio", "overloaded", "darwin"), T.machine(T.here, "free")];
  const waits = as(lead, going, mac, T.complete, T.dispatchTo("a", full, {}));
  const looks = as(lead, waits, { type: "scheduled", at: T.after(3), receipt: "s" });
  for (const board of [waits, looks]) expect(read(decode(write(board)))).toEqual(board);
  const before = read(decode(saved(old("runs", "running", { receipt: "r" }))));
  expect(get(before, "runs")).not.toHaveProperty("place");
});

it("reads boards from the first releases", () => {
  const claim = { threadId: "first", key: "k" };
  const verdict = { reason: "Fine.", at: noon, attempt: 1 };
  const board = read(
    decode(
      saved(
        old("held", "unconfirmed"),
        old("lost", "unconfirmed", { claim, since: noon }),
        old("result", "review", { receipt: "r", evidence: "Did it.", claim }),
        old("mine", "accepted", {
          ...{ receipt: "m", evidence: "Did it." },
          verdict: { ...verdict, reviewer: "The user", decision: "accept" },
        }),
        old("theirs", "waiting", { verdict: { ...verdict, reviewer: "Bo", decision: "reject" } }),
      ),
    ),
  );
  // The first release could hold a place that nobody had taken.
  expect(get(board, "held").progress).toEqual({ is: "todo" });
  expect(get(board, "lost").progress).toEqual({ is: "starting", claim });
  expect(get(board, "mine").decision).toMatchObject({ by: "user", accepted: true });
  expect(get(board, "theirs").decision).toMatchObject({ by: "coordinator", checkedBy: "Bo" });
  // Whoever launched the work runs the plan.
  expect(board.coordinator?.threadId).toBe("first");
  expect(as("first", board, T.accept("result")).coordinator?.threadId).toBe("first");
});

it("lets an old plan wait for its own go, also when one of its tasks runs", () => {
  // In foreman-v2 the person agreed to each step, and never to the whole run.
  const claim = { threadId: "first", key: "k" };
  const running = { receipt: "r", threadId: "w", claim, since: noon };
  const board = read(decode(saved(old("runs", "running", running), old("next", "waiting"))));
  expect(board.going).toBeUndefined();
  const heard = T.ended(board, "w", T.after(1));
  const later = T.after(600);
  const reported = as("first", heard, T.report("runs"), T.accept("runs"));
  for (const quiet of [board, heard, reported, read(decode(write(reported)))]) {
    expect(todo(quiet, later).filter((item) => item.do === "dispatch")).toEqual([]);
    expect(asks(quiet, later)).toEqual([]);
    const run = { threadId: "first", endedAt: later, status: "completed" } as const;
    expect(afterRun(quiet, run, later, 2)?.wakes).toEqual([]);
  }
  expect(T.refusal(reported, "first", T.dispatch("next"))).toMatch(/has not said go/);
  const gone = as(you, reported, T.go("first"));
  expect(todo(gone, later)).toEqual([{ do: "dispatch", taskId: "next", attempt: 0 }]);
});
