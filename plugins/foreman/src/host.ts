import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import type { FeatureEvidence } from "t3_api/feature-evidence";
import type { Heard } from "./answers.ts";

/*
 * What Foreman uses of T3 that no released plugin API has yet, by its shape in T3's own source
 * (packages/plugin-api/src/featureDomain.ts and featureRelease.ts, and the runtime request in
 * packages/contracts/src/orchestrationV2.ts). Once a nightly has it, only this file changes. The build
 * reads the release without T3, so nothing here may load `t3_api`.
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

/**
 * What became of these questions, which the thread of the running task asked. Nothing is said about one
 * that is still open. It fails only when the thread changed during the read, and then T3 tries again.
 */
export const readAnswers = (evidence: FeatureEvidence["Service"], ids: readonly string[]) =>
  Effect.gen(function* () {
    const heard = new Map<string, Heard>();
    if (!ids.length || !evidence.readRecords) return heard;
    const { revision } = yield* evidence.readWorkspace;
    const itemId = (id: string) => `turn-item:${id}`;
    const requests = yield* evidence.readRecords({ kind: "runtime-request", ids, revision });
    const items = yield* evidence.readRecords({ kind: "turn-item", ids: ids.map(itemId), revision });
    for (const { id, json } of requests.records) {
      const found = heardFrom(json, items.records.find((item) => item.id === itemId(id))?.json);
      if (found) heard.set(id, found);
    }
    for (const { id, reason } of requests.omitted)
      if (reason === "not-found") heard.set(id, { is: "unknown" });
    return heard;
  }).pipe(
    Effect.catchIf(
      ({ reason }) => reason !== "stale",
      ({ reason }) =>
        Effect.as(
          Effect.logWarning("Foreman could not read the user's answers", { reason }),
          new Map<string, Heard>(),
        ),
    ),
    Effect.mapError(({ reason }) => reason),
  );
