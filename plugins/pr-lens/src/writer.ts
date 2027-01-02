/**
 * What the page, the server and the model pass each other about a written map, as schemas: the
 * facts of a change the page sends, the draft a model returns, what is kept, and what a read
 * answers. Everything that crosses a boundary is bounded here, so a request can carry a change and
 * nothing else.
 */
import * as Schema from "effect/Schema";

import { readMap, writeMap } from "./release.ts";

const text = (maximum: number) => Schema.String.check(Schema.isMaxLength(maximum));
const path = Schema.String.check(Schema.isBetweenLength(1, 512));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const names = Schema.Array(text(200)).check(Schema.isMaxLength(12));
const revision = Schema.NullOr(text(64));

/** The most files a request describes one by one. The rest are counted. */
export const MAX_FILES = 160;
/** One added line as the model sees it. A longer one is cut by the page. */
export const MAX_LINE = 200;

export const MapFile = Schema.Struct({
  path,
  role: Schema.Literals(["source", "test", "docs", "config"]),
  /** The step of the reading order it belongs to, from 1. */
  step: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 400 })),
  change: Schema.Literals(["added", "modified", "removed"]),
  additions: count,
  deletions: count,
  adds: names,
  uses: names,
  edits: names,
  /** Changed tests that exercise it. */
  tests: Schema.Array(path).check(Schema.isMaxLength(8)),
  /** Another changed file that carries the same lines. */
  twin: Schema.optionalKey(path),
  /** Runs of added lines, in file order: the first line's number, then the lines. */
  lines: Schema.Array(
    Schema.Struct({
      line: Schema.Int.check(Schema.isGreaterThan(0)),
      text: Schema.Array(text(MAX_LINE)).check(Schema.isBetweenLength(1, 400)),
    }),
  ).check(Schema.isMaxLength(64)),
});
export type MapFile = typeof MapFile.Type;

/**
 * A change as the page describes it. The server writes the model's instructions around it, so this
 * is the only thing a caller decides, and all of it is quoted to the model as data.
 */
export const MapRequest = Schema.Struct({
  url: Schema.String.check(Schema.isBetweenLength(1, 2048)),
  head: revision,
  base: revision,
  /** The user asked for a new map in place of the one saved at `seen`. */
  again: Schema.optionalKey(Schema.Literal(true)),
  /** When the record the page last saw for this head was saved. */
  seen: Schema.NullOr(Schema.Number),
  title: Schema.optionalKey(text(300)),
  description: Schema.optionalKey(text(4000)),
  /** What each step of the reading order is called. */
  steps: Schema.Array(
    Schema.Struct({ title: text(200), untested: Schema.Boolean }),
  ).check(Schema.isMaxLength(400)),
  /** In reading order. */
  files: Schema.Array(MapFile).check(Schema.isBetweenLength(1, MAX_FILES)),
  /** Changed files beyond those listed. */
  more: count,
  additions: count,
  deletions: count,
});
export type MapRequest = typeof MapRequest.Type;

/**
 * A key that may hold nothing is still there, with null. A provider with strict structured output
 * refuses a schema in which a property is missing from `required`, so no key of the draft is
 * optional. T3 makes the JSON schema and the decoder from this one codec, so an answer that leaves
 * a key out is dropped by T3, and the one repair is told to put every key in.
 */
const maybe = <S extends Schema.Top>(schema: S) => Schema.NullOr(schema);
/** A plain JSON number. `Schema.Number` would also offer "NaN" and "Infinity" as strings. */
const number = Schema.Finite;
const fileRef = Schema.Struct({
  path: Schema.String,
  startLine: maybe(number),
  endLine: maybe(number),
});

/**
 * What the model writes: only what takes judgment. It is loose in what a value may be, on purpose.
 * T3 drops an answer that does not decode without saying why, so lengths, ids and names are checked
 * afterwards, where each problem can be named and sent back for the one repair. It is strict in its
 * shape: every key required, nothing else allowed, and only the keywords `type`, `properties`,
 * `required`, `additionalProperties`, `items` and `anyOf` in its JSON schema.
 */
export const MapDraft = Schema.Struct({
  title: Schema.String,
  summary: Schema.String,
  lanes: Schema.Array(
    Schema.Struct({ id: Schema.String, label: Schema.String, subtitle: maybe(Schema.String) }),
  ),
  cards: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      kind: Schema.String,
      delta: Schema.String,
      lane: Schema.String,
      subtitle: maybe(Schema.String),
      summary: maybe(Schema.String),
      files: Schema.Array(fileRef),
    }),
  ),
  arrows: Schema.Array(
    Schema.Struct({
      from: Schema.String,
      to: Schema.String,
      label: maybe(Schema.String),
      kind: Schema.String,
      delta: Schema.String,
      hero: maybe(Schema.Boolean),
    }),
  ),
  flow: maybe(
    Schema.Struct({
      title: Schema.String,
      steps: Schema.Array(
        Schema.Struct({
          from: Schema.String,
          to: Schema.String,
          label: Schema.String,
          kind: maybe(Schema.String),
          delta: Schema.String,
          note: maybe(Schema.String),
        }),
      ),
    }),
  ),
  tables: maybe(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        store: Schema.String,
        delta: Schema.String,
        columns: Schema.Array(
          Schema.Struct({
            name: Schema.String,
            type: Schema.String,
            key: maybe(Schema.String),
            delta: Schema.String,
            previousType: maybe(Schema.String),
          }),
        ),
        files: Schema.Array(fileRef),
      }),
    ),
  ),
  tour: Schema.Array(
    Schema.Struct({
      heading: Schema.String,
      body: Schema.String,
      cards: maybe(Schema.Array(Schema.String)),
      /** Steps of the flow, by number from 1. */
      steps: maybe(Schema.Array(number)),
      tables: maybe(Schema.Array(Schema.String)),
    }),
  ),
});
export type MapDraft = typeof MapDraft.Type;

type Loose<T> =
  T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Loose<Item>>
    : T extends object
      ? { readonly [K in keyof T as null extends T[K] ? never : K]: Loose<T[K]> } & {
          readonly [K in keyof T as null extends T[K] ? K : never]?: Loose<T[K]>;
        }
      : T;
/** A draft in which a key that holds nothing may also be left out. What reads a draft takes this. */
export type MapDraftInput = Loose<MapDraft>;

/** A model the user chose, with T3's mark of the account and settings it was offered under. */
export const Choice = Schema.Struct({
  instanceId: Schema.String.check(Schema.isBetweenLength(1, 256)),
  model: Schema.String.check(Schema.isBetweenLength(1, 256), Schema.isTrimmed()),
  revision: Schema.String.check(Schema.isBetweenLength(1, 128)),
});
export type Choice = typeof Choice.Type;

export const WriterSettings = Schema.Struct({
  model: Choice,
  changedAt: Schema.String,
  /** The host's id of the save, so a request knows which choice it was made under. */
  savedBy: Schema.String,
});
export type WriterSettings = typeof WriterSettings.Type;

export const FailReason = Schema.Literals([
  "background-off",
  "daily-limit",
  "no-model",
  "model-gone",
  "not-started",
  "too-slow",
  "no-answer",
  "provider-error",
  "model-failed",
]);

const problems = Schema.Array(text(400)).check(Schema.isMaxLength(12));
/**
 * What T3 said when a request ended, kept so that causes can be told apart afterwards: a provider
 * that refused the request or broke (`provider`), a time limit (`deadline`), an answer T3 could
 * not decode (`invalid-output`). `sent` says whether the request had left. T3 passes a code and
 * never the provider's own words, and the reader is shown neither.
 */
const cause = {
  code: Schema.optionalKey(text(64)),
  sent: Schema.optionalKey(Schema.Boolean),
};

/** What is kept for one head of one pull request. See `Stored` in writerRules.ts. */
export const MapRecord = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("writing"),
    by: Schema.String,
    at: Schema.Number,
    sent: Schema.Boolean,
    attempt: Schema.Literals([1, 2]),
  }),
  Schema.Struct({
    status: Schema.Literal("written"),
    at: Schema.Number,
    /** A PR Lens graph document that passed `checkWrittenMap` when it was saved. */
    doc: Schema.Unknown,
    uncovered: Schema.Array(Schema.String),
    writer: Schema.String,
  }),
  Schema.Struct({ status: Schema.Literal("rejected"), at: Schema.Number, problems, ...cause }),
  Schema.Struct({ status: Schema.Literal("failed"), at: Schema.Number, reason: FailReason, ...cause }),
]);
export type MapRecord = typeof MapRecord.Type;

/** What the page asks the read: which head of which pull request. */
export const MapQuestion = Schema.Struct({ url: MapRequest.fields.url, head: revision });

/** What the read answers. It never starts anything. */
export const MapAnswer = Schema.Union([
  Schema.Struct({ state: Schema.Literals(["none", "writing"]) }),
  Schema.Struct({
    state: Schema.Literal("written"),
    at: Schema.Number,
    doc: Schema.Unknown,
    uncovered: Schema.Array(Schema.String),
    writer: Schema.String,
  }),
  Schema.Struct({ state: Schema.Literal("rejected"), at: Schema.Number, problems, ...cause }),
  Schema.Struct({ state: Schema.Literal("failed"), at: Schema.Number, reason: FailReason, ...cause }),
]);
export type MapAnswer = typeof MapAnswer.Type;

/** What a job carries from the request that queued it to the task that runs it. */
export const MapJob = Schema.Struct({
  /** Which record it writes. */
  id: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  /** Names the job across its tries, and marks its claim in the record. */
  key: Schema.String.check(Schema.isBetweenLength(1, 128)),
  attempt: Schema.Literals([1, 2]),
  /** What was wrong with the first answer, for a repair. */
  problems: Schema.optionalKey(problems),
  /** The first request ran out of time, so this one asks for a shorter answer from less text. */
  tight: Schema.optionalKey(Schema.Literal(true)),
  request: MapRequest,
});
export type MapJob = typeof MapJob.Type;

/** The read the page reaches through `featureContext.operations`. */
export const readWrittenMap = {
  ...readMap,
  input: MapQuestion,
  output: MapAnswer,
  error: Schema.Never,
} as const;

/**
 * The request to write, which queues the one task that may call a model.
 * - `written`: there is a map for this head already. Read it.
 * - `writing`: a job has this head now.
 * - `spent`: a model already answered for this head without a usable map. Only `again` asks twice.
 * - `no-model`: no model is chosen in Settings.
 */
export const writeWrittenMap = {
  ...writeMap,
  input: MapRequest,
  output: Schema.Struct({ state: Schema.Literal("queued") }),
  error: Schema.Literals(["written", "writing", "spent", "no-model"]),
} as const;
