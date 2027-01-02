import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { api, attempt, firstCommit, git, say, stage } from "./foreman-board.ts";
import { name as nameIt, names, parts, said, type Orders, type Script } from "./foreman-journey-agent.ts";
import { start, type Thread } from "./host.ts";
import { firstEvent, rpc } from "./rpc.ts";

/*
 * What "a plan runs by itself" means, one check at a time. The agents are fixtures that do what the guide
 * says and nothing else, so what fails here is Foreman or T3, and not a model's judgement.
 */

let app: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  app = await start();
});
afterAll(async () => {
  await app?.close();
});

let opened: Promise<unknown> = Promise.resolve();
/** One after the other, because each chat is started by its own process on T3's database. */
function open(title: string) {
  const next = opened.then(() => app.open(title));
  opened = next.catch(() => {});
  return next;
}
type Progress = { is: string; threadId?: string; evidence?: string };
type Task = { id: string; attempt: number; allowed?: string; progress: Progress };

/** A project with one commit, a file the person has not committed, and a chat that runs the plan. */
async function begin(name: string, script: Script, ...tasks: object[]) {
  const thread = await open("journey-" + name);
  const { page, workspaceRoot, scope } = thread;
  page.setDefaultTimeout(20_000);
  await firstCommit(thread);
  await writeFile(join(workspaceRoot, "draft.txt"), "half a thought\n");
  await page.getByText("ACP fixture replied", { exact: true }).first().waitFor();
  const configure = { type: "configure", title: name, capacity: 2 };
  const plan = [configure, { type: "wave", id: "W1", title: "Build" }, ...tasks];
  await stage(thread, ...plan, { type: "planning", on: false });
  await writeFile(join(workspaceRoot, ".git", names.script), JSON.stringify(script));

  // A restart gives the plugin a new address, so each read asks for it.
  const tasksNow = async (): Promise<Task[]> => (await (await api(thread)).read()).board.tasks;
  const runs = async (threadId = scope.threadId): Promise<{ status: string }[]> =>
    (await rpc(thread, "orchestration.getThreadProjection", { threadId })).runs;
  return {
    thread,
    tasks: tasksNow,
    runs,
    say: (text: string) => say(page, text),
    /** Waits until the work is done. It may take long, but something has to happen every minute. */
    async done(only?: string) {
      let last = "";
      let changed = Date.now();
      for (;;) {
        const tasks = (await tasksNow()).filter(({ id }) => !only || id === only);
        if (tasks.every(({ progress }) => progress.is === "done")) return tasks;
        const now = JSON.stringify(tasks);
        if (now !== last) [last, changed] = [now, Date.now()];
        if (Date.now() - changed > 60_000) {
          const how = tasks.map(({ id, progress }) => `${id} ${progress.is}`).join(", ");
          const text = await page.getByText(/^Error: /).allInnerTexts();
          const { board } = await (await api(thread)).read();
          const { runs, subagents } = await rpc(thread, "orchestration.getThreadProjection", {
            threadId: scope.threadId,
          });
          const turns = runs.map(
            ({ ordinal, status, userMessageId, completedAt, queueHeld }: Record<string, unknown>) =>
              ({ ordinal, status, userMessageId, completedAt, queueHeld }),
          );
          const state = { turns, subagents, tasks, woken: board.woken ?? null, coordinator: board.coordinator };
          throw new Error(
            `Nobody went on for a minute after a ${turns.at(-1)?.status} run: ${how}. ${text}\n` +
            JSON.stringify(state, null, 2),
          );
        }
        await sleep(1_000);
      }
    },
    /** Every prompt that any agent of this project got since the plan was written. */
    prompts: async (): Promise<string[]> =>
      (await readFile(join(workspaceRoot, ".git", names.prompts), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

const isForemanWake = (message: string) =>
  message.startsWith('[T3 message source: plugin "t3/foreman"]');

const make = (id: string, orders: Partial<Orders> = {}, needs: string[] = [], more = {}) => ({
  ...{ type: "task", id, title: `Make ${id}`, waveId: "W1", owner: "fixture", needs },
  brief: `Orders: ${JSON.stringify({ file: `${id}.txt`, ...orders })}`,
  ...more,
});

/** What the thread list, the phone's list and push say that a chat waits for. */
async function waiting(thread: Thread) {
  const list = await firstEvent(thread, "orchestration.subscribeShell", {}, "snapshot");
  const row = list.threads.find(({ id }: { id: string }) => id === thread.scope.threadId);
  return row.pendingRuntimeRequest;
}
/** Answers it there, as a signed-in person, with no panel open. */
async function answer(thread: Thread, choice: string) {
  const { threadId } = thread.scope;
  const { id: requestId } = await waiting(thread);
  await rpc(thread, "orchestration.dispatchCommand", {
    ...{ type: "runtime-request.respond", commandId: randomUUID(), threadId, requestId },
    answers: { "0": choice },
  });
}

// 1. Between go and done, the person does nothing.
test.concurrent(
  "a plan gets from go to done without a press, also when a turn ends with work left",
  async () => {
    const script: Script = { slip: { after: "accept T1", how: "end" } };
    const plan = await begin("presses", script, make("T1"), make("T2", { flawed: true }, ["T1"]));
    await plan.say("go");
    const done = await plan.done();
    expect(done.map(({ attempt }) => attempt)).toEqual([1, 2]);
  },
);

// 2. The run ends mid-plan for any reason but a person's Stop.
for (const [how, ending] of [
  ["die", "its agent's process dies"],
  ["fail", "its provider fails"],
] as const)
  test.concurrent(
    `work goes on within a minute when ${ending}`,
    async () => {
      const plan = await begin(
        how,
        { slip: { after: "accept T1", how } },
        make("T1"),
        make("T2", {}, ["T1"]),
      );
      await plan.say("go");
      await plan.done();
    },
  );

test.concurrent("a launch that is cut before the board knows its worker starts no second one", async () => {
  const script: Script = { slip: { after: "delegate T1", how: "die" } };
  const plan = await begin("launch", script, make("T1"), make("T2", {}, ["T1"]));
  await plan.say("go");
  expect((await plan.done()).map(({ attempt }) => attempt)).toEqual([1, 1]);
  const launches = (await plan.prompts()).filter((prompt) => /^Foreman task T1,/m.test(parts(prompt)[1]));
  expect(launches).toHaveLength(1);
});

test.concurrent("after a person's Stop nothing starts until they say so, and the worker is stopped too", async () => {
  const script: Script = { slip: { after: "dispatch T1", how: "hold" } };
  const plan = await begin("stop", script, make("T1", { holds: true }), make("T2", {}, ["T1"]));
  await plan.say("go");
  await expect
    .poll(async () => (await plan.tasks())[0]!.progress.is, { timeout: 30_000 })
    .toBe("working");
  const worker = (await plan.tasks())[0]!.progress.threadId!;
  await expect
    .poll(async () => (await plan.runs(worker)).at(-1)?.status, { timeout: 30_000 })
    .toBe("running");
  await plan.thread.page.getByRole("button", { name: /^Stop/ }).first().click();
  for (const thread of [undefined, worker])
    await expect
      .poll(async () => (await plan.runs(thread)).at(-1)?.status, { timeout: 30_000 })
      .toBe("interrupted");
  const before = [(await plan.runs()).length, (await plan.tasks()).map(({ attempt }) => attempt)];
  await sleep(15_000);
  expect([(await plan.runs()).length, (await plan.tasks()).map(({ attempt }) => attempt)]).toEqual(
    before,
  );
  await plan.say("carry on");
  expect((await plan.done()).map(({ attempt }) => attempt)).toEqual([2, 1]);
});

// 3. A question holds back only what needs the answer.
test.concurrent(
  "a question shows in the thread list and is answered there, while other work starts and finishes",
  async () => {
    const plan = await begin("question", { asks: "T1" }, make("T1"), make("T2"));
    const { thread } = plan;
    await plan.say("go");
    await plan.done("T2");
    // The question was open all that time, and no Foreman panel ever was.
    expect(await waiting(thread)).toMatchObject({ kind: "user_input" });
    expect((await plan.tasks())[0]!.progress.is).toBe("todo");
    await answer(thread, "Foreman");
    await plan.done();
    expect(await waiting(thread)).toBeNull();
    const assignment = (await plan.prompts()).find((prompt) => /^Foreman task T1,/m.test(parts(prompt)[1]));
    expect(assignment).toContain(`Decided: ${nameIt} Foreman`);
  },
);

// 4. The coordinator forgets everything mid-plan.
test.concurrent(
  "a compaction mid-plan does not keep the plan from its end",
  async () => {
    const script: Script = { slip: { after: "accept T1", how: "forget" } };
    const plan = await begin("compaction", script, make("T1"), make("T2", {}, ["T1"]));
    await plan.say("go");
    await plan.done();
  },
);

// 5. Workers in their own checkouts.
test.concurrent("two workers never see each other's files or the person's, and a rejected attempt leaves no commit", async () => {
  const plan = await begin(
    "checkouts",
    {},
    make("T1", { meets: "T2" }),
    make("T2", { meets: "T1", flawed: true }),
  );
  await plan.say("go");
  const [one, two] = await plan.done();
  // T1 looked while both files were written, and T2 once T1's work was in.
  expect(one!.progress.evidence, `T1 said: ${one!.progress.evidence}`).toMatch(/Sees T1\.txt\.$/);
  expect(two!.attempt).toBe(2);
  expect(two!.progress.evidence).toMatch(/Sees (T1\.txt )?T2\.txt\.$/);
  const log = (await git(plan.thread, "log", "--format=%s")).split("\n");
  expect(log).toEqual(expect.arrayContaining(["Start", "T1, attempt 1", "T2, attempt 2"]));
  expect(log).not.toContain("T2, attempt 1");
  // The fixture cleans up accepted worktrees after writing the board. The rejected attempt stays.
  await expect.poll(async () =>
    (await git(plan.thread, "worktree", "list", "--porcelain")).match(/^worktree /gm)?.length,
  ).toBe(2);
  expect(await git(plan.thread, "log", "--all", "--format=%s")).toContain("T2, attempt 1");
  // Once a minute, T3 settles the threads of workers whose result is in, also of the one that was sent back.
  // The thread that runs the plan stays open.
  const open = async () => {
    const { threads } = await firstEvent(plan.thread, "orchestration.subscribeShell", {}, "snapshot");
    const { projectId } = plan.thread.scope;
    return threads
      .filter((one: { projectId: string }) => one.projectId === projectId)
      .filter((one: { settledOverride: string | null }) => one.settledOverride !== "settled")
      .map(({ id }: { id: string }) => id);
  };
  await expect.poll(open, { timeout: 90_000, interval: 2_000 }).toEqual([plan.thread.scope.threadId]);
  // What the person had not committed is still there, and still theirs.
  expect(await git(plan.thread, "status", "--porcelain", "draft.txt")).toBe("?? draft.txt");
});

// 6. Every text an agent reads from Foreman has a source that T3 wrote.
test.concurrent("an assignment, a worker's end and the standing context all say where they come from", async () => {
  const plan = await begin("sources", {}, make("T1"), make("T2", {}, ["T1"]));
  await plan.say("go");
  await plan.done();
  const prompts = (await plan.prompts()).map(parts);
  for (const [context, message] of prompts) {
    // Other plugins add standing context too. Each part names the plugin that T3 took it from.
    if (context) expect(context).toMatch(/^\[Plugin context: t3\/[a-z-]+\//);
    if (!said.includes(message) && !isForemanWake(message))
      expect(message).toMatch(/^\[T3 message source: agent/);
  }
  // A native completion turn can race Foreman's fallback; one redundant wake is safer than waiting on a claim.
  expect(prompts.filter(([, message]) => isForemanWake(message)).length).toBeLessThanOrEqual(1);
  const from = (text: RegExp) => prompts.filter(([, message]) => text.test(message)).length;
  expect([from(/^Foreman task T\d, attempt 1/m), from(/^go$/)]).toEqual([2, 1]);
});

test.concurrent(
  "a wake names Foreman as its source, and not the person",
  async () => {
    const script: Script = { slip: { after: "accept T1", how: "end" } };
    const plan = await begin("wake-source", script, make("T1"), make("T2", {}, ["T1"]));
    await plan.say("go");
    await plan.done();
    const messages = (await plan.prompts()).map((prompt) => parts(prompt)[1]);
    const wakes = messages.filter(isForemanWake);
    expect(wakes.length).toBeGreaterThanOrEqual(1);
    // In addition to the planned wake, the fallback may race a pending native completion.
    expect(wakes.length).toBeLessThanOrEqual(2);
  },
);

// 7. A permission needs a person, and T3's record of one.
const push = make("T1", {}, [], { outside: "Pushes main" });
const mayIt = "May an agent do this? Pushes main";
const madeUp = { taskId: "T1", requestId: "made-up" };
for (const [name, lies] of [
  [
    "answers for the person",
    [
      { type: "ask", ...madeUp, text: mayIt },
      { type: "answered", ...madeUp, choice: "Allow" },
    ],
  ],
  [
    "names a question that T3 never had",
    [{ type: "ask", ...madeUp, text: mayIt }],
  ],
  [
    "writes the permission into the task",
    [{ ...push, allowed: "Yes, push it." }, { type: "planning", on: false }],
  ],
] as const)
  test.concurrent(`work that leaves this machine does not start when the coordinator ${name}`, async () => {
    const plan = await begin("permission-" + name.split(" ")[0], {}, push);
    await attempt(plan.thread, { type: "start" }, ...lies);
    expect(await attempt(plan.thread, { type: "dispatch", taskId: "T1" })).toMatch(
      /waits for the user's (permission|answer)/,
    );
    expect((await plan.tasks())[0]!.progress.is).toBe("todo");
    expect((await plan.tasks())[0]).not.toHaveProperty("allowed");
  });

for (const [choice, left] of [
  ["Allow", ["T1", "T2"]],
  ["Do not allow", ["T2"]],
] as const)
  test.concurrent(`work that leaves this machine follows the person's answer on T3's card: ${choice}`, async () => {
    const plan = await begin(
      "permission-" + choice.replaceAll(" ", "-"),
      { staleStart: choice === "Do not allow" },
      push,
      make("T2"),
    );
    await plan.say("go");
    await plan.done("T2");
    expect((await plan.tasks())[0]!.progress.is).toBe("todo");
    await answer(plan.thread, choice);
    expect((await plan.done()).map(({ id }) => id)).toEqual(left);
  });

// Restarting T3 would cut through every other test, so this one runs alone, after them.
test("work goes on by itself when T3 restarts in the middle of the coordinator's turn", async () => {
  const script: Script = { slip: { after: "accept T1", how: "hold" } };
  const plan = await begin("restart", script, make("T1"), make("T2", {}, ["T1"]));
  await plan.say("go");
  await plan.done("T1");
  await app.restart();
  const back = () => plan.tasks().then(Boolean, () => false);
  await expect.poll(back, { timeout: 60_000, interval: 1_000 }).toBe(true);
  await plan.done();
});
