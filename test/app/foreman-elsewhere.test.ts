import { afterAll, beforeAll, expect, test } from "@rstest/core";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { api, git } from "./foreman-board.ts";
import { names, parts, type Script } from "./foreman-journey-agent.ts";
import { answer, make, planner, waiting } from "./foreman-plan.ts";
import { start } from "./host.ts";

/*
 * A plan on one T3 server whose workers may run on another, linked one. Both run on this computer, so the
 * test says how loaded each is and which system it has. Everything else is real: the link, the Machines
 * plugin's answer, the remote that both share, and the thread that T3 starts there.
 */

type Host = Awaited<ReturnType<typeof start>>;
let here: Host;
let there: Host;
let remotes: string;
beforeAll(async () => {
  [here, there] = await Promise.all([start(), start()]);
  remotes = await realpath(await mkdtemp(join(tmpdir(), "remotes-")));
  const { credential } = JSON.parse(await there.cli("auth", "pairing", "create", "--json"));
  await here.cli("environment", "link", there.origin, "--pairing-code", credential, "--access", "full-access");
});
afterAll(async () => {
  await Promise.all([here?.close(), there?.close()]);
  if (remotes) await rm(remotes, { recursive: true, force: true });
});

const begin = planner(() => here);
let opened: Promise<unknown> = Promise.resolve();
/** One after the other there too, because each chat is started by its own process on T3's database. */
function openThere(title: string, files: Record<string, string>) {
  const next = opened.then(() => there.open(title, files));
  opened = next.catch(() => {});
  return next;
}
/** Both machines know the repository by its address on GitHub, and Git finds it in a folder. */
const clone = (bare: string, name: string) => ({
  ".git/HEAD": "ref: refs/heads/main\n",
  ".git/config": `[core]
	repositoryformatversion = 0
	bare = false
[remote "origin"]
	url = https://github.com/fixture/${name}.git
	fetch = +refs/heads/*:refs/remotes/origin/*
[url "${bare}"]
	insteadOf = https://github.com/fixture/${name}.git
[user]
	name = Person
	email = person@test
`,
});

/** The same project on both machines. The other one has only what was pushed, not the plan's newest commit. */
async function beginOnBoth(name: string, seen: { here: object; there: object }, ...tasks: object[]) {
  const bare = join(remotes, `${name}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  const files = clone(bare, name);
  const plan = await begin({ name, files }, {}, ...tasks);
  const { thread } = plan;
  await git(thread, "push", "-q", "origin", "main");
  await writeFile(join(thread.workspaceRoot, "plan.txt"), "not pushed yet\n");
  await git(thread, "add", "plan.txt");
  await git(thread, "commit", "-qm", "Newest");

  const other = await openThere("journey-" + name, files);
  await git(other, "fetch", "-q", "origin");
  await git(other, "checkout", "-q", "-B", "main", "origin/main");
  await git(other, "remote", "set-head", "origin", "-a");
  const ids = { here: thread.scope.environmentId, there: other.scope.environmentId };
  const script: Script = {
    machines: {
      threads: [{ environmentId: ids.there, threadId: other.scope.threadId }],
      seen: { [ids.here]: seen.here, [ids.there]: seen.there },
    },
  };
  const write = (more: Script) =>
    writeFile(join(thread.workspaceRoot, ".git", names.script), JSON.stringify({ ...script, ...more }));
  await write({});
  /** From now on the coordinator sees the other machine like this. */
  const turnsInto = (there: object) =>
    write({ machines: { ...script.machines!, seen: { [ids.here]: seen.here, [ids.there]: there } } });
  await writeFile(join(other.workspaceRoot, ".git", names.script), "{}");
  const branches = async () =>
    (await git(thread, "ls-remote", "--heads", "origin"))
      .split("\n")
      .map((line) => line.replace(/^.*refs\/heads\//, ""))
      .toSorted();
  return { ...plan, other, ids, branches, turnsInto };
}
const heavy = { heavy: true };
const busy = { here: { verdict: "busy" }, there: { verdict: "free" } };
const log = (thread: Parameters<typeof git>[0]) => git(thread, "log", "--format=%s", "main");

test.concurrent("a heavy task goes to the other machine, and its result is checked and brought in here", async () => {
  const plan = await beginOnBoth("heavy", busy, make("T1", {}, [], heavy), make("T2", {}, ["T1"]));
  await plan.say("go");
  const [one, two] = await plan.done();
  expect(one).toMatchObject({
    attempt: 1,
    place: {
      reason: "The task is heavy, and this machine is busy.",
      machine: { environmentId: plan.ids.there },
    },
  });
  // It had the commit that the other machine could only get from the plan's branch.
  expect(one!.progress.evidence).toMatch(/Sees T1\.txt plan\.txt\.$/);
  expect(two).not.toHaveProperty("place");
  // The worker ran there, as the agent of that server, and in no thread of this one.
  const orders = (await plan.prompts()).filter((prompt) => /^Foreman task T1,/m.test(parts(prompt)[1]));
  expect(orders).toEqual([]);
  expect(await log(plan.thread)).toContain("T1, attempt 1");
  expect(await git(plan.thread, "show", "main:T1.txt")).toBe("right");
  // Nothing of Foreman's is left on the remote, and the person's branch there is as it was.
  await expect.poll(plan.branches, { timeout: 20_000 }).toEqual(["main"]);
  expect(await git(plan.thread, "log", "--format=%s", "origin/main")).toBe("Start");
  const { board } = await (await api(plan.thread)).read();
  console.log(JSON.stringify({ place: one!.place, history: board.history.map((e: { message: string }) => e.message) }, null, 1));
  expect((await git(plan.thread, "worktree", "list")).split("\n")).toHaveLength(1);
});

test.concurrent("a result from the other machine that is wrong is sent back, and nothing of it comes in", async () => {
  const plan = await beginOnBoth("flawed", busy, make("T1", { flawed: true }, [], heavy));
  await plan.say("go");
  const [one] = await plan.done();
  expect(one!.attempt).toBe(2);
  expect(await log(plan.thread)).not.toContain("T1, attempt 1");
  expect(await log(plan.thread)).toContain("T1, attempt 2");
  // Only the attempt that was not accepted stays there.
  await expect
    .poll(plan.branches, { timeout: 20_000 })
    .toEqual([expect.stringMatching(/^foreman\/flawed-\w+\/T1-1$/), "main"]);
});

test.concurrent("a task runs on the machine that has the system it needs, and others stay", async () => {
  const seen = { here: { verdict: "free", os: "linux" }, there: { verdict: "busy", os: "darwin" } };
  const plan = await beginOnBoth(
    "system",
    seen,
    make("T1", {}, [], { system: "macos" }),
    make("T2", {}, [], { system: "linux", ...heavy }),
  );
  await plan.say("go");
  const [one, two] = await plan.done();
  expect(one!.place).toMatchObject({
    reason: "The task needs macOS, which this machine does not have.",
    machine: { environmentId: plan.ids.there },
  });
  expect(two!.place).toEqual({ reason: "This machine has Linux." });
});

test.concurrent("without a shared remote the work stays here, and the card says why", async () => {
  const plan = await beginOnBoth("unshared", busy, make("T1", {}, [], heavy));
  await git(plan.thread, "remote", "remove", "origin");
  await plan.say("go");
  const [one] = await plan.done();
  expect(one!.place!.machine).toBeUndefined();
  expect(one!.place!.reason).toMatch(/cannot get the code: The push to origin failed\./);
  expect(one!.attempt).toBe(1);
});

test.concurrent("a full machine keeps no task from one with room", async () => {
  const release = join(remotes, "full");
  const light = { until: release };
  const plan = await beginOnBoth("full", busy, make("T1", light), make("T2", light), make("T3", {}, [], heavy));
  await plan.say("go");
  // Both agents here are still at work when it is done.
  await plan.done("T3");
  expect((await plan.tasks()).map(({ progress }) => progress.is)).toEqual(["working", "working", "done"]);
  await writeFile(release, "");
  const three = (await plan.done())[2]!;
  expect(three.place!.machine!.environmentId).toBe(plan.ids.there);
});

const onlyMac = { system: "macos" };
const mac = (verdict: string) => ({ verdict, os: "darwin" });
test.concurrent("a task waits for a machine with its system, and starts when that one has room", async () => {
  const seen = { here: { verdict: "free", os: "linux" }, there: mac("overloaded") };
  const plan = await beginOnBoth("waits", seen, make("T1", {}, [], onlyMac), make("T2"), make("T3", {}, ["T1"]));
  await plan.say("go");
  await plan.done("T2");
  const first = async () => (await plan.tasks())[0]!;
  expect(await first()).toMatchObject({ attempt: 0, progress: { is: "todo" } });
  expect((await first()).place!.reason).toBe("Waits for a free macOS machine.");
  const view = JSON.stringify(await (await api(plan.thread)).show("task", { task: "T1" }));
  expect(view).toContain("waits for a free macOS machine");
  // Nothing runs, and nobody is asked. T3 itself gives the thread its next turn, three minutes after the last look.
  await expect.poll(async () => (await plan.runs()).at(-1)?.status, { timeout: 30_000 }).toBe("completed");
  expect(await waiting(plan.thread)).toBeNull();
  const turns = (await plan.runs()).length;
  await plan.turnsInto(mac("free"));
  await expect
    .poll(async () => (await first()).progress.is, { timeout: 240_000, interval: 2_000 })
    .not.toBe("todo");
  expect((await plan.runs()).length).toBe(turns + 1);
  const [one] = await plan.done();
  expect(one).toMatchObject({ attempt: 1, place: { machine: { environmentId: plan.ids.there } } });
}, 420_000);

test.concurrent("a task whose system no machine has asks the person, and the rest goes on", async () => {
  const seen = { here: { verdict: "free", os: "linux" }, there: { verdict: "free", os: "linux" } };
  const plan = await beginOnBoth("missing", seen, make("T1", {}, [], onlyMac), make("T2"));
  await plan.say("go");
  await plan.done("T2");
  await expect.poll(() => waiting(plan.thread), { timeout: 30_000 }).toMatchObject({ kind: "user_input" });
  const [one] = await plan.tasks();
  expect(one).toMatchObject({ attempt: 0, progress: { is: "todo" } });
  expect(one!.place!.reason).toBe("No macOS machine is linked. Link one, or change what this task needs.");
  await plan.turnsInto(mac("free"));
  await answer(plan.thread, "Look again");
  expect((await plan.done())[0]!.place!.machine!.environmentId).toBe(plan.ids.there);
});

// This one ends the other server, so it runs alone, after the others.
test("a task whose machine dies is done again", async () => {
  const release = join(remotes, "release");
  const plan = await beginOnBoth(
    "dies",
    busy,
    make("T1", { holds: true }, [], heavy),
    make("T2", { until: release }),
  );
  await plan.say("go");
  const first = async () => (await plan.tasks())[0]!;
  await expect.poll(async () => (await first()).progress.is, { timeout: 60_000 }).toBe("working");
  expect((await first()).place?.machine?.environmentId).toBe(plan.ids.there);
  await expect
    .poll(async () => (await plan.runs()).at(-1)?.status, { timeout: 30_000 })
    .toBe("completed");
  const turns = (await plan.runs()).length;
  await there.close();
  // T3 tells nobody that the machine is gone. The next turn of the thread finds out.
  await sleep(10_000);
  expect((await plan.runs()).length).toBe(turns);
  expect((await first()).progress.is).toBe("working");
  await writeFile(release, "");
  const [one, two] = await plan.done();
  expect([one!.attempt, two!.attempt]).toEqual([2, 1]);
  expect(one!.place!.machine).toBeUndefined();
  expect(await log(plan.thread)).not.toContain("T1, attempt 1");
});
