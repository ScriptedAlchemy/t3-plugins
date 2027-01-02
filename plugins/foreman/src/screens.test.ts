import { describe, expect, it } from "@rstest/core";
import * as Result from "effect/Result";
import * as S from "effect/Schema";
import { Board } from "./model.ts";
import { screen } from "./operations.ts";
import { screens } from "./release.ts";
import { initial } from "./rules.ts";
import { distance, screenActions, screenView } from "./screens.ts";
import * as T from "./testing.ts";
import { after, as, going, lead, noon, plan, you } from "./testing.ts";

/** The host's own schema: it refuses a view that is too long or repeats an input. */
const admit = S.decodeUnknownSync(screen.output);
type Entries = Record<string, string | boolean>;

const outcome = (board: Board, entries: Entries) => {
  const result = screenActions(entries, board, noon);
  return Result.isFailure(result) ? result.failure : result.success.message;
};
function press(board: Board, entries: Entries) {
  const result = screenActions(entries, board, noon);
  if (Result.isFailure(result)) throw new Error(result.failure);
  return as(you, board, ...result.success.actions);
}
function view(board: Board, screenId: string, parameters: Entries = {}, now = noon) {
  const shown = screenView({ screenId, parameters }, board, now);
  if (typeof shown === "string") throw new Error(shown);
  return admit(shown);
}
const said = (...at: Parameters<typeof view>) => JSON.stringify(view(...at));
const items = (...at: Parameters<typeof view>) => view(...at).sections.flatMap((one) => one.items);
const titles = (board: Board, now = noon) =>
  view(board, screens.home, {}, now).sections.flatMap(({ title }) => title ?? []);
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
const at = { task: "a" };

describe("phone screens", () => {
  it("says how the plan stands, in the four states of the map", () => {
    expect(said(initial, screens.home)).toContain("Plan with Foreman");
    const begun = as(lead, initial, { type: "planning", on: true });
    expect(said(begun, screens.home)).toContain("Making a plan");
    expect(said(plan, screens.home)).toContain("The plan is ready.");
    const busy = as(lead, going, ...T.launch("b"), T.ask("a"));
    expect(titles(busy)).toEqual(["Needs you", "Working", "To do", "Stages"]);
  });

  it("starts the plan and goes on with it from here", () => {
    const started = press(plan, button(plan, screens.home, {}, "Start the plan"));
    expect(started.going).toBe(true);
    const halted = T.ended(started, lead, after(1), "interrupted");
    expect(said(halted, screens.home)).toContain("You stopped it.");
    const again = press(halted, button(halted, screens.home, {}, "Continue"));
    expect(again.coordinator).toMatchObject({ threadId: lead, idle: 0 });
    expect(said(again, screens.home)).not.toContain("Continue");
  });

  it("shows a question in one line that opens it in T3, and never a form of its own", () => {
    const asked = as(lead, going, T.ask("a"));
    for (const [screenId, parameters] of [
      [screens.home, {}],
      [screens.task, at],
    ] as const) {
      const shown = screenView({ screenId, parameters }, asked, noon);
      if (typeof shown === "string") throw new Error(shown);
      const line = shown.sections.flatMap((one) => one.items).find((item) => "request" in item);
      expect(line).toMatchObject({
        ...{ kind: "link", label: "Which name?", screenId: screens.task, parameters: at },
        request: { threadId: lead, requestId: "q-a" },
      });
      expect(items(asked, screenId, parameters).some(({ kind }) => kind === "choice")).toBe(false);
    }
    // A T3 Code that cannot open it lands on the task, which says where to answer.
    expect(said(asked, screens.task, at)).toContain("Answer it in the chat.");
    const done = as(lead, asked, T.answered("a", "Two"));
    expect(said(done, screens.task, at)).toContain("Two");
  });

  it("lets the person check every result, and do finished work again", () => {
    const own = press(going, button(going, screens.pace, {}, "Check them myself"));
    expect(own.reviews).toBe("user");
    expect(press(own, button(own, screens.pace, {}, "Let Foreman check")).reviews).toBeUndefined();
    const done = as(lead, going, ...T.finish("a"));
    const redo = button(done, screens.task, at, "Do it again");
    expect(outcome(done, redo)).toBe("Write what has to change first.");
    expect(said(press(done, { ...redo, note: "It broke." }), screens.task, at)).toContain(
      "It broke.",
    );
  });

  it("says at the end which result came back and why", () => {
    const back = [...T.launch("a"), T.report("a"), T.redo("a", 1, "It crashes.")];
    const rest = [...T.finish("a", 2), ...["b", "z", "y"].flatMap((id) => T.finish(id))];
    const all = as(lead, going, ...back, ...rest);
    expect(titles(all)).toEqual(["Stages", "What was made", "Came back"]);
    expect(said(all, screens.home)).toContain("came back once: “It crashes.”");
    expect(said(all, screens.task, at)).toContain("Came back once");
  });

  it("ends with what was made and what nobody tested", () => {
    const last = { ...T.accept("y"), untested: "Windows." } as ReturnType<typeof T.accept>;
    const most = ["a", "b", "z"].flatMap((id) => T.finish(id));
    const made = [{ kind: "commit", sha: "08a1e3933b979c7ee58bca68", title: "Fix the build" }];
    const report = { ...T.report("y"), made } as ReturnType<typeof T.report>;
    const all = as(lead, going, ...most, ...T.launch("y"), report, last);
    expect(S.decodeUnknownSync(Board)(all).tasks.at(-1)?.progress).toMatchObject({ made });
    expect(said(all, screens.home)).toContain("Fix the build");
    expect(said(all, screens.home)).toContain("08a1e39");
    expect(titles(all)).toEqual(["Stages", "What was made"]);
    expect(said(all, screens.task, { task: "y" })).toContain("Windows.");
  });

  it("pauses, resumes, resizes and sets a start time", () => {
    const paused = press(plan, button(plan, screens.pace, {}, "Pause new work"));
    expect(paused.paused).toBe(true);
    expect(press(paused, button(paused, screens.pace, {}, "Resume")).paused).toBe(false);
    expect(press(plan, { do: "capacity", capacity: "5" }).capacity).toBe(5);
    expect(outcome(plan, { do: "capacity", capacity: "99" })).toMatch(/out of range/);
    const later = press(plan, button(plan, screens.pace, {}, "Set start time"));
    expect(later.at).toBe("2027-01-01T13:00:00.000Z");
    expect(press(later, button(later, screens.pace, {}, "Clear start time")).at).toBeNull();
  });

  it("refuses unknown entries and screens", () => {
    for (const name of ["", "constructor", "toString"])
      expect(Result.isFailure(screenActions({ do: name }, plan, noon))).toBe(true);
    for (const id of ["constructor", "nope"])
      expect(
        typeof screenView({ screenId: screens.tasks, parameters: { show: id } }, plan, noon),
      ).toBe("string");
  });

  it("keeps every screen of a large board valid and within the host's reply limit", () => {
    const long = "🐦 é".repeat(40).slice(0, 128).trim();
    const ids = Array.from({ length: 60 }, (_, index) => `n${index + 1}`);
    const big = as(
      lead,
      initial,
      { type: "wave", id: "one", title: long },
      { type: "configure", title: long, capacity: 32 },
      ...ids.map((id) => T.task(id, "one", [], { title: long })),
      { type: "wave", id: "two", title: long },
      T.task("last", "two", ids.slice(0, 32), {
        title: long,
        owner: long,
        brief: "é".repeat(2048),
      }),
      T.complete,
    );
    for (const [screenId, parameters] of [
      [screens.home, {}],
      [screens.tasks, { show: "todo" }],
      [screens.tasks, { stage: "two" }],
      [screens.task, { task: "last" }],
      [screens.task, { task: "n1" }],
      [screens.pace, {}],
    ] as const)
      expect(Buffer.byteLength(said(big, screenId, parameters))).toBeLessThan(60_000);
    const seen = new Set<string>();
    const walk = (parameters: Entries): void => {
      for (const item of items(big, screens.tasks, parameters)) {
        if (item.kind !== "link") continue;
        if (item.screenId === screens.task) seen.add(String(item.parameters?.["task"]));
        else if (item.label === "More tasks") walk({ ...item.parameters });
      }
    };
    walk({ stage: "one" });
    expect(seen.size).toBe(60);
  });

  it("names a distance rather than the server's clock time", () => {
    expect(distance("2027-01-01T12:01:00Z", noon)).toBe("in 1 minute");
    expect(distance("2027-01-01T09:00:00Z", noon)).toBe("3 hours ago");
    expect(distance("2027-01-05T12:00:00Z", noon)).toBe("in 4 days");
  });
});
