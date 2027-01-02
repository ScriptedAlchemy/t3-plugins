import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defineFeatureOperation } from "t3_api/feature";
import { FeatureInvocation } from "t3_api/feature-server";
import type { Measurement } from "./measure.ts";
import { reasons } from "./reasons.ts";
import { machineLoad } from "./release.ts";
import type { KnownThreads } from "./threads.ts";
import { byMostFree, judge } from "./verdict.ts";

/** T3 itself allows a plugin call 10 seconds. */
export const PEER_LIMIT = "5 seconds";

const Id = Schema.String.check(Schema.isNonEmpty(), Schema.isTrimmed(), Schema.isMaxLength(512));
const Text = Schema.String.check(Schema.isMaxLength(300));
const Amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Percent = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 }));

const Measured = Schema.Struct({
  label: Text,
  environmentId: Id,
  verdict: Schema.Literals(["free", "busy", "overloaded"]),
  reason: Text,
  os: Text,
  arch: Text,
  cpus: Amount,
  cpuUsedPercent: Percent,
  loadPerCpu: Schema.optionalKey(Amount),
  memoryFreeGb: Schema.optionalKey(Amount),
  memoryTotalGb: Amount,
  memoryPressure: Schema.optionalKey(Schema.Literals(["warning", "critical"])),
  diskFreeGb: Schema.optionalKey(Amount),
  gpus: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Text,
        usedPercent: Schema.optionalKey(Percent),
        memoryFreeGb: Schema.optionalKey(Amount),
        memoryTotalGb: Schema.optionalKey(Amount),
      }),
    ).check(Schema.isMaxLength(8)),
  ),
});
const Unknown = Schema.Struct({
  label: Text,
  environmentId: Id,
  verdict: Schema.Literal("unknown"),
  reason: Text,
});
const Output = Schema.Struct({
  machines: Schema.Array(Schema.Union([Measured, Unknown])),
  /** Only in an answer to a linked machine: a thread here that it can use next time. */
  nextThread: Schema.optionalKey(Id),
});

export const loadOperation = defineFeatureOperation({
  ...machineLoad,
  input: Schema.Struct({
    threads: Schema.optionalKey(
      Schema.Array(Schema.Struct({ environmentId: Id, threadId: Id }))
        .check(Schema.isMaxLength(64))
        .annotate({ description: "One thread ID on each linked machine whose reason asks for one." }),
    ),
  }),
  output: Output,
  error: Schema.Never,
});
type Input = typeof loadOperation.input.Type;

const decodeAnswer = Schema.decodeUnknownEffect(
  Schema.Struct({ machines: Schema.Tuple([Measured]), nextThread: Schema.optionalKey(Id) }),
);

export interface Machine {
  readonly label: string;
  readonly measure: () => Promise<Measurement>;
  readonly threads: KnownThreads;
  /** The newest thread that ran here. */
  readonly latestThread: () => string | undefined;
}

export const makeSurvey = (machine: Machine) =>
  Effect.fn("Machines.survey")(function* ({ threads = [] }: Input) {
    const { scope, listPeers, readPeer } = yield* FeatureInvocation;
    const here = Effect.promise(machine.measure).pipe(
      Effect.map((figures) => ({
        label: machine.label,
        environmentId: scope.environmentId,
        ...judge(figures),
        ...figures,
      })),
    );
    // T3 withholds these from a call that came from a linked machine, so the survey is one hop.
    if (!listPeers || !readPeer) {
      const nextThread = machine.latestThread();
      return { machines: [yield* here], ...(nextThread !== undefined && { nextThread }) };
    }

    const given = new Map(threads.map(({ environmentId, threadId }) => [environmentId, threadId]));
    const readOne = Effect.fn("Machines.readPeer")(function* ({
      environmentId,
      label,
    }: {
      readonly environmentId: string;
      readonly label: string;
    }) {
      const peer = { label: label.slice(0, 300), environmentId };
      const unknown = (reason: string) => ({ ...peer, verdict: "unknown" as const, reason });
      const threadId =
        given.get(environmentId) ?? (yield* Effect.promise(() => machine.threads.get(environmentId)));
      if (threadId === undefined) return unknown(reasons.noThread);
      return yield* readPeer({ environmentId, threadId, toolId: machineLoad.localId, input: {} }).pipe(
        Effect.flatMap((value) =>
          decodeAnswer(value).pipe(
            Effect.tap(({ nextThread = threadId }) =>
              Effect.promise(() => machine.threads.remember(environmentId, nextThread)),
            ),
            Effect.map(({ machines: [row] }) => ({ ...row, ...peer })),
            Effect.orElseSucceed(() => unknown(reasons.malformed)),
          ),
        ),
        Effect.timeoutOrElse({
          duration: PEER_LIMIT,
          orElse: () => Effect.succeed(unknown(reasons.slow)),
        }),
        Effect.orElseSucceed(() => unknown(reasons.unavailable)),
      );
    });
    const peers = listPeers().pipe(
      Effect.flatMap(Effect.forEach(readOne, { concurrency: "unbounded" })),
      Effect.orElseSucceed(() => [
        { label: "Linked machines", environmentId: "unknown", verdict: "unknown" as const, reason: reasons.noLinks },
      ]),
    );
    const [own, others] = yield* Effect.all([here, peers], { concurrency: "unbounded" });
    return { machines: [own, ...others].toSorted(byMostFree) };
  });
