import * as S from "effect/Schema";

const text = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(2048));
const name = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(128));
const line = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(300));
const id = S.String.check(S.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/));
const count = S.Int.check(S.isGreaterThanOrEqualTo(0));
const capacity = S.Int.check(S.isBetween({ minimum: 1, maximum: 32 }));
const receipt = S.String.check(S.isTrimmed(), S.isNonEmpty(), S.isMaxLength(512));
const threadId = receipt;
/** One launch, by the thread that asked T3 for it. T3 starts one worker for one key. */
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
  /** The only system it can be done on. The plan never names a machine. */
  system: S.optionalKey(S.Literals(["macos", "linux", "windows"])),
  /** It builds or runs test suites, so it may go to a machine that has more room. */
  heavy: S.optionalKey(S.Literal(true)),
};

/** One row of the Machines plugin's list, as the coordinator read it. */
const Machine = S.Struct({
  environmentId: receipt,
  label: S.String.check(S.isMaxLength(300)),
  /** Only "free" and "busy" machines get work. */
  verdict: S.String.check(S.isMaxLength(64)),
  os: S.optionalKey(S.String.check(S.isMaxLength(300))),
  /** Why it cannot do this task, such as a missing model or project. */
  unfit: S.optionalKey(line),
});
export type Machine = typeof Machine.Type;
const commit = S.String.check(S.isPattern(/^([0-9a-f]{40}|[0-9a-f]{64})$/));
/** The plan's code as it was pushed for a worker elsewhere. */
const pushed = S.Struct({ branch: line, commit });
/**
 * Where the worker of the current attempt runs, and why. Tasks that need nothing special have none. On a task
 * that has not started, it says why it could not: it waits for an agent here, for a machine or for the person.
 */
const Place = S.Struct({
  reason: text,
  /** Missing when it runs here. */
  machine: S.optionalKey(
    S.Struct({
      environmentId: receipt,
      label: S.String,
      /** Where the worker starts, and the branch that it pushes its commits to. */
      from: pushed,
      branch: line,
    }),
  ),
  /** A machine with the system that it needs has no room. Since when it waits, and when to look again. */
  waits: S.optionalKey(S.Struct({ since: name, again: name })),
  /** No machine with that system can do it. Only the person can change that. */
  missing: S.optionalKey(S.Literal(true)),
});
export type Place = typeof Place.Type;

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

/** A question that the coordinator put to the person in T3, which holds the card and the answer. */
const Asked = S.Struct({
  /** The thread that asked. Its record in T3 has the answer. */
  threadId,
  requestId: receipt,
  text,
  at: name,
  /** What the person said. Until then it holds back this task and what needs it. */
  choice: S.optionalKey(text),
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
  place: S.optionalKey(Place),
  /** When the progress or the plan of this task last changed. Boards from foreman-v1 lack it. */
  since: S.optionalKey(name),
  /** T3's record says that a person allowed what `outside` names. Without it the task never starts. */
  allowed: S.optionalKey(line),
  asked: S.optionalKey(Asked),
  /** The last accept or redo. Until the next one, it tells the worker why the work came back. */
  decision: S.optionalKey(Decision),
  /** How often a result of this task came back, whoever sent it, and why the last time. */
  sentBack: S.optionalKey(S.Struct({ times: count, reason: text })),
  /** How often the coordinator sent results back since a person last decided. */
  returns: S.optionalKey(count),
});
export type Task = typeof Task.Type;

export const Board = S.Struct({
  title: name,
  capacity,
  paused: S.Boolean,
  at: S.NullOr(name),
  scheduleReceipt: S.NullOr(receipt),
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
  /** When Foreman last asked T3 for a turn of this thread. */
  woken: S.optionalKey(S.Struct({ threadId, at: name })),
  /** The person said go, in Foreman or in the thread. From then on it runs to the end by itself. */
  going: S.optionalKey(S.Literal(true)),
  /** The plan is being written or changed. */
  planning: S.optionalKey(S.Literal(true)),
  /** How the names of this plan's branches on the shared remote start, once it has any. */
  shared: S.optionalKey(line),
  /** The system of each machine that ever said so. One that is silent or full is still known by it. */
  systems: S.optionalKey(S.Record(S.String, S.String)),
  /** The next turn that T3 was asked for, to look for a machine again. */
  look: S.optionalKey(S.Struct({ at: name, receipt })),
  /** The last attempt of each dropped task that had one. A new task with its name counts on from there. */
  dropped: S.optionalKey(S.Record(S.String, count)),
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
  S.Struct({
    type: S.Literal("dispatch"),
    taskId: id,
    /** For a task with `system` or `heavy`: every row of machine_load, or none without that tool. */
    machines: S.optionalKey(S.Array(Machine).check(S.isMaxLength(64))),
    /** The plan's code is on the shared remote, or why it cannot be. */
    pushed: S.optionalKey(pushed),
    unshared: S.optionalKey(line),
  }),
  S.Struct({
    type: S.Literal("link"),
    ...attempt,
    receipt,
    threadId: S.optionalKey(threadId),
    /** The machine of T3's `remoteChild`, for a worker elsewhere. */
    environmentId: S.optionalKey(receipt),
  }),
  S.Struct({ type: S.Literal("scheduled"), at: name, receipt }),
  // and decides.
  S.Struct({ type: S.Literal("report"), ...attempt, ...result }),
  S.Struct({
    type: S.Literal("accept"),
    ...attempt,
    ...check,
    reason: S.optionalKey(text),
    /** What bringing it in added, such as a merge commit. */
    made: result.made,
  }),
  // It asks in T3, and writes down what it asked and what the person said.
  S.Struct({ type: S.Literal("ask"), taskId: id, requestId: receipt, text }),
  S.Struct({ type: S.Literal("answered"), taskId: id, requestId: receipt, choice: text }),
  // The person steers. The coordinator may redo work too.
  S.Struct({ type: S.Literal("redo"), ...attempt, reason: text, owner: S.optionalKey(name) }),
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
    do: S.Literals(["act", "report", "decide", "dispatch"]),
    taskId: id,
    attempt: count,
  }),
  /** The person's answer counts only to this very question. */
  S.Struct({ do: S.Literal("ask"), taskId: id, attempt: count, question: text }),
  S.Struct({ do: S.Literals(["complete-plan", "schedule"]) }),
  /** A task waits for a machine, and nothing else may give the thread a turn by then. */
  S.Struct({ do: S.Literal("look-again"), at: name }),
]);
export type Todo = typeof Todo.Type;
