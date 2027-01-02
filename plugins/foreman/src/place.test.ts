import { describe, expect, it } from "@rstest/core";
import { hear } from "./answers.ts";
import { survey } from "./board.ts";
import { requestFor, standing } from "./coordinator.ts";
import { board16, fixed } from "./examples.ts";
import { layoutGraph } from "./graph.ts";
import { ready, todo } from "./lists.ts";
import type { Board, Machine } from "./model.ts";
import { slots } from "./overview.ts";
import { choose, mostElsewhere } from "./place.ts";
import { runEnded } from "./rules.ts";
import { afterRun } from "./wake.ts";
import { screenView } from "./screens.ts";
import { guide, skills } from "./skills.ts";
import * as T from "./testing.ts";
import { after, as, dispatchTo, get, going, here, is, lead, linkTo, machine, noon } from "./testing.ts";

const heavy = { heavy: true };
const mac = { system: "macos" };
/** The plan with `a` and `b` as they are described, and no limit in the way. */
const needing = (a: object, b: object = a) =>
  as(lead, going, T.task("a", "one", [], a), T.task("b", "one", [], b), T.complete);
const chosen = (needs: object, ...machines: Machine[]) => {
  const board = needing(needs);
  const { machine: at, reason } = choose(board, get(board, "a"), machines, here);
  return `${at?.environmentId ?? "here"}: ${reason}`;
};
const own = (verdict: string, os?: string) => machine(here, verdict, os);

describe("the machine for a task", () => {
  it("is this one while it has room, however free another one is", () => {
    expect(chosen(heavy, machine("big", "free"), own("free"))).toBe("here: This machine has room.");
  });
  it("is another one for heavy work, if that one has more room", () => {
    const why = (load: string) => `big: The task is heavy, and this machine is ${load}.`;
    expect(chosen(heavy, machine("big", "free"), own("busy"))).toBe(why("busy"));
    expect(chosen(heavy, machine("big", "free"), own("overloaded"))).toBe(why("overloaded"));
    expect(chosen(heavy, machine("big", "busy"), own("overloaded"))).toBe(why("overloaded"));
    expect(chosen(heavy, machine("big", "busy"), own("busy"))).toMatch(/^here: .*No other machine/);
  });
  it("is never an overloaded one or one that does not answer", () => {
    for (const verdict of ["overloaded", "unknown", "anything else"])
      for (const [needs, why] of [
        [heavy, /^here: .*No other machine can take it now\.$/],
        [mac, /^here: Waits for a free macOS machine\.$/],
      ] as const)
        expect(chosen(needs, machine("big", verdict, "darwin"), own("overloaded"))).toMatch(why);
  });
  it("is one with the system that it needs, and this one if it has it", () => {
    const studio = machine("studio", "busy", "darwin");
    expect(chosen(mac, machine("big", "free"), studio, own("free"))).toBe(
      "studio: The task needs macOS, which this machine does not have.",
    );
    expect(chosen(mac, studio, own("overloaded", "darwin"))).toBe("here: This machine has macOS.");
    expect(chosen({ ...mac, ...heavy }, machine("big", "free"), own("busy", "darwin"))).toMatch(
      /^here: The task is heavy.*No other machine/,
    );
    expect(chosen({ system: "windows" }, studio, own("free"))).toMatch(
      /^here: No Windows machine is linked\. Link one, or change what this task needs\.$/,
    );
    // A machine that did not say what it is may not have it.
    expect(chosen(mac, { environmentId: "x", label: "x", verdict: "free" }, own("free"))).toMatch(
      /^here/,
    );
  });
  it("is this one when its own load is not known", () => {
    expect(chosen(heavy, machine("big", "free"))).toBe("here: The load of the machines is not known.");
    expect(chosen(heavy, machine("big", "free"), own("unknown"))).toMatch(/^here/);
  });
  it("is the one with fewer workers of the plan, until each has its most", () => {
    const rows = [machine("big", "free"), machine("other", "free"), own("busy")];
    let board = as(lead, going, { type: "configure", title: "Release", capacity: 1 });
    const ids = ["h1", "h2", "h3", "h4", "h5"];
    board = as(lead, board, ...ids.map((id) => T.task(id, "one", [], heavy)), T.complete);
    const places = ids.map((id) => {
      board = as(lead, board, dispatchTo(id, rows));
      return get(board, id).place?.machine?.environmentId;
    });
    expect(mostElsewhere).toBe(2);
    expect(places).toEqual(["big", "other", "big", "other", undefined]);
    // Only the last one uses the one agent that the person allows here.
    expect(T.refusal(board, lead, T.dispatch("a"))).toMatch(/All 1 agents are busy/);
    expect(ready(board, noon)).toEqual([]);
  });
  it("is looked for although no agent is free here, once each time a worker ends", () => {
    const light = [T.task("a"), T.task("b"), T.task("h", "one", [], mac), T.complete];
    const full = as(lead, going, ...light, ...T.launch("a"), ...T.launch("b"));
    expect(todo(full, noon)).toEqual([{ do: "dispatch", taskId: "h", attempt: 0 }]);
    const pushed = { pushed: { branch: "foreman/release-lead/plan", commit: T.sha } };
    const sent = as(lead, full, dispatchTo("h", [machine("studio", "free", "darwin"), own("busy")], pushed));
    expect(get(sent, "h").place?.machine?.label).toBe("studio");
    // Nobody has room: it waits, and nothing is offered again and again.
    const hard = as(lead, going, T.task("a"), T.task("b"), T.task("h", "one", [], heavy), T.complete);
    const packed = as(lead, hard, ...T.launch("a"), ...T.launch("b"));
    const waits = as(lead, packed, dispatchTo("h", [own("busy")], {}));
    expect(get(waits, "h")).toMatchObject({ attempt: 0, progress: { is: "todo" } });
    expect(get(waits, "h").place?.reason).toMatch(/It waits for a free agent here\.$/);
    expect(requestFor(waits, T.dispatch("h"))).toBeNull();
    expect(todo(waits, noon)).toEqual([]);
    const freed = as(lead, waits, T.report("a"));
    expect(todo(freed, noon)).toContainEqual({ do: "dispatch", taskId: "h", attempt: 0 });
    expect(get(as(lead, freed, dispatchTo("h", [own("busy")], {})), "h").progress.is).toBe("starting");
  });
});

describe("a start that needs a machine", () => {
  const rows = [machine("big", "free"), own("busy")];

  it("asks for the machines, and for the code only if the task goes elsewhere", () => {
    const board = needing(heavy);
    expect(T.refusal(board, lead, T.dispatch("a"))).toMatch(/machine_load.*\[\] if there is no/);
    const push = T.refusal(board, lead, dispatchTo("a", rows, {}))!;
    expect(push).toContain("git push origin HEAD:refs/heads/foreman/release-lead/plan");
    expect(push).not.toContain("--force");
    const wrong = { pushed: { branch: "main", commit: T.sha } };
    expect(T.refusal(board, lead, dispatchTo("a", rows, wrong))).toBe(push);
    expect(is(board, "a")).toBe("todo");
    // Nothing is pushed for work that stays.
    const stays = as(lead, board, dispatchTo("a", [own("free")], {}));
    expect(get(stays, "a").place).toEqual({ reason: "This machine has room." });
  });
  it("stays here and says why without the plugin or a shared remote", () => {
    const board = needing(heavy);
    const absent = as(lead, board, dispatchTo("a", [], {}));
    expect(get(absent, "a").place?.reason).toMatch(/Machines plugin is not there/);
    const alone = as(lead, board, dispatchTo("a", rows, { unshared: "There is no remote." }));
    expect(get(alone, "a").place).toEqual({
      reason: "The task is heavy, and this machine is busy. big cannot get the code: There is no remote.",
    });
    for (const local of [absent, alone]) {
      const request = requestFor(local, T.dispatch("a"))!;
      expect(request.args).not.toHaveProperty("target");
      expect(request.args.task).not.toContain("another machine");
    }
  });
  it("leaves a task without such needs as it was", () => {
    const board = as(lead, going, T.dispatch("a"));
    expect(get(board, "a")).not.toHaveProperty("place");
    expect(board).not.toHaveProperty("shared");
  });
  it("follows the plan as it was last changed, and moves nothing that runs", () => {
    const light = as(lead, needing(heavy), T.task("a"), T.complete);
    expect(get(light, "a")).not.toHaveProperty("heavy");
    expect(T.refusal(light, lead, T.dispatch("a"))).toBeUndefined();
    const running = as(lead, light, ...T.launch("a"));
    expect(T.refusal(running, lead, T.task("a", "one", [], heavy))).toMatch(/Only work that has not/);
  });
});

describe("a task that needs a system", () => {
  const full = [machine("studio", "overloaded", "darwin"), own("free")];
  const room = [machine("studio", "free", "darwin"), own("free")];
  const pushed = { pushed: { branch: "foreman/release-lead/plan", commit: T.sha } };
  const offers = (board: Board, now = noon) => todo(board, now).map((item) => JSON.stringify(item));
  const start = JSON.stringify({ do: "dispatch", taskId: "a", attempt: 0 });
  const looked = (board: Board, minutes: number, rows: Machine[], more = {}) =>
    T.at(after(minutes))(lead, board, dispatchTo("a", rows, more));

  it("waits while the machines that have it are full, holds no agent and lets the rest go on", () => {
    const waits = as(lead, needing(mac, {}), dispatchTo("a", full, {}));
    const view = survey(waits, noon);
    expect(get(waits, "a")).toMatchObject({ attempt: 0, progress: { is: "todo" } });
    expect([view.state(get(waits, "a")), view.brief(get(waits, "a"))]).toEqual([
      "todo",
      "waits for a free macOS machine",
    ]);
    expect(view.busy).toEqual([]);
    expect(offers(waits)).not.toContain(start);
    // b starts, and so does the next stage's y. Only z needs a.
    const on = as(lead, waits, ...T.finish("b"));
    expect(ready(on, noon).map(({ id }) => id)).toContain("y");
    expect(ready(on, noon).map(({ id }) => id)).not.toContain("z");
    const phone = screenView({ screenId: "task", parameters: { task: "a" } }, waits, noon);
    expect(JSON.stringify(phone)).toContain("Waits for a free macOS machine.");
  });
  it("asks T3 for one turn to look again, and starts when a machine has room", () => {
    const waits = as(lead, needing(mac, {}), dispatchTo("a", full, {}));
    const look = { do: "look-again", at: after(3) } as const;
    expect(todo(waits, noon)).toContainEqual(look);
    const asked = as(lead, waits, { type: "scheduled", at: look.at, receipt: "s1" });
    expect(todo(asked, noon)).not.toContainEqual(look);
    expect(offers(asked, after(2))).not.toContain(start);
    expect(offers(asked, after(3))).toContain(start);
    const going = looked(asked, 3, room, pushed);
    expect(get(going, "a")).toMatchObject({ attempt: 1, place: { machine: { label: "studio" } } });
    expect(get(going, "a").place).not.toHaveProperty("waits");
  });
  it("looks less often the longer it takes, and writes that down once", () => {
    let board = as(lead, needing(mac, {}), dispatchTo("a", full, {}));
    const { length } = board.history;
    const gaps: number[] = [];
    for (let minutes = 0; minutes < 200; ) {
      const next = (Date.parse(get(board, "a").place!.waits!.again) - Date.parse(noon)) / 60_000;
      gaps.push(next - minutes);
      board = looked(board, next, full);
      minutes = next;
    }
    expect(gaps.slice(0, 6)).toEqual([3, 3, 6, 12, 24, 30]);
    expect(Math.max(...gaps)).toBe(30);
    expect(board.history).toHaveLength(length);
  });
  it("looks in one turn for all that wait, and at once when a worker ends", () => {
    const both = as(lead, needing(mac), dispatchTo("a", full, {}));
    const asked = as(lead, both, { type: "scheduled", at: after(3), receipt: "s1" });
    const two = T.at(after(1))(lead, asked, dispatchTo("b", full, {}));
    expect(get(two, "b").place?.waits?.again).toBe(after(3));
    const other = T.at(after(1))(lead, two, T.task("x"), T.complete, ...T.launch("x"), T.report("x"));
    expect(offers(other, after(1))).toContain(start);
  });
  it("asks for a turn of its own after the plan moved to another thread", () => {
    const waits = as(lead, needing(mac, {}), dispatchTo("a", full, {}));
    const asked = as(lead, waits, { type: "scheduled", at: after(3), receipt: "s1" });
    expect(todo(as(undefined, T.ended(asked), T.go("next")), noon)).toContainEqual({
      ...{ do: "look-again", at: after(3) },
    });
  });
  it("knows a machine that fell silent by what it said before", () => {
    const silent = { environmentId: "studio", label: "studio", verdict: "unknown" };
    const known = as(lead, needing(mac, {}), dispatchTo("a", full, {}));
    expect(get(looked(known, 3, [own("free"), silent]), "a").place?.waits).toBeDefined();
    const never = as(lead, needing(mac, {}), dispatchTo("a", [own("free"), silent], {}));
    expect(get(never, "a").place?.reason).toMatch(/studio did not answer, so its system is not known/);
  });

  const none = "No macOS machine is linked. Link one, or change what this task needs.";
  it("needs the person when no machine has it, and the rest goes on", () => {
    const lost = as(lead, needing(mac, {}), dispatchTo("a", [own("free")], {}));
    expect(todo(lost, noon)).toContainEqual({ do: "ask", taskId: "a", attempt: 0, question: none });
    expect(T.refusal(lost, lead, dispatchTo("a", room, pushed))).toMatch(/waits for the user/);
    const asked = as(lead, lost, T.ask("a", none));
    expect(survey(asked, noon).state(get(asked, "a"))).toBe("asks");
    expect(ready(as(lead, asked, ...T.finish("b")), noon).map(({ id }) => id)).toEqual(["y"]);
    // They linked one. The worker reads nothing of this.
    const back = as(lead, asked, T.answered("a", "Look again"));
    expect(todo(back, noon)).toContainEqual({ do: "act", taskId: "a", attempt: 0 });
    const sent = as(lead, back, dispatchTo("a", room, pushed));
    expect(get(sent, "a").place?.machine?.label).toBe("studio");
    expect(requestFor(sent, T.dispatch("a"))!.args.task).not.toContain("Look again");
    // Still none: it asks again.
    expect(todo(as(lead, back, dispatchTo("a", [own("free")], {})), noon)).toContainEqual({
      ...{ do: "ask", taskId: "a", attempt: 0, question: none },
    });
    // They chose another way, or closed the question.
    const changed = as(lead, back, T.task("a"), T.complete);
    expect(get(changed, "a")).not.toHaveProperty("asked");
    expect(offers(changed)).toContain(start);
    const closed = hear(asked, lead, new Map([["q-a", { is: "dismissed", byPerson: true }]]), noon)!;
    expect(todo(closed, noon)).toContainEqual({ do: "act", taskId: "a", attempt: 0 });
  });
  it("needs the person without the plugin, without a shared remote, and when its machine cannot do it", () => {
    const reason = (rows: Machine[], more = {}) =>
      get(as(lead, needing(mac, {}), dispatchTo("a", rows, more)), "a").place;
    expect(reason([])).toMatchObject({ missing: true, reason: expect.stringMatching(/plugin is not installed/) });
    expect(reason(room, { unshared: "There is no remote." })).toMatchObject({
      ...{ missing: true, reason: expect.stringMatching(/^studio cannot get the code: There is no remote\./) },
    });
    const unfit = { ...machine("studio", "free", "darwin"), unfit: "It has no project for this" };
    expect(reason([unfit, own("free")])).toMatchObject({
      ...{ missing: true, reason: expect.stringMatching(/^studio cannot do this task: It has no project for this\. Fix/) },
    });
  });
  it("never starts on another system, whatever the machines say", () => {
    for (const verdict of ["free", "busy", "overloaded", "unknown"])
      for (const os of ["linux", "win32", "darwin"])
        for (const mine of ["linux", "darwin"]) {
          const rows = [machine("big", verdict, os), own("free", mine)];
          const a = get(as(lead, needing({ ...mac, ...heavy }, {}), dispatchTo("a", rows, pushed)), "a");
          const on = a.progress.is === "todo" ? undefined : a.place?.machine ? os : mine;
          expect([undefined, "darwin"], `${verdict} ${os} ${mine}`).toContain(on);
        }
  });
});

describe("a worker elsewhere", () => {
  const rows = [machine("big", "free"), own("busy")];
  const sent = as(lead, needing(heavy), dispatchTo("a", rows));
  const order = requestFor(sent, T.dispatch("a"))!;

  it("is told where the code is and the only branch that it may push", () => {
    expect(order.args).toMatchObject({ isolation: "worktree", target: { environmentId: "big" } });
    for (const line of [
      "git fetch origin foreman/release-lead/plan",
      `git switch -c foreman/release-lead/a-1 ${T.sha}`,
      "git push origin foreman/release-lead/a-1",
      "never with force",
    ])
      expect(order.args.task).toContain(line);
  });
  it("gets the same orders when the launch is repeated, also under a new title", () => {
    const named = as(lead, sent, { type: "configure", title: "Other", capacity: 2 });
    const again = as(lead, named, T.dispatch("a"));
    expect(requestFor(again, T.dispatch("a"))).toEqual(order);
    const next = as(lead, again, dispatchTo("b", rows));
    expect(get(next, "b").place?.machine?.branch).toBe("foreman/release-lead/b-1");
  });
  it("gets a checkout for reading too, and pushes nothing", () => {
    const reads = as(lead, needing({ ...heavy, readOnly: true }), dispatchTo("a", rows));
    const { args } = requestFor(reads, T.dispatch("a"))!;
    expect(args.isolation).toBe("worktree");
    expect(args.task).toContain(`git switch --detach ${T.sha}`);
    expect(args.task).not.toContain("git push");
  });
  it("counts only where the board sent it", () => {
    expect(T.refusal(sent, lead, T.link("a"))).toMatch(/was to run on big/);
    expect(T.refusal(sent, lead, linkTo("other", "a"))).toMatch(/was to run on big/);
    expect(is(as(lead, sent, linkTo("big", "a")), "a")).toBe("working");
    const local = as(lead, going, T.dispatch("a"));
    expect(T.refusal(local, lead, linkTo("big", "a"))).toMatch(/was to run here/);
    expect(is(as(lead, local, linkTo(here, "a")), "a")).toBe("working");
  });
  it("is checked from its branch", () => {
    const back = as(lead, sent, linkTo("big", "a"), T.report("a"));
    expect(standing(back, noon)).toContain("the branch foreman/release-lead/a-1 on origin");
  });
  it("is done again like any other when its machine is lost, and its late result counts for nothing", () => {
    const working = as(lead, sent, linkTo("big", "a"));
    expect(standing(working, noon)).toMatch(/a on big\. Call t3_environment_links.*task_cancel.*redo/);
    const lost = as(lead, working, T.redo("a", 1, "big stopped answering."));
    expect(get(lost, "a")).not.toHaveProperty("place");
    expect(get(lost, "a")).not.toHaveProperty("sentBack");
    expect(todo(lost, noon)).toContainEqual({ do: "dispatch", taskId: "a", attempt: 1 });
    const again = as(lead, lost, dispatchTo("a", [own("busy"), machine("big", "unknown")]));
    expect(get(again, "a")).toMatchObject({ attempt: 2, progress: { is: "starting" } });
    expect(get(again, "a").place?.machine).toBeUndefined();
    const late = as(lead, again, T.report("a", 1));
    expect(is(late, "a")).toBe("starting");
    expect(T.refusal(late, lead, T.accept("a", 1))).toMatch(/is over/);
    // T3 ends the task itself when the link expires. That shows here like the end of any worker.
    const run = { threadId: lead, endedAt: after(1), status: "completed" } as const;
    const expired = runEnded(working, { ...run, over: new Set(["a-1"]) }, after(1))!;
    expect(todo(expired, after(1))).toContainEqual({ do: "report", taskId: "a", attempt: 1 });
  });
  it("is noticed when it ends after the plan moved to another thread", () => {
    const moved = as(undefined, T.ended(as(lead, sent, linkTo("big", "a"))), T.go("next"));
    const run = { threadId: lead, endedAt: after(1), status: "completed" } as const;
    const heard = afterRun(moved, { ...run, over: new Set(["a-1"]) }, after(1), 9);
    expect(heard && todo(heard.board, after(1))).toContainEqual({ do: "report", taskId: "a", attempt: 1 });
    expect(heard?.wakes.map(({ threadId }) => String(threadId))).toEqual(["next"]);
  });
  it("is checked again here once its commits are in, and its branch is gone", () => {
    const plan = [T.task("z", "two", ["a"], heavy), T.complete, ...T.finish("a"), ...T.finish("b")];
    const done = as(lead, going, ...plan, dispatchTo("z", rows), linkTo("big", "z"), T.report("z"), T.accept("z"));
    const again = as(lead, T.as(undefined, done, T.redo("a")), ...T.finish("a", 2));
    expect(is(again, "z")).toBe("reported");
    expect(standing(again, noon)).not.toContain("foreman/");
  });
  it("gets a branch that no dropped task used, and the one that was pushed before a new title", () => {
    const dropped = as(lead, sent, dispatchTo("b", rows), linkTo("big", "b"), T.report("b"), {
      ...{ type: "drop", taskId: "b", reason: "No." },
    });
    const anew = as(lead, dropped, T.task("b", "one", [], heavy), T.complete, dispatchTo("b", rows));
    expect(get(anew, "b").place?.machine?.branch).toBe("foreman/release-lead/b-2");
    const titled = as(lead, needing(heavy), { type: "configure", title: "New", capacity: 2 });
    expect(as(lead, titled, dispatchTo("a", rows)).shared).toBe("foreman/release-lead");
  });
  it("is named on its card, in its slot, in the details and on the phone", () => {
    const board: Board = as(lead, sent, linkTo("big", "a"));
    const view = survey(board, noon);
    const a = get(board, "a");
    expect(view.who(a)).toBe("Ada on big");
    expect(view.who(get(board, "b"))).toBe("");
    expect(slots(view).map((slot) => slot.is)).toEqual(["working", "next", "free"]);
    // Two here, and the one at work elsewhere.
    expect([view.busy.length, view.most]).toEqual([1, 3]);
    const phone = JSON.stringify(
      screenView({ screenId: "task", parameters: { task: "a" } }, board, noon),
    );
    expect(phone).toContain("Ada on big");
    expect(phone).toContain("big. The task is heavy, and this machine is busy.");
    const home = screenView({ screenId: "map", parameters: {} }, board, noon);
    expect(JSON.stringify(home)).toContain("Ada on big");
  });
  it("keeps the machine's name whole on the narrowest card", () => {
    const at = { environmentId: "u", label: "ubuntu-main", branch: "b", from: { branch: "p", commit: T.sha } };
    const tasks = board16.tasks.map((one) =>
      one.id === "replay" ? { ...one, place: { reason: "Busy.", machine: at } } : one,
    );
    for (const width of [320, 390, 900, 1100, 1180]) {
      const graph = layoutGraph(survey({ ...board16, tasks }, noon), { width, measure: fixed });
      const card = graph.cards.find(({ id }) => id === "replay")!;
      const words = card.text.find(({ role }) => role === "agent")!;
      expect(words, `${width} px: ${words.lines.join(" | ")}`).toMatchObject({ cut: false });
    }
  });
  it("leaves the agents here to other work", () => {
    const both = as(lead, sent, linkTo("big", "a"), dispatchTo("b", rows));
    expect(survey(both, noon).most).toBe(4);
    const more = as(lead, both, T.task("c"), T.task("d"), T.task("e"), T.complete);
    expect(ready(more, noon).map(({ id }) => id)).toEqual(["c", "d"]);
  });
});

it("has the planner write needs, never machines, and the coordinator push nothing else", () => {
  expect(skills.plan).toMatch(/system:"macos".*heavy:true.*Never name a machine/);
  for (const rule of ["machine_load", "Never use force", "remoteChild", "git push origin --delete", "Do not wait for the machine"])
    expect(guide).toContain(rule);
});
