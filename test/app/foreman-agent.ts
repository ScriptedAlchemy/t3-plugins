import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

export type StdioServer = {
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
};
export type Step = { do: string; at?: string; taskId?: string; attempt?: number; question?: string };
type Reply = {
  revision: number;
  todo: Step[];
  request: { tool: string; owner: string; attempt: number; args: { target?: { environmentId: string } } };
};

const write = "t3_p_t3__foreman_change";
class BoardChanged extends Error {}

/** An agent's own line to T3, with the credential T3 gave its thread. */
export async function openBridge(servers: StdioServer[]) {
  const server = servers.find((entry) => entry.name === "t3-code");
  if (!server?.command) throw new Error("Missing T3 agent bridge");
  const bridge = spawn(server.command, server.args, {
    env: {
      ...process.env,
      ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
    },
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 60_000,
  });
  const lines = createInterface({ input: bridge.stdout })[Symbol.asyncIterator]();
  const send = (message: object) =>
    bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  let id = 0;
  async function request(method: string, params: object) {
    send({ id: ++id, method, params });
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error("Bridge closed during " + method);
      const reply = JSON.parse(line.value);
      if (reply.id !== id) continue;
      if (reply.error) throw new Error(reply.error.message);
      return reply.result;
    }
  }
  async function call(name: string, args: object) {
    const response = await request("tools/call", { name, arguments: args });
    if (response.isError) {
      const text = response.content[0].text;
      const error = new Error(name + ": " + text.slice(0, 2_000));
      if (name === write && text.startsWith("{")) {
        const failure = JSON.parse(text);
        if (failure.code === "refused" && failure.pluginError === "Foreman changed. Refresh and review the current plan.")
          throw new BoardChanged(error.message);
      }
      throw error;
    }
    return response.structuredContent ?? JSON.parse(response.content[0].text);
  }
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "foreman-test", version: "1" },
  });
  send({ method: "notifications/initialized" });
  return { request, call, close: () => bridge.kill() };
}

/** The line to T3, with Foreman's tools. */
export async function connect(servers: StdioServer[]) {
  const { request, call, close } = await openBridge(servers);
  /** Asks the person in T3 without waiting, and writes down what was asked. */
  async function ask(taskId: string, question: string, labels: readonly string[], once = question) {
    const options = labels.map((label) => ({ label, description: `${label}.` }));
    const clientRequestId = `${taskId}-${once}`.slice(0, 100);
    const { requestId } = await call("ask_user", {
      clientRequestId,
      questions: [{ header: "Question", question, options }],
    });
    return edit({ type: "ask", taskId, requestId, text: question });
  }
  const read = "t3_p_t3__foreman_board";
  const board = async (input = {}) => (await call(read, { input })).value;
  // A run-end task may change the board between reads. Only a definite refusal permits a new command.
  async function edit(action: object, revision?: number): Promise<Reply> {
    for (let tries = 0; ; tries++) {
      try {
        return (await call(write, { commandId: crypto.randomUUID(), input: { action, revision } })).value;
      } catch (error) {
        if (tries >= 2 || !(error instanceof BoardChanged)) throw error;
        revision = (await board()).revision;
      }
    }
  }
  const listed = await request("tools/list", {});
  const tools = listed.tools.some((t: { name: string }) => t.name === "tool_search")
    ? (await call("tool_search", { query: "foreman" })).tools
    : listed.tools;
  for (const name of [read, write])
    if (!tools.some((t: { name: string }) => t.name === name)) throw new Error("Missing " + name);
  return {
    call,
    board,
    edit,
    ask,
    close,
  };
}

/** Does what a test wrote down, as the thread that coordinates the plan. */
export async function stageBoard(servers: StdioServer[], file: string) {
  const { step, actions } = JSON.parse(await readFile(file, "utf8"));
  const agent = await connect(servers);
  try {
    for (const action of actions)
      if (action.type === "ask" && !action.requestId)
        await agent.ask(action.taskId, action.text, action.options);
      else await agent.edit(action);
    return `Staged ${step}`;
  } finally {
    agent.close();
  }
}

/** A worker that tries to approve its own work. What T3's board says about that is its report. */
export async function judgeOwnWork(servers: StdioServer[], taskId: string) {
  const agent = await connect(servers);
  try {
    await agent.edit({ type: "accept", taskId, attempt: 1, checked: "My own work." });
    return "The worker accepted its own work.";
  } catch (error) {
    return "Refused: " + (/"pluginError":"([^"]+)/.exec(String(error))?.[1] ?? String(error));
  } finally {
    agent.close();
  }
}

/** Plans two tasks unless a plan is there, then does what `todo` says until it is empty. */
export async function runPlan(servers: StdioServer[], pack: string) {
  const skill = await readFile(join(pack, "skills/run/SKILL.md"), "utf8");
  const agent = await connect(servers);
  const { call, edit, board } = agent;
  try {
    const guided = await board({ guide: true });
    if (!skill.endsWith(guided.guide + "\n")) throw new Error("The skill and the guide differ");
    const empty = !guided.board.tasks.length;
    if (empty) {
      const brief = "Verify the test remote";
      const task = { type: "task", waveId: "first", owner: "fixture", brief };
      await edit({ type: "planning", on: true });
      await edit({ type: "wave", id: "first", title: "From agent" });
      await edit({ ...task, id: "pack", title: "Pack", needs: [] });
      await edit({ ...task, id: "ship", title: "Ship", needs: ["pack"] });
      const { todo } = await edit({ type: "planning", on: false });
      if (todo.length) throw new Error("A plan started before the go");
    }
    let { todo } = empty ? await edit({ type: "start" }) : guided;
    for (let steps = 0; todo.length && steps < 20; steps++) {
      const { do: what, taskId, attempt = 1 } = todo[0]!;
      if (what === "dispatch") {
        const { request } = await edit({ type: "dispatch", taskId });
        if (request.tool !== "delegate_task" || request.owner !== "fixture")
          throw new Error("Invalid launch");
        await call("orchestrator_capabilities", {});
        const child = await call(request.tool, {
          ...request.args,
          target: { providerInstanceId: request.owner, model: "default" },
          mode: "wait",
          timeoutMs: 20_000,
        });
        if (!child.taskId || child.status !== "completed")
          throw new Error("Child status " + child.status);
        const now = { taskId, attempt: attempt + 1 };
        await edit({ type: "link", ...now, receipt: child.taskId, threadId: child.childThreadId });
        const made = [{ kind: "url", title: "Build log", url: "https://example.com/log" }];
        ({ todo } = await edit({ type: "report", ...now, evidence: child.summary, made }));
      } else if (what === "decide") {
        const checked = "Opened the build log.";
        ({ todo } = await edit({ type: "accept", taskId, attempt, checked, untested: "Windows." }));
      } else throw new Error("Unexpected step " + what);
    }
    if (empty) {
      const at = new Date(Date.now() + 86_400_000).toISOString();
      await edit({ type: "schedule", at });
      const { scheduledTaskId: receipt, enabled } = await call("schedule_task", {
        clientRequestId: "foreman-" + at,
        schedule: { type: "once", runAt: at },
        bindToCurrentThread: true,
        prompt: "The start time of the Foreman plan has come. Read the board and go on.",
        enabled: false,
      });
      if (enabled !== false) throw new Error("Expected a disabled schedule");
      await edit({ type: "scheduled", at, receipt });
      if ((await board()).board.scheduleReceipt !== receipt) throw new Error("Lost the receipt");
    }
    return "Foreman agent verified";
  } finally {
    agent.close();
  }
}
