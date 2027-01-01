import type { PluginOperationScope, PluginPreviewTarget } from "t3_api/contracts";
import { FeaturePreviews } from "t3_api/feature-preview";
import {
  FeatureInvocation,
  implementFeatureOperation,
  type ServerFeaturePlugin,
} from "t3_api/feature-server";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { makeCua } from "./cua.ts";
import { makeLocalHost } from "./driver.ts";
import { apps, observe, stop, windows } from "./operations.ts";
import { identity, instructions, preview } from "./release.ts";

const host = makeLocalHost();
const adapter = makeCua(host);

interface Selection {
  readonly scope: PluginOperationScope;
  readonly sessionId: string;
  readonly expires: number;
  readonly target: PluginPreviewTarget;
}

export const featurePlugin = {
  ...identity,
  target: "node",
  previews: [adapter.implementation],
  contexts: [
    {
      declaration: instructions,
      collect: () =>
        Effect.succeed([
          {
            localId: "tools",
            sourceId: "release",
            sourceRevision: identity.releaseId,
            text: "Cua Driver is the Computer Use plugin on this execution Mac. Only for explicit Mac app UI requests, find T3 tools by suffix cua_apps, cua_windows, cua_observe and cua_stop, and start with cua_apps. Never use them for ordinary coding or CLI work. If one is unavailable, report the failure and do not switch backends.",
          },
        ]),
      revalidate: () => Effect.succeed(true),
    },
  ],
  activate: Effect.gen(function* () {
    if (host.platform === "darwin") {
      // Enabling the plugin installs the driver and starts its daemon. A failure here is not
      // final: every tool call prepares again and reports why it could not.
      yield* Effect.forkScoped(Effect.promise(() => host.prepare().catch(() => undefined)));
      // The daemon can read the screen, so it stops when T3 or the plugin does.
      yield* Effect.addFinalizer(() => Effect.promise(() => host.stop()));
    }
    const selections = new WeakMap<object, Map<string, Selection>>();
    return [
      implementFeatureOperation(apps, () =>
        adapter.apps.pipe(
          Effect.map((rows) => rows.slice(0, 100).map(({ appId, name }) => ({ appId, name }))),
        ),
      ),
      implementFeatureOperation(
        windows,
        Effect.fn("Cua.listWindows")(function* ({ appId }) {
          const { scope, principal } = yield* FeatureInvocation;
          const { selectionScope } = yield* FeaturePreviews;
          if (!selectionScope) return yield* Effect.fail("window-lost" as const);
          const rows = yield* adapter.windows(appId);
          const now = yield* Clock.currentTimeMillis;
          const choices = new Map<string, Selection>();
          selections.set(selectionScope, choices);
          return rows.slice(0, 48).map((row) => {
            // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- Federated handlers have no host SecureRandom service.
            const windowId = crypto.randomUUID();
            choices.set(windowId, {
              scope,
              sessionId: principal.sessionId,
              expires: now + 60_000,
              target: {
                executionHostId: scope.environmentId,
                sourceSessionId: appId,
                targetId: row.id,
                title: row.title,
              },
            });
            return { windowId, title: row.title };
          });
        }),
      ),
      implementFeatureOperation(
        observe,
        Effect.fn("Cua.observe")(function* (input) {
          const { scope, principal } = yield* FeatureInvocation;
          const previews = yield* FeaturePreviews;
          let handle = input.handle;
          if (input.windowId !== undefined) {
            const now = yield* Clock.currentTimeMillis;
            if (!previews.selectionScope) return yield* Effect.fail("window-lost" as const);
            const entry = selections.get(previews.selectionScope)?.get(input.windowId);
            if (
              !entry ||
              entry.sessionId !== principal.sessionId ||
              entry.expires <= now ||
              entry.scope.environmentId !== scope.environmentId ||
              entry.scope.projectId !== scope.projectId ||
              entry.scope.threadId !== scope.threadId
            )
              return yield* Effect.fail("window-lost" as const);
            selections.delete(previews.selectionScope);
            handle = yield* previews.open(preview.localId, entry.target);
          }
          if (!handle) return yield* Effect.fail("window-lost" as const);
          const session = handle;
          const { observation } = yield* previews.observe(session).pipe(
            Effect.onError(() => previews.end(session).pipe(Effect.ignore)),
            Effect.mapError((error) => error.reason ?? error),
          );
          return { handle, observation };
        }),
      ),
      implementFeatureOperation(
        stop,
        Effect.fn("Cua.stop")(function* (handle) {
          const previews = yield* FeaturePreviews;
          yield* previews.end(handle);
          if (previews.selectionScope) selections.delete(previews.selectionScope);
          return { stopped: true };
        }),
      ),
    ];
  }),
} satisfies ServerFeaturePlugin;
