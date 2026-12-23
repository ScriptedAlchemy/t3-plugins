import { defineFeatureOperation } from "t3_api/feature";
import * as Schema from "effect/Schema";

import { TlaReport } from "./model.ts";
import { results } from "./release.ts";

export const resultsOperation = defineFeatureOperation({
  ...results,
  requiresCheckout: true,
  input: Schema.Struct({}),
  output: TlaReport,
  error: Schema.Literal("unavailable"),
});
