import * as Effect from "effect/Effect";
import { implementFeatureOperation, type ServerFeaturePlugin } from "t3_api/feature-server";
import { local, native } from "./search.ts";
import { identity } from "./release.ts";
import { read, readHistoryOperation } from "./screens.ts";

export const featurePlugin = {
  ...identity,
  target: "node",
  historySearch: { local, native },
  activate: Effect.succeed([implementFeatureOperation(readHistoryOperation, read)]),
} satisfies ServerFeaturePlugin;
