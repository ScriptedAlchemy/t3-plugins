import type { Thread } from "./host.ts";
import { on, once } from "node:events";

/** A signed-in client. Without a browser, `page` can be a Playwright request context and its address. */
export type Client = Pick<Thread, "protocol"> & { page: Pick<Thread["page"], "request" | "url"> };

async function* replies({ page, protocol }: Client, tag: string, payload: object) {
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
    const messages = on(socket, "message", { signal });
    socket.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] }));
    for await (const [message] of messages) {
      const reply = JSON.parse(message.data);
      if (reply._tag === "Exit" && reply.exit._tag !== "Success")
        throw Error(JSON.stringify(reply.exit));
      yield reply;
      if (reply._tag === "Exit") return;
      if (reply._tag === "Chunk") socket.send(JSON.stringify({ _tag: "Ack", requestId: "1" }));
    }
  } finally {
    socket.close();
  }
}

export async function rpc(client: Client, tag: string, payload: object) {
  for await (const reply of replies(client, tag, payload))
    if (reply._tag === "Exit") return reply.exit.value;
}

/** The first event of this type from a streaming method. The thread list calls it `kind`. */
export async function firstEvent(client: Client, tag: string, payload: object, type: string) {
  for await (const reply of replies(client, tag, payload)) {
    const event = reply.values?.find(
      (value: { type?: string; kind?: string }) => (value.type ?? value.kind) === type,
    );
    if (event) return event.payload ?? event.snapshot;
  }
  throw Error(`${tag} ended without ${type}`);
}
