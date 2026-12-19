import { readFile } from "node:fs/promises";

import type {
  ForgeHostLoad,
  ForgeHostMemory,
  ForgeHostPressure,
  ForgeHostPressureAverage,
} from "@repo/schemas/cloud";

/** Parses one `/proc/pressure/*` file; `full` is absent for cpu on old kernels. */
export function parsePressure(
  contents: string,
): ForgeHostPressureAverage | null {
  const read = (kind: "some" | "full"): number | null => {
    const match = new RegExp(`^${kind}\\s+avg10=(\\d+(?:\\.\\d+)?)`, "m").exec(
      contents,
    );
    return match?.[1] ? Number(match[1]) : null;
  };
  const some = read("some");
  if (some === null) return null;
  return { some, full: read("full") };
}

export function parseMeminfo(contents: string): ForgeHostMemory | null {
  const read = (field: string): number | null => {
    const match = new RegExp(`^${field}:\\s+(\\d+) kB$`, "m").exec(contents);
    return match?.[1] ? Math.floor(Number(match[1]) / 1_024) : null;
  };
  const totalMb = read("MemTotal");
  const availableMb = read("MemAvailable");
  if (totalMb === null || availableMb === null) return null;
  return { totalMb, availableMb };
}

export function parseLoadavg(contents: string): ForgeHostLoad | null {
  const [one, five, fifteen] = contents.trim().split(/\s+/).map(Number);
  if (
    one === undefined ||
    five === undefined ||
    fifteen === undefined ||
    ![one, five, fifteen].every(Number.isFinite)
  ) {
    return null;
  }
  return { one, five, fifteen };
}

export interface HostReading {
  pressure: ForgeHostPressure;
  memory: ForgeHostMemory | null;
  load: ForgeHostLoad | null;
}

export type HostReader = () => Promise<HostReading>;
export type FileReader = (path: string) => Promise<string>;

export function createHostReader(
  readText: FileReader = (path) => readFile(path, "utf8"),
): HostReader {
  const attempt = async <T>(
    path: string,
    parse: (contents: string) => T | null,
  ): Promise<T | null> => {
    try {
      return parse(await readText(path));
    } catch {
      return null;
    }
  };
  return async () => {
    const [cpu, memoryPressure, io, memory, load] = await Promise.all([
      attempt("/proc/pressure/cpu", parsePressure),
      attempt("/proc/pressure/memory", parsePressure),
      attempt("/proc/pressure/io", parsePressure),
      attempt("/proc/meminfo", parseMeminfo),
      attempt("/proc/loadavg", parseLoadavg),
    ]);
    return { pressure: { cpu, memory: memoryPressure, io }, memory, load };
  };
}

export const EMPTY_HOST_READING: HostReading = {
  pressure: { cpu: null, memory: null, io: null },
  memory: null,
  load: null,
};

function maxNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function mergeAverage(
  a: ForgeHostPressureAverage | null,
  b: ForgeHostPressureAverage | null,
): ForgeHostPressureAverage | null {
  if (!a) return b;
  if (!b) return a;
  return { some: Math.max(a.some, b.some), full: maxNullable(a.full, b.full) };
}

/** Per-field maximum of two readings; a missing reading yields the other. */
export function mergePressure(
  a: ForgeHostPressure,
  b: ForgeHostPressure,
): ForgeHostPressure {
  return {
    cpu: mergeAverage(a.cpu, b.cpu),
    memory: mergeAverage(a.memory, b.memory),
    io: mergeAverage(a.io, b.io),
  };
}
