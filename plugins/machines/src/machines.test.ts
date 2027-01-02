import { describe, expect, it } from "#test/effect";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { EnvironmentId, ProjectId, ThreadId } from "t3_api/contracts";
import {
  FeatureDomainReadError,
  FeatureHostResources,
  FeatureInvocation,
  type FeatureHostLoad,
  type FeaturePeer,
  type FeaturePeerFailure,
} from "t3_api/feature-server";
import { hostFigures, macGpus, nvidiaGpus, probe } from "./measure.ts";
import { reasons } from "./reasons.ts";
import { instructionText } from "./release.ts";
import { makeOwnLoad, makeSurvey } from "./survey.ts";
import { judge } from "./verdict.ts";

const figures = (cpus: number, cpuUsedPercent: number, memoryFreeGb: number, memoryTotalGb: number) => ({
  cpus, cpuUsedPercent, memoryFreeGb, memoryTotalGb,
});

describe("the verdict", () => {
  // Measured on 2 January 2027.
  it.each([
    [figures(128, 45, 165, 236), "free", "CPU, memory and disk have room"],
    [figures(10, 91, 6, 34), "overloaded", "CPU 91% used"],
    [figures(20, 72, 3, 131), "overloaded", "3 of 131 GB memory free"],
    [figures(16, 0, 20, 34), "free", "CPU, memory and disk have room"],
  ] as const)("%j is %s", (machine, verdict, reason) => {
    expect(judge(machine)).toEqual({ verdict, reason });
  });

  it("names every figure that is as bad as the worst", () => {
    expect(judge({ ...figures(8, 75, 20, 32), loadPerCpu: 1.2 })).toEqual({
      verdict: "busy",
      reason: "CPU 75% used, load 1.2 per CPU",
    });
  });

  // The CPU and memory figures alone say free.
  it.each([
    [{ memory: "elevated" }, "busy", "elevated memory pressure"],
    [{ memory: "severe" }, "overloaded", "severe memory pressure"],
    [{ cpu: "severe", io: "elevated" }, "overloaded", "severe CPU pressure"],
    [{ cpu: "elevated", io: "elevated" }, "busy", "elevated CPU pressure, elevated storage pressure"],
    [{ disk: "elevated" }, "busy", "12 GB disk free"],
    [{ disk: "severe" }, "overloaded", "12 GB disk free"],
  ] as const)("follows T3's pressure %j", (pressure, verdict, reason) => {
    expect(judge({ ...figures(8, 5, 20, 32), diskFreeGb: 12, pressure })).toEqual({ verdict, reason });
  });

  it("does not hold a figure it could not read against a machine", () => {
    expect(judge({ cpus: 8, memoryFreeGb: 20, memoryTotalGb: 32 }).verdict).toBe("free");
  });
});

const calm = { memory: "none", disk: "none", cpu: "none", io: "none" } as const;
const load: FeatureHostLoad = {
  sampledAt: 0,
  cpuCount: 8,
  cpuUtilization: 0.754,
  availableMemoryBytes: 20e9,
  totalMemoryBytes: 32e9,
  diskFreeBytes: 120e9,
  diskTotalBytes: 500e9,
  pressure: calm,
};

describe("the measurements", () => {
  it("takes T3's figures and only the pressure that is raised", () => {
    expect(hostFigures(load)).toEqual({ ...figures(8, 75, 20, 32), diskFreeGb: 120 });
    const pressure = { memory: "severe", disk: "unknown", cpu: "elevated", io: "none" } as const;
    expect(hostFigures({ ...load, cpuUtilization: null, diskFreeBytes: null, pressure })).toEqual({
      cpus: 8,
      memoryFreeGb: 20,
      memoryTotalGb: 32,
      pressure: { memory: "severe", cpu: "elevated" },
    });
  });

  it("reads GPUs, with or without their own memory", () => {
    expect(nvidiaGpus("NVIDIA RTX A6000, 12, 40960, 49140\nNVIDIA GB10, 97, [N/A], [N/A]\n")).toEqual([
      { name: "NVIDIA RTX A6000", usedPercent: 12, memoryFreeGb: 43, memoryTotalGb: 52 },
      { name: "NVIDIA GB10", usedPercent: 97 },
    ]);
    expect(macGpus(`"model" = "Apple M1 Ultra"\n"PerformanceStatistics" = {"Device Utilization %"=7}`)).toEqual([
      { name: "Apple M1 Ultra", usedPercent: 7 },
    ]);
    expect(macGpus("")).toEqual([]);
  });

  it("probes what T3 does not measure", async () => {
    expect(await probe()).toMatchObject({ os: process.platform, arch: process.arch });
  });
});

it("keeps the standing instruction under 40 words", () => {
  expect(instructionText.split(/\s+/).length).toBeLessThan(40);
});

const probed = { os: "linux", arch: "x64", loadPerCpu: 0.3 };
const own = { ...probed, ...hostFigures(load) };
const idle = { os: "linux", arch: "x64", ...figures(8, 5, 20, 32) };
type Service = typeof FeatureInvocation.Service;
const failed = (peerFailure?: FeaturePeerFailure) =>
  Effect.fail(new FeatureDomainReadError({ reason: "unavailable", ...(peerFailure && { peerFailure }) }));
interface Peer {
  readonly status?: FeaturePeer["status"];
  readonly answer: Effect.Effect<unknown, FeatureDomainReadError>;
}

/** A survey over linked machines that each answer as given. */
function survey(
  peers: Record<string, Peer> | undefined,
  { resources = Effect.succeed(load), list }: {
    resources?: typeof FeatureHostResources.Service;
    list?: ReturnType<typeof failed>;
  } = {},
) {
  const asked: unknown[] = [];
  const invocation = {
    scope: {
      environmentId: EnvironmentId.make("here"),
      projectId: ProjectId.make("project"),
      threadId: ThreadId.make("thread"),
    },
    readEnvironment: Effect.succeed({ environmentId: "here", label: "The label in T3" }),
    ...(peers && {
      listPeers: () =>
        list ??
        Effect.succeed(
          Object.entries(peers).map(([environmentId, { status = "reachable" }]) => ({
            environmentId,
            label: environmentId.toUpperCase(),
            status,
            access: "read-only",
          })),
        ),
      readPeer: (request: { environmentId: string }) => {
        asked.push(request);
        return peers[request.environmentId]!.answer;
      },
    }),
  } as unknown as Service;
  const run = makeSurvey(async () => probed)().pipe(
    Effect.provideService(FeatureInvocation, invocation),
    Effect.provideService(FeatureHostResources, resources),
  );
  return { run, asked };
}
const summary = (machines: readonly { environmentId: string; verdict: string; reason: string }[]) =>
  machines.map(({ environmentId, verdict, reason }) => [environmentId, verdict, reason]);
const room = "CPU, memory and disk have room";

describe("the survey", () => {
  it.effect("lists every machine once, most free first, whatever happens to the others", () =>
    Effect.gen(function* () {
      const { run, asked } = survey({
        small: { answer: Effect.succeed(idle) },
        slow: { answer: Effect.never },
        big: { answer: Effect.succeed({ ...idle, ...figures(128, 45, 165, 236) }) },
        stalled: { answer: Effect.succeed({ ...idle, pressure: { memory: "severe" } }) },
        odd: { answer: Effect.succeed({ ...idle, cpuUsedPercent: 900 }) },
        off: { status: "unreachable", answer: Effect.die("must not be asked") },
        old: { status: "expired", answer: Effect.die("must not be asked") },
      });
      const fiber = yield* Effect.forkChild(run);
      // The local probe is a real promise, which the test clock does not drive.
      yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
      yield* TestClock.adjust("5 seconds");
      const { machines } = yield* Fiber.join(fiber);
      expect(summary(machines)).toEqual([
        ["big", "free", room],
        ["small", "free", room],
        ["here", "busy", "CPU 75% used"],
        ["stalled", "overloaded", "severe memory pressure"],
        ["slow", "unknown", reasons.peer("timed-out")],
        ["odd", "unknown", reasons.malformed],
        ["off", "unknown", reasons.peer("unreachable")],
        ["old", "unknown", reasons.peer("expired")],
      ]);
      expect(machines.map(({ label }) => label).slice(0, 3)).toEqual(["BIG", "SMALL", "The label in T3"]);
      expect(asked).toHaveLength(5);
      expect(asked[0]).toEqual({ environmentId: "small", toolId: "own_load", input: {} });
    }),
  );

  it.effect.each([
    ["expired", "link it again"],
    ["not-enabled", "enable it there"],
    ["other-version", "update it there"],
    ["unreachable", "unreachable"],
    ["timed-out", "no answer in time"],
    ["refused", "refused"],
    [undefined, "T3 does not know why"],
  ] as const)("says what to do when a read fails as %s", ([failure, words]) =>
    Effect.gen(function* () {
      const { machines } = yield* survey({ a: { answer: failed(failure) } }).run;
      expect(machines[1]).toEqual({
        label: "A",
        environmentId: "a",
        verdict: "unknown",
        reason: expect.stringContaining(words),
      });
    }),
  );

  it.effect("still reports this machine when T3 lists no links", () =>
    Effect.gen(function* () {
      expect(summary((yield* survey({}, { list: failed() }).run).machines)).toEqual([
        ["here", "busy", "CPU 75% used"],
        ["unknown", "unknown", reasons.noLinks],
      ]);
    }),
  );

  it.effect("still reports linked machines when T3 cannot read this one", () =>
    Effect.gen(function* () {
      const resources = Effect.fail({ reason: "unavailable" as const });
      const { machines } = yield* survey({ a: { answer: Effect.succeed(idle) } }, { resources }).run;
      expect(summary(machines)).toEqual([["a", "free", room], ["here", "unknown", reasons.noLoad]]);
    }),
  );

  it.effect("reports this machine alone without linked reads", () =>
    Effect.gen(function* () {
      expect(summary((yield* survey(undefined).run).machines)).toEqual([["here", "busy", "CPU 75% used"]]);
    }),
  );

  it.effect("gives a linked machine the figures and nothing else", () =>
    Effect.gen(function* () {
      const answer = makeOwnLoad(async () => probed)();
      expect(yield* answer.pipe(Effect.provideService(FeatureHostResources, Effect.succeed(load)))).toEqual(own);
    }),
  );
});
