import { defineFeatureOperation } from "t3_api/feature";
import { implementFeatureOperation, type ServerFeaturePlugin } from "t3_api/feature-server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { readPack } from "../scripts/pack.ts";
import { parseLegacyModels } from "./legacyModels.ts";
import { identity, operation } from "./release.ts";

declare const __PSTACK_CONTENT__: ReturnType<typeof readPack>;

const size = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const indexSchema = Schema.Struct({
  version: Schema.String,
  hash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{16}$/)),
  files: Schema.Array(Schema.Struct({ path: Schema.String, executable: Schema.Boolean, size })),
});
const read = defineFeatureOperation({
  ...operation,
  input: Schema.Struct({ offset: Schema.NullOr(size) }),
  output: Schema.Union([indexSchema, Schema.Struct({ data: Schema.String })]),
  error: Schema.Literal("out-of-range"),
});

const { index, data } = __PSTACK_CONTENT__;
let bytes: Buffer | undefined;

export const featurePlugin = {
  ...identity,
  target: "node",
  parseLegacyModels,
  activate: Effect.succeed([
    implementFeatureOperation(
      read,
      Effect.fn("Pstack.readPack")(function* ({ offset }) {
        if (offset === null) return index;
        bytes ??= Buffer.from(data, "base64");
        if (offset >= bytes.length) return yield* Effect.fail("out-of-range" as const);
        // 36 KiB leaves room for base64 and the operation envelope in a 64 KiB reply.
        return { data: bytes.subarray(offset, offset + 36 * 1024).toString("base64") };
      }),
    ),
  ]),
} satisfies ServerFeaturePlugin;
