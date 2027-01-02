import type { FeatureHostLoad } from "t3_api/feature-server";

export type Verdict = "free" | "busy" | "overloaded";
type Kind = keyof FeatureHostLoad["pressure"];

/** What a machine measured. A figure it could not read is absent and does not count against it. */
export interface Figures {
  readonly cpus: number;
  readonly cpuUsedPercent?: number;
  readonly loadPerCpu?: number;
  readonly memoryFreeGb: number;
  readonly memoryTotalGb: number;
  readonly diskFreeGb?: number;
  /** What T3 reports as stalling work. Calm and unmeasured kinds are absent. */
  readonly pressure?: { readonly [kind in Kind]?: "elevated" | "severe" };
}

const names = { memory: "memory", disk: "disk", cpu: "CPU", io: "storage" } satisfies Record<Kind, string>;

/** The worst figure decides, and the reason names every figure that is as bad. */
export function judge(figures: Figures): { readonly verdict: Verdict; readonly reason: string } {
  const { cpuUsedPercent = 0, loadPerCpu = 0, memoryFreeGb, memoryTotalGb, diskFreeGb, pressure = {} } = figures;
  const overloaded: string[] = [];
  const busy: string[] = [];
  /** `amount` is how scarce the resource is; higher is worse. */
  const check = (amount: number, busyAt: number, overloadedAt: number, text: string) => {
    if (amount >= overloadedAt) overloaded.push(text);
    else if (amount >= busyAt) busy.push(text);
  };
  check(cpuUsedPercent, 70, 90, `CPU ${cpuUsedPercent}% used`);
  check(loadPerCpu, 1, 2, `load ${loadPerCpu} per CPU`);
  check(1 - memoryFreeGb / memoryTotalGb, 0.85, 0.95, `${memoryFreeGb} of ${memoryTotalGb} GB memory free`);
  for (const kind of ["memory", "disk", "cpu", "io"] as const) {
    const level = pressure[kind];
    if (!level) continue;
    // T3 derives disk pressure from the free space alone, so the figure says more than the level.
    const text =
      kind === "disk" && diskFreeGb !== undefined ? `${diskFreeGb} GB disk free` : `${level} ${names[kind]} pressure`;
    (level === "severe" ? overloaded : busy).push(text);
  }
  if (overloaded.length) return { verdict: "overloaded", reason: overloaded.join(", ") };
  if (busy.length) return { verdict: "busy", reason: busy.join(", ") };
  return { verdict: "free", reason: "CPU, memory and disk have room" };
}

const order = ["free", "busy", "overloaded", "unknown"];

/** Best verdict first, then the most idle CPUs. */
export function byMostFree(
  a: { readonly verdict: string; readonly cpus?: number; readonly cpuUsedPercent?: number },
  b: typeof a,
) {
  const idle = ({ cpus = 0, cpuUsedPercent = 100 }: typeof a) => cpus * (100 - cpuUsedPercent);
  return order.indexOf(a.verdict) - order.indexOf(b.verdict) || idle(b) - idle(a);
}
