/** Says which messages a window is sending. A lock ends with its page, however that ends. */
const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
const lockName = (id: string) => `t3code:saved-send:${id}`;
/** Plain-HTTP LAN origins have no locks; there windows ask each other, and silence is a page gone. */
const channel =
  locks || typeof BroadcastChannel === "undefined"
    ? undefined
    : new BroadcastChannel("t3code:saved-sends");
const CHANNEL_REPLY_MS = 1_000;
type ChannelMessage = { readonly asks: string } | { readonly sending: string };
const post = (message: ChannelMessage) => channel?.postMessage(message);

const ends = new Map<string, () => void>();
channel?.addEventListener("message", ({ data }: MessageEvent<ChannelMessage>) => {
  if ("asks" in data && ends.has(data.asks)) post({ sending: data.asks });
});

function isSentElsewhere(id: string): Promise<boolean> {
  if (!channel) return Promise.resolve(false);
  return new Promise((resolve) => {
    const answer = (sending: boolean) => {
      clearTimeout(timer);
      channel.removeEventListener("message", onMessage);
      resolve(sending);
    };
    const onMessage = ({ data }: MessageEvent<ChannelMessage>) => {
      if ("sending" in data && data.sending === id) answer(true);
    };
    const timer = setTimeout(() => answer(false), CHANNEL_REPLY_MS);
    channel.addEventListener("message", onMessage);
    post({ asks: id });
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

export function begin(id: string) {
  const ended = new Promise<void>((resolve) => ends.set(id, resolve));
  locks?.request(lockName(id), { mode: "shared" }, () => ended).catch(() => {});
}

export function end(id: string) {
  ends.get(id)?.();
  ends.delete(id);
}
