/** Wait for the sending tab before consulting the server. An offline timeout may return the
 * draft, but a late receipt can still settle it until this attempt is retired. */
export async function recoverSend(input: {
  readonly signal: AbortSignal;
  readonly wait: () => Promise<void>;
  readonly refresh: () => boolean;
  readonly watch: () => void;
  readonly timeout: number;
  readonly ask: (() => Promise<boolean>) | null;
  readonly settle: (arrived: boolean) => void;
}) {
  await input.wait();
  const { signal, settle } = input;
  if (signal.aborted || !input.refresh()) return;
  input.watch();
  if (signal.aborted) return;
  const timer = setTimeout(() => settle(false), input.timeout);
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  if (!input.ask) return;
  const arrived = await input.ask();
  clearTimeout(timer);
  if (!signal.aborted) settle(arrived);
}

export function rewindCards<
  Id extends string,
  Copy extends {
    readonly commandId: Id;
    readonly environmentId: string;
    readonly threadId: string;
  },
>(
  copies: readonly Copy[],
  inHand: ReadonlySet<Id>,
  thread: {
    readonly environmentId: string;
    readonly threadId: string;
  },
) {
  return copies.filter(
    (copy) =>
      copy.environmentId === thread.environmentId &&
      copy.threadId === thread.threadId &&
      !inHand.has(copy.commandId),
  );
}

export function rewindActions<Copy>(
  copy: Copy,
  putBack: ((copy: Copy) => Promise<string | null>) | undefined,
  discard: (copy: Copy) => Promise<void>,
  error: () => string,
) {
  return {
    onUse: putBack && (() => putBack(copy)),
    onDiscard: () => discard(copy).then(() => null, error),
  };
}
