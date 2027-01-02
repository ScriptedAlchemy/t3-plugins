/**
 * The decisions behind a written map that depend on order: who may send the one model request for a
 * pull request's head, what a late or lost answer may still change, and how long the page keeps
 * asking. They are plain functions of what is stored, with no imports, so the server, the page, the
 * tests and a model checker all run the same ones.
 */

/** Why no map was written. The first five were refused before anything was sent to a model. */
export type FailReason =
  | "background-off"
  | "daily-limit"
  | "no-model"
  | "model-gone"
  /** T3 would not send just then, as it will not while the thread is at work. */
  | "not-started"
  | "too-slow"
  | "no-answer"
  /** The provider answered with an error of its own. T3 does not say which. */
  | "provider-error"
  | "model-failed";

/** What is kept for one head of one pull request. `null` is nothing yet. */
export type Stored =
  | null
  | {
      readonly status: "writing";
      /** The job that holds the right to send. */
      readonly by: string;
      readonly at: number;
      /** Set in the same save that lets the request go, so a crash after it is known to have cost a call. */
      readonly sent: boolean;
      /** 2 when a first answer was already paid for and this job is the one repair. */
      readonly attempt: 1 | 2;
    }
  | { readonly status: "written"; readonly at: number }
  | { readonly status: "rejected"; readonly at: number }
  | { readonly status: "failed"; readonly reason: FailReason; readonly at: number };

/**
 * How long one try of the task that calls the model may take. The release declares it, the request
 * is timed inside it, and the sentence a reader is shown for a timeout states it.
 *
 * Five minutes, of the ten T3 allows a task that calls a model. A whole map took the models it was
 * tried with one to two minutes, so this is that with room for a slower one, and not so long that a
 * model that will never finish holds the head for ten.
 */
export const TASK_MS = 300_000;

/**
 * How long the shorter request after a timeout may take. It reads less than half as much and is
 * asked for less than half the answer, so a model that needs more than half the time again is not
 * going to write one.
 */
export const TIGHT_MS = TASK_MS / 2;

/**
 * How long a job's claim is believed without news. A claim is taken as the request leaves, and T3
 * ends the task when its time is up, so a claim older than a task's whole time and some more
 * belongs to a job that is gone. It has to stay longer than `TASK_MS`: a shorter one would let a
 * second job send while the first is still waiting for its answer.
 */
export const WRITING_MS = TASK_MS + 30_000;

/** A model may have been called for this outcome, so asking again is the user's decision. */
export const spent = (reason: FailReason): boolean =>
  reason === "too-slow" || reason === "no-answer" || reason === "provider-error" || reason === "model-failed";

/** What the record comes to for someone reading it now. An abandoned claim reads as its outcome. */
export function settled(record: Stored, now: number): Stored {
  if (record?.status !== "writing" || now - record.at < WRITING_MS) return record;
  // Nothing went out and nothing was paid for before: it is as if nobody had asked.
  if (!record.sent && record.attempt === 1) return null;
  return { status: "failed", reason: "no-answer", at: record.at };
}

/**
 * Whether a request to write may queue a job. A fresh request never repeats a model call this head
 * already had: only `again`, which is the user pressing retry, does.
 */
export function mayAsk(
  record: Stored,
  now: number,
  again: boolean,
): "queue" | "written" | "writing" | "spent" {
  const current = settled(record, now);
  if (current === null) return "queue";
  if (current.status === "writing") return "writing";
  if (again) return "queue";
  if (current.status === "written") return "written";
  if (current.status === "rejected") return "spent";
  return spent(current.reason) ? "spent" : "queue";
}

export interface Job {
  readonly key: string;
  readonly again: boolean;
  /** When the record this job was asked to replace was saved, or null when there was none. */
  readonly seen: number | null;
}

/**
 * What a job does when it starts, and again when its claim meets a newer save.
 * - `send`: claim the head and call the model.
 * - `yield`: another job has it, or it is already done. Nothing is sent.
 * - `lost`: this job's own request went out in an earlier try and no answer was saved. It may have
 *   been paid for, so it is not sent twice.
 */
export function onEntering(record: Stored, job: Job, now: number): "send" | "yield" | "lost" {
  if (record?.status === "writing" && record.by === job.key) return record.sent ? "lost" : "send";
  const current = settled(record, now);
  if (current === null) return "send";
  if (current.status === "writing") return "yield";
  // Retry replaces the record the user was looking at. If another retry already did, it is done.
  if (job.again) return current.at === job.seen ? "send" : "yield";
  if (current.status === "written" || current.status === "rejected") return "yield";
  return spent(current.reason) ? "yield" : "send";
}

/** Only the job that holds the claim may save over it. A job that was overtaken drops what it has. */
export const holds = (record: Stored, key: string): boolean =>
  record?.status === "writing" && record.by === key;

/** What came of one model request. */
export type Outcome =
  | { readonly kind: "map" }
  /** The model answered, and the answer is not a map of this change. */
  | { readonly kind: "rejected" }
  /** T3 ended the request at its time limit. */
  | { readonly kind: "slow" }
  /** T3 refused before sending. */
  | { readonly kind: "refused"; readonly reason: FailReason }
  /** The request left and came to nothing. `provider` when T3 says the provider itself reported an error. */
  | { readonly kind: "failed"; readonly provider?: boolean };

/**
 * What a job does with an outcome. One follow-up job is allowed, and only after a request that was
 * answered wrongly or too slowly: a repair that is told the problems, or the same question asked
 * for a shorter answer. So one request to write costs at most two model calls.
 */
export function afterOutcome(
  outcome: Outcome,
  attempt: 1 | 2,
): "save-map" | "repair" | "tighter" | "save-rejected" | { readonly fail: FailReason } {
  if (outcome.kind === "map") return "save-map";
  if (outcome.kind === "rejected") return attempt === 1 ? "repair" : "save-rejected";
  if (outcome.kind === "slow") return attempt === 1 ? "tighter" : { fail: "too-slow" };
  if (outcome.kind === "refused") return { fail: outcome.reason };
  return { fail: outcome.provider ? "provider-error" : "model-failed" };
}

/** What the page has heard about the map, as the read answers it. `at` is when that was saved. */
export type Heard =
  | { readonly state: "none" }
  | { readonly state: "writing" }
  | { readonly state: "written"; readonly at: number }
  | { readonly state: "rejected"; readonly at: number }
  | { readonly state: "failed"; readonly reason: FailReason; readonly at: number };

/**
 * What the page does with an answer.
 * - `show`, `rejected`, `failed`: it is over, with that result.
 * - `ask`: nothing usable is stored, so ask for the writing to start.
 * - `wait`: read again shortly.
 * - `gave-up`: it was asked for and no result came in time.
 */
export function nextStep(
  heard: Heard,
  page: {
    /** The page already asked for the writing to start in this request. */
    readonly asked: boolean;
    /** The user pressed retry, and it has not been passed on yet. */
    readonly again: boolean;
    /** When the record the page saw before it asked was saved. That record is old news after asking. */
    readonly seen: number | null;
    /** The waiting has gone on as long as it may. */
    readonly late: boolean;
  },
): "show" | "rejected" | "failed" | "ask" | "wait" | "gave-up" {
  const waiting = page.late ? "gave-up" : "wait";
  if (heard.state === "writing") return waiting;
  if (page.asked) {
    // Nothing yet, or what was there before: the job is still waiting its turn.
    if (heard.state === "none" || heard.at === page.seen) return waiting;
    return heard.state === "written" ? "show" : heard.state;
  }
  if (page.again || heard.state === "none") return "ask";
  if (heard.state === "written") return "show";
  if (heard.state === "rejected") return "rejected";
  return spent(heard.reason) ? "failed" : "ask";
}
