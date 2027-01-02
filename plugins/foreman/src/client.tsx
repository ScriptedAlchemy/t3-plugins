import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFeatureClient, type FeatureProjectScope } from "t3_api/feature-client";
import type { PluginPageProps, UiPlugin, WorkspacePanelProps, WorkspaceResource } from "t3_api/ui";
import { planWithForeman, runForeman } from "./commands.ts";
import type { Opener, Target } from "./Detail.tsx";
import { Foreman } from "./Foreman.tsx";
import css from "./foreman.module.css";
import type { Action, Board, Snapshot } from "./model.ts";
import { board, change, conflict } from "./operations.ts";
import { join } from "./pages.ts";
import { collection, domain, identity } from "./release.ts";
import type { WakeChat } from "./run.ts";

function Program({
  projectId,
  environmentId,
  threadId,
  opener,
  wake,
}: Pick<FeatureProjectScope, "projectId" | "environmentId"> & {
  /** The chat the map sits beside. */
  readonly threadId?: string;
  readonly opener?: Opener;
  readonly wake?: WakeChat | undefined;
}) {
  const client = useFeatureClient();
  const scope = useMemo(
    () => ({ type: "project", projectId, environmentId }) as const,
    [projectId, environmentId],
  );
  const [current, setCurrent] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [offline, setOffline] = useState(false);
  const [connection, reconnect] = useState(0);
  const pending = useRef(false);
  const latest = useRef<Snapshot>(undefined);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const options = { scope, ...(signal && { signal }) };
      const first = await client.invoke(identity, board, {}, options);
      if (signal?.aborted) return;
      if (!first.ok) {
        setReadError(first.pluginError ?? first.code);
        return;
      }
      const { revision } = first.value;
      const parts: Board[] = [first.value.board];
      let page = first.value.next;
      while (page !== null) {
        const result = await client.invoke(identity, board, { page, revision }, options);
        if (signal?.aborted) return;
        if (!result.ok) {
          setReadError(result.pluginError ?? result.code);
          return;
        }
        parts.push(result.value.board);
        page = result.value.next;
      }
      setReadError("");
      if (latest.current && latest.current.revision > revision) return;
      latest.current = { board: join(parts), revision };
      setCurrent(latest.current);
    },
    [client, scope],
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setOffline(false);
    void client
      .watchProjectCollection(identity, collection.localId, {
        scope,
        signal,
        onUpdate: (_, context) => load(context.signal),
      })
      .then(() => {
        if (!signal.aborted) {
          setOffline(true);
          void load(signal);
        }
      });
    return () => controller.abort();
  }, [client, scope, connection, load]);

  /** Each answer names its own task and attempt, so it still means the same on a newer board. */
  async function send(action: Action) {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      for (let tries = 0; latest.current && tries < 3; tries++) {
        const options = { scope, commandId: crypto.randomUUID() };
        const input = { revision: latest.current.revision, action };
        const once = () => client.command(identity, domain.localId, change, input, options);
        const first = await once();
        const result = !first.ok && first.uncertain && first.retryable ? await once() : first;
        await load();
        if (result.ok) return true;
        if (result.uncertain) {
          setError("T3 did not confirm that. Check the board before you try again.");
          return false;
        }
        if (result.pluginError !== conflict) {
          setError(result.pluginError ?? result.code);
          return false;
        }
      }
      setError("The board keeps changing. Try again in a moment.");
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const problem = error || readError || (offline ? "Live updates stopped." : "");
  return (
    <div className={css.shell}>
      {problem && (
        <div role="alert" className={css.problem}>
          <span>{problem}</span>
          <button
            type="button"
            onClick={() => {
              setError("");
              reconnect((n) => n + 1);
            }}
          >
            Refresh
          </button>
        </div>
      )}
      {current ? (
        <Foreman
          board={current.board}
          busy={busy}
          send={send}
          opener={opener}
          threadId={threadId}
          wake={wake}
          read={() => latest.current?.board ?? current.board}
        />
      ) : (
        !problem && (
          <p role="status" className={css.loading}>
            Loading Foreman…
          </p>
        )
      )}
    </div>
  );
}

function Page({ scope: { environmentId, projectId } }: PluginPageProps) {
  return environmentId && projectId ? (
    <Program
      key={JSON.stringify([environmentId, projectId])}
      environmentId={environmentId}
      projectId={projectId}
    />
  ) : (
    <p className={css.loading}>Open Foreman from a project.</p>
  );
}

function resourceOf(target: Target, scope: WorkspacePanelProps["scope"]): WorkspaceResource {
  const { environmentId, threadId, projectId } = scope;
  const here = { environmentId, threadId };
  if (target.kind === "thread") return { ...here, kind: "thread", targetThreadId: target.threadId };
  const { item } = target;
  switch (item.kind) {
    case "pull-request":
      return { ...here, ...item, projectId };
    case "file":
      return { ...here, ...item, threadId: target.threadId ?? threadId };
    case "url":
      return { ...here, kind: "url", url: item.url };
  }
}

/** T3 Code gives a panel this from the release where panels can write in their chat. */
type StartTurn = (request: {
  readonly text: string;
}) => Promise<
  | { readonly status: "completed" | "failed" }
  | { readonly status: "refused"; readonly reason: string }
>;

function Panel({ scope, actions }: WorkspacePanelProps) {
  const { environmentId, projectId, threadId } = scope;
  const opener = useMemo<Opener>(
    () => ({
      can: (target) => actions.canOpenResource?.(resourceOf(target, scope)) ?? true,
      open: (target) => void actions.openResource(resourceOf(target, scope)),
    }),
    [actions, scope],
  );
  const { startTurn } = actions as typeof actions & { readonly startTurn?: StartTurn };
  const wake: WakeChat | undefined =
    startTurn &&
    (async ({ text }) => {
      const answer = await startTurn({ text });
      if (answer.status === "completed") return "started";
      // A panel behind another tab may not write. The next one that is shown tries again.
      const later =
        answer.status === "refused" && (answer.reason === "busy" || answer.reason === "inactive");
      return { refused: later ? "busy" : "failed" };
    });
  return (
    <Program
      key={JSON.stringify([environmentId, projectId, threadId])}
      environmentId={environmentId}
      projectId={projectId}
      threadId={threadId}
      opener={opener}
      wake={wake}
    />
  );
}

export const uiPlugin = {
  ...identity,
  target: "web",
  contributions: [
    { localId: "map", kind: "navigation.page", Component: Page },
    { localId: "panel", kind: "workspace.panel", Component: Panel },
    {
      localId: "coordinate",
      kind: "command",
      available: ({ composer }) => !!composer?.projectId,
      execute: ({ composer, actions }) => runForeman(composer, actions),
    },
    {
      localId: "plan",
      kind: "command",
      available: ({ composer }) => !!composer?.projectId,
      execute: ({ composer, actions }) => planWithForeman(composer, actions),
    },
  ],
} satisfies UiPlugin;
