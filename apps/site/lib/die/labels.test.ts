import { describe, expect, test } from "bun:test";
import { type LabelLayout, type LabelMetrics, layoutLabel } from "./labels";
import { blockName, dieBlocks } from "./layout";

const EPSILON = 1e-6;
const MAX_FONT = 132;
const MIN_FONT = 12;
const MAX_SHARE = 0.24;
const WRAP_GAIN = 1.2;
const TEXTURE = 4096;
const GAP = 22;

const mono: LabelMetrics = {
  width: (line) => line.length * 0.6,
  capHeight: 0.7,
};

const proportional: LabelMetrics = {
  width: (line) =>
    [...line].reduce((sum, letter) => {
      if ("mwMW".includes(letter)) return sum + 0.85;
      if ("fijlrt .-/".includes(letter)) return sum + 0.3;
      return sum + 0.55;
    }, 0),
  capHeight: 0.72,
};

function laidOut(
  text: string,
  width: number,
  height: number,
  metrics = mono,
): LabelLayout {
  const layout = layoutLabel(text, width, height, metrics);
  if (!layout) throw new Error(`"${text}" got no label in ${width}x${height}`);
  return layout;
}

function texts(layout: LabelLayout) {
  return layout.lines.map((line) => line.text);
}

function expectFits(
  layout: LabelLayout,
  text: string,
  width: number,
  height: number,
  metrics: LabelMetrics,
) {
  const { fontSize, plateWidth, plateHeight, lines } = layout;
  const capitals = metrics.capHeight * fontSize;

  expect(fontSize).toBeGreaterThanOrEqual(MIN_FONT);
  expect(fontSize).toBeLessThanOrEqual(
    Math.min(MAX_FONT, MAX_SHARE * height) + EPSILON,
  );
  expect(plateWidth).toBeLessThanOrEqual(width + EPSILON);
  expect(plateHeight).toBeLessThanOrEqual(height / 2 + EPSILON);

  expect(lines.length).toBeGreaterThanOrEqual(1);
  expect(lines.length).toBeLessThanOrEqual(2);
  expect(texts(layout).join(" ")).toBe(text);

  const left = lines[0]?.x ?? Number.NaN;
  expect(left).toBeGreaterThanOrEqual(0);
  for (const line of lines) {
    expect(line.x).toBeCloseTo(left, 6);
    const right = plateWidth - (line.x + metrics.width(line.text) * fontSize);
    expect(right).toBeGreaterThanOrEqual(left - EPSILON);
  }

  const below = lines.at(-1)?.y ?? Number.NaN;
  const above = plateHeight - ((lines[0]?.y ?? Number.NaN) + capitals);
  expect(below).toBeGreaterThan(0);
  expect(above).toBeCloseTo(below, 6);

  for (const [i, line] of lines.entries()) {
    const next = lines[i + 1];
    if (next) {
      expect(line.y).toBeGreaterThanOrEqual(next.y + capitals - EPSILON);
    }
  }
}

describe("a label's size", () => {
  test("is 132 when the block is large enough for anything", () => {
    expect(laidOut("web", 10_000, 10_000).fontSize).toBeCloseTo(132, 6);
  });

  test("is 24% of the block's height when that is what limits it", () => {
    expect(laidOut("web", 10_000, 200).fontSize).toBeCloseTo(48, 6);
  });

  test("reaches 132 exactly at a 550 high block", () => {
    expect(laidOut("web", 10_000, 540).fontSize).toBeCloseTo(129.6, 6);
    expect(laidOut("web", 10_000, 550).fontSize).toBeCloseTo(132, 6);
    expect(laidOut("web", 10_000, 560).fontSize).toBeCloseTo(132, 6);
  });

  test("has no label once the height would put it below 12", () => {
    expect(laidOut("web", 10_000, 50.1).fontSize).toBeCloseTo(12.024, 6);
    expect(layoutLabel("web", 10_000, 49.9, mono)).toBeNull();
  });

  test("has no label when the width would put it below 12", () => {
    // Ten letters at 12 are 72 wide before any padding.
    expect(layoutLabel("abcdefghij", 71, 1000, mono)).toBeNull();
  });

  test("shrinks all the way to 12 before the label is dropped", () => {
    const sizes: number[] = [];
    let dropped = false;
    for (let width = 400; width > 0; width -= 0.5) {
      const layout = layoutLabel("abcdefghij", width, 1000, mono);
      if (!layout) dropped = true;
      else {
        expect(dropped).toBe(false);
        sizes.push(layout.fontSize);
      }
    }
    // Half a unit of width is worth at most 0.5 / 6 of font size.
    expect(dropped).toBe(true);
    expect(sizes.at(-1)).toBeGreaterThanOrEqual(12);
    expect(sizes.at(-1)).toBeLessThan(12.1);
  });

  test("has no label in a block without any room", () => {
    expect(layoutLabel("web", 0, 1000, mono)).toBeNull();
    expect(layoutLabel("web", 1000, 0, mono)).toBeNull();
  });

  test("is as large as the block allows", () => {
    for (const width of [150, 300, 600, 1200]) {
      for (const height of [80, 200, 600, 2000]) {
        const layout = layoutLabel("stockwatcher", width, height, mono);
        if (!layout) continue;
        const slack = Math.min(
          Math.min(MAX_FONT, MAX_SHARE * height) - layout.fontSize,
          width - layout.plateWidth,
          height / 2 - layout.plateHeight,
        );
        expect(Math.abs(slack)).toBeLessThan(EPSILON);
      }
    }
  });

  test("never shrinks as the block grows", () => {
    let previous = 0;
    for (let size = 60; size <= 1500; size += 20) {
      const fontSize =
        layoutLabel("stockwatcher", size, size, mono)?.fontSize ?? 0;
      expect(fontSize).toBeGreaterThanOrEqual(previous - EPSILON);
      previous = fontSize;
    }
  });

  test("follows the measured width, not the letter count", () => {
    const wide = laidOut("mmmmmmmm", 400, 2000, proportional);
    const narrow = laidOut("iiiiiiii", 400, 2000, proportional);

    expect(wide.fontSize).toBeLessThan(narrow.fontSize);
  });
});

describe("a label's lines", () => {
  test("stay one when the letters are already at their maximum", () => {
    expect(texts(laidOut("agent runner", 10_000, 10_000))).toEqual([
      "agent runner",
    ]);
    expect(texts(laidOut("agent runner", 10_000, 200))).toEqual([
      "agent runner",
    ]);
  });

  test("become two when that makes the letters much larger", () => {
    expect(texts(laidOut("agent runner", 300, 2000))).toEqual([
      "agent",
      "runner",
    ]);
  });

  test("stay one when the gain is below 1.2x", () => {
    // 14 letters against 12: at most 1.17x, whatever the padding.
    expect(texts(laidOut("stockwatcher a", 600, 2000))).toEqual([
      "stockwatcher a",
    ]);
  });

  test("never break a single word", () => {
    for (const word of ["stockwatcher", "agent-runner", "apps/web"]) {
      for (const width of [120, 200, 400, 5000]) {
        const layout = layoutLabel(word, width, 2000, mono);
        if (layout) expect(texts(layout)).toEqual([word]);
      }
    }
  });

  test("give a name a label where one line would be too small", () => {
    // On one line 21 letters at 12 need 151.2; "abcdefghij" alone needs 72.
    expect(texts(laidOut("abcdefghij abcdefghij", 150, 2000))).toEqual([
      "abcdefghij",
      "abcdefghij",
    ]);
  });

  test("are at most two for a name of many words", () => {
    // Longer halves by break: 8, 5 and 8 letters.
    expect(texts(laidOut("aa bb cc dd", 200, 2000))).toEqual([
      "aa bb",
      "cc dd",
    ]);
  });

  test("break where the measured halves are most even", () => {
    // Widths at size 1: mmmm 3.4, ii 0.6, iiii 1.2. By letter count the
    // break could go on either side of "ii"; measured, it belongs after mmmm.
    expect(texts(laidOut("mmmm ii iiii", 200, 2000, proportional))).toEqual([
      "mmmm",
      "ii iiii",
    ]);
  });

  test("break exactly when the best break gains 1.2x, and use that break", () => {
    // With height to spare, two lines are as large as their longer half alone,
    // and a name with its spaces filled in is as large as it is on one line.
    const names = [
      "agent runner",
      "abcdefgh ij",
      "abcdefghijkl mn",
      "abcdefghi jkl",
      "abcdefghij klmn",
      "a bcdefghijk",
      "ab cdefghij kl",
      "one two three four",
    ];
    const outcomes = new Set<number>();
    for (const name of names) {
      const words = name.split(" ");
      const one = laidOut(name.replaceAll(" ", "_"), 500, 4000).fontSize;
      const two = Math.max(
        ...words.slice(1).map((_, i) => {
          const head = words.slice(0, i + 1).join("_");
          const tail = words.slice(i + 1).join("_");
          const longer = head.length > tail.length ? head : tail;
          return laidOut(longer, 500, 4000).fontSize;
        }),
      );
      if (Math.abs(two / one - WRAP_GAIN) < EPSILON) continue;

      const layout = laidOut(name, 500, 4000);
      const wraps = one < MAX_FONT - EPSILON && two / one > WRAP_GAIN;
      expect([name, layout.lines.length]).toEqual([name, wraps ? 2 : 1]);
      expect(layout.fontSize).toBeCloseTo(wraps ? two : one, 6);
      outcomes.add(layout.lines.length);
    }
    expect(outcomes).toEqual(new Set([1, 2]));
  });
});

describe("a label's plate", () => {
  test("holds its text in blocks of every shape", () => {
    const names = ["web", "stockwatcher", "agent runner", "one two three four"];
    let labelled = 0;
    for (const metrics of [mono, proportional]) {
      for (const name of names) {
        for (const width of [40, 90, 160, 300, 700, 1600]) {
          for (const height of [40, 51, 90, 160, 300, 700, 1600]) {
            const layout = layoutLabel(name, width, height, metrics);
            if (!layout) continue;
            labelled++;
            expectFits(layout, name, width, height, metrics);
          }
        }
      }
    }
    expect(labelled).toBeGreaterThan(0);
  });

  test("holds the name of every block on the die", () => {
    let labelled = 0;
    for (const block of dieBlocks) {
      const name = blockName(block.path);
      const width = block.w * TEXTURE - GAP;
      const height = block.h * TEXTURE - GAP;
      const layout = layoutLabel(name, width, height, proportional);
      if (!layout) continue;
      labelled++;
      expectFits(layout, name, width, height, proportional);
    }
    expect(labelled).toBeGreaterThan(0);
  });
});
