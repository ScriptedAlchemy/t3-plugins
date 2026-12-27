import * as Effect from "effect/Effect";
import type { ServerFeaturePlugin } from "t3_api/feature-server";
import { local, native } from "./search.ts";
import { identity } from "./release.ts";

export const featurePlugin = {
  ...identity,
  target: "node",
  historySearch: { local, native },
  activate: Effect.succeed([]),
} satisfies ServerFeaturePlugin;
