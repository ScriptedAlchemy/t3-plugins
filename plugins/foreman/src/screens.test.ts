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
const outcome = (board: Board, parameters: Entries) => {
  const result = screenActions(parameters, board, now);
  return Result.isFailure(result) ? result.failure : result.success.message;
};
function view(board: Board, screenId: string, parameters: Entries = {}, at = now) {
  const shown = screenView({ screenId, parameters }, board, at);
  if (typeof shown === "string") throw new Error(shown);
  return admit(shown);
}
const items = (board: Board, screenId: string, parameters: Entries = {}) =>
  view(board, screenId, parameters).sections.flatMap((section) => section.items);
const titles = (board: Board, at = now) =>
  view(board, screens.home, {}, at).sections.flatMap(({ title }) => title ?? []);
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

const task = (id: string, title = `Task ${id}`, needs: string[] = []): Action => ({
  type: "task",
  id,
  waveId: "W1",
  title,
  owner: "Ada",
  brief: "Build it",
  needs,
});
const plan = run(
  initial,
  { type: "wave", id: "W1", title: "Build" },
  task("T1"),
  task("T2", "Package it", ["T1"]),
);
const reported = (board: Board, id: string) =>
  run(
    board,
    { type: "dispatch", taskId: id, threadId: "lead" },
    { type: "link", taskId: id, attempt: 1, receipt: `receipt-${id}` },
    {
      type: "report",
      taskId: id,
      attempt: 1,
      evidence: "All four checks passed.",
      made: [
        { kind: "pull-request", repository: "a/b", number: 12, url: "https://example.com/a/b/12" },
      ],
    },
  );
const at = { task: "T1" };

describe("phone screens", () => {
  it("says where to start when there is no plan", () => {
    expect(JSON.stringify(view(initial, screens.home))).toContain("Plan with Foreman");
    expect(titles(initial)).toEqual([]);
  });

  it("asks only about work that needs a person, in the words the map uses", () => {
    expect(titles(plan)).toEqual(["Queued", "Stages"]);
    expect(JSON.stringify(view(plan, screens.home))).toContain("1 task can start now");
    const launched = run(plan, { type: "dispatch", taskId: "T1", threadId: "lead" });
    expect(titles(launched)).toContain("Running");
    expect(titles(launched, "2027-01-01T12:03:00.000Z")).toContain("Needs you");
    expect(titles(reported(plan, "T1"))).toContain("Needs you");
  });

  it("picks nothing in advance and says what an answer does before it is sent", () => {
    const review = reported(plan, "T1");
    const shown = JSON.stringify(view(review, screens.task, at));
    expect(shown).toContain("All four checks passed.");
    expect(shown).toContain("Pull request #12");
    expect(shown).toContain("Accept: Unlocks Package it.");
    const confirm = button(review, screens.task, at, "Confirm");
    expect(outcome(review, confirm)).toBe("Choose Accept or Send back first.");
    expect(outcome(review, { ...confirm, answer: "reject" })).toBe(
      "Write what has to change first.",
    );
    const accept = { ...confirm, answer: "accept" };
    expect(outcome(review, accept)).toBe("Accepted. Package it is queued now.");
    const done = press(review, accept);
    expect(done.tasks[0]?.status).toBe("accepted");
    expect(outcome(done, { ...accept, attempt: "7" })).toMatch(/no longer waiting/);
    const back = press(review, { ...confirm, answer: "reject", reason: "Missing test" });
    expect(back.tasks[0]?.status).toBe("waiting");
    expect(JSON.stringify(view(back, screens.task, at))).toContain("Missing test");
  });

  it("ends with what was made", () => {
    const all = ["T1", "T2"].reduce(
      (board, id) =>
        press(reported(board, id), {
          do: "answer",
          answer: "accept",
          reason: "",
          task: id,
          attempt: "1",
        }),
      plan,
    );
    expect(JSON.stringify(view(all, screens.home))).toContain("All 2 done");
    expect(titles(all)).toEqual(["Stages", "What was made"]);
  });

  it("pauses, resumes, resizes and sets a start time", () => {
    const paused = press(plan, button(plan, screens.pace, {}, "Pause new work"));
    expect(paused.paused).toBe(true);
    expect(JSON.stringify(view(paused, screens.home))).not.toContain("can start now");
    expect(press(paused, button(paused, screens.pace, {}, "Resume")).paused).toBe(false);
    expect(press(plan, { do: "capacity", capacity: "5" }).capacity).toBe(5);
    expect(outcome(plan, { do: "capacity", capacity: "99" })).toMatch(/out of range/);
    const later = press(plan, button(plan, screens.pace, {}, "Set start time"));
    expect(later.at).toBe("2027-01-01T13:00:00.000Z");
    expect(press(later, button(later, screens.pace, {}, "Clear start time")).at).toBeNull();
  });

  it("refuses unknown entries and screens", () => {
    for (const name of ["", "constructor", "toString"])
      expect(Result.isFailure(screenActions({ do: name }, plan, now))).toBe(true);
    for (const id of ["constructor", "nope"])
      expect(
        typeof screenView({ screenId: screens.tasks, parameters: { show: id } }, plan, now),
      ).toBe("string");
  });

  it("keeps every screen of a large board valid and within the host's reply limit", () => {
    const long = "🐦 é".repeat(40).slice(0, 128).trim();
    const ids = Array.from({ length: 60 }, (_, index) => `T${index + 1}`);
    const big = run(
      initial,
      { type: "wave", id: "W1", title: long },
      { type: "configure", title: long, capacity: 32 },
      ...ids.map((id) => task(id, long)),
      { type: "wave", id: "W2", title: long },
      {
        type: "task",
        id: "T61",
        waveId: "W2",
        title: long,
        owner: long,
        brief: "é".repeat(2048),
        needs: ids.slice(0, 32),
      },
    );
    for (const [screenId, parameters] of [
      [screens.home, {}],
      [screens.tasks, { show: "queued" }],
      [screens.tasks, { stage: "W2" }],
      [screens.task, { task: "T61" }],
      [screens.task, { task: "T1" }],
      [screens.pace, {}],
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
    walk({ show: "queued" });
    expect(seen.size).toBe(60);
  });

  it("names a distance rather than the server's clock time", () => {
    expect(distance("2027-01-01T12:01:00Z", now)).toBe("in 1 minute");
    expect(distance("2027-01-01T09:00:00Z", now)).toBe("3 hours ago");
    expect(distance("2027-01-05T12:00:00Z", now)).toBe("in 4 days");
  });
});
