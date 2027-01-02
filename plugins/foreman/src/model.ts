import * as S from "effect/Schema";

const text = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(2048));
const name = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(128));
const line = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(300));
const id = S.String.check(S.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/));
const count = S.Int.check(S.isGreaterThanOrEqualTo(0));
const capacity = S.Int.check(S.isBetween({ minimum: 1, maximum: 32 }));
const receipt = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(512));
const threadId = receipt;
/** One launch or schedule, by the thread that asked T3 for it. */
const claim = S.Struct({ threadId, key: name });
const wave = S.Struct({ id, title: name });
const plan = {
  id,
  waveId: id,
  title: name,
  brief: text,
  owner: name,
  needs: S.Array(id).check(S.isMaxLength(32)),
  /** It changes no file, so its worker needs no checkout of its own. */
  readOnly: S.optionalKey(S.Literal(true)),
  /** What it does that cannot be undone or leaves this machine, such as "Pushes main to GitHub". */
  outside: S.optionalKey(line),
  /** The person's words that allow it. Without them it never starts. */
  allowed: S.optionalKey(line),
};

const webUrl = S.String.check(S.isPattern(/^https?:\/\/\S+$/), S.isMaxLength(2048));
/** Something an agent made. T3 opens it from the board. */
export const Artifact = S.Union([
  S.Struct({
    kind: S.Literal("pull-request"),
    repository: S.String.check(S.isPattern(/^[\w.-]+(\/[\w.-]+)+$/), S.isMaxLength(200)),
    number: S.Int.check(S.isGreaterThan(0)),
    url: webUrl,
  }),
  S.Struct({
    kind: S.Literal("commit"),
    sha: S.String.check(S.isPattern(/^[0-9a-f]{7,64}$/)),
    title: name,
  }),
  S.Struct({ kind: S.Literal("file"), path: receipt }),
  S.Struct({ kind: S.Literal("url"), title: name, url: webUrl }),
]);
export type Artifact = typeof Artifact.Type;
const result = {
  evidence: text,
  made: S.optionalKey(S.Array(Artifact).check(S.isMaxLength(8))),
};

const question = {
  /** A choice no evidence settles, work that keeps coming back, or a stop the person asked for. */
  because: S.Literals(["choice", "stuck", "stop"]),
  text: line,
  /** One line that says why nobody else could settle it. */
  why: line,
  context: S.optionalKey(text),
  options: S.Array(S.Struct({ label: name, leads: S.optionalKey(line) })).check(
    S.isMinLength(2),
    S.isMaxLength(4),
  ),
  /** The label the coordinator would take. */
  recommend: S.optionalKey(name),
};
const Question = S.Struct({
  ...question,
  at: name,
  answer: S.optionalKey(
    S.Struct({
      choice: name,
      note: S.optionalKey(text),
      at: name,
      /** The coordinator wrote down what the person said in the thread. */
      relayed: S.optionalKey(S.Literal(true)),
      /** The coordinator has acted on it. It stays, for the worker and for the person. */
      acted: S.optionalKey(S.Literal(true)),
    }),
  ),
});

/** What an accepted result rests on. */
const check = {
  checked: S.optionalKey(text),
  untested: S.optionalKey(text),
  /** Another agent that took a look for the coordinator. */
  checkedBy: S.optionalKey(name),
};
const Decision = S.Struct({
  by: S.Literals(["coordinator", "user"]),
  accepted: S.Boolean,
  reason: S.optionalKey(text),
  at: name,
  ...check,
});
export type Decision = typeof Decision.Type;

const Progress = S.Union([
  S.Struct({ is: S.Literal("todo") }),
  S.Struct({ is: S.Literal("starting"), claim }),
  S.Struct({
    is: S.Literal("working"),
    /** Who launched it. T3 tells that thread when the worker is done. */
    claim: S.optionalKey(claim),
    receipt,
    threadId: S.optionalKey(threadId),
    /** When T3 said that the worker's run was over. */
    ended: S.optionalKey(name),
  }),
  S.Struct({ is: S.Literal("reported"), receipt, threadId: S.optionalKey(threadId), ...result }),
  S.Struct({ is: S.Literal("done"), receipt, threadId: S.optionalKey(threadId), ...result }),
]);
export type Progress = typeof Progress.Type;

export const Task = S.Struct({
  ...plan,
  attempt: count,
  progress: Progress,
  /** When the progress or the plan of this task last changed. Boards from foreman-v1 lack it. */
  since: S.optionalKey(name),
  question: S.optionalKey(Question),
  /** The last accept or redo. Until the next one, it tells the worker why the work came back. */
  decision: S.optionalKey(Decision),
  /** How often the coordinator sent results back since a person last decided. */
  returns: S.optionalKey(count),
  /** A receipt belongs to one attempt for good. */
  priorReceipts: S.optionalKey(S.Array(receipt)),
});
export type Task = typeof Task.Type;

export const Board = S.Struct({
  title: name,
  capacity,
  paused: S.Boolean,
  at: S.NullOr(name),
  scheduleReceipt: S.NullOr(receipt),
  scheduleClaim: S.optionalKey(claim),
  /** The thread that runs the plan. */
  coordinator: S.optionalKey(
    S.Struct({
      threadId,
      /** How many of its runs in a row left work undone and changed nothing here. */
      idle: count,
      /** When its last run ended. It is gone once the thread writes again. */
      ended: S.optionalKey(name),
      /** The person stopped that run. Until they say go again, nobody wakes the thread. */
      stopped: S.optionalKey(S.Literal(true)),
    }),
  ),
  /** The person said go, in Foreman or in the thread. From then on it runs to the end by itself. */
  going: S.optionalKey(S.Literal(true)),
  /** The plan is being written or changed. */
  planning: S.optionalKey(S.Literal(true)),
  /** The person decides on every result. */
  reviews: S.optionalKey(S.Literal("user")),
  waves: S.Array(wave),
  tasks: S.Array(Task),
  history: S.Array(S.Struct({ at: name, message: S.String, taskId: S.NullOr(id) })),
});
export type Board = typeof Board.Type;
export type Wave = typeof wave.Type;
export const Snapshot = S.Struct({ revision: count, board: Board });
export type Snapshot = typeof Snapshot.Type;

const attempt = { taskId: id, attempt: count };
export const Action = S.Union([
  // The coordinator plans,
  S.Struct({ type: S.Literal("planning"), on: S.Boolean }),
  S.Struct({ type: S.Literal("configure"), title: name, capacity }),
  S.Struct({ type: S.Literal("wave"), ...wave.fields }),
  S.Struct({ type: S.Literal("task"), ...plan }),
  S.Struct({ type: S.Literal("drop"), taskId: id, reason: text }),
  // hands out,
  S.Struct({ type: S.Literal("dispatch"), taskId: id }),
  S.Struct({
    type: S.Literal("link"),
    ...attempt,
    receipt,
    threadId: S.optionalKey(threadId),
  }),
  S.Struct({ type: S.Literal("claimSchedule"), at: name }),
  S.Struct({ type: S.Literal("scheduled"), at: name, receipt, key: S.optionalKey(name) }),
  // and decides.
  S.Struct({ type: S.Literal("report"), ...attempt, ...result }),
  S.Struct({ type: S.Literal("accept"), ...attempt, ...check, reason: S.optionalKey(text) }),
  S.Struct({ type: S.Literal("ask"), taskId: id, ...question }),
  // The person answers and steers. The coordinator may redo work too, and pass on what they said.
  S.Struct({ type: S.Literal("redo"), ...attempt, reason: text, owner: S.optionalKey(name) }),
  S.Struct({
    type: S.Literal("answer"),
    taskId: id,
    /** Which question, so an answer never lands on a newer one. */
    asked: name,
    choice: name,
    note: S.optionalKey(text),
  }),
  /**
   * Go, in this thread. If another one ran the plan, this one does from now on. The coordinator passes on
   * a go that the person said in its thread.
   */
  S.Struct({ type: S.Literal("start"), threadId: S.optionalKey(threadId) }),
  S.Struct({ type: S.Literal("pause"), paused: S.Boolean }),
  S.Struct({ type: S.Literal("schedule"), at: S.NullOr(name) }),
  S.Struct({ type: S.Literal("reviews"), by: S.Literals(["coordinator", "user"]) }),
]);
export type Action = typeof Action.Type;
/** Without a revision, the action runs on the board as it is. Each names its own task and attempt. */
export const Change = S.Struct({ revision: S.optionalKey(count), action: Action });

/** What the coordinator can do now without waiting for anyone. */
export const Todo = S.Union([
  S.Struct({
    do: S.Literals(["act", "link", "report", "decide", "dispatch"]),
    taskId: id,
    attempt: count,
  }),
  S.Struct({ do: S.Literals(["complete-plan", "claimSchedule"]) }),
]);
export type Todo = typeof Todo.Type;
