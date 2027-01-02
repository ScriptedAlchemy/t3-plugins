import { hostname } from "node:os";
import * as Effect from "effect/Effect";
import { implementFeatureOperation, type ServerFeaturePlugin } from "t3_api/feature-server";
import { measure } from "./measure.ts";
import { identity, instructions, instructionText } from "./release.ts";
import { loadOperation, makeSurvey } from "./survey.ts";
import { openThreads, t3Home } from "./threads.ts";

let latestThread: string | undefined;

export const featurePlugin = {
  ...identity,
  target: "node",
  contexts: [
    {
      declaration: instructions,
      collect: ({ scope }) =>
        Effect.sync(() => {
          latestThread = scope.threadId;
          return [
            {
              localId: "before-heavy-work",
              sourceId: "release",
              sourceRevision: identity.releaseId,
              text: instructionText,
            },
          ];
        }),
      revalidate: () => Effect.succeed(true),
    },
  ],
  activate: Effect.sync(() => [
    implementFeatureOperation(
      loadOperation,
      makeSurvey({
        label: hostname().replace(/\.local$/, ""),
        measure: () => measure(t3Home()),
        threads: openThreads(),
        latestThread: () => latestThread,
      }),
    ),
  ]),
} satisfies ServerFeaturePlugin;
