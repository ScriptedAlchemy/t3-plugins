import type { ServerFeaturePlugin } from "t3_api/feature-server";
import * as Effect from "effect/Effect";
import { summarize } from "./compare.ts";
import { identity } from "./release.ts";
import policy from "./rubric.json" with { type: "json" };

const rubric = policy.instructions.join("\n\n");
const { rubricVersion } = policy;

export const featurePlugin = {
  ...identity,
  target: "node",
  modelEvaluation: { rubric, rubricVersion, summarize },
  activate: Effect.succeed([]),
} satisfies ServerFeaturePlugin & { modelEvaluation: { rubric: string; rubricVersion: string; summarize: typeof summarize } };
