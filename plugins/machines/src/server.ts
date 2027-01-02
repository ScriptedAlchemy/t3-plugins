import * as Effect from "effect/Effect";
import { implementFeatureOperation, type ServerFeaturePlugin } from "t3_api/feature-server";
import { probe } from "./measure.ts";
import { identity, instructions, instructionText } from "./release.ts";
import { machineLoadOperation, makeOwnLoad, makeSurvey, ownLoadOperation } from "./survey.ts";

export const featurePlugin = {
  ...identity,
  target: "node",
  contexts: [
    {
      declaration: instructions,
      collect: () =>
        Effect.succeed([
          {
            localId: "before-heavy-work",
            sourceId: "release",
            sourceRevision: identity.releaseId,
            text: instructionText,
          },
        ]),
      revalidate: () => Effect.succeed(true),
    },
  ],
  activate: Effect.succeed([
    implementFeatureOperation(machineLoadOperation, makeSurvey(probe)),
    implementFeatureOperation(ownLoadOperation, makeOwnLoad(probe)),
  ]),
} satisfies ServerFeaturePlugin;
