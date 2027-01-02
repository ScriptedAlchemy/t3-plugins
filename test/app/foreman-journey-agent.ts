import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { connect, type StdioServer, type Step } from "./foreman-agent.ts";

/** What a worker does, written into the brief of its task. */
export interface Orders {
  /** The file it makes and commits. */
  readonly file: string;
  /** Waits until this other task has written its file too, so both are at work at the same time. */
  readonly meets?: string;
  /** The first attempt is wrong, so the coordinator sends it back. */
  readonly flawed?: true;
  /** The first attempt never ends by itself. */
  readonly holds?: true;
  /** Waits until this file exists. */
  readonly until?: string;
}
/** What goes wrong for the coordinator, once, right after this step, such as "accept T1" or "delegate T1". */
export interface Script {
  readonly slip?: {
    readonly after: string;
    /** `forget` is a compaction: what the model knew of the plan is gone, and so its turn ends. */
    readonly how: "end" | "die" | "fail" | "hold" | "forget";
  };
  /** The task that only a person's answer can start. */
  readonly asks?: string;
  /**
   * Another machine, and what the coordinator takes each one to be. Two servers of one test run on the same
   * computer, so its load and system cannot tell them apart.
   */
  readonly machines?: {
    readonly threads: readonly { readonly environmentId: string; readonly threadId: string }[];
    readonly seen: Readonly<Record<string, { readonly verdict?: string; readonly os?: string }>>;
  };
  /** The first start uses the revision from before the plan was written. */
  readonly staleStart?: boolean;
}

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@test", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
/** Every checkout of a project shares this folder, and no status lists what is in it. */
const shared = () => git("rev-parse", "--path-format=absolute", "--git-common-dir");

export const names = { script: "journey.json", prompts: "prompts.jsonl" } as const;
/** The script of this project's journey. Other tests have none. */
export function journey(): Script | undefined {
  try {
    return JSON.parse(readFileSync(join(shared(), names.script), "utf8"));
  } catch {
    return undefined;
  }
}

/** Two workers in one checkout also share its index, and Git lets only one of them in. */
async function commit(file: string, message: string) {
  for (let tries = 0; ; tries++)
    try {
      git("add", file);
      git("commit", "-qm", message, "--", file);
      return git("rev-parse", "HEAD");
    } catch (error) {
      if (tries === 20) throw error;
      await sleep(100);
    }
}

async function work(id: string, attempt: number, { file, meets, flawed, holds, until }: Orders) {
  if (holds && attempt === 1) return "hold" as const;
  writeFileSync(file, flawed && attempt === 1 ? "wrong\n" : "right\n");
  const met = (task: string) => join(shared(), `met-${task}`);
  writeFileSync(met(id), "");
  for (let tries = 0; meets && !existsSync(met(meets)); tries++) {
    if (tries === 300) throw new Error(`${meets} never came`);
    await sleep(100);
  }
  for (let tries = 0; until && !existsSync(until); tries++) {
    if (tries === 1_200) throw new Error(`${until} never came`);
    await sleep(100);
  }
  const sees = readdirSync(".").filter((name) => name !== ".git");
  return `Commit ${await commit(file, `${id}, attempt ${attempt}`)}. Sees ${sees.sort().join(" ")}.`;
}

/** Runs the Git commands in a text, each on a line of its own, exactly as they are written. */
const follow = (lines: readonly string[]) => lines.forEach((line) => git(...line.split(" ").slice(1)));

/** The machines as the Machines plugin reports them, with what the test says about them. */
async function machinesNow(call: Agent["call"], { machines }: Script) {
  const load = async (input: object) =>
    (await call("t3_p_t3__machines_machine_load", { input })).value.machines as {
      environmentId: string; label: string; verdict: string; os?: string; reason: string;
    }[];
  let rows = await load({});
  if (rows.some(({ reason }) => reason.includes("in threads")))
    rows = await load({ threads: machines?.threads ?? [] });
  return rows.map(({ environmentId, label, verdict, os }) => ({
    ...{ environmentId, label, verdict, ...(os && { os }) },
    // Nobody can say anything about a machine that does not answer.
    ...(verdict !== "unknown" && machines?.seen[environmentId]),
  }));
}
/** Starts a task, with a look at the machines and a push if the board asks for them. */
async function dispatch({ call, edit }: Agent, task: { id: string; system?: string; heavy?: true }, script: Script) {
  const action = { type: "dispatch", taskId: task.id };
  if (!task.system && !task.heavy) return edit(action);
  const machines = await machinesNow(call, script);
  try {
    return await edit({ ...action, machines });
  } catch (error) {
    const push = /git push origin HEAD:refs\/heads\/(\S+)/.exec(String(error));
    if (!push) throw error;
    try {
      follow([push[0]]);
    } catch {
      return edit({ ...action, machines, unshared: "The push to origin failed." });
    }
    const pushed = { branch: push[1], commit: git("rev-parse", "HEAD") };
    return edit({ ...action, machines, pushed });
  }
}

/** The commit that a worker names in its answer. */
function named(answer: string) {
  const sha = /^Commit (\w+)/.exec(answer)?.[1];
  if (!sha) throw new Error(`No commit: ${answer}`);
  return sha;
}

/** What comes before the message, such as plugins' context or an older session's history, and the message. */
export function parts(prompt: string): readonly [string, string] {
  const request = /<user_request>\n([\s\S]*?)\n<\/user_request>/.exec(prompt)?.[1] ?? prompt;
  const marker = "\n\nCurrent message:\n";
  const at = request.lastIndexOf(marker);
  return at < 0 ? ["", request] : [request.slice(0, at), request.slice(at + marker.length)];
}

/** What the coordinator's model still knows about its role. Whoever wrote the plan knows it. */
let knows = false;
export const learn = () => void (knows = true);
type Agent = Awaited<ReturnType<typeof connect>>;

/** How the person of these tests gets a plan going, or going again. */
export const said = ["go", "carry on"];

/** The question of a task that `asks`. */
export const name = "Which name should it have?";

/** Runs the script's slip once, when its step comes. `die` never returns. */
function slipsAfter(step: string, { slip }: Script) {
  const slipped = join(shared(), "slipped");
  if (slip?.after !== step || existsSync(slipped)) return undefined;
  writeFileSync(slipped, "");
  if (slip.how === "die") process.exit(1);
  return slip.how;
}

/** Starts a task and links its worker, unless no machine can take it now. */
async function dispatched(agent: Agent, task: { id: string }, script: Script) {
  const { call, edit } = agent;
  const taskId = task.id;
  const reply = await dispatch(agent, task, script);
  const { request } = reply;
  // No machine has room, so it waits.
  if (!request) return reply;
  await call("orchestrator_capabilities", {});
  const child = await call(request.tool, {
    ...request.args,
    target: { ...request.args.target, providerInstanceId: request.owner, model: "default" },
  });
  // T3 has started the worker, and the board does not know it yet.
  slipsAfter(`delegate ${taskId}`, script);
  const started = { taskId, attempt: request.attempt, receipt: child.taskId };
  const { threadId, environmentId } = child.remoteChild ?? { threadId: child.childThreadId };
  return edit({ type: "link", ...started, threadId, environmentId });
}

/** Does one thing that `todo` asks for, the way the guide says, and returns what is left. */
async function step(agent: Agent, item: Step, script: Script) {
  const { board, call, edit, ask } = agent;
  const { do: what, taskId, attempt = 1 } = item;
  const now = { taskId, attempt };
  const task = (await board()).board.tasks.find(({ id }: { id: string }) => id === taskId);
  switch (what) {
    case "dispatch": {
      if (script.asks === taskId && !existsSync(join(shared(), "asked"))) {
        writeFileSync(join(shared(), "asked"), "");
        return ask(taskId!, name, ["Foreman", "Overseer"]);
      }
      return dispatched(agent, task, script);
    }
    case "report": {
      const { receipt, threadId } = task.progress;
      const { status, summary } = await call("task_status", { taskId: receipt });
      if (status === "completed") {
        const made = [{ kind: "commit", sha: named(summary), title: task.title }];
        return edit({ type: "report", ...now, evidence: summary, made });
      }
      if (status === "cancelled" || status === "interrupted" || status === "failed")
        return edit({ type: "redo", ...now, reason: `Its run was ${status}.` });
      return edit({ type: "link", ...now, receipt, threadId });
    }
    case "decide": {
      const { sha } = task.progress.made[0];
      const { threadId } = task.progress;
      const away = task.place?.machine;
      const folder = `${process.cwd()}-${taskId}-${attempt}`;
      if (away && !existsSync(folder)) {
        git("fetch", "-q", "origin", away.branch);
        git("worktree", "add", "-q", "-b", away.branch, folder, "FETCH_HEAD");
      }
      const { worktreePath: path, branch } = away
        ? { worktreePath: folder, branch: away.branch }
        : (await call("t3_thread_read", { threadId })).thread;
      // Look and check there first. Only what is right comes into the user's checkout.
      if (git("-C", path, "show", "--format=", sha).includes("+wrong"))
        return edit({ type: "redo", ...now, reason: "The file says wrong." });
      git("-C", path, "merge", "-q", "--no-edit", git("rev-parse", "HEAD"));
      const head = git("-C", path, "rev-parse", "HEAD");
      git("merge", "-q", "--ff-only", head);
      const added = head === sha ? [] : [{ kind: "commit", sha: head, title: `Merge ${taskId}` }];
      const done = await edit({ type: "accept", ...now, checked: `Read ${sha}.`, made: added });
      const isClean = git("-C", path, "status", "--porcelain") === "";
      // This fails unless the worker's newest commit is in.
      git("merge-base", "--is-ancestor", head, "HEAD");
      if (isClean && path !== process.cwd()) {
        git("worktree", "remove", path);
        git("branch", "-d", branch);
      }
      if (away) git("push", "-q", "origin", "--delete", away.branch);
      return done;
    }
    case "look-again": {
      const { scheduledTaskId: receipt } = await call("schedule_task", {
        clientRequestId: `foreman-look-${item.at}`,
        schedule: { type: "once", runAt: item.at },
        bindToCurrentThread: true,
        prompt: "Look for a machine again. Read the Foreman board and go on.",
      });
      return edit({ type: "scheduled", at: item.at, receipt });
    }
    case "ask":
      if (task.place?.missing)
        return ask(taskId!, item.question!, ["Look again", "Leave it out"], `machine-${(await board()).revision}`);
      return ask(taskId!, item.question!, ["Allow", "Do not allow"]);
    case "act":
      if (task.asked.choice.includes("Look again")) return dispatched(agent, task, script);
      return edit({ type: "drop", taskId, reason: "The user said no." });
    default:
      throw new Error(`Unexpected step ${what}`);
  }
}

const verbs: Record<string, string> = { dispatch: "dispatch", decide: "accept" };

/** One turn of the thread that runs the plan. It knows only what T3 tells it, and keeps no list of its own. */
async function coordinate(servers: StdioServer[], prompt: string, script: Script) {
  if (/^\[Plugin context: t3\/foreman\/coordinator\/plan\]/m.test(parts(prompt)[0])) knows = true;
  if (!knows) return "I know of no plan.";
  const agent = await connect(servers);
  try {
    if (said.includes(parts(prompt)[1]))
      await agent.edit({ type: "start" }, script.staleStart ? 0 : undefined);
    let first = await agent.board();
    // The person's answer arrives as a message, with the question above it.
    const answer = parts(prompt)[1].split(`${name}\n`)[1];
    for (const { id, asked } of first.board.tasks)
      if (answer && asked?.text === name && !asked.choice) {
        const { requestId } = asked;
        await agent.edit({ type: "answered", taskId: id, requestId, choice: answer.trim() });
        first = await agent.board();
      }
    const away = first.board.tasks.filter(
      ({ progress, place }: { progress: { is: string }; place?: { machine?: object } }) =>
        progress.is === "working" && place?.machine,
    );
    const links = away.length ? (await agent.call("t3_environment_links", {})).links : [];
    for (const { id, attempt, progress, place } of away) {
      const { environmentId, label } = place.machine;
      const link = links.find((one: { environmentId: string }) => one.environmentId === environmentId);
      if (link?.status === "reachable") continue;
      await agent.call("task_cancel", { taskId: progress.receipt, reason: "Its machine is gone." });
      await agent.edit({ type: "redo", taskId: id, attempt, reason: `${label} does not answer.` });
      first = await agent.board();
    }
    let todo: Step[] = first.todo;
    // T3 may wake the thread for a worker before Foreman has heard that its run is over.
    for (const { id, attempt, progress } of first.board.tasks)
      if (progress.is === "working" && parts(prompt)[1].includes(progress.threadId))
        if (!todo.some(({ taskId }) => taskId === id))
          todo = [{ do: "report", taskId: id, attempt }, ...todo];
    for (let steps = 0; todo.length; steps++) {
      if (steps === 40) throw new Error(`No end in sight: ${JSON.stringify(todo)}`);
      const [item] = todo as [Step];
      ({ todo } = await step(agent, item, script));
      const how = slipsAfter(`${verbs[item.do]} ${item.taskId}`, script);
      if (!how) continue;
      if (how === "fail" || how === "hold") return how;
      if (how === "forget") knows = false;
      return "That is all for now.";
    }
    const { shared, tasks } = (await agent.board()).board;
    if (shared && tasks.every(({ progress }: { progress: { is: string } }) => progress.is === "done"))
      git("push", "-q", "origin", "--delete", `${shared}/plan`);
    return "Nothing is left to do now.";
  } finally {
    agent.close();
  }
}

/** One turn in a journey, as a worker or as the coordinator. `hold` and `fail` are for the caller to do. */
export async function takeTurn(servers: StdioServer[], prompt: string, script: Script) {
  appendFileSync(join(shared(), names.prompts), JSON.stringify(prompt) + "\n");
  const message = parts(prompt)[1];
  const [, id, attempt] = /^Foreman task ([\w-]+), attempt (\d+): /m.exec(message) ?? [];
  try {
    if (!id) return await coordinate(servers, prompt, script);
    const orders = JSON.parse(/^Orders: (.+)$/m.exec(message)![1]!);
    // On another machine, its commands come first and the push comes last.
    const commands = message.match(/^git .+$/gm) ?? [];
    follow(commands.slice(0, 2));
    const answer = await work(id, Number(attempt), orders);
    follow(commands.slice(2));
    return answer;
  } catch (error) {
    return String(error);
  }
}
