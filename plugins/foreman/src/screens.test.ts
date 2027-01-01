import { describe, expect, it } from "@rstest/core";
import * as Result from "effect/Result";
import * as S from "effect/Schema";
import { screen } from "./operations.ts";
import { decide, initial } from "./rules.ts";
import type { Action, Board } from "./model.ts";
import { screens } from "./release.ts";
import { distance, screenActions, screenView } from "./screens.ts";

const now = "2027-01-01T12:00:00.000Z";
/** The host's own schema: it refuses a view that is too long or repeats an input. */
const admit = S.decodeUnknownSync(screen.output);
type Entries = Record<string, string | boolean>;

function run(board: Board, ...actions: readonly Action[]) {
  let next = board;
  for (const action of actions) {
    const result = decide(next, action, now, "key");
    if (!result.ok) throw new Error(result.error);
    next = result.board;
  }
  return next;
}
function press(board: Board, parameters: Entries) {
  const result = screenActions(parameters, board, now);
  if (Result.isFailure(result)) throw new Error(result.failure);
  return run(board, ...result.success.actions);
}
const refusal = (board: Board, parameters: Entries) => {
  const result = screenActions(parameters, board, now);
  return Result.isFailure(result) ? result.failure : undefined;
};
function view(board: Board, screenId: string, parameters: Entries = {}) {
  const shown = screenView({ screenId, parameters }, board, now);
  if (typeof shown === "string") throw new Error(shown);
  return admit(shown);
}
const items = (board: Board, screenId: string, parameters: Entries = {}) =>
  view(board, screenId, parameters).sections.flatMap((section) => section.items);
const titles = (board: Board) => view(board, screens.home).sections.map(({ title }) => title);
/** The entries a phone would send for a button, with the form's own values beneath them. */
function button(board: Board, screenId: string, parameters: Entries, label: string): Entries {
  const all = items(board, screenId, parameters);
  const found = all.find((item) => item.kind === "command" && item.label === label);
  if (found?.kind !== "command") throw new Error(`No button ${label}`);
  const values = Object.fromEntries(
    all.flatMap((item) => ("id" in item ? [[item.id, item.value] as const] : [])),
  );
  return { ...values, ...found.parameters };
}

const fields = { title: "Build", owner: "Ada", brief: "Build it" };
const one = press(initial, { do: "task", newWave: "First", ...fields });
const many = (length: number) =>
  Array.from({ length }, (_, index) => index + 1).reduce(
    (board, n) => press(board, { do: "task", ...fields, wave: "W1", title: `Task ${n}` }),
    press(initial, { do: "wave", title: "Only" }),
  );

describe("phone screens", () => {
  it("starts from nothing with one way to plan and one way to add work", () => {
    expect(JSON.stringify(view(initial, screens.home))).toContain("Plan with Foreman");
    expect(titles(initial)).not.toContain("Waves");
    expect(one.waves).toEqual([{ id: "W1", title: "First" }]);
    expect(one.tasks[0]).toMatchObject({ id: "T1", waveId: "W1", status: "waiting", needs: [] });
  });

  it("carries a task from ready to verified using only its own buttons", () => {
    const at = { task: "T1" };
    expect(titles(one)).toContain("Ready");
    const reserved = press(one, button(one, screens.task, at, "Reserve launch"));
    expect(titles(reserved)).toContain("Needs you");
    const running = press(reserved, {
      ...button(reserved, screens.task, at, "Confirm launch"),
      receipt: "task-1",
    });
    expect(titles(running)).toContain("Running");
    const review = press(running, {
      ...button(running, screens.task, at, "Send to review"),
      evidence: "Passed",
    });
    const submit = button(review, screens.task, at, "Submit review");
    const done = press(review, submit);
    expect(done.tasks[0]?.status).toBe("accepted");
    expect(JSON.stringify(view(done, screens.home))).toContain("Every task is verified");
    expect(refusal(review, { ...submit, decision: "reject" })).toMatch(/why it goes back/);
    expect(refusal(review, { ...submit, reviewer: "" })).toBe("Fill in Your name.");
    const back = press(review, {
      ...submit,
      decision: "reject",
      reviewer: "Eli",
      reason: "Missing test",
    });
    expect(back.tasks[0]?.status).toBe("waiting");
  });

  it("remembers the last reviewer, but never offers a worker their own review", () => {
    const review = (board: Board, id: string) =>
      run(
        board,
        { type: "dispatch", taskId: id },
        { type: "link", taskId: id, attempt: 1, receipt: `task-${id}` },
        { type: "report", taskId: id, attempt: 1, evidence: "Passed" },
      );
    const named = (board: Board, id: string) =>
      button(board, screens.task, { task: id }, "Submit review")["reviewer"];
    const first = review(many(2), "T1");
    expect(named(first, "T1")).toBe("Phone reviewer");
    const submit = button(first, screens.task, { task: "T1" }, "Submit review");
    const second = review(press(first, { ...submit, reviewer: "Eli" }), "T2");
    expect(named(second, "T2")).toBe("Eli");
    const self = review(press(first, { ...submit, reviewer: "Bo" }), "T2");
    const owned = { ...self, tasks: self.tasks.map((task) => ({ ...task, owner: "Bo" })) };
    expect(named(owned, "T2")).toBe("Phone reviewer");
  });

  it("refuses a button from an older attempt", () => {
    const reserved = press(one, { do: "dispatch", task: "T1" });
    const old = button(reserved, screens.task, { task: "T1" }, "Confirm launch");
    const replaced = press(reserved, {
      do: "replace",
      task: "T1",
      attempt: "1",
      owner: "Bo",
      reason: "x",
    });
    const again = press(replaced, { do: "dispatch", task: "T1" });
    const late = press(again, { ...old, receipt: "late" });
    expect(late.tasks[0]).toMatchObject({ status: "unconfirmed", attempt: 2, receipt: null });
  });

  it("does not save an edit over someone else's change", () => {
    const edit = button(one, screens.editTask, { task: "T1" }, "Save task");
    expect(press(one, { ...edit, title: "Mine" }).tasks[0]?.title).toBe("Mine");
    const changed = press(one, { ...edit, title: "Theirs" });
    expect(refusal(changed, { ...edit, title: "Mine" })).toMatch(/changed this task/);
  });

  it("pauses, resumes, resizes and sets a start time", () => {
    const paused = press(one, button(one, screens.settings, {}, "Pause new work"));
    expect(paused.paused).toBe(true);
    expect(titles(paused)).not.toContain("Ready");
    expect(press(paused, button(paused, screens.settings, {}, "Resume new work")).paused).toBe(
      false,
    );
    expect(press(one, { do: "configure", title: "Ship", capacity: "5" })).toMatchObject({
      title: "Ship",
      capacity: 5,
    });
    const later = press(one, button(one, screens.settings, {}, "Set start time"));
    expect(later.at).toBe("2027-01-01T13:00:00.000Z");
    expect(press(later, button(later, screens.settings, {}, "Clear start time")).at).toBeNull();
  });

  it("explains blank, oversized and unknown entries", () => {
    expect(refusal(one, { do: "task", title: " ", owner: "A", brief: "" })).toBe(
      "Fill in Task and Brief.",
    );
    expect(refusal(one, { do: "task", ...fields, wave: "W1", brief: "x".repeat(3000) })).toMatch(
      /too long/,
    );
    for (const name of ["", "constructor", "toString"])
      expect(refusal(one, { do: name })).toBeTruthy();
    for (const id of ["constructor", "nope"])
      expect(
        typeof screenView({ screenId: screens.tasks, parameters: { status: id } }, one, now),
      ).toBe("string");
  });

  it("keeps every screen of a large board valid and within the host's reply limit", () => {
    const long = "🐦 é".repeat(40).slice(0, 128).trim();
    const big = run(
      many(60),
      { type: "configure", title: long, capacity: 32 },
      { type: "wave", id: "W2", title: long },
      {
        type: "task",
        id: "T61",
        waveId: "W2",
        title: long,
        owner: long,
        brief: "é".repeat(2048),
        needs: many(60)
          .tasks.slice(0, 32)
          .map(({ id }) => id),
      },
    );
    for (const [screenId, parameters] of [
      [screens.home, {}],
      [screens.tasks, { status: "ready" }],
      [screens.tasks, { wave: "W2" }],
      [screens.task, { task: "T61" }],
      [screens.addTask, {}],
      [screens.editTask, { task: "T61" }],
      [screens.addWave, {}],
      [screens.replace, { task: "T61" }],
      [screens.settings, {}],
      [screens.history, {}],
    ] as const)
      expect(Buffer.byteLength(JSON.stringify(view(big, screenId, parameters)))).toBeLessThan(
        60_000,
      );
    const seen = new Set<string>();
    const walk = (parameters: Entries): void => {
      for (const item of items(big, screens.tasks, parameters)) {
        if (item.kind !== "link") continue;
        if (item.screenId === screens.task) seen.add(String(item.parameters?.["task"]));
        else if (item.label === "More tasks") walk({ ...item.parameters });
      }
    };
    walk({ status: "ready" });
    expect(seen.size).toBe(60);
  });

  it("names a distance rather than the server's clock time", () => {
    expect(distance("2027-01-01T12:01:00Z", now)).toBe("in 1 minute");
    expect(distance("2027-01-01T09:00:00Z", now)).toBe("3 hours ago");
    expect(distance("2027-01-05T12:00:00Z", now)).toBe("in 4 days");
  });
});
