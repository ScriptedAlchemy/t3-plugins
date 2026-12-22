import type { Thread } from "./host.ts";
import { once } from "node:events";
export async function rpc({ page, protocol }: Thread, tag: string, payload: object) {
  const auth = await page.request.post("/api/auth/websocket-ticket");
  if (!auth.ok()) throw Error(await auth.text());
  const { ticket } = await auth.json();
  const url = new URL("/ws", page.url());
  url.protocol = "ws:";
  url.searchParams.set("wsTicket", ticket);
  url.searchParams.set("orchestrationProtocol", String(protocol));
  const socket = new WebSocket(url);
  const signal = AbortSignal.timeout(30000);
  try {
    await once(socket, "open", { signal });
    socket.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] }));
    while (true) {
      const [message] = await once(socket, "message", { signal });
      const reply = JSON.parse(message.data);
      if (reply._tag !== "Exit") continue;
      if (reply.exit._tag !== "Success") throw Error(JSON.stringify(reply.exit));
      return reply.exit.value;
    }
  } finally {
    socket.close();
  }
}
