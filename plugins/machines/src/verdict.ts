export type Verdict = "free" | "busy" | "overloaded";

/** What a machine measured. A figure it could not read is absent and does not count against it. */
export interface Figures {
  readonly cpus: number;
  readonly cpuUsedPercent: number;
  readonly loadPerCpu?: number;
  readonly memoryFreeGb?: number;
  readonly memoryTotalGb: number;
  readonly memoryPressure?: "warning" | "critical";
  readonly diskFreeGb?: number;
}

/** The worst figure decides, and the reason names every figure that is as bad. */
export function judge(figures: Figures): { readonly verdict: Verdict; readonly reason: string } {
  const { cpuUsedPercent, loadPerCpu = 0, memoryFreeGb, memoryTotalGb, memoryPressure, diskFreeGb } = figures;
  const overloaded: string[] = [];
  const busy: string[] = [];
  /** `amount` is how scarce the resource is; higher is worse. */
  const check = (amount: number, busyAt: number, overloadedAt: number, text: string) => {
    if (amount >= overloadedAt) overloaded.push(text);
    else if (amount >= busyAt) busy.push(text);
  };
  check(cpuUsedPercent, 70, 90, `CPU ${cpuUsedPercent}% used`);
  check(loadPerCpu, 1, 2, `load ${loadPerCpu} per CPU`);
  if (memoryFreeGb !== undefined)
    check(1 - memoryFreeGb / memoryTotalGb, 0.85, 0.95, `${memoryFreeGb} of ${memoryTotalGb} GB memory free`);
  if (memoryPressure) check(memoryPressure === "critical" ? 2 : 1, 1, 2, `memory pressure ${memoryPressure}`);
  if (diskFreeGb !== undefined) check(-diskFreeGb, -20, -5, `${diskFreeGb} GB disk free`);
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
  const idle = ({ cpus = 0, cpuUsedPercent = 0 }: typeof a) => cpus * (100 - cpuUsedPercent);
  return order.indexOf(a.verdict) - order.indexOf(b.verdict) || idle(b) - idle(a);
}
