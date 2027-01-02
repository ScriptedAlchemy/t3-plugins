import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import type { FeatureEvidence } from "t3_api/feature-evidence";
import type { Heard } from "./answers.ts";

/*
 * What Foreman uses of T3 that no released plugin API has yet, by its shape in T3's own source
 * (packages/plugin-api/src/featureDomain.ts and featureRelease.ts, and the runtime request in
 * packages/contracts/src/orchestrationV2.ts). Once a nightly has it, only this file changes, and the
 * `threadWake` of release.ts.
 */

/** Gives a thread of this project another turn, once per key. T3 names the plugin to the agent. */
export interface ThreadWake {
  readonly type: "thread.wake";
  readonly threadId: string;
  readonly key: string;
  /** One line for the person, in the thread. */
  readonly summary: string;
  /** What the agent reads. */
  readonly text: string;
}
/** The released types do not list the wake among the intents of a command or a task. */
export const intents = (wakes: readonly ThreadWake[]) => wakes as readonly never[];

/** Lets a phone open the question itself instead of the screen behind this line. */
export const opensRequest = <Item extends object>(
  item: Item,
  request: { readonly threadId: string; readonly requestId: string },
): Item => ({ ...item, request });

/** The thread whose agent sent a command. A person's client has none. */
export const callingThread = (principal: {
  readonly sessionId: string;
  readonly threadId?: string;
}): string | undefined => principal.threadId;

const Responder = S.Struct({ type: S.Literals(["person", "agent"]) });
/** T3's record of a question. `respondedBy` is missing when T3 does not know who it was. */
const Request = S.fromJsonString(
  S.Struct({
    status: S.String,
    decision: S.optionalKey(S.String),
    answers: S.optionalKey(S.Record(S.String, S.Unknown)),
    respondedBy: S.optionalKey(Responder),
  }),
);
const Item = S.fromJsonString(
  S.Struct({ questions: S.Array(S.Struct({ id: S.String, question: S.String })) }),
);
const decodeRequest = S.decodeUnknownOption(Request);
const decodeItem = S.decodeUnknownOption(Item);
const words = (answer: unknown) =>
  (Array.isArray(answer) ? answer : [answer]).filter((one) => typeof one === "string").join(", ");

/** One record of a question, and the item in the chat that holds its words. */
export function heardFrom(request: string, item: string | undefined): Heard | undefined {
  const record = Option.getOrUndefined(decodeRequest(request));
  if (!record || record.status === "pending") return undefined;
  const byPerson = record.respondedBy?.type === "person";
  const { answers, decision } = record;
  if (!answers || decision === "cancel") return { is: "dismissed", byPerson };
  const { questions } = Option.getOrUndefined(decodeItem(item)) ?? { questions: [] };
  const replies = questions.flatMap(({ id, question }) => {
    const answer = words(answers[id]);
    return answer ? [{ question, answer }] : [];
  });
  return { is: "answered", byPerson, replies };
}

/** T3 holds what is queued behind a turn that failed or was stopped. Such a turn never starts by itself. */
const Run = S.fromJsonString(S.Struct({ queueHeld: S.optionalKey(S.Boolean) }));
const decodeRun = S.decodeUnknownOption(Run);
export const isComing = (json: string) => {
  const run = Option.getOrUndefined(decodeRun(json));
  return run !== undefined && run.queueHeld !== true;
};

const Worker = S.fromJsonString(S.Struct({ status: S.String }));
const decodeWorker = S.decodeUnknownOption(Worker);
const isOver = (json: string) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(
    Option.getOrUndefined(decodeWorker(json))?.status ?? "",
  );

/**
 * What T3 knows at the end of a run about its thread: what became of the questions that it asked, which of
 * the workers that it started are over, and whether another turn runs or is queued already. Nothing is said
 * about a question that is still open. It fails only when the thread changed during the read, and then T3
 * runs the task again.
 */
export function readThread(
  evidence: FeatureEvidence["Service"],
  questions: readonly string[],
  workers: readonly string[],
) {
  const heard = new Map<string, Heard>();
  const over = new Set<string>();
  let busy = false;
  return Effect.gen(function* () {
    const { readRecords } = evidence;
    if (!readRecords) return;
    const active = yield* evidence.query({ kind: "run", activeOnly: true, limit: 20 });
    const { revision } = active;
    const read = (
      kind: "run" | "runtime-request" | "turn-item" | "subagent",
      ids: readonly string[],
    ) =>
      ids.length
        ? readRecords({ kind, ids, revision })
        : Effect.succeed({ records: [], omitted: [] });
    const turns = yield* read(
      "run",
      active.items.map(({ id }) => id),
    );
    busy = turns.records.some(({ json }) => isComing(json));
    const itemId = (id: string) => `turn-item:${id}`;
    const requests = yield* read("runtime-request", questions);
    const items = yield* read("turn-item", questions.map(itemId));
    for (const { id, json } of requests.records) {
      const found = heardFrom(json, items.records.find((item) => item.id === itemId(id))?.json);
      if (found) heard.set(id, found);
    }
    for (const { id, reason } of requests.omitted)
      if (reason === "not-found") heard.set(id, { is: "unknown" });
    for (const { id, json } of (yield* read("subagent", workers)).records)
      if (isOver(json)) over.add(id);
  }).pipe(
    Effect.catchIf(
      ({ reason }) => reason !== "stale",
      ({ reason }) => Effect.logWarning("Foreman could not read its thread in T3", { reason }),
    ),
    Effect.mapBoth({ onFailure: ({ reason }) => reason, onSuccess: () => ({ heard, over, busy }) }),
  );
}
