import { describe, expect, test } from "bun:test";

import {
  clampToAllowed,
  isMemoryMajor,
  isWholeCore,
  MEMORY_MAJORS_MB,
  memoryScaleTop,
  type RulerTick,
  rulerTicks,
  scaleFraction,
  shortMb,
  thinLabels,
} from "./ruler";

const QUARTER_STEPS = [64, 128, 192, 256];

function evenFractions(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index / (count - 1));
}

describe("MEMORY_MAJORS_MB", () => {
  test("lists the labelled memory values", () => {
    expect([...MEMORY_MAJORS_MB]).toEqual([64, 256, 1024, 4096, 16384, 32768]);
  });
});

describe("scaleFraction", () => {
  test("places each step at index / (count - 1)", () => {
    expect(scaleFraction(QUARTER_STEPS, 64)).toBe(0);
    expect(scaleFraction(QUARTER_STEPS, 128)).toBeCloseTo(1 / 3, 10);
    expect(scaleFraction(QUARTER_STEPS, 192)).toBeCloseTo(2 / 3, 10);
    expect(scaleFraction(QUARTER_STEPS, 256)).toBe(1);
  });

  test("interpolates a value halfway between two steps", () => {
    expect(scaleFraction(QUARTER_STEPS, 160)).toBeCloseTo(0.5, 10);
  });

  test("interpolates within the first gap", () => {
    expect(scaleFraction(QUARTER_STEPS, 96)).toBeCloseTo(1 / 6, 10);
  });

  test("spaces steps evenly regardless of their magnitude", () => {
    // 6 sits halfway between 2 (at 0.5) and 10 (at 1).
    expect(scaleFraction([1, 2, 10], 6)).toBeCloseTo(0.75, 10);
    expect(scaleFraction([1, 2, 10], 1.5)).toBeCloseTo(0.25, 10);
  });

  test("interpolates on a two-step scale", () => {
    expect(scaleFraction([0, 100], 25)).toBeCloseTo(0.25, 10);
  });

  test("gives 0 below the first step", () => {
    expect(scaleFraction(QUARTER_STEPS, 32)).toBe(0);
    expect(scaleFraction(QUARTER_STEPS, -10)).toBe(0);
  });

  test("gives 1 above the last step", () => {
    expect(scaleFraction(QUARTER_STEPS, 1000)).toBe(1);
  });

  test("gives 0 for an empty scale", () => {
    expect(scaleFraction([], 0)).toBe(0);
    expect(scaleFraction([], 512)).toBe(0);
  });

  test("gives 0 for a single-step scale wherever the value is", () => {
    expect(scaleFraction([512], 512)).toBe(0);
    expect(scaleFraction([512], 10)).toBe(0);
    expect(scaleFraction([512], 4096)).toBe(0);
  });
});

describe("thinLabels", () => {
  test("gives no indices for no labels", () => {
    expect(thinLabels([], 0.1)).toEqual([]);
  });

  test("keeps a single label whatever the gap", () => {
    expect(thinLabels([0.5], 0.1)).toEqual([0]);
    expect(thinLabels([0.5], 5)).toEqual([0]);
  });

  test("keeps every label when stride 1 already fits", () => {
    expect(thinLabels(evenFractions(10), 0.1)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
  });

  test("keeps every label when the gap equals minGap exactly", () => {
    expect(thinLabels([0, 0.25, 0.5, 0.75, 1], 0.25)).toEqual([0, 1, 2, 3, 4]);
  });

  test("keeps every label when minGap is 0", () => {
    expect(thinLabels([0, 0.01, 0.02], 0)).toEqual([0, 1, 2]);
  });

  test("drops to every second label counted back from the last", () => {
    expect(thinLabels(evenFractions(10), 0.2)).toEqual([1, 3, 5, 7, 9]);
  });

  test("steps up to stride 3 when stride 2 is still too dense", () => {
    const sevenEighths = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75];
    expect(thinLabels(sevenEighths, 0.3)).toEqual([0, 3, 6]);
  });

  test("counts stride 3 back from the last index, not forward from the first", () => {
    const eightEighths = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];
    expect(thinLabels(eightEighths, 0.3)).toEqual([1, 4, 7]);
  });

  test("thins the whole set when only one adjacent pair is too close", () => {
    expect(thinLabels([0, 0.1, 0.5, 1], 0.3)).toEqual([1, 3]);
  });

  test("always keeps the last label of a too-close pair", () => {
    expect(thinLabels([0, 0.05], 0.1)).toEqual([1]);
  });

  test("keeps both labels of a pair that is far enough apart", () => {
    expect(thinLabels([0, 1], 0.5)).toEqual([0, 1]);
  });

  test("falls back to only the last label when no stride fits a pair", () => {
    expect(thinLabels([0, 0.25, 0.5, 0.75, 1], 2)).toEqual([4]);
  });

  test("returns indices in ascending order", () => {
    // 12 labels are 1/11 apart; stride 3 (3/11 ≈ 0.27) is the first to fit.
    expect(thinLabels(evenFractions(12), 0.25)).toEqual([2, 5, 8, 11]);
  });
});

describe("rulerTicks", () => {
  const memorySteps = [64, 128, 256, 512, 768, 1024];

  test("returns one tick per step, in order, with value, fraction, major, label and current", () => {
    const ticks = rulerTicks(memorySteps, {
      majors: isMemoryMajor,
      current: 256,
      format: shortMb,
      minLabelGap: 0,
    });
    const expected: RulerTick[] = [
      { value: 64, fraction: 0, major: true, label: "64M", current: false },
      { value: 128, fraction: 0.2, major: false, label: null, current: false },
      { value: 256, fraction: 0.4, major: true, label: "256M", current: true },
      { value: 512, fraction: 0.6, major: false, label: null, current: false },
      { value: 768, fraction: 0.8, major: false, label: null, current: false },
      { value: 1024, fraction: 1, major: true, label: "1G", current: false },
    ];
    expect(ticks.length).toBe(expected.length);
    ticks.forEach((tick, index) => {
      const want = expected[index];
      if (!want) throw new Error(`no expected tick at ${index}`);
      expect(tick.value).toBe(want.value);
      expect(tick.fraction).toBeCloseTo(want.fraction, 10);
      expect(tick.major).toBe(want.major);
      expect(tick.label).toBe(want.label);
      expect(tick.current).toBe(want.current);
    });
  });

  test("gives each tick the scaleFraction of its value", () => {
    const steps = [1, 2, 10, 40, 41];
    const ticks = rulerTicks(steps, {
      majors: () => true,
      current: null,
      format: String,
      minLabelGap: 0,
    });
    expect(ticks.map((tick) => tick.fraction)).toEqual(
      steps.map((step) => scaleFraction(steps, step)),
    );
  });

  test("passes each kept major's value to format", () => {
    const ticks = rulerTicks([64, 128, 256], {
      majors: isMemoryMajor,
      current: null,
      format: (value) => `v${value}`,
      minLabelGap: 0,
    });
    expect(ticks.map((tick) => tick.label)).toEqual(["v64", null, "v256"]);
  });

  test("thins major labels over the majors' fractions, keeping the top", () => {
    // Majors 64, 256, 1024 sit at 0, 0.4, 1: 0.4 apart at stride 1, so stride 2
    // from the last keeps 1024 and 64.
    const ticks = rulerTicks(memorySteps, {
      majors: isMemoryMajor,
      current: null,
      format: shortMb,
      minLabelGap: 0.5,
    });
    expect(ticks.map((tick) => tick.label)).toEqual([
      "64M",
      null,
      null,
      null,
      null,
      "1G",
    ]);
  });

  test("keeps a thinned-out major marked major", () => {
    const ticks = rulerTicks(memorySteps, {
      majors: isMemoryMajor,
      current: null,
      format: shortMb,
      minLabelGap: 0.5,
    });
    expect(ticks.map((tick) => tick.major)).toEqual([
      true,
      false,
      true,
      false,
      false,
      true,
    ]);
  });

  test("measures label gaps between majors, not between adjacent steps", () => {
    // Adjacent steps are 0.2 apart, but the majors are 0.4 and 0.6 apart, so
    // a 0.3 gap keeps every major label.
    const ticks = rulerTicks(memorySteps, {
      majors: isMemoryMajor,
      current: null,
      format: shortMb,
      minLabelGap: 0.3,
    });
    expect(ticks.map((tick) => tick.label)).toEqual([
      "64M",
      null,
      "256M",
      null,
      null,
      "1G",
    ]);
  });

  test("never labels a minor tick, even when nothing is thinned", () => {
    const ticks = rulerTicks(memorySteps, {
      majors: () => false,
      current: null,
      format: shortMb,
      minLabelGap: 0,
    });
    expect(ticks.every((tick) => tick.label === null)).toBe(true);
    expect(ticks.every((tick) => !tick.major)).toBe(true);
  });

  test("uses the majors predicate it is given", () => {
    const cpuSteps = [0.25, 0.5, 0.75, 1, 1.5, 2];
    const ticks = rulerTicks(cpuSteps, {
      majors: isWholeCore,
      current: 1.5,
      format: (cores) => `${cores}c`,
      minLabelGap: 0,
    });
    expect(ticks.map((tick) => tick.major)).toEqual([
      false,
      false,
      false,
      true,
      false,
      true,
    ]);
    expect(ticks.map((tick) => tick.label)).toEqual([
      null,
      null,
      null,
      "1c",
      null,
      "2c",
    ]);
    expect(ticks.map((tick) => tick.current)).toEqual([
      false,
      false,
      false,
      false,
      true,
      false,
    ]);
  });

  test("flags no tick when current is null", () => {
    const ticks = rulerTicks(memorySteps, {
      majors: isMemoryMajor,
      current: null,
      format: shortMb,
      minLabelGap: 0,
    });
    expect(ticks.some((tick) => tick.current)).toBe(false);
  });

  test("flags no tick when current is not one of the steps", () => {
    const ticks = rulerTicks(memorySteps, {
      majors: isMemoryMajor,
      current: 300,
      format: shortMb,
      minLabelGap: 0,
    });
    expect(ticks.some((tick) => tick.current)).toBe(false);
  });

  test("returns no ticks for no steps", () => {
    expect(
      rulerTicks([], {
        majors: isMemoryMajor,
        current: 64,
        format: shortMb,
        minLabelGap: 0,
      }),
    ).toEqual([]);
  });
});

describe("isMemoryMajor", () => {
  test("is true for every labelled memory value", () => {
    for (const mb of [64, 256, 1024, 4096, 16384, 32768]) {
      expect(isMemoryMajor(mb)).toBe(true);
    }
  });

  test("is false for values that are not labelled", () => {
    for (const mb of [0, 63, 65, 128, 512, 768, 2048, 8192, 24576, 65536]) {
      expect(isMemoryMajor(mb)).toBe(false);
    }
  });
});

describe("isWholeCore", () => {
  test("is true for integers", () => {
    for (const cores of [0, 1, 2, 8]) {
      expect(isWholeCore(cores)).toBe(true);
    }
  });

  test("is false for fractional cores", () => {
    for (const cores of [0.25, 0.5, 1.5, 2.75]) {
      expect(isWholeCore(cores)).toBe(false);
    }
  });

  test("is false for NaN", () => {
    expect(isWholeCore(Number.NaN)).toBe(false);
  });
});

describe("shortMb", () => {
  test("writes values below 1024 as whole megabytes", () => {
    expect(shortMb(64)).toBe("64M");
    expect(shortMb(768)).toBe("768M");
    expect(shortMb(1)).toBe("1M");
    expect(shortMb(1023)).toBe("1023M");
  });

  test("rounds fractional megabytes below 1024", () => {
    expect(shortMb(100.4)).toBe("100M");
    expect(shortMb(100.6)).toBe("101M");
  });

  test("writes 1024 as 1G", () => {
    expect(shortMb(1024)).toBe("1G");
  });

  test("writes whole gigabytes without a decimal", () => {
    expect(shortMb(2048)).toBe("2G");
    expect(shortMb(24576)).toBe("24G");
    expect(shortMb(32768)).toBe("32G");
  });

  test("writes half gigabytes with one decimal", () => {
    expect(shortMb(1536)).toBe("1.5G");
    expect(shortMb(2560)).toBe("2.5G");
  });

  test("rounds gigabytes to one decimal", () => {
    // 1100 / 1024 = 1.074…
    expect(shortMb(1100)).toBe("1.1G");
  });

  test("drops the trailing zero when rounding lands on a whole gigabyte", () => {
    // 1050 / 1024 = 1.025…
    expect(shortMb(1050)).toBe("1G");
  });
});

describe("clampToAllowed", () => {
  const allowed = [256, 512, 1024];

  test("returns the pick when it is allowed", () => {
    expect(clampToAllowed(allowed, 512)).toBe(512);
    expect(clampToAllowed(allowed, 256)).toBe(256);
    expect(clampToAllowed(allowed, 1024)).toBe(1024);
  });

  test("falls to the largest allowed value below the pick", () => {
    expect(clampToAllowed(allowed, 700)).toBe(512);
    expect(clampToAllowed(allowed, 513)).toBe(512);
  });

  test("falls to the largest allowed value when the pick is above them all", () => {
    expect(clampToAllowed(allowed, 4096)).toBe(1024);
  });

  test("rises to the smallest allowed value when none is below the pick", () => {
    expect(clampToAllowed(allowed, 100)).toBe(256);
  });

  test("does not rely on the allowed list being sorted", () => {
    expect(clampToAllowed([1024, 256, 512], 700)).toBe(512);
    expect(clampToAllowed([1024, 512, 256], 100)).toBe(256);
  });

  test("uses a single allowed value whichever side the pick is on", () => {
    expect(clampToAllowed([512], 100)).toBe(512);
    expect(clampToAllowed([512], 4096)).toBe(512);
  });

  test("gives null when nothing is allowed", () => {
    expect(clampToAllowed([], 512)).toBeNull();
  });
});

describe("memoryScaleTop", () => {
  test("tops out at 32768 when the capacity is unknown", () => {
    expect(memoryScaleTop(null)).toBe(32768);
  });

  test("tops out at the first default step at or above the capacity", () => {
    expect(memoryScaleTop(22528)).toBe(24576);
  });

  test("stops on a default step the capacity equals", () => {
    expect(memoryScaleTop(2048)).toBe(2048);
  });

  test("tops out at 32768 when the capacity is above every default step", () => {
    expect(memoryScaleTop(40000)).toBe(32768);
    expect(memoryScaleTop(1_000_000)).toBe(32768);
  });

  test("uses the steps it is given", () => {
    const steps = [512, 1024, 4096];
    expect(memoryScaleTop(0, steps)).toBe(512);
    expect(memoryScaleTop(1024, steps)).toBe(1024);
    expect(memoryScaleTop(1025, steps)).toBe(4096);
  });

  test("tops out at 32768 with custom steps when the capacity is unknown", () => {
    expect(memoryScaleTop(null, [512, 1024, 4096])).toBe(32768);
  });

  test("tops out at 32768 when the capacity is above every custom step", () => {
    expect(memoryScaleTop(5000, [512, 1024, 4096])).toBe(32768);
  });
});
