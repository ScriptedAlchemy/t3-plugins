import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defineFeatureOperation } from "t3_api/feature";
import { FeatureDomainReadError, FeatureHostResources, FeatureInvocation, type FeaturePeer } from "t3_api/feature-server";
import { hostFigures, type Probe } from "./measure.ts";
import { reasons } from "./reasons.ts";
import { machineLoad, ownLoad } from "./release.ts";
import { byMostFree, judge } from "./verdict.ts";

/** T3 allows the whole call 10 seconds and may take 3 of them to list the machines. */
const PEER_LIMIT = "5 seconds";

const Text = Schema.String.check(Schema.isMaxLength(300));
const Amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Percent = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 }));
const Level = Schema.optionalKey(Schema.Literals(["elevated", "severe"]));

const Load = Schema.Struct({
  os: Text,
  arch: Text,
  cpus: Amount,
  cpuUsedPercent: Schema.optionalKey(Percent),
  loadPerCpu: Schema.optionalKey(Amount),
  memoryFreeGb: Amount,
  memoryTotalGb: Amount,
  diskFreeGb: Schema.optionalKey(Amount),
  pressure: Schema.optionalKey(Schema.Struct({ memory: Level, disk: Level, cpu: Level, io: Level })),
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
const machine = { label: Text, environmentId: Schema.String, reason: Text };
const Measured = Schema.Struct({
  ...machine,
  verdict: Schema.Literals(["free", "busy", "overloaded"]),
  ...Load.fields,
});
const Unknown = Schema.Struct({ ...machine, verdict: Schema.Literal("unknown") });

export const ownLoadOperation = defineFeatureOperation({
  ...ownLoad,
  input: Schema.Struct({}),
  output: Load,
  error: Schema.Never,
});
export const machineLoadOperation = defineFeatureOperation({
  ...machineLoad,
  input: Schema.Struct({}),
  output: Schema.Struct({ machines: Schema.Array(Schema.Union([Measured, Unknown])) }),
  error: Schema.Never,
});

const unavailable = new FeatureDomainReadError({ reason: "unavailable" });
const decodeLoad = Schema.decodeUnknownEffect(Load);

/** This machine's figures. A linked machine gets exactly these. */
export const makeOwnLoad = (probe: () => Promise<Probe>) =>
  Effect.fn("Machines.ownLoad")(function* () {
    const resources = yield* FeatureHostResources;
    if (!resources) return yield* unavailable;
    const [load, probed] = yield* Effect.all([resources, Effect.promise(probe)], { concurrency: "unbounded" }).pipe(
      Effect.mapError(() => unavailable),
    );
    return { ...probed, ...hostFigures(load) };
  });

export const makeSurvey = (probe: () => Promise<Probe>) =>
  Effect.fn("Machines.survey")(function* () {
    const { readEnvironment, listPeers, readPeer } = yield* FeatureInvocation;
    if (!readEnvironment) return yield* unavailable;

    type Named = Pick<FeaturePeer, "environmentId" | "label">;
    const named = ({ environmentId, label }: Named) => ({ label: label.slice(0, 300), environmentId });
    const unknown = (name: Named, reason: string) => ({ ...named(name), verdict: "unknown" as const, reason });
    const measured = (name: Named, load: typeof Load.Type) => ({ ...named(name), ...judge(load), ...load });

    const here = Effect.gen(function* () {
      const name = yield* readEnvironment;
      return yield* makeOwnLoad(probe)().pipe(
        Effect.map((load) => measured(name, load)),
        Effect.orElseSucceed(() => unknown(name, reasons.noLoad)),
      );
    });
    // T3 lends neither to a thread that a linked machine started, so that one sees only its own machine.
    if (!listPeers || !readPeer) return { machines: [yield* here] };

    const readOne = (peer: FeaturePeer) =>
      peer.status !== "reachable"
        ? Effect.succeed(unknown(peer, reasons.peer(peer.status)))
        : readPeer({ environmentId: peer.environmentId, toolId: ownLoad.localId, input: {} }).pipe(
            Effect.flatMap((answer) =>
              decodeLoad(answer).pipe(
                Effect.map((load) => measured(peer, load)),
                Effect.orElseSucceed(() => unknown(peer, reasons.malformed)),
              ),
            ),
            Effect.timeoutOrElse({
              duration: PEER_LIMIT,
              orElse: () => Effect.succeed(unknown(peer, reasons.peer("timed-out"))),
            }),
            Effect.catchTag("FeatureDomainReadError", ({ peerFailure }) =>
              Effect.succeed(unknown(peer, reasons.peer(peerFailure))),
            ),
          );
    const peers = listPeers().pipe(
      Effect.flatMap(Effect.forEach(readOne, { concurrency: "unbounded" })),
      Effect.orElseSucceed(() => [
        unknown({ label: "Linked machines", environmentId: "unknown" }, reasons.noLinks),
      ]),
    );
    const [own, others] = yield* Effect.all([here, peers], { concurrency: "unbounded" });
    return { machines: [own, ...others].toSorted(byMostFree) };
  });
