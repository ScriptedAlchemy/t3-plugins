import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "#test/effect";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { EnvironmentId, ProjectId, ThreadId } from "t3_api/contracts";
import { FeatureDomainReadError, FeatureInvocation } from "t3_api/feature-server";
import { cpuUsed, macGpus, macMemoryFree, measure, nvidiaGpus } from "./measure.ts";
import { reasons } from "./reasons.ts";
import { instructionText } from "./release.ts";
import { makeSurvey } from "./survey.ts";
import { openThreads } from "./threads.ts";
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
    const idle = figures(8, 5, 20, 32);
    expect(judge({ ...idle, loadPerCpu: 1.2, diskFreeGb: 12 })).toEqual({
      verdict: "busy",
      reason: "load 1.2 per CPU, 12 GB disk free",
    });
    expect(judge({ ...idle, diskFreeGb: 3 }).verdict).toBe("overloaded");
    expect(judge({ ...idle, memoryPressure: "warning" }).verdict).toBe("busy");
    expect(judge({ ...idle, memoryPressure: "critical" }).verdict).toBe("overloaded");
  });

  it("does not hold a figure it could not read against a machine", () => {
    expect(judge({ cpus: 8, cpuUsedPercent: 5, memoryTotalGb: 32 }).verdict).toBe("free");
  });
});

describe("the measurements", () => {
  it("reads CPU use between two samples", () => {
    const at = (user: number, idle: number) => [{ times: { user, nice: 0, sys: 0, idle, irq: 0 } }];
    expect(cpuUsed(at(100, 100), at(130, 170))).toBe(30);
    expect(cpuUsed(at(100, 100), at(100, 100))).toBe(0);
  });

  it("counts macOS memory that is free without swapping", () => {
    const text = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               100.
Pages inactive:                         90000.
Pages purgeable:                           20.
File-backed pages:                          3.
`;
    expect(macMemoryFree(text)).toBe(123 * 16384);
    expect(macMemoryFree("nothing")).toBeUndefined();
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

  it("measures this machine", async () => {
    const machine = await measure(tmpdir());
    expect(machine.cpus).toBeGreaterThan(0);
    expect(machine.memoryFreeGb).toBeGreaterThan(0);
    expect(machine.memoryFreeGb).toBeLessThanOrEqual(machine.memoryTotalGb);
    expect(machine.diskFreeGb).toBeGreaterThan(0);
  });
});

it("remembers threads across restarts", async () => {
  const folder = await mkdtemp(join(tmpdir(), "machines-"));
  try {
    const file = join(folder, "nested/threads.json");
    const threads = openThreads(file);
    await Promise.all([threads.remember("a", "1"), threads.remember("b", "2")]);
    await threads.remember("a", "3");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ a: "3", b: "2" });
    expect(await openThreads(file).get("a")).toBe("3");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it("keeps the standing instruction under 40 words", () => {
  expect(instructionText.split(/\s+/).length).toBeLessThan(40);
});

const idle = { os: "linux", arch: "x64", ...figures(8, 5, 20, 32) };
const row = { label: "its own name", environmentId: "x", ...judge(idle), ...idle };
type Service = typeof FeatureInvocation.Service;
type Peer = Effect.Effect<unknown, FeatureDomainReadError>;
const refused = Effect.fail(new FeatureDomainReadError({ reason: "unavailable" }));

/** A survey over linked machines that each answer as given. */
function survey(
  peers: Record<string, Peer> | undefined,
  { known = Object.keys(peers ?? {}), input = {}, list }: {
    known?: string[];
    input?: { threads?: { environmentId: string; threadId: string }[] };
    list?: Peer;
  } = {},
) {
  const threads = new Map(known.map((id) => [id, `thread-${id}`]));
  const asked: unknown[] = [];
  const invocation = {
    scope: {
      environmentId: EnvironmentId.make("here"),
      projectId: ProjectId.make("project"),
      threadId: ThreadId.make("thread"),
    },
    ...(peers && {
      listPeers: () => list ?? Effect.succeed(Object.keys(peers).map((id) => ({ environmentId: id, label: id.toUpperCase() }))),
      readPeer: (request: { environmentId: string }) => {
        asked.push(request);
        return peers[request.environmentId]!;
      },
    }),
  } as unknown as Service;
  const run = makeSurvey({
    label: "Here",
    measure: async () => ({ ...idle, ...figures(8, 75, 20, 32) }),
    threads: {
      get: async (id) => threads.get(id),
      remember: async (id, thread) => void threads.set(id, thread),
    },
    latestThread: () => "newest",
  })(input).pipe(Effect.provideService(FeatureInvocation, invocation));
  return { run, asked, threads };
}
const summary = (machines: readonly { environmentId: string; verdict: string; reason: string }[]) =>
  machines.map(({ environmentId, verdict, reason }) => [environmentId, verdict, reason]);

describe("the survey", () => {
  it.effect("lists every machine once, most free first, whatever happens to the others", () =>
    Effect.gen(function* () {
      const big = { ...row, ...figures(128, 45, 165, 236) };
      const { run, asked, threads } = survey(
        {
          off: refused,
          big: Effect.succeed({ machines: [big], nextThread: "newer" }),
          slow: Effect.never,
          small: Effect.succeed({ machines: [row] }),
          odd: Effect.succeed({ machines: [{ ...row, cpuUsedPercent: 900 }] }),
          empty: Effect.succeed({ machines: [] }),
          fresh: Effect.die("must not be asked"),
        },
        { known: ["off", "big", "slow", "small", "odd", "empty"] },
      );
      const fiber = yield* Effect.forkChild(run);
      // The local figures come from a real promise, which the test clock does not drive.
      yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
      yield* TestClock.adjust("5 seconds");
      const { machines } = yield* Fiber.join(fiber);
      expect(summary(machines)).toEqual([
        ["big", "free", row.reason],
        ["small", "free", row.reason],
        ["here", "busy", "CPU 75% used"],
        ["off", "unknown", reasons.unavailable],
        ["slow", "unknown", reasons.slow],
        ["odd", "unknown", reasons.malformed],
        ["empty", "unknown", reasons.malformed],
        ["fresh", "unknown", reasons.noThread],
      ]);
      // The link's name is the one the user knows.
      expect(machines[0]!.label).toBe("BIG");
      expect(asked[0]).toEqual({ environmentId: "off", threadId: "thread-off", toolId: "machine_load", input: {} });
      expect(threads.get("big")).toBe("newer");
      expect(threads.get("small")).toBe("thread-small");
      expect(threads.get("off")).toBe("thread-off");
    }),
  );

  it.effect("uses a thread the agent passes and remembers it only once it worked", () =>
    Effect.gen(function* () {
      const input = { threads: ["a", "b"].map((environmentId) => ({ environmentId, threadId: "given" })) };
      const { run, threads } = survey(
        { a: Effect.succeed({ machines: [row] }), b: refused },
        { known: [], input },
      );
      expect(summary((yield* run).machines).map(([id, verdict]) => [id, verdict])).toEqual([
        ["a", "free"],
        ["here", "busy"],
        ["b", "unknown"],
      ]);
      expect([...threads]).toEqual([["a", "given"]]);
    }),
  );

  it.effect("still reports this machine when T3 lists no links", () =>
    Effect.gen(function* () {
      const { run } = survey({}, { list: refused });
      expect(summary((yield* run).machines)).toEqual([
        ["here", "busy", "CPU 75% used"],
        ["unknown", "unknown", reasons.noLinks],
      ]);
    }),
  );

  it.effect("answers a linked machine with its own figures and its newest thread", () =>
    Effect.gen(function* () {
      const result = yield* survey(undefined).run;
      expect(result).toMatchObject({ machines: [{ environmentId: "here" }], nextThread: "newest" });
      expect(result.machines).toHaveLength(1);
    }),
  );
});
