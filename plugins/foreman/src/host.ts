/*
 * What Foreman uses of T3 that no released plugin API has yet, by its shape in T3's own source
 * (packages/plugin-api/src/featureDomain.ts and featureRelease.ts). Once a nightly has it, only this
 * file changes.
 */

/** Gives a thread of this project another turn, once per key. T3 names the plugin to the agent. */
export interface ThreadWake {
  readonly type: "thread.wake";
  readonly threadId: string;
  readonly key: string;
  /** One line for the person, in the thread. */
  readonly summary: string;
  /** What the agent reads. */
  readonly text: string;
}
/** The released types do not list the wake among the intents of a command or a task. */
export const intents = (wakes: readonly ThreadWake[]) => wakes as readonly never[];

/** The thread whose agent sent a command. A person's client has none. */
export const callingThread = (principal: {
  readonly sessionId: string;
  readonly threadId?: string;
}): string | undefined => principal.threadId;
