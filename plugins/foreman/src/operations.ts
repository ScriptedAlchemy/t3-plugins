import * as S from "effect/Schema";
import { defineFeatureOperation } from "t3_api/feature";
import { defineFeatureCommand } from "t3_api/feature-domain";
import { Change, Snapshot } from "./model.ts";
import { edit, read } from "./release.ts";

const number = Snapshot.fields.revision;
export const board = defineFeatureOperation({
  ...read,
  input: S.Struct({ page: S.optionalKey(number), revision: S.optionalKey(number) }),
  output: S.Struct({ ...Snapshot.fields, next: S.NullOr(number) }),
  error: S.String,
});

export const change = defineFeatureCommand({
  ...edit,
  input: Change,
  output: S.Struct({
    revision: number,
    request: S.NullOr(
      S.Union([
        S.Struct({
          tool: S.Literal("delegate_task"),
          owner: S.String,
          attempt: number,
          args: S.Struct({ clientRequestId: S.String, title: S.String, task: S.String }),
        }),
        S.Struct({
          tool: S.Literal("schedule_task"),
          args: S.Struct({
            clientRequestId: S.String,
            bindToCurrentThread: S.Literal(true),
            prompt: S.String,
            schedule: S.Struct({ type: S.Literal("once"), runAt: S.String }),
          }),
        }),
      ]),
    ),
  }),
  error: S.String,
});
