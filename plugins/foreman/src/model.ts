import * as S from "effect/Schema";

const text = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(2048));
const name = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(128));
const id = S.String.check(S.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/));
const count = S.Int.check(S.isGreaterThanOrEqualTo(0));
const capacity = S.Int.check(S.isBetween({ minimum: 1, maximum: 32 }));
const wave = S.Struct({ id, title: name });
const task = S.Struct({
  id,
  waveId: id,
  title: name,
  brief: text,
  owner: name,
  needs: S.Array(id).check(S.isMaxLength(32)),
});
const attempt = { taskId: id, attempt: count };
const receipt = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(512));
const threadId = receipt;
const claim = S.Struct({ threadId, key: name });
const webUrl = S.String.check(S.isPattern(/^https?:\/\/\S+$/), S.isMaxLength(2048));
/** Something an agent made. T3 opens it from the board. */
export const Artifact = S.Union([
  S.Struct({
    kind: S.Literal("pull-request"),
    repository: S.String.check(S.isPattern(/^[\w.-]+(\/[\w.-]+)+$/), S.isMaxLength(200)),
    number: S.Int.check(S.isGreaterThan(0)),
    url: webUrl,
  }),
  S.Struct({ kind: S.Literal("file"), path: receipt }),
  S.Struct({ kind: S.Literal("url"), title: name, url: webUrl }),
]);
export type Artifact = typeof Artifact.Type;
const made = S.Array(Artifact).check(S.isMaxLength(8));
const decision = S.Literals(["accept", "reject"]);
const scheduled = S.NullOr(name);
export const Action = S.Union([
  S.Struct({ type: S.Literal("configure"), title: name, capacity }),
  S.Struct({ type: S.Literal("pause"), paused: S.Boolean }),
  S.Struct({ type: S.Literal("wave"), ...wave.fields }),
  S.Struct({ type: S.Literal("task"), ...task.fields }),
  S.Struct({ type: S.Literal("schedule"), at: scheduled }),
  S.Struct({ type: S.Literal("scheduled"), at: name, receipt, key: S.optionalKey(name) }),
  S.Struct({ type: S.Literal("dispatch"), taskId: id, threadId: S.optionalKey(threadId) }),
  S.Struct({ type: S.Literal("claim"), ...attempt, threadId }),
  S.Struct({ type: S.Literal("claimSchedule"), at: name, threadId }),
  S.Struct({
    type: S.Literal("link"),
    ...attempt,
    receipt,
    threadId: S.optionalKey(threadId),
  }),
  S.Struct({
    type: S.Literal("report"),
    ...attempt,
    evidence: text,
    made: S.optionalKey(made),
  }),
  S.Struct({ type: S.Literal("verify"), ...attempt, reviewer: name, decision, reason: text }),
  S.Struct({ type: S.Literal("replace"), ...attempt, owner: name, reason: text }),
]);
export type Action = typeof Action.Type;

export const Task = S.Struct({
  ...task.fields,
  attempt: count,
  status: S.Literals(["waiting", "unconfirmed", "running", "review", "accepted"]),
  receipt: S.NullOr(receipt),
  evidence: S.NullOr(text),
  /** When the status last changed. Boards from foreman-v1 lack it. */
  since: S.optionalKey(name),
  /** The worker's own T3 thread. */
  threadId: S.optionalKey(threadId),
  made: S.optionalKey(made),
  claim: S.optionalKey(claim),
  priorReceipts: S.optionalKey(S.Array(receipt)),
  verdict: S.optionalKey(
    S.Struct({ reviewer: name, decision, reason: text, at: name, attempt: count }),
  ),
});
export type Task = typeof Task.Type;
export const Board = S.Struct({
  title: name,
  capacity,
  paused: S.Boolean,
  at: scheduled,
  scheduleReceipt: S.NullOr(receipt),
  scheduleClaim: S.optionalKey(claim),
  waves: S.Array(wave),
  tasks: S.Array(Task),
  history: S.Array(S.Struct({ at: name, message: S.String, taskId: S.NullOr(id) })),
});
export type Board = typeof Board.Type;
export type Wave = typeof wave.Type;
export const Snapshot = S.Struct({ revision: count, board: Board });
export type Snapshot = typeof Snapshot.Type;
export const Change = S.Struct({ revision: count, action: Action });
