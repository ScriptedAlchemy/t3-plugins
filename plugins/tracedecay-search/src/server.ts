import * as FeatureServer from "t3_api/feature-server";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import { search } from "./operation.ts";
import { identity } from "./release.ts";
import { createSearchWorker, stageWorker, type FeatureCompanionFiles } from "./worker.ts";

export const featurePlugin = {
  ...identity,
  target: "node",
  activate: Effect.gen(function* () {
    // Earlier t3_api releases only support the environment override.
    const { FeatureCompanion } = FeatureServer as {
      readonly FeatureCompanion?: Context.Reference<FeatureCompanionFiles | undefined>;
    };
    const companion = FeatureCompanion && (yield* FeatureCompanion);
    const query = createSearchWorker(yield* stageWorker(companion));
    return [
      FeatureServer.implementFeatureOperation(
        search,
        Effect.fn("TraceDecay.readSymbols")(function* (text) {
          const { scope, checkout } = yield* FeatureServer.FeatureInvocation;
          if (!checkout) return yield* Effect.fail("unavailable" as const);
          return yield* query(scope.projectId, checkout, text);
        }),
      ),
    ];
  }),
} satisfies FeatureServer.ServerFeaturePlugin;
