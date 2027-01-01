import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFeatureClient, type FeatureProjectScope } from "t3_api/feature-client";
import type { PluginPageProps, UiPlugin } from "t3_api/ui";
import { Coordinator } from "./Coordinator.tsx";
import { Foreman } from "./Foreman.tsx";
import { handoff } from "./coordinator.ts";
import type { Action, Board, Snapshot } from "./model.ts";
import { board, change } from "./operations.ts";
import { join } from "./pages.ts";
import { collection, domain, identity } from "./release.ts";

function Program({
  projectId,
  environmentId,
}: Pick<FeatureProjectScope, "projectId" | "environmentId">) {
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
      const snapshot = { board: join(parts), revision };
      setCurrent((old) => (old && old.revision > snapshot.revision ? old : snapshot));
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

  async function apply(action: Action) {
    if (!current || pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const options = { scope, commandId: crypto.randomUUID() };
      const input = { revision: current.revision, action };
      const send = () => client.command(identity, domain.localId, change, input, options);
      const first = await send();
      const result = !first.ok && first.uncertain && first.retryable ? await send() : first;
      if (!result.ok)
        setError(
          result.uncertain
            ? "Save unconfirmed. Check the current plan."
            : (result.pluginError ?? result.code),
        );
      await load();
      return result.ok;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      {(offline || error || readError) && (
        <div role="alert">
          {offline && "Live updates disconnected. "}
          {error || readError}{" "}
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
        <Foreman board={current.board} busy={busy} apply={apply} handoff={handoff} />
      ) : (
        !error && !readError && <p role="status">Loading Foreman…</p>
      )}
    </>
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
    <p>Open Foreman from a project.</p>
  );
}

export const uiPlugin = {
  ...identity,
  target: "web",
  contributions: [
    { localId: "start", kind: "toolbar", Component: Coordinator },
    { localId: "map", kind: "navigation.page", Component: Page },
    {
      localId: "coordinate",
      kind: "command",
      available: ({ composer }) =>
        !!composer?.projectId && !!composer.threadId && !composer.isRunning,
      async execute({ actions }) {
        if (!(await actions?.startTurn({ text: handoff() })))
          throw new Error("Foreman could not start a coordinator.");
      },
    },
  ],
} satisfies UiPlugin;
