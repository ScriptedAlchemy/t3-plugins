import { execFile } from "node:child_process";
import * as os from "node:os";
import type { FeatureHostLoad } from "t3_api/feature-server";
import type { Figures } from "./verdict.ts";

const PROBE_MS = 1_000;

export interface Gpu {
  readonly name: string;
  readonly usedPercent?: number;
  readonly memoryFreeGb?: number;
  readonly memoryTotalGb?: number;
}
/** What T3 does not measure. */
export interface Probe {
  readonly os: string;
  readonly arch: string;
  readonly loadPerCpu?: number;
  readonly gpus?: ReadonlyArray<Gpu>;
}

const round = (value: number, digits = 0) => Number(value.toFixed(digits));
const gb = (bytes: number) => round(bytes / 1e9, bytes < 10e9 ? 1 : 0);

/** T3's own snapshot, in this plugin's units. */
export function hostFigures(load: FeatureHostLoad): Figures {
  const pressure = Object.fromEntries(
    Object.entries(load.pressure).filter(([, level]) => level === "elevated" || level === "severe"),
  );
  return {
    cpus: load.cpuCount,
    ...(load.cpuUtilization !== null && { cpuUsedPercent: round(100 * load.cpuUtilization) }),
    memoryFreeGb: gb(load.availableMemoryBytes),
    memoryTotalGb: gb(load.totalMemoryBytes),
    ...(load.diskFreeBytes !== null && { diskFreeGb: gb(load.diskFreeBytes) }),
    ...(Object.keys(pressure).length > 0 && { pressure }),
  };
}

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

export async function probe(): Promise<Probe> {
  // Load comes first, so the program below does not count towards it.
  const loadPerCpu = round((os.loadavg()[0] ?? 0) / os.availableParallelism(), 2);
  const gpus = await readGpus(os.platform() === "darwin");
  return {
    os: os.platform(),
    arch: os.arch(),
    // Windows has no load average and Node reports 0.
    ...(os.platform() !== "win32" && { loadPerCpu }),
    ...(gpus.length > 0 && { gpus }),
  };
}
