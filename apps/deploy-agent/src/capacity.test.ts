import { describe, expect, it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  type CgroupLimits,
  capacityCeiling,
  deriveBuildCapacity,
  parseCpuMax,
  parseMemoryMax,
  readCgroupLimits,
  resolveBuildCapacity,
} from "./capacity";
import { withTempDir } from "./fixtures";

const NO_LIMITS: CgroupLimits = { memoryMb: null, cpuCores: null };
const MIB = 1024 * 1024;

describe("parseMemoryMax", () => {
  it("reads the word max as no limit", () => {
    expect(parseMemoryMax("max")).toBeNull();
  });

  it("converts a byte count to MB", () => {
    expect(parseMemoryMax("10737418240")).toBe(10_240);
  });

  it("tolerates the trailing newline the cgroup file carries", () => {
    expect(parseMemoryMax("10737418240\n")).toBe(10_240);
    expect(parseMemoryMax("max\n")).toBeNull();
  });
});

describe("parseCpuMax", () => {
  it("reads a max quota as no limit", () => {
    expect(parseCpuMax("max 100000")).toBeNull();
  });

  it("divides the quota by the period", () => {
    expect(parseCpuMax("400000 100000")).toBe(4);
  });

  it("keeps a fractional core count", () => {
    expect(parseCpuMax("150000 100000")).toBe(1.5);
  });

  it("tolerates the trailing newline the cgroup file carries", () => {
    expect(parseCpuMax("400000 100000\n")).toBe(4);
  });
});

describe("deriveBuildCapacity", () => {
  it("takes the tighter of memory and two cores per build", () => {
    // floor(10240 / 6144) = 1 by memory, floor(4 / 2) = 2 by CPU.
    expect(deriveBuildCapacity({ memoryMb: 10_240, cpuCores: 4 }, 6_144)).toBe(
      1,
    );
  });

  it("lets CPU decide when it is the tighter limit", () => {
    // floor(65536 / 6144) = 10 by memory, floor(6 / 2) = 3 by CPU.
    expect(deriveBuildCapacity({ memoryMb: 65_536, cpuCores: 6 }, 6_144)).toBe(
      3,
    );
  });

  it("is null when the slice states no limit", () => {
    expect(deriveBuildCapacity(NO_LIMITS, 6_144)).toBeNull();
  });

  it("never goes below one build", () => {
    expect(deriveBuildCapacity({ memoryMb: 1_024, cpuCores: 1 }, 6_144)).toBe(
      1,
    );
    expect(deriveBuildCapacity({ memoryMb: 512, cpuCores: null }, 6_144)).toBe(
      1,
    );
    expect(deriveBuildCapacity({ memoryMb: null, cpuCores: 0.5 }, 6_144)).toBe(
      1,
    );
  });

  it("uses memory alone when only memory is limited", () => {
    // floor(30000 / 6144) = 4.
    expect(
      deriveBuildCapacity({ memoryMb: 30_000, cpuCores: null }, 6_144),
    ).toBe(4);
  });

  it("uses CPU alone when only CPU is limited", () => {
    // floor(12 / 2) = 6.
    expect(deriveBuildCapacity({ memoryMb: null, cpuCores: 12 }, 6_144)).toBe(
      6,
    );
  });

  it("scales with the per-build memory figure", () => {
    // floor(24576 / 4096) = 6 by memory, floor(16 / 2) = 8 by CPU.
    expect(deriveBuildCapacity({ memoryMb: 24_576, cpuCores: 16 }, 4_096)).toBe(
      6,
    );
  });
});

describe("resolveBuildCapacity", () => {
  const roomy: CgroupLimits = { memoryMb: 65_536, cpuCores: 12 };

  it("lets an explicit value win over the slice", () => {
    const resolved = resolveBuildCapacity({
      explicit: 2,
      limits: roomy,
      buildMemoryLimitMb: 6_144,
    });
    expect(resolved.capacity).toBe(2);
    expect(resolved.source).toBe("env");
  });

  it("uses the derived value when nothing is explicit", () => {
    // floor(65536 / 6144) = 10, floor(12 / 2) = 6.
    const resolved = resolveBuildCapacity({
      explicit: null,
      limits: roomy,
      buildMemoryLimitMb: 6_144,
    });
    expect(resolved.capacity).toBe(6);
    expect(resolved.source).toBe("cgroup");
    expect(resolved.derived).toBe(6);
    expect(resolved.limits).toEqual(roomy);
  });

  it("falls back to one build with neither", () => {
    const resolved = resolveBuildCapacity({
      explicit: null,
      limits: NO_LIMITS,
      buildMemoryLimitMb: 6_144,
    });
    expect(resolved.capacity).toBe(1);
    expect(resolved.source).toBe("default");
    expect(resolved.derived).toBeNull();
  });
});

describe("capacityCeiling", () => {
  it("is four when nothing is derived", () => {
    expect(capacityCeiling(null)).toBe(4);
  });

  it("is four when the slice derives fewer", () => {
    expect(capacityCeiling(1)).toBe(4);
    expect(capacityCeiling(4)).toBe(4);
  });

  it("rises to the derived value above four", () => {
    expect(capacityCeiling(6)).toBe(6);
  });
});

describe("readCgroupLimits", () => {
  it("reports nothing known for a missing directory, without throwing", async () => {
    await withTempDir(async (dir) => {
      expect(readCgroupLimits(join(dir, "forge-build.slice"))).toEqual(
        NO_LIMITS,
      );
    });
  });

  it("reads memory.max and cpu.max from the slice directory", async () => {
    await withTempDir(async (dir) => {
      const slice = join(dir, "forge-build.slice");
      await mkdir(slice);
      await writeFile(join(slice, "memory.max"), `${10_240 * MIB}\n`);
      await writeFile(join(slice, "cpu.max"), "400000 100000\n");

      expect(readCgroupLimits(slice)).toEqual({
        memoryMb: 10_240,
        cpuCores: 4,
      });
    });
  });

  it("reports an unlimited slice as unknown limits", async () => {
    await withTempDir(async (dir) => {
      const slice = join(dir, "forge-build.slice");
      await mkdir(slice);
      await writeFile(join(slice, "memory.max"), "max\n");
      await writeFile(join(slice, "cpu.max"), "max 100000\n");

      expect(readCgroupLimits(slice)).toEqual(NO_LIMITS);
    });
  });
});
