import { useEffect, useRef, useState } from "react";

import { finishPlan, goOn } from "./coordinator.ts";
import { dueWake } from "./lists.ts";
import type { Action, Board } from "./model.ts";

/*
 * UNDECIDED. Who gets the coordinator going again is part of the open question about the engine. Today
 * only this panel can, in its own chat and after something the person did. Once T3 or the plugin does it,
 * this file shrinks to sending the person's action. The screens see only `Going`.
 */

export type Send = (action: Action) => Promise<boolean>;
interface Wake {
  readonly threadId: string;
  /** From the board, so a second wake for the same thing is a no-op. */
  readonly key: string;
  readonly text: string;
}
type Woken = "started" | { readonly refused: "busy" | "failed" };
/** Wakes the thread that runs the plan. Today that is this panel's own chat, where T3 lets it write. */
export type WakeChat = (wake: Wake) => Promise<Woken>;
/** The message did not go out, or it could not be sent from here at all. */
type Refused = "failed" | "elsewhere";

/** Chats where the person did something here, and no message has gone out for it yet. */
const wanted = new Set<string>();
export const want = (threadId: string) => void wanted.add(threadId);

const retryAfter = 3_000;
const pause = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, retryAfter);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

/**
 * Sends one message for what the person did, as soon as the chat takes it. It looks at the board before
 * each try, so it never wakes anyone for work that is done, paused or waiting for the person. T3 unmounts
 * a hidden panel, and the next one on this page goes on where this one stopped.
 */
export async function deliver(
  threadId: string,
  board: () => Board,
  wake: WakeChat,
  signal: AbortSignal,
  onBusy: () => void,
): Promise<"started" | "failed" | undefined> {
  while (!signal.aborted && wanted.has(threadId)) {
    const now = board();
    const due = dueWake(now, new Date().toISOString());
    // Whoever takes the wish sends it, so two panels on one page never both do.
    wanted.delete(threadId);
    // Nobody is sent back into a chat that the person stopped. Only Continue clears that.
    if (due?.threadId !== threadId || now.coordinator?.halted) return undefined;
    const text = now.going ? goOn : finishPlan;
    const woken = await wake({ ...due, text }).catch((): Woken => ({ refused: "failed" }));
    if (woken === "started") return woken;
    if (woken.refused === "failed") return "failed";
    wanted.add(threadId);
    onBusy();
    await pause(signal);
  }
  return undefined;
}

export interface Going {
  /** A message waits for this chat to be free. */
  readonly waiting: boolean;
  /** Why the last message did not go out. */
  readonly refused: Refused | undefined;
  /** Does what the person asked. Whatever that leaves for the coordinator, it is woken for. */
  readonly act: Send;
}

export function useGoing(
  threadId: string | undefined,
  /** The board as last read. After a change it is newer than what is drawn. */
  read: () => Board,
  send: Send,
  wake: WakeChat | undefined,
): Going {
  const [waiting, setWaiting] = useState(false);
  const [refused, setRefused] = useState<Refused>();
  const [asks, setAsks] = useState(0);
  const latest = useRef({ read, wake });
  useEffect(() => {
    latest.current = { read, wake };
  });
  const here = wake !== undefined && threadId !== undefined;
  useEffect(() => {
    if (!here || !wanted.has(threadId)) return;
    const stop = new AbortController();
    const now = () => latest.current.read();
    const send: WakeChat = (request) => latest.current.wake!(request);
    void deliver(threadId, now, send, stop.signal, () => setWaiting(true)).then((woken) => {
      if (stop.signal.aborted) return;
      setWaiting(false);
      setRefused(woken === "failed" ? woken : undefined);
    });
    return () => stop.abort();
  }, [here, threadId, asks]);
  // A thread that still runs sees for itself what is left, and then nobody had to be sent.
  const board = read();
  const due = dueWake(board, new Date().toISOString()) !== undefined;
  return {
    waiting: waiting && due,
    refused: due && board.coordinator?.ended ? refused : undefined,
    act: async (action) => {
      setRefused(undefined);
      if (!(await send(action))) return false;
      if (here && latest.current.read().coordinator?.threadId === threadId) want(threadId);
      // Nobody can be sent from here, and the person should know it now.
      else setRefused("elsewhere");
      setAsks((n) => n + 1);
      return true;
    },
  };
}
