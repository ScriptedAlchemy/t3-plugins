import * as Effect from "effect/Effect";
import { implementFeatureOperation, type ServerFeaturePlugin } from "t3_api/feature-server";
import { identity, worker } from "./release.ts";
import { read, screenOperation } from "./screens.ts";
import { search, searchOperation } from "./search.ts";
import { run } from "./worker.ts";

export const featurePlugin = {
  ...identity,
  target: "node",
  projectWorkers: [{ declaration: worker, run }],
  activate: Effect.succeed([
    implementFeatureOperation(searchOperation, search),
    implementFeatureOperation(screenOperation, read),
  ]),
} satisfies ServerFeaturePlugin;
