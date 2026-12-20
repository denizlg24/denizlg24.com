import { describe, expect, test } from "bun:test";
import type { DeployCapacity } from "@repo/schemas/cloud";

import {
  CPU_STEP,
  capacityShare,
  ceilingSteps,
  cpuSteps,
  cpuValueText,
  effectiveCeilingMb,
  formatCores,
  formatMb,
  MEMORY_STEPS_MB,
  RESOURCE_KEYS,
  type ResourceValues,
  reservationSteps,
  siteCapacityShare,
  stepAt,
  stepIndex,
  stepsWith,
  withReservation,
} from "./resource-scale";

const ALL_MEMORY = [
  64, 128, 192, 256, 384, 512, 768, 1024, 1536, 2048, 3072, 4096, 6144, 8192,
  12288, 16384, 24576, 32768,
];

function memoryBetween(min: number, max: number): number[] {
  return ALL_MEMORY.filter((step) => step >= min && step <= max);
}

function quarters(max: number): number[] {
  const out: number[] = [];
  for (let i = 1; i * 0.25 <= max; i++) out.push(i * 0.25);
  return out;
}

function sortedUnique(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

describe("constants", () => {
  test("resource keys are reservation, limit, cpu in that order", () => {
    expect([...RESOURCE_KEYS]).toEqual([
      "memoryReservationMb",
      "memoryLimitMb",
      "cpuLimit",
    ]);
  });

  test("memory steps run 64 MB to 32 GB on the documented scale", () => {
    expect([...MEMORY_STEPS_MB]).toEqual(ALL_MEMORY);
  });

  test("cpu step is a quarter core", () => {
    expect(CPU_STEP).toBe(0.25);
  });
});

describe("stepsWith", () => {
  test("keeps only base values within min..max inclusive", () => {
    expect(stepsWith([1, 2, 3, 4, 5], { min: 2, max: 4 })).toEqual([2, 3, 4]);
  });

  test("adds include values even when they fall outside the range", () => {
    expect(
      stepsWith([1, 2, 3, 4, 5], { min: 2, max: 4, include: [10, 0] }),
    ).toEqual([0, 2, 3, 4, 10]);
  });

  test("an include already on the scale is not duplicated", () => {
    expect(
      stepsWith([1, 2, 3, 4, 5], { min: 2, max: 4, include: [3, 3] }),
    ).toEqual([2, 3, 4]);
  });

  test("an off-step include lands in sorted position", () => {
    expect(
      stepsWith([10, 20, 30], { min: 0, max: 100, include: [15] }),
    ).toEqual([10, 15, 20, 30]);
  });

  test("sorts unsorted base and drops duplicate base values", () => {
    expect(stepsWith([3, 1, 2, 3, 1], { min: 0, max: 5 })).toEqual([1, 2, 3]);
  });

  test("falls back to [min] when nothing is in range and nothing is included", () => {
    expect(stepsWith([1, 2], { min: 5, max: 6 })).toEqual([5]);
    expect(stepsWith([], { min: 7, max: 9 })).toEqual([7]);
  });

  test("an include alone is enough to avoid the [min] fallback", () => {
    expect(stepsWith([1, 2], { min: 5, max: 6, include: [100] })).toEqual([
      100,
    ]);
  });

  test("ignores non-finite include values", () => {
    expect(
      stepsWith([1, 2, 3], {
        min: 1,
        max: 3,
        include: [
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
        ],
      }),
    ).toEqual([1, 2, 3]);
  });

  test("only non-finite includes with nothing in range still gives [min]", () => {
    expect(
      stepsWith([1, 2], {
        min: 5,
        max: 6,
        include: [Number.NaN, Number.POSITIVE_INFINITY],
      }),
    ).toEqual([5]);
  });

  test("does not mutate the base array", () => {
    const base = [3, 1, 2];
    stepsWith(base, { min: 0, max: 5, include: [9] });
    expect(base).toEqual([3, 1, 2]);
  });
});

describe("stepIndex", () => {
  const steps = [64, 128, 192, 256];

  test("returns the index of an exact match", () => {
    expect(stepIndex(steps, 64)).toBe(0);
    expect(stepIndex(steps, 128)).toBe(1);
    expect(stepIndex(steps, 256)).toBe(3);
  });

  test("returns the nearest step by absolute difference", () => {
    expect(stepIndex(steps, 150)).toBe(1);
    expect(stepIndex(steps, 170)).toBe(2);
    expect(stepIndex(steps, 250)).toBe(3);
  });

  test("a value exactly between two steps goes to the lower index", () => {
    expect(stepIndex(steps, 160)).toBe(1);
    expect(stepIndex(steps, 96)).toBe(0);
    expect(stepIndex(steps, 224)).toBe(2);
  });

  test("a value below the range gives the first index", () => {
    expect(stepIndex(steps, 0)).toBe(0);
    expect(stepIndex(steps, -1000)).toBe(0);
  });

  test("a value above the range gives the last index", () => {
    expect(stepIndex(steps, 100000)).toBe(3);
  });

  test("a single-step scale always gives index 0", () => {
    expect(stepIndex([42], 1)).toBe(0);
    expect(stepIndex([42], 99)).toBe(0);
  });
});

describe("stepAt", () => {
  const steps = [10, 20, 30];

  test("returns the step at an integer index", () => {
    expect(stepAt(steps, 0)).toBe(10);
    expect(stepAt(steps, 1)).toBe(20);
    expect(stepAt(steps, 2)).toBe(30);
  });

  test("rounds a fractional index", () => {
    expect(stepAt(steps, 1.4)).toBe(20);
    expect(stepAt(steps, 1.6)).toBe(30);
    expect(stepAt(steps, 0.2)).toBe(10);
  });

  test("clamps an index below zero to the first step", () => {
    expect(stepAt(steps, -1)).toBe(10);
    expect(stepAt(steps, -50)).toBe(10);
  });

  test("clamps an index past the end to the last step", () => {
    expect(stepAt(steps, 3)).toBe(30);
    expect(stepAt(steps, 99)).toBe(30);
  });

  test("is the inverse of stepIndex for every on-scale value", () => {
    for (const value of ALL_MEMORY) {
      expect(stepAt(ALL_MEMORY, stepIndex(ALL_MEMORY, value))).toBe(value);
    }
  });
});

describe("reservationSteps", () => {
  test("runs from 64 up to the room", () => {
    expect(reservationSteps(256, 1000)).toEqual([
      64, 128, 192, 256, 384, 512, 768,
    ]);
  });

  test("a room exactly on a step includes that step", () => {
    expect(reservationSteps(128, 1024)).toEqual(memoryBetween(64, 1024));
  });

  test("a null room means every step up to 32768", () => {
    expect(reservationSteps(512, null)).toEqual(ALL_MEMORY);
  });

  test("a room above 32768 is capped at 32768", () => {
    expect(reservationSteps(512, 100000)).toEqual(ALL_MEMORY);
  });

  test("an off-step current is placed on the scale", () => {
    expect(reservationSteps(300, 1000)).toEqual([
      64, 128, 192, 256, 300, 384, 512, 768,
    ]);
  });

  test("a current above the room is still included", () => {
    expect(reservationSteps(2048, 1000)).toEqual([
      64, 128, 192, 256, 384, 512, 768, 2048,
    ]);
  });

  test("a current above 32768 is still included with a null room", () => {
    expect(reservationSteps(40000, null)).toEqual([...ALL_MEMORY, 40000]);
  });

  test("a room below 64 gives 64 and the current", () => {
    expect(reservationSteps(128, 32)).toEqual([64, 128]);
    expect(reservationSteps(512, 0)).toEqual([64, 512]);
  });

  test("a room below 64 with current 64 gives a single 64", () => {
    expect(reservationSteps(64, 32)).toEqual([64]);
  });

  test("a room of exactly 64 gives 64 plus current", () => {
    expect(reservationSteps(64, 64)).toEqual([64]);
    expect(reservationSteps(256, 64)).toEqual([64, 256]);
  });
});

describe("ceilingSteps", () => {
  test("runs from the reservation up to 32768", () => {
    expect(ceilingSteps(256, null)).toEqual(memoryBetween(256, 32768));
  });

  test("includes an off-step reservation and its 4x automatic ceiling", () => {
    expect(ceilingSteps(300, null)).toEqual(
      sortedUnique([300, 1200, ...memoryBetween(300, 32768)]),
    );
  });

  test("the automatic ceiling is capped at 32768", () => {
    expect(ceilingSteps(10000, null)).toEqual([
      10000, 12288, 16384, 24576, 32768,
    ]);
  });

  test("a reservation of 32768 gives just 32768", () => {
    expect(ceilingSteps(32768, null)).toEqual([32768]);
  });

  test("includes a current at or above the reservation", () => {
    expect(ceilingSteps(256, 1000)).toEqual(
      sortedUnique([1000, ...memoryBetween(256, 32768)]),
    );
  });

  test("a current equal to the reservation adds nothing new", () => {
    expect(ceilingSteps(300, 300)).toEqual(ceilingSteps(300, null));
  });

  test("leaves out a current below the reservation", () => {
    expect(ceilingSteps(256, 100)).toEqual(memoryBetween(256, 32768));
    expect(ceilingSteps(300, 299)).toEqual(ceilingSteps(300, null));
  });

  test("includes a current above 32768", () => {
    expect(ceilingSteps(256, 40000)).toEqual([
      ...memoryBetween(256, 32768),
      40000,
    ]);
  });
});

describe("cpuSteps", () => {
  test("defaults to quarter cores from 0.25 to 10", () => {
    const steps = cpuSteps(1);
    expect(steps).toEqual(quarters(10));
    expect(steps).toHaveLength(40);
    expect(steps[0]).toBe(0.25);
    expect(steps.at(-1)).toBe(10);
  });

  test("respects a custom max", () => {
    expect(cpuSteps(1, 2)).toEqual([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  });

  test("places a current below 0.25 first", () => {
    expect(cpuSteps(0.1)).toEqual([0.1, ...quarters(10)]);
  });

  test("places a current above max last", () => {
    expect(cpuSteps(16)).toEqual([...quarters(10), 16]);
  });

  test("places an off-step current in sorted position", () => {
    expect(cpuSteps(0.3, 1)).toEqual([0.25, 0.3, 0.5, 0.75, 1]);
  });
});

describe("effectiveCeilingMb", () => {
  test("returns the manual ceiling when set", () => {
    const values: ResourceValues = {
      memoryReservationMb: 512,
      memoryLimitMb: 1000,
      cpuLimit: 1,
    };
    expect(effectiveCeilingMb(values)).toBe(1000);
  });

  test("derives four times the reservation when the ceiling is null", () => {
    const values: ResourceValues = {
      memoryReservationMb: 512,
      memoryLimitMb: null,
      cpuLimit: 1,
    };
    expect(effectiveCeilingMb(values)).toBe(2048);
  });

  test("the derived ceiling is exactly 32768 at a reservation of 8192", () => {
    const values: ResourceValues = {
      memoryReservationMb: 8192,
      memoryLimitMb: null,
      cpuLimit: 1,
    };
    expect(effectiveCeilingMb(values)).toBe(32768);
  });

  test("the derived ceiling is capped at 32768", () => {
    const values: ResourceValues = {
      memoryReservationMb: 10000,
      memoryLimitMb: null,
      cpuLimit: 1,
    };
    expect(effectiveCeilingMb(values)).toBe(32768);
  });
});

describe("withReservation", () => {
  test("sets the reservation", () => {
    const values: ResourceValues = {
      memoryReservationMb: 512,
      memoryLimitMb: null,
      cpuLimit: 2,
    };
    expect(withReservation(values, 1024).memoryReservationMb).toBe(1024);
  });

  test("raises a manual ceiling below the new reservation to it", () => {
    const values: ResourceValues = {
      memoryReservationMb: 512,
      memoryLimitMb: 1024,
      cpuLimit: 2,
    };
    expect(withReservation(values, 2048)).toEqual({
      memoryReservationMb: 2048,
      memoryLimitMb: 2048,
      cpuLimit: 2,
    });
  });

  test("keeps a manual ceiling equal to the new reservation", () => {
    const values: ResourceValues = {
      memoryReservationMb: 512,
      memoryLimitMb: 1024,
      cpuLimit: 2,
    };
    expect(withReservation(values, 1024).memoryLimitMb).toBe(1024);
  });

  test("keeps a manual ceiling above the new reservation", () => {
    const values: ResourceValues = {
      memoryReservationMb: 512,
      memoryLimitMb: 1024,
      cpuLimit: 2,
    };
    expect(withReservation(values, 256)).toEqual({
      memoryReservationMb: 256,
      memoryLimitMb: 1024,
      cpuLimit: 2,
    });
  });

  test("a null ceiling stays null whatever the reservation", () => {
    const values: ResourceValues = {
      memoryReservationMb: 512,
      memoryLimitMb: null,
      cpuLimit: 2,
    };
    expect(withReservation(values, 32768).memoryLimitMb).toBeNull();
    expect(withReservation(values, 64).memoryLimitMb).toBeNull();
  });

  test("leaves cpuLimit untouched", () => {
    const values: ResourceValues = {
      memoryReservationMb: 512,
      memoryLimitMb: 600,
      cpuLimit: 3.75,
    };
    expect(withReservation(values, 4096).cpuLimit).toBe(3.75);
  });

  test("does not mutate the input", () => {
    const values: ResourceValues = {
      memoryReservationMb: 512,
      memoryLimitMb: 600,
      cpuLimit: 1.5,
    };
    withReservation(values, 4096);
    expect(values).toEqual({
      memoryReservationMb: 512,
      memoryLimitMb: 600,
      cpuLimit: 1.5,
    });
  });
});

describe("capacityShare", () => {
  test("takes this site's saved reservation out of the committed total", () => {
    const share = capacityShare(
      { allocatableMb: 8192, committedMb: 6144 },
      1024,
      512,
    );
    expect(share.othersMb).toBe(5632);
    expect(share.thisMb).toBe(1024);
    expect(share.committedMb).toBe(6656);
    expect(share.allocatableMb).toBe(8192);
    expect(share.roomMb).toBe(2560);
    expect(share.freeAfterMb).toBe(1536);
    expect(share.overMb).toBe(0);
  });

  test("a null saved reservation counts every commitment as others", () => {
    const share = capacityShare(
      { allocatableMb: 8192, committedMb: 2048 },
      1024,
      null,
    );
    expect(share.othersMb).toBe(2048);
    expect(share.committedMb).toBe(3072);
    expect(share.roomMb).toBe(6144);
    expect(share.freeAfterMb).toBe(5120);
    expect(share.overMb).toBe(0);
  });

  test("reports the overshoot when this site exceeds the room", () => {
    const share = capacityShare(
      { allocatableMb: 4096, committedMb: 4096 },
      1024,
      null,
    );
    expect(share.othersMb).toBe(4096);
    expect(share.roomMb).toBe(0);
    expect(share.freeAfterMb).toBe(-1024);
    expect(share.overMb).toBe(1024);
  });

  test("raising this site's reservation past the room goes over", () => {
    const share = capacityShare(
      { allocatableMb: 8192, committedMb: 7168 },
      3072,
      1024,
    );
    expect(share.othersMb).toBe(6144);
    expect(share.committedMb).toBe(9216);
    expect(share.roomMb).toBe(2048);
    expect(share.freeAfterMb).toBe(-1024);
    expect(share.overMb).toBe(1024);
  });

  test("exactly filling the room leaves zero free and zero over", () => {
    const share = capacityShare(
      { allocatableMb: 4096, committedMb: 3072 },
      1024,
      null,
    );
    expect(share.roomMb).toBe(1024);
    expect(share.freeAfterMb).toBe(0);
    expect(share.overMb).toBe(0);
  });

  test("others never go below zero when saved exceeds committed", () => {
    const share = capacityShare(
      { allocatableMb: 4096, committedMb: 256 },
      512,
      1024,
    );
    expect(share.othersMb).toBe(0);
    expect(share.committedMb).toBe(512);
    expect(share.roomMb).toBe(4096);
    expect(share.freeAfterMb).toBe(3584);
  });

  test("room never goes below zero when others exceed allocatable", () => {
    const share = capacityShare(
      { allocatableMb: 2048, committedMb: 3072 },
      512,
      null,
    );
    expect(share.othersMb).toBe(3072);
    expect(share.roomMb).toBe(0);
    expect(share.freeAfterMb).toBe(-512);
    expect(share.overMb).toBe(512);
  });

  test("an unknown allocatable leaves room and free null and over zero", () => {
    const share = capacityShare(
      { allocatableMb: null, committedMb: 6144 },
      2048,
      1024,
    );
    expect(share.allocatableMb).toBeNull();
    expect(share.othersMb).toBe(5120);
    expect(share.committedMb).toBe(7168);
    expect(share.roomMb).toBeNull();
    expect(share.freeAfterMb).toBeNull();
    expect(share.overMb).toBe(0);
  });
});

describe("formatMb", () => {
  test("below 1024 reads whole MB", () => {
    expect(formatMb(0)).toBe("0 MB");
    expect(formatMb(64)).toBe("64 MB");
    expect(formatMb(512)).toBe("512 MB");
    expect(formatMb(1023)).toBe("1023 MB");
  });

  test("rounds fractional MB below 1024", () => {
    expect(formatMb(100.4)).toBe("100 MB");
    expect(formatMb(100.6)).toBe("101 MB");
  });

  test("exactly 1024 reads 1 GB", () => {
    expect(formatMb(1024)).toBe("1 GB");
  });

  test("below 10 GB keeps one decimal and drops a trailing zero", () => {
    expect(formatMb(1536)).toBe("1.5 GB");
    expect(formatMb(2048)).toBe("2 GB");
    expect(formatMb(2150)).toBe("2.1 GB");
    expect(formatMb(1100)).toBe("1.1 GB");
    expect(formatMb(5000)).toBe("4.9 GB");
    expect(formatMb(9728)).toBe("9.5 GB");
  });

  test("from 10 GB reads whole GB", () => {
    expect(formatMb(10240)).toBe("10 GB");
    expect(formatMb(22528)).toBe("22 GB");
    expect(formatMb(32768)).toBe("32 GB");
  });

  test("non-finite reads a dash", () => {
    expect(formatMb(Number.NaN)).toBe("—");
    expect(formatMb(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatMb(Number.NEGATIVE_INFINITY)).toBe("—");
  });
});

describe("formatCores", () => {
  test("exactly one reads singular", () => {
    expect(formatCores(1)).toBe("1 core");
  });

  test("anything else reads plural", () => {
    expect(formatCores(0.25)).toBe("0.25 cores");
    expect(formatCores(4)).toBe("4 cores");
    expect(formatCores(0)).toBe("0 cores");
    expect(formatCores(16)).toBe("16 cores");
  });

  test("keeps at most two decimals and drops trailing zeros", () => {
    expect(formatCores(1.5)).toBe("1.5 cores");
    expect(formatCores(2.1)).toBe("2.1 cores");
    expect(formatCores(0.75)).toBe("0.75 cores");
    expect(formatCores(1 / 3)).toBe("0.33 cores");
    expect(formatCores(2 / 3)).toBe("0.67 cores");
  });

  test("non-finite reads a dash", () => {
    expect(formatCores(Number.NaN)).toBe("—");
    expect(formatCores(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("cpuValueText", () => {
  test("the default max reads as bursting to all 10", () => {
    expect(cpuValueText(10)).toBe("burst to all 10");
  });

  test("above max says it is clamped", () => {
    expect(cpuValueText(16)).toBe("16 cores · clamped to 10");
  });

  test("below max reads as formatted cores", () => {
    expect(cpuValueText(0.25)).toBe("0.25 cores");
    expect(cpuValueText(1)).toBe("1 core");
    expect(cpuValueText(9.75)).toBe("9.75 cores");
  });

  test("an explicit max of 10 behaves like the default", () => {
    expect(cpuValueText(10, 10)).toBe("burst to all 10");
    expect(cpuValueText(4, 10)).toBe("4 cores");
  });

  test("a value under a custom max reads as formatted cores", () => {
    expect(cpuValueText(2, 4)).toBe("2 cores");
  });
});

const SITE = "/resourceGroups/alpha/providers/Deniz.Web/sites/web";
const OTHER_SITE = "/resourceGroups/bravo/providers/Deniz.Web/sites/api";

function capacityResponse(
  input: Pick<DeployCapacity, "allocatableMb" | "committedMb"> & {
    siteReservationsMb?: Record<string, number>;
  },
): DeployCapacity {
  return { targets: 3, availableMb: null, ...input };
}

describe("siteCapacityShare", () => {
  test("takes the site's own breakdown entry out of committed", () => {
    const share = siteCapacityShare(
      capacityResponse({
        allocatableMb: 8192,
        committedMb: 6144,
        siteReservationsMb: { [SITE]: 1024, [OTHER_SITE]: 2048 },
      }),
      SITE,
      1536,
    );
    expect(share).toEqual({
      allocatableMb: 8192,
      othersMb: 5120,
      thisMb: 1536,
      committedMb: 6656,
      freeAfterMb: 1536,
      roomMb: 3072,
      overMb: 0,
    });
  });

  test("a site missing from a present breakdown holds nothing, so every commitment is others", () => {
    const share = siteCapacityShare(
      capacityResponse({
        allocatableMb: 8192,
        committedMb: 3072,
        siteReservationsMb: { [OTHER_SITE]: 3072 },
      }),
      SITE,
      512,
    );
    expect(share.allocatableMb).toBe(8192);
    expect(share.othersMb).toBe(3072);
    expect(share.roomMb).toBe(5120);
    expect(share.freeAfterMb).toBe(4608);
  });

  test("an empty breakdown is present, not unknown, and keeps the limit", () => {
    const share = siteCapacityShare(
      capacityResponse({
        allocatableMb: 4096,
        committedMb: 0,
        siteReservationsMb: {},
      }),
      SITE,
      1024,
    );
    expect(share.allocatableMb).toBe(4096);
    expect(share.othersMb).toBe(0);
    expect(share.roomMb).toBe(4096);
    expect(share.freeAfterMb).toBe(3072);
  });

  test("going past the room with a breakdown present reports the overshoot", () => {
    const share = siteCapacityShare(
      capacityResponse({
        allocatableMb: 4096,
        committedMb: 4096,
        siteReservationsMb: { [SITE]: 512, [OTHER_SITE]: 3584 },
      }),
      SITE,
      1024,
    );
    expect(share.othersMb).toBe(3584);
    expect(share.committedMb).toBe(4608);
    expect(share.roomMb).toBe(512);
    expect(share.freeAfterMb).toBe(-512);
    expect(share.overMb).toBe(512);
  });

  test("others never go below zero when the site's entry exceeds committed", () => {
    const share = siteCapacityShare(
      capacityResponse({
        allocatableMb: 4096,
        committedMb: 256,
        siteReservationsMb: { [SITE]: 1024 },
      }),
      SITE,
      512,
    );
    expect(share.othersMb).toBe(0);
    expect(share.roomMb).toBe(4096);
  });

  test("a site id without a breakdown treats allocatable as unknown: no limit", () => {
    const share = siteCapacityShare(
      capacityResponse({ allocatableMb: 8192, committedMb: 6144 }),
      SITE,
      4096,
    );
    expect(share.allocatableMb).toBeNull();
    expect(share.roomMb).toBeNull();
    expect(share.freeAfterMb).toBeNull();
    expect(share.overMb).toBe(0);
  });

  test("no site id subtracts nothing, even with a breakdown naming sites", () => {
    const share = siteCapacityShare(
      capacityResponse({
        allocatableMb: 8192,
        committedMb: 6144,
        siteReservationsMb: { [SITE]: 1024 },
      }),
      null,
      1024,
    );
    expect(share).toEqual({
      allocatableMb: 8192,
      othersMb: 6144,
      thisMb: 1024,
      committedMb: 7168,
      freeAfterMb: 1024,
      roomMb: 2048,
      overMb: 0,
    });
  });

  test("no site id and no breakdown uses allocatable as given", () => {
    const share = siteCapacityShare(
      capacityResponse({ allocatableMb: 8192, committedMb: 2048 }),
      null,
      1024,
    );
    expect(share.allocatableMb).toBe(8192);
    expect(share.othersMb).toBe(2048);
    expect(share.roomMb).toBe(6144);
    expect(share.freeAfterMb).toBe(5120);
  });

  test("an unknown allocatable stays unknown with a breakdown present", () => {
    const share = siteCapacityShare(
      capacityResponse({
        allocatableMb: null,
        committedMb: 3072,
        siteReservationsMb: { [SITE]: 1024 },
      }),
      SITE,
      2048,
    );
    expect(share.allocatableMb).toBeNull();
    expect(share.othersMb).toBe(2048);
    expect(share.roomMb).toBeNull();
    expect(share.overMb).toBe(0);
  });

  test("no capacity answer yet means no limit and nothing committed", () => {
    for (const siteId of [SITE, null]) {
      const share = siteCapacityShare(undefined, siteId, 768);
      expect(share.allocatableMb).toBeNull();
      expect(share.othersMb).toBe(0);
      expect(share.committedMb).toBe(768);
      expect(share.roomMb).toBeNull();
      expect(share.freeAfterMb).toBeNull();
      expect(share.overMb).toBe(0);
    }
  });
});
