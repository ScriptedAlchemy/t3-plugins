import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
const send = (data: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id == null) continue;
  let result = {};
  if (method === "initialize")
    result = { protocolVersion: 1, agentCapabilities: {}, authMethods: [] };
  if (method === "session/new")
    result = {
      sessionId: crypto.randomUUID(),
      models: {
        currentModelId: "default",
        availableModels: [{ modelId: "default", name: "Stub" }],
      },
    };
  if (method === "session/prompt") {
    if (process.cwd().endsWith("/follow")) {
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
    }
    if (process.cwd().endsWith("/context-meter"))
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: "usage_update", used: 50_000, size: 200_000 },
        },
      });
    if (process.cwd().endsWith("/tool-output-search")) {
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
    const text = process.cwd().endsWith("/managed-gh")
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
