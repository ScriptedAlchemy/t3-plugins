import * as Effect from "effect/Effect";
import type { ServerFeaturePlugin } from "t3_api/feature-server";
import { identity } from "./release.ts";

export const featurePlugin = {
  ...identity,
  target: "node",
  activate: Effect.succeed([]),
} satisfies ServerFeaturePlugin;
