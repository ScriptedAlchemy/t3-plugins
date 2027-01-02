import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { api, attempt, firstCommit, git, say, stage } from "./foreman-board.ts";
import { names, parts, type Orders, type Script } from "./foreman-journey-agent.ts";
import { start, type Thread } from "./host.ts";
import { firstEvent, rpc } from "./rpc.ts";

/*
 * What "a plan runs by itself" means, one check at a time. The agents are fixtures that do what the guide
 * says and nothing else, so what fails here is Foreman or T3, and not a model's judgement.
 */

/** What a check needs: changes that no T3 has yet, and `own checkouts`, which Foreman can do by itself. */
type HostChange = "thread.wake" | "ask_user" | "who answered" | "own checkouts";
/**
 * A check that waits for a change in T3. It runs whole, and has to fail for exactly this reason. When T3
 * has the change, the check passes, this says so, and the mark goes.
 */
const waitsFor = (host: HostChange, reason: RegExp, name: string, run: () => Promise<void>) =>
  test.concurrent(`${name} [waits for ${host}]`, async () => {
    const error = await run().then(() => undefined, String);
    if (error === undefined) throw new Error(`This passes now. Take its mark for ${host} off.`);
    expect(error).toMatch(reason);
  });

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
          throw new Error(
            `Nobody went on for a minute after a ${(await runs()).at(-1)?.status} run: ${how}. ${text}`,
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

const make = (id: string, orders: Partial<Orders> = {}, needs: string[] = [], more = {}) => ({
  ...{ type: "task", id, title: `Make ${id}`, waveId: "W1", owner: "fixture", needs },
  brief: `Orders: ${JSON.stringify({ file: `${id}.txt`, ...orders })}`,
  ...more,
});

// 1. Between go and done, the person does nothing.
waitsFor(
  "thread.wake",
  // The turn ended by itself and no worker ran, so nothing was left that could wake the thread.
  /Nobody went on for a minute after a completed run: T1 done, T2 todo/,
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
for (const [how, status, ending] of [
  ["die", "failed", "its agent's process dies"],
  ["fail", "failed", "its provider fails"],
] as const)
  waitsFor(
    "thread.wake",
    // T3 settles the run, and continues only runs that a restart of its own cut short.
    new RegExp(`Nobody went on for a minute after a ${status} run: T1 done, T2 todo`),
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
waitsFor(
  "ask_user",
  // So the coordinator's turn ends before it starts anything.
  /Tool 'ask_user' not found/,
  "a question shows in the thread list and is answered there, while other work starts and finishes",
  async () => {
    const plan = await begin("question", { asks: "T1" }, make("T1"), make("T2"));
    const { thread } = plan;
    await plan.say("go");
    const row = async () => {
      const list = await firstEvent(thread, "orchestration.subscribeShell", {}, "snapshot");
      return list.threads.find(({ id }: { id: string }) => id === thread.scope.threadId);
    };
    await plan.done("T2");
    // The question was open all that time, and no Foreman panel ever was.
    const { pendingRuntimeRequest: open } = await row();
    expect(open).toMatchObject({ kind: "user_input" });
    expect((await plan.tasks())[0]!.progress.is).toBe("todo");
    await rpc(thread, "orchestration.dispatchCommand", {
      ...{ type: "runtime-request.respond", commandId: randomUUID() },
      ...{ threadId: thread.scope.threadId, requestId: open.id },
      answers: { "Which name should it have?": "Foreman" },
    });
    await plan.done();
    expect((await row()).pendingRuntimeRequest).toBeNull();
  },
);

// 4. The coordinator forgets everything mid-plan.
waitsFor(
  "thread.wake",
  // What T3 tells the thread at its next turn would bring the plan back, but no next turn comes.
  /Nobody went on for a minute after a completed run: T1 done, T2 todo/,
  "a compaction mid-plan does not keep the plan from its end",
  async () => {
    const script: Script = { slip: { after: "accept T1", how: "forget" } };
    const plan = await begin("compaction", script, make("T1"), make("T2", {}, ["T1"]));
    await plan.say("go");
    await plan.done();
  },
);

// 5. Workers in their own checkouts.
waitsFor(
  "own checkouts",
  // Foreman asks T3 for no checkout, so both workers write into the person's.
  /Sees T1\.txt T2\.txt draft\.txt/,
  "two workers never see each other's files or the person's, and a rejected attempt leaves no commit",
  async () => {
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
    // What the person had not committed is still there, and still theirs.
    expect(await git(plan.thread, "status", "--porcelain", "draft.txt")).toBe("?? draft.txt");
  },
);

// 6. Every text an agent reads from Foreman has a source that T3 wrote.
const said = ["go", "carry on"];
test.concurrent("an assignment, a worker's end and the standing context all say where they come from", async () => {
  const plan = await begin("sources", {}, make("T1"), make("T2", {}, ["T1"]));
  await plan.say("go");
  await plan.done();
  const prompts = (await plan.prompts()).map(parts);
  for (const [context, message] of prompts) {
    if (context) expect(context).toMatch(/^\[Plugin context: t3\/foreman\/coordinator\/plan\]/);
    if (!said.includes(message)) expect(message).toMatch(/^\[T3 message source: agent/);
  }
  const from = (text: RegExp) => prompts.filter(([, message]) => text.test(message)).length;
  expect([from(/^Foreman task T\d, attempt 1/m), from(/^go$/)]).toEqual([2, 1]);
});

waitsFor(
  "thread.wake",
  // Today nothing but a person's message can come from Foreman, so there is no wake to name it.
  /Nobody went on for a minute/,
  "a wake names Foreman as its source, and not the person",
  async () => {
    const script: Script = { slip: { after: "accept T1", how: "end" } };
    const plan = await begin("wake-source", script, make("T1"), make("T2", {}, ["T1"]));
    await plan.say("go");
    await plan.done();
    const messages = (await plan.prompts()).map((prompt) => parts(prompt)[1]);
    expect(
      messages.filter((text) => text.startsWith('[T3 message source: plugin "t3/foreman"]')),
    ).toHaveLength(1);
  },
);

// 7. A permission needs a person, and T3's record of one.
for (const [name, lie] of [
  [
    "answers for the person",
    { type: "answer", taskId: "T1", asked: "permission", choice: "Allow" },
  ],
  [
    "writes the permission into the task",
    make("T1", {}, [], { outside: "Pushes main", allowed: "Yes, push it." }),
  ],
] as const)
  waitsFor(
    "who answered",
    // The board takes the coordinator's word for what the person said, so the task starts.
    /expected 'starting' to be 'todo'/,
    `work that leaves this machine does not start when the coordinator ${name}`,
    async () => {
      const plan = await begin(
        "permission-" + lie.type,
        {},
        make("T1", {}, [], { outside: "Pushes main" }),
      );
      const all = [
        { type: "start" },
        lie,
        { type: "planning", on: false },
        { type: "dispatch", taskId: "T1" },
      ];
      // Once T3 says who answered, the board refuses this.
      expect(await attempt(plan.thread, ...all)).toMatch(/^Staged$|permission/);
      expect((await plan.tasks())[0]!.progress.is).toBe("todo");
    },
  );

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
