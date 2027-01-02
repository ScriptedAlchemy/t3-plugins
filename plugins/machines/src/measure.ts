import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import * as os from "node:os";
import { setTimeout } from "node:timers/promises";
import type { Figures } from "./verdict.ts";

const SAMPLE_MS = 500;
const PROBE_MS = 1_000;

export interface Gpu {
  readonly name: string;
  readonly usedPercent?: number;
  readonly memoryFreeGb?: number;
  readonly memoryTotalGb?: number;
}
export interface Measurement extends Figures {
  readonly os: string;
  readonly arch: string;
  readonly gpus?: ReadonlyArray<Gpu>;
}

const round = (value: number, digits = 0) => Number(value.toFixed(digits));
const gb = (bytes: number) => round(bytes / 1e9, bytes < 10e9 ? 1 : 0);

/** A program's output, or nothing when it is missing, fails or is slow. */
const output = (file: string, ...args: string[]) =>
  new Promise<string | undefined>((resolve) => {
    execFile(
      file,
      args,
      { timeout: PROBE_MS, killSignal: "SIGKILL", windowsHide: true, maxBuffer: 1 << 20 },
      (error, stdout) => resolve(error ? undefined : stdout),
    );
  });

type Times = ReadonlyArray<{ readonly times: Readonly<Record<string, number>> }>;
export function cpuUsed(before: Times, after: Times) {
  const sum = (cpus: Times) => {
    let idle = 0;
    let total = 0;
    for (const { times } of cpus) {
      idle += times["idle"] ?? 0;
      for (const time of Object.values(times)) total += time;
    }
    return { idle, total };
  };
  const [a, b] = [sum(before), sum(after)];
  const total = b.total - a.total;
  return total <= 0 ? 0 : Math.min(100, Math.max(0, round(100 - (100 * (b.idle - a.idle)) / total)));
}

/** Free, purgeable and file-backed pages, as T3 Code counts them. Node's own figure is free pages only. */
export function macMemoryFree(vmStat: string) {
  const page = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  const pages = ["Pages free", "Pages purgeable", "File-backed pages"].map((name) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)\\.`, "m").exec(vmStat)?.[1]),
  );
  const bytes = page * pages.reduce((sum, count) => sum + count, 0);
  return Number.isFinite(bytes) ? bytes : undefined;
}

export function macGpus(ioreg: string): Gpu[] {
  const name = /"model" = "([^"]+)"/.exec(ioreg)?.[1];
  const used = /"Device Utilization %"=(\d+)/.exec(ioreg)?.[1];
  return name && used ? [{ name: name.slice(0, 80), usedPercent: Number(used) }] : [];
}

/** A machine whose GPU shares the system's memory reports "[N/A]" for the GPU's own. */
export function nvidiaGpus(csv: string): Gpu[] {
  return csv
    .split("\n")
    .filter((line) => line.trim())
    .slice(0, 8)
    .map((line) => {
      const [name = "", used, free, total] = line.split(",").map((field) => field.trim());
      const number = (field: string | undefined) => (field && /^\d+$/.test(field) ? Number(field) : undefined);
      const mib = (field: string | undefined) => {
        const value = number(field);
        return value === undefined ? undefined : gb(value * 1024 ** 2);
      };
      const [usedPercent, memoryFreeGb, memoryTotalGb] = [number(used), mib(free), mib(total)];
      return {
        name: name.slice(0, 80),
        ...(usedPercent !== undefined && { usedPercent }),
        ...(memoryFreeGb !== undefined && { memoryFreeGb }),
        ...(memoryTotalGb !== undefined && { memoryTotalGb }),
      };
    });
}

const readGpus = async (mac: boolean) => {
  const text = mac
    ? await output("/usr/sbin/ioreg", "-r", "-d", "1", "-c", "IOAccelerator")
    : await output(
        "nvidia-smi",
        "--query-gpu=name,utilization.gpu,memory.free,memory.total",
        "--format=csv,noheader,nounits",
      );
  return text === undefined ? [] : mac ? macGpus(text) : nvidiaGpus(text);
};

const readMemoryFree = async (mac: boolean) => {
  // On Linux this is MemAvailable, and on Windows available memory. Both count reclaimable cache.
  if (!mac) return os.freemem();
  const text = await output("/usr/bin/vm_stat");
  return text === undefined ? undefined : macMemoryFree(text);
};

const readMemoryPressure = async (mac: boolean) => {
  if (!mac) return undefined;
  const level = (await output("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"))?.trim();
  return level === "4" ? "critical" : level === "2" ? "warning" : undefined;
};

/** This machine now. `home` is T3's data folder, whose volume holds its data and worktrees. */
export async function measure(home: string): Promise<Measurement> {
  const mac = os.platform() === "darwin";
  // Load comes first, so the probes below do not count towards it.
  const load = os.loadavg()[0] ?? 0;
  const before = os.cpus();
  const sample = setTimeout(SAMPLE_MS).then(() => cpuUsed(before, os.cpus()));
  const [cpuUsedPercent, memoryFree, memoryPressure, gpus, disk] = await Promise.all([
    sample,
    readMemoryFree(mac),
    readMemoryPressure(mac),
    readGpus(mac),
    statfs(home).catch(() => undefined),
  ]);
  const cpus = Math.max(1, before.length);
  return {
    os: os.platform(),
    arch: os.arch(),
    cpus,
    cpuUsedPercent,
    // Windows has no load average and Node reports 0.
    ...(os.platform() !== "win32" && { loadPerCpu: round(load / cpus, 2) }),
    ...(memoryFree !== undefined && { memoryFreeGb: gb(memoryFree) }),
    memoryTotalGb: gb(os.totalmem()),
    ...(memoryPressure && { memoryPressure }),
    ...(disk && { diskFreeGb: gb(disk.bavail * disk.bsize) }),
    ...(gpus.length > 0 && { gpus }),
  };
}
