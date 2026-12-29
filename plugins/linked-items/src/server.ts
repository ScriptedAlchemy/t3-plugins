import type { ServerFeaturePlugin } from "t3_api/feature-server";
import * as Effect from "effect/Effect";

import { identity } from "./release.ts";

/** Has no work of its own. T3 Code shows a plugin's view only for a server that runs the plugin. */
export const featurePlugin: ServerFeaturePlugin = {
  ...identity,
  target: "node",
  activate: Effect.succeed([]),
};
