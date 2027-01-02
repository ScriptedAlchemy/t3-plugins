import * as S from "effect/Schema";
import { Board, Task, type Decision, type Progress } from "./model.ts";

const { progress: _, decision: __, ...shared } = Task.fields;
const claim = S.Struct({ threadId: S.String, key: S.String });
/**
 * How boards are saved since foreman-v1: one flat record per task, where only some fields go together.
 * `read` turns it into the board that everything else works with, and `write` turns it back.
 */
const StoredTask = S.Struct({
  ...shared,
  status: S.Literals(["waiting", "unconfirmed", "running", "review", "accepted"]),
  receipt: S.NullOr(S.String),
  evidence: S.NullOr(S.String),
  threadId: S.optionalKey(S.String),
  made: Task.fields.progress.members[3].fields.made,
  claim: S.optionalKey(claim),
  ended: S.optionalKey(S.String),
  verdict: S.optionalKey(
    S.Struct({
      reviewer: S.String,
      decision: S.Literals(["accept", "reject"]),
      reason: S.String,
      at: S.String,
      attempt: S.Int,
      checked: S.optionalKey(S.String),
      untested: S.optionalKey(S.String),
      checkedBy: S.optionalKey(S.String),
    }),
  ),
});
type StoredTask = typeof StoredTask.Type;
export const StoredBoard = S.Struct({ ...Board.fields, tasks: S.Array(StoredTask) });
export type StoredBoard = typeof StoredBoard.Type;

const person = "The user";
const coordinator = "The coordinator";
const noReason = "No note.";

function progressOf(task: StoredTask): Progress {
  const { receipt, evidence, threadId, made, claim: launch, ended } = task;
  const run = { receipt: receipt ?? "unknown", ...(threadId && { threadId }) };
  const result = { evidence: evidence ?? "No result was recorded.", ...(made && { made }) };
  switch (task.status) {
    case "waiting":
      return { is: "todo" };
    case "unconfirmed":
      // The first release could hold a place that no thread had taken. Nobody started that.
      return launch ? { is: "starting", claim: launch } : { is: "todo" };
    case "running":
      return { is: "working", ...(launch && { claim: launch }), ...run, ...(ended && { ended }) };
    case "review":
      return { is: "reported", ...run, ...result };
    case "accepted":
      return { is: "done", ...run, ...result };
  }
}

function decisionOf({ verdict }: StoredTask): Decision | undefined {
  if (!verdict) return undefined;
  const { reviewer, decision, reason, at, attempt: _, ...check } = verdict;
  const named = reviewer !== person && reviewer !== coordinator;
  return {
    by: reviewer === person ? "user" : "coordinator",
    accepted: decision === "accept",
    ...(reason !== noReason && { reason }),
    at,
    // Before the coordinator decided alone, this was whoever had looked.
    ...(named && { checkedBy: reviewer }),
    ...check,
  };
}

export function read(stored: StoredBoard): Board {
  const launched = stored.tasks.findLast(({ claim: launch }) => launch);
  return {
    ...stored,
    // Older boards name only the thread that launched the work. They wait for a go of their own: the
    // person agreed to each step then, and never to a run to the end.
    ...(!stored.coordinator &&
      launched?.claim && {
        coordinator: {
          ...{ threadId: launched.claim.threadId, idle: 0 },
          ended: launched.since ?? "1970-01-01T00:00:00.000Z",
        },
      }),
    tasks: stored.tasks.map((task) => {
      const { status: _, receipt: __, evidence: ___, threadId: _t, made: _m, ...rest } = task;
      const { claim: _c, ended: _e, verdict: _v, ...plan } = rest;
      const decision = decisionOf(task);
      return { ...plan, progress: progressOf(task), ...(decision && { decision }) };
    }),
  };
}

const statuses = {
  todo: "waiting",
  starting: "unconfirmed",
  working: "running",
  reported: "review",
  done: "accepted",
} as const;

export function write(board: Board): StoredBoard {
  return {
    ...board,
    tasks: board.tasks.map(({ progress, decision, ...plan }) => {
      const { is, ...fields } = progress;
      const { by, accepted, reason, ...check } = decision ?? {};
      return {
        ...plan,
        receipt: null,
        evidence: null,
        ...fields,
        status: statuses[is],
        ...(decision && {
          verdict: {
            ...check,
            at: decision.at,
            reviewer: by === "user" ? person : coordinator,
            decision: accepted ? "accept" : "reject",
            reason: reason ?? noReason,
            attempt: plan.attempt,
          },
        }),
      };
    }),
  };
}
