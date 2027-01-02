import { judgeOwnWork, openBridge, runPlan, stageBoard, type StdioServer } from "./foreman-agent.ts";
import { journey, learn, parts, takeTurn } from "./foreman-journey-agent.ts";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
let servers: StdioServer[] = [];
const send = (data: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
// Each surface runs once per layout, in a project named for both.
const project = process.cwd().replace(/-(desktop|compact|expanded)$/, "");
/** Ends a turn that `hold` keeps open, as Stop does. */
let stop = () => {};
/** Keeps the chat busy until the test writes a file named `free`, or someone presses Stop. */
function hold(id: number, sessionId: string) {
  const end = (stopReason: string) => {
    clearInterval(timer);
    stop = () => {};
    send({ id, result: { stopReason } });
  };
  const timer = setInterval(() => {
    if (!existsSync("free")) return;
    rmSync("free");
    const content = { type: "text", text: "Held turn is over" };
    send({
      method: "session/update",
      params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content } },
    });
    end("end_turn");
  }, 100);
  stop = () => end("cancelled");
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "session/cancel") stop();
  if (id == null) continue;
  let result = {};
  if (method === "initialize")
    result = { protocolVersion: 1, agentCapabilities: {}, authMethods: [] };
  if (method === "session/new") {
    servers = params.mcpServers ?? [];
    result = {
      sessionId: crypto.randomUUID(),
      models: {
        currentModelId: "default",
        availableModels: [{ modelId: "default", name: "Stub" }],
      },
    };
  }
  if (method === "session/prompt") {
    if (JSON.stringify(params.prompt).includes("hold the chat")) {
      hold(id, params.sessionId);
      continue;
    }
    if (project.endsWith("/follow")) {
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "read",
            title: "Read notes.ts",
            kind: "read",
            status: "completed",
            locations: [{ path: process.cwd() + "/notes.ts", line: 1 }],
            rawInput: { path: process.cwd() + "/notes.ts" },
          },
        },
      });
      // A tool call that touches no file, so it has only an activity target.
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "plan",
            title: "Plan the note",
            kind: "think",
            status: "completed",
          },
        },
      });
      // A file change, which the host turns into a file it can open.
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "edit",
            title: "Edit notes.ts",
            kind: "edit",
            status: "completed",
            locations: [{ path: process.cwd() + "/notes.ts", line: 1 }],
            content: [
              {
                type: "diff",
                path: process.cwd() + "/notes.ts",
                oldText: "export const note = 21;",
                newText: "export const note = 22;",
              },
            ],
          },
        },
      });
    }
    if (project.endsWith("/tool-output-search")) {
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "check",
            title: "make check",
            kind: "execute",
            status: "completed",
            rawInput: { command: "make check" },
            content: [
              {
                type: "content",
                content: {
                  type: "text",
                  text: "FAIL settles captured orders\nexpected 'pending' to be 'settled'",
                },
              },
            ],
          },
        },
      });
    }
    // T3 expands the skill mention, so the agent gets a path to read instead of the whole text.
    const prompt: string = params.prompt.map((part: { text?: string }) => part.text ?? "").join("\n");
    const threads = /check the machines (\[.*\])/.exec(prompt)?.[1];
    if (threads) {
      const agent = await openBridge(servers);
      const started = Date.now();
      const reply = await agent
        .call("t3_p_t3__machines_machine_load", { input: { threads: JSON.parse(threads) } })
        .catch((error) => ({ error: String(error) }));
      agent.close();
      writeFileSync("machines.json", JSON.stringify({ prompt, took: Date.now() - started, ...reply }));
    }
    const script = parts(prompt)[1].includes("stage the board") ? undefined : journey();
    if (!script) learn();
    const turn = script && (await takeTurn(servers, prompt, script));
    if (turn === "hold") {
      hold(id, params.sessionId);
      continue;
    }
    if (turn === "fail") {
      send({ id, error: { code: -32603, message: "The provider failed" } });
      continue;
    }
    const skill = /\/foreman-(agent|start)$/.test(project)
      ? /^foreman skill: run\n<foreman>: (.+)$/m.exec(prompt)?.[1]
      : undefined;
    const assigned = /Foreman task ([\w-]+), attempt/.exec(prompt)?.[1];
    // T3 puts what plugins want the agent to know before the message itself.
    const context = /\[Plugin context: t3\/foreman\/[^\]]*\]\n[\s\S]*?(?=\n\nCurrent message:|\n\n\[|$)/.exec(prompt)?.[0];
    const text = turn
      ? turn
      : skill
      ? await runPlan(servers, skill).catch(error => String(error))
      : assigned
      ? await judgeOwnWork(servers, assigned)
      : prompt.includes("stage the board")
      ? await stageBoard(servers, "stage.json").catch(error => String(error))
      : prompt.includes("repeat the context")
      ? "Context: " + (context ?? "none").replaceAll("\n", " ")
      : project.endsWith("/managed-gh")
      ? ["12", "12 --watch"].map((args) => spawnSync(`gh pr checks ${args}`, { shell: true, encoding: "utf8" }).stderr).join("\n")
      : "ACP fixture replied";
    send({
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        },
      },
    });
    result = { stopReason: "end_turn" };
  }
  send({ id, result });
}
// Without T3, a held turn must not keep this process alive.
process.exit();
