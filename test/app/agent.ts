import { exerciseForeman, type StdioServer } from "./foreman-agent.ts";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
let servers: StdioServer[] = [];
const send = (data: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
// Each surface runs once per layout, in a project named for both.
const project = process.cwd().replace(/-(desktop|compact|expanded)$/, "");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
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
    const skill = /\/foreman-(agent|start)$/.test(project)
      ? /^foreman skill: run\n<foreman>: (.+)$/m.exec(
          params.prompt.map((part: { text?: string }) => part.text ?? "").join("\n"),
        )?.[1]
      : undefined;
    const text = skill
      ? await exerciseForeman(servers, skill).catch(error => String(error))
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
