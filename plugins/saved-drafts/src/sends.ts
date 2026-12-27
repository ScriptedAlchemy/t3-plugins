/** Says which messages a window is sending. A lock ends with its page, however that ends. */
const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
const lockName = (id: string) => `t3code:saved-send:${id}`;
/** Plain-HTTP LAN origins have no locks; there windows ask each other, and silence is a page gone. */
const CHANNEL_REPLY_MS = 1_000;
type ChannelMessage = { readonly asks: string } | { readonly sending: string };

function isSentElsewhere(id: string): Promise<boolean> {
  if (typeof BroadcastChannel === "undefined") return Promise.resolve(false);
  const channel = new BroadcastChannel("t3code:saved-sends");
  return new Promise((resolve) => {
    const answer = (sending: boolean) => {
      clearTimeout(timer);
      channel.close();
      resolve(sending);
    };
    const onMessage = ({ data }: MessageEvent<ChannelMessage>) => {
      if ("sending" in data && data.sending === id) answer(true);
    };
    const timer = setTimeout(() => answer(false), CHANNEL_REPLY_MS);
    channel.addEventListener("message", onMessage);
    channel.postMessage({ asks: id });
  });
}

/** Resolves once no window is sending the message; rejects when `signal` aborts first. */
export async function sendingEnds(id: string, signal: AbortSignal): Promise<void> {
  if (locks) return locks.request(lockName(id), { signal }, () => {});
  while (await isSentElsewhere(id)) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, CHANNEL_REPLY_MS));
  }
  signal.throwIfAborted();
}

export function beginSend(id: string): () => void {
  if (locks) {
    const ended = Promise.withResolvers<void>();
    locks.request(lockName(id), { mode: "shared" }, () => ended.promise).catch(() => {});
    return ended.resolve;
  }
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel("t3code:saved-sends");
  channel.addEventListener("message", ({ data }: MessageEvent<ChannelMessage>) => {
    if (data && "asks" in data && data.asks === id) channel.postMessage({ sending: id });
  });
  return () => channel.close();
}
