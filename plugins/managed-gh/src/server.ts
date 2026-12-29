import type { ServerFeaturePlugin } from "t3_api/feature-server";
import * as Effect from "effect/Effect";

import { reviewCommand } from "./reads.ts";
import { identity } from "./release.ts";

declare const __GH_LAUNCHER__: string;

export const featurePlugin: ServerFeaturePlugin = {
  ...identity,
  target: "node",
  agentCommands: { programs: { gh: __GH_LAUNCHER__ }, reviewShellCommand: reviewCommand },
  activate: Effect.succeed([]),
};
