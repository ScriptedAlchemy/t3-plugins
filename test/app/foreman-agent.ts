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

export async function exerciseForeman(servers: StdioServer[], pack: string) {
  const skill = await readFile(join(pack, "skills/run/SKILL.md"), "utf8");
  const server = servers.find((entry) => entry.name === "t3-code");
  if (!server?.command) throw new Error("Missing T3 agent bridge");
  const bridge = spawn(server.command, server.args, {
    env: {
      ...process.env,
      ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
    },
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 45_000,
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
    if (response.isError) throw new Error(name + ": " + response.content[0].text.slice(0, 250));
    return response.structuredContent ?? JSON.parse(response.content[0].text);
  }
  try {
    await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "foreman-test", version: "1" },
    });
    send({ method: "notifications/initialized" });
    const read = "t3_p_t3__foreman_board";
    const write = "t3_p_t3__foreman_change";
    const listed = await request("tools/list", {});
    const tools = listed.tools.some((t: { name: string }) => t.name === "tool_search")
      ? (await call("tool_search", { query: "foreman" })).tools
      : listed.tools;
    for (const name of [read, write]) {
      if (!tools.some((t: { name: string }) => t.name === name)) throw new Error("Missing " + name);
    }
    const { value } = await call(read, { input: {} });
    const guided = await call(read, { input: { guide: true } });
    if ("guide" in value || !skill.endsWith(guided.value.guide + "\n"))
      throw new Error("The skill and the board guide differ");
    const edit = async (revision: number, action: object) =>
      call(write, { commandId: crypto.randomUUID(), input: { revision, action } });
    const wave = await edit(value.revision, { type: "wave", id: "first", title: "From agent" });
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const created = await edit(wave.value.revision, {
      type: "task",
      waveId: "first",
      id: "pack",
      title: "Pack",
      owner: "fixture",
      needs: [],
      brief: "Verify the test remote",
    });
    const threadId = process.env.T3CODE_THREAD_ID;
    if (!threadId) throw new Error("Missing coordinator thread");
    const reserved = await edit(created.value.revision, {
      type: "dispatch",
      taskId: "pack",
      threadId,
    });
    const launch = reserved.value.request;
    if (launch.tool !== "delegate_task" || launch.owner !== "fixture")
      throw new Error("Invalid launch");
    await call("orchestrator_capabilities", {});
    const child = await call(launch.tool, {
      ...launch.args,
      target: { providerInstanceId: launch.owner, model: "default" },
      mode: "wait",
      timeoutMs: 15_000,
    });
    if (!child.taskId || child.status !== "completed")
      throw new Error("Child status " + child.status);
    const linked = await edit(reserved.value.revision, {
      type: "link",
      taskId: "pack",
      attempt: 1,
      receipt: child.taskId,
      threadId: child.childThreadId,
    });
    const reported = await edit(linked.value.revision, {
      type: "report",
      taskId: "pack",
      attempt: 1,
      evidence: child.summary,
      made: [{ kind: "url", title: "Build log", url: "https://example.com/log" }],
    });
    const gate = await edit(reported.value.revision, { type: "schedule", at });
    const claimed = await edit(gate.value.revision, { type: "claimSchedule", at, threadId });
    const scheduleRequest = claimed.value.request;
    if (scheduleRequest.tool !== "schedule_task") throw new Error("Invalid schedule");
    if (scheduleRequest.args.prompt.length > 300) throw new Error("The wake message is too long");
    const scheduled = await call(scheduleRequest.tool, { ...scheduleRequest.args, enabled: false });
    if (scheduled.enabled !== false) throw new Error("Expected a disabled schedule");
    await edit(claimed.value.revision, {
      type: "scheduled",
      at,
      key: scheduleRequest.args.clientRequestId,
      receipt: scheduled.scheduledTaskId,
    });
    const current = await call(read, { input: {} });
    if (
      !scheduled.scheduledTaskId ||
      current.value.board.scheduleReceipt !== scheduled.scheduledTaskId
    )
      throw new Error("Lost schedule receipt");
    return "Foreman agent verified";
  } finally {
    bridge.kill();
  }
}
