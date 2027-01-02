import * as S from "effect/Schema";
import { defineFeatureOperation, defineFeatureScreenOperation } from "t3_api/feature";
import { defineFeatureCommand, defineFeatureScreenCommand } from "t3_api/feature-domain";
import { Change, Snapshot, Todo } from "./model.ts";
import { act, edit, read, show } from "./release.ts";

const number = Snapshot.fields.revision;
/** What the coordinator can do now. The rest is listed once some of it is done. */
const todo = S.Array(Todo);
export const board = defineFeatureOperation({
  ...read,
  input: S.Struct({
    page: S.optionalKey(number),
    revision: S.optionalKey(number),
    guide: S.optionalKey(S.Boolean),
  }),
  output: S.Struct({
    ...Snapshot.fields,
    /** Every page names the next one. Only the first lists what to do. */
    next: S.NullOr(number),
    todo: S.optionalKey(todo),
    guide: S.optionalKey(S.String),
  }),
  error: S.String,
});

export const change = defineFeatureCommand({
  ...edit,
  input: Change,
  output: S.Struct({
    revision: number,
    todo,
    request: S.NullOr(
      S.Union([
        S.Struct({
          tool: S.Literal("delegate_task"),
          owner: S.String,
          attempt: number,
          args: S.Struct({
            clientRequestId: S.String,
            title: S.String,
            task: S.String,
            isolation: S.optionalKey(S.Literal("worktree")),
          }),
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

export const screen = defineFeatureScreenOperation(show);
export const screenChange = defineFeatureScreenCommand(act);

/** A change was prepared from an older board. Nothing was saved. */
export const conflict = "Foreman changed. Refresh and review the current plan.";
