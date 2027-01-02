import { expect, it } from "@rstest/core";
import * as S from "effect/Schema";
import { asks } from "./lists.ts";
import { Board } from "./model.ts";
import { read, StoredBoard, write } from "./stored.ts";
import * as T from "./testing.ts";
import { as, get, lead, noon, plan, you } from "./testing.ts";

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
  const push = { outside: "Pushes main", allowed: "Push it" };
  const steps = [T.task("p", "two", [], push), ...T.launch("a"), T.report("a"), T.redo("a")];
  const more = [...T.launch("a", 2), T.report("a", 2), T.accept("a", 2), T.ask("b")];
  let board = plan;
  for (const action of [...steps, ...more]) {
    board = as(lead, board, action);
    expect(read(decode(write(board)))).toEqual(board);
  }
  const said = as(you, board, T.answer(board, "b", "Two", { note: "Short." }));
  expect(S.decodeUnknownSync(Board)(read(decode(write(said))))).toEqual(said);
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
  // Whoever launched the work runs the plan, and nobody has for long.
  expect(board.coordinator?.threadId).toBe("first");
  expect(asks(board, T.after(60)).map(({ is }) => is)).toEqual(["stopped"]);
  expect(as("first", board, T.accept("result")).coordinator?.threadId).toBe("first");
});
