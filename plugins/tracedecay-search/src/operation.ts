import { defineFeatureOperation } from "t3_api/feature";
import * as Schema from "effect/Schema";

import { declaration } from "./release.ts";

export const limit = 10;
export const maxQueryLength = 128;
export const SymbolLocation = Schema.Struct({
  name: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(512)),
  kind: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
  path: Schema.String.check(
    Schema.isMaxLength(360),
    Schema.makeFilter(
      (path) =>
        !/[\\:\x00-\x1f]/.test(path) &&
        path.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    ),
  ),
  startLine: Schema.Int.check(Schema.isGreaterThan(0)),
});

const SearchResult = Schema.Struct({
  symbols: Schema.Array(SymbolLocation).check(Schema.isMaxLength(limit)),
  filesIndexed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  resultLimitReached: Schema.Boolean,
});
export type SearchResult = typeof SearchResult.Type;

export const search = defineFeatureOperation({
  ...declaration,
  requiresCheckout: true,
  input: Schema.String.check(
    Schema.isTrimmed(),
    Schema.isNonEmpty(),
    Schema.isMaxLength(maxQueryLength),
  ),
  output: SearchResult,
  error: Schema.Literal("unavailable"),
});
