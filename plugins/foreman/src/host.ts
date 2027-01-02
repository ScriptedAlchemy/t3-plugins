import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import type { FeatureEvidence } from "t3_api/feature-evidence";
import type { Heard } from "./answers.ts";

/* What Foreman reads of T3's own records, which T3 hands over as JSON. */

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

/** T3 supplies active runs, but an already-held queue entry cannot start on its own. */
const Run = S.fromJsonString(S.Struct({ status: S.String, queueHeld: S.optionalKey(S.Boolean) }));
const decodeRun = S.decodeUnknownOption(Run);
const coming = (json: string) => {
  const run = Option.getOrUndefined(decodeRun(json));
  return run?.queueHeld === true ? undefined : run?.status;
};

const Worker = S.fromJsonString(S.Struct({ status: S.String }));
const decodeWorker = S.decodeUnknownOption(Worker);
const isOver = (json: string) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(
    Option.getOrUndefined(decodeWorker(json))?.status ?? "",
  );

/**
 * What T3 knows at the end of a run about its thread: what became of the questions it asked, which of its
 * workers are over, and whether another turn is active or queued to start. Open questions are omitted.
 * If the thread changed during the read, T3 runs the task again.
 */
export function readThread(
  evidence: Pick<FeatureEvidence["Service"], "query" | "readRecords">,
  questions: readonly string[],
  workers: readonly string[],
) {
  const heard = new Map<string, Heard>();
  const over = new Set<string>();
  let busy = false;
  let queuedOnly = false;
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
    // A pending or claimed worker delivery can belong to a turn that already ended.
    const statuses = turns.records.map(({ json }) => coming(json)).filter((status) => status !== undefined);
    busy = statuses.length > 0;
    queuedOnly = busy && statuses.every((status) => status === "queued");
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
    Effect.mapBoth({ onFailure: ({ reason }) => reason, onSuccess: () => ({ heard, over, busy, queuedOnly }) }),
  );
}
