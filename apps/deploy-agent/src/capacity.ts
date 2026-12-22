import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface CgroupLimits {
  memoryMb: number | null;
  /** Whole and fractional cores: `cpu.max` quota over its period. */
  cpuCores: number | null;
}

/** Cores one build is assumed to keep busy; the rest of a quota is headroom. */
const CORES_PER_BUILD = 2;
/** BuildKit solve steps per build. The SSD profile ran 6 for two builds. */
const SOLVE_STEPS_PER_BUILD = 3;
const MIN_PARALLELISM = 2;

/** `memory.max` is a byte count, or the word `max` for no limit. */
export function parseMemoryMax(text: string): number | null {
  const value = text.trim();
  if (!/^\d+$/.test(value)) return null;
  const bytes = Number(value);
  // A cgroup with "no limit" on some kernels reports a page-aligned near-2^63
  // figure rather than `max`; nothing real is 1 PB of build memory.
  if (!Number.isSafeInteger(bytes) || bytes >= 2 ** 50) return null;
  return Math.floor(bytes / 1_048_576);
}

/** `cpu.max` is `<quota> <period>` in microseconds, with `max` for no quota. */
export function parseCpuMax(text: string): number | null {
  const [quota, period] = text.trim().split(/\s+/);
  if (quota === undefined || !/^\d+$/.test(quota)) return null;
  const quotaUs = Number(quota);
  const periodUs = Number(period ?? "100000");
  if (!Number.isFinite(periodUs) || periodUs <= 0 || quotaUs <= 0) return null;
  return quotaUs / periodUs;
}

function readOptional(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * The limits of the build slice, read defensively: on a host without
 * `forge-build.slice` (macOS in development, a Linux box that has not
 * installed the unit, cgroup v1) there is no such directory and every figure is
 * simply unknown rather than an error.
 */
export function readCgroupLimits(path: string): CgroupLimits {
  const memory = readOptional(join(path, "memory.max"));
  const cpu = readOptional(join(path, "cpu.max"));
  return {
    memoryMb: memory === null ? null : parseMemoryMax(memory),
    cpuCores: cpu === null ? null : parseCpuMax(cpu),
  };
}

/**
 * How many builds the slice can hold at once, or null when it states no limit
 * to derive from.
 *
 * `max(1, min(floor(memory / per-build memory), floor(cores / 2)))`: memory is
 * what a build actually exhausts, and two cores per build is what keeps a
 * Next.js compile from queueing behind its own neighbours. When only one of the
 * two is limited, that one decides.
 */
export function deriveBuildCapacity(
  limits: CgroupLimits,
  buildMemoryLimitMb: number,
): number | null {
  const bounds: number[] = [];
  if (limits.memoryMb !== null) {
    bounds.push(Math.floor(limits.memoryMb / buildMemoryLimitMb));
  }
  if (limits.cpuCores !== null) {
    bounds.push(Math.floor(limits.cpuCores / CORES_PER_BUILD));
  }
  if (bounds.length === 0) return null;
  return Math.max(1, Math.min(...bounds));
}

/**
 * The worker-wide solve-step cap that matches a capacity: the same per-build
 * share the hand-tuned profiles used, never more than the quota can run.
 * `infra/systemd/forge-agent-install` computes the same figure for
 * buildkitd.toml; change them together.
 */
export function buildkitMaxParallelism(
  capacity: number,
  limits: CgroupLimits,
): number {
  const wanted = Math.max(MIN_PARALLELISM, capacity * SOLVE_STEPS_PER_BUILD);
  if (limits.cpuCores === null) return wanted;
  return Math.max(
    MIN_PARALLELISM,
    Math.min(wanted, Math.floor(limits.cpuCores * 1.5)),
  );
}

export interface BuildCapacity {
  capacity: number;
  /** Where the number came from, for the startup log. */
  source: "env" | "cgroup" | "default";
  derived: number | null;
  limits: CgroupLimits;
}

/**
 * `MAX_CONCURRENT_BUILDS`, when set, always wins: it is the operator's answer
 * and the bound on it is lifted to whatever the slice could hold, so a box
 * with room for six builds is not clamped to four. Unset, the slice decides;
 * with no slice to read it is one build, the safe figure on any host.
 */
export function resolveBuildCapacity(options: {
  explicit: number | null;
  limits: CgroupLimits;
  buildMemoryLimitMb: number;
}): BuildCapacity {
  const derived = deriveBuildCapacity(
    options.limits,
    options.buildMemoryLimitMb,
  );
  if (options.explicit !== null) {
    return {
      capacity: options.explicit,
      source: "env",
      derived,
      limits: options.limits,
    };
  }
  if (derived !== null) {
    return {
      capacity: derived,
      source: "cgroup",
      derived,
      limits: options.limits,
    };
  }
  return { capacity: 1, source: "default", derived, limits: options.limits };
}

/** The most `MAX_CONCURRENT_BUILDS` may ask for on this host. */
export const MIN_CAPACITY_CEILING = 4;
export function capacityCeiling(derived: number | null): number {
  return Math.max(MIN_CAPACITY_CEILING, derived ?? 0);
}
