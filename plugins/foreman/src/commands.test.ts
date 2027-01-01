import { expect, it } from "@rstest/core";
import { planWithForeman, runForeman } from "./commands.ts";
import { handoff } from "./coordinator.ts";

function composer(
  text: string,
  more: { busy?: boolean; starts?: boolean; files?: number; refusals?: number } = {},
) {
  let refusals = more.refusals ?? 0;
  const calls: string[] = [];
  const draft = {
    threadId: "thread",
    isRunning: more.busy === true,
    text,
    attachmentCount: more.files ?? 0,
  };
  const box = {
    draft,
    calls,
    text,
    actions: {
      startTurn: async () => (calls.push("start"), more.starts === true),
      appendText: (added: string) => void (box.text += added),
      replaceText: (next: string) => void (box.text = next),
      requestSubmit: () => {
        if (refusals-- > 0) return false;
        calls.push("submit");
        return true;
      },
    },
  };
  return box;
}

it("starts the turn directly and leaves the draft alone", async () => {
  const box = composer("half a thought", { starts: true });
  await runForeman(box.draft, box.actions);
  expect(box).toMatchObject({ calls: ["start"], text: "half a thought" });
});

it("uses the composer's Send when the host refuses to start a turn", async () => {
  const box = composer("");
  await runForeman(box.draft, box.actions);
  expect(box).toMatchObject({ calls: ["start", "submit"], text: handoff() });
});

it("waits for the composer to draw the message, then sends it once", async () => {
  const box = composer("", { refusals: 3 });
  await runForeman(box.draft, box.actions);
  expect(box.calls).toEqual(["start", "submit"]);
});

it("leaves the message in the box when the composer never sends", async () => {
  const box = composer("", { refusals: Infinity });
  await runForeman(box.draft, box.actions);
  expect(box).toMatchObject({ calls: ["start"], text: handoff() });
});

it("never sends or replaces something the user was writing", async () => {
  for (const [text, more] of [
    ["half a thought", {}],
    ["", { files: 1 }],
  ] as const) {
    const box = composer(text, more);
    await runForeman(box.draft, box.actions);
    expect(box.calls).toEqual(["start"]);
    expect(box.text.startsWith(text)).toBe(true);
    expect(box.text.endsWith(handoff())).toBe(true);
  }
});

it("waits in the message box while the thread is busy", async () => {
  const box = composer("", { busy: true, starts: true });
  await runForeman(box.draft, box.actions);
  expect(box).toMatchObject({ calls: [], text: handoff() });
});

it("turns the draft into a goal once", () => {
  const box = composer("Ship it");
  planWithForeman(box.draft, box.actions);
  expect(box.text).toBe("$foreman:plan Ship it");
  planWithForeman({ ...box.draft, text: box.text }, box.actions);
  expect(box).toMatchObject({ calls: [], text: "$foreman:plan Ship it" });
});
