import { describe, expect, test } from "bun:test";
import { blockFacts } from "./facts";
import { dieBlocks, type PlacedBlock } from "./layout";

const EPSILON = 1e-9;

function onDie(path: string): PlacedBlock {
  const found = dieBlocks.find((block) => block.path === path);
  if (!found) throw new Error(`${path} is not on the die`);
  return found;
}

function fact(blocks: readonly PlacedBlock[], term: string) {
  return blockFacts(blocks).find((entry) => entry.term === term)?.value;
}

function withLines(...lines: number[]): PlacedBlock[] {
  return dieBlocks
    .slice(0, lines.length)
    .map((block, i) => ({ ...block, lines: lines[i] }));
}

/** Overlap along one axis; 0 where the two only touch. */
function overlap(a: number, aSize: number, b: number, bSize: number) {
  return Math.min(a + aSize, b + bSize) - Math.max(a, b);
}

function largestBeside(block: PlacedBlock) {
  return dieBlocks
    .filter((other) => {
      if (other.path === block.path) return false;
      const x = overlap(block.x, block.w, other.x, other.w);
      const y = overlap(block.y, block.h, other.y, other.h);
      return (
        (Math.abs(x) < EPSILON && y > EPSILON) ||
        (Math.abs(y) < EPSILON && x > EPSILON)
      );
    })
    .toSorted((a, b) => b.lines - a.lines)
    .slice(0, 2);
}

describe("blockFacts", () => {
  test("has nothing to say about no blocks", () => {
    expect(blockFacts([])).toEqual([]);
  });

  test.each([
    [[1234], "1,234 lines"],
    [[999], "999 lines"],
    [[1_000_000, 234_567], "1,234,567 lines"],
    [[600, 300, 100], "1,000 lines"],
  ])("adds up the lines of %p", (lines, expected) => {
    expect(fact(withLines(...lines), "Area on the die")).toBe(expected);
  });

  test.each([
    [["apps/stockwatcher"]],
    [["apps/stream-relay"]],
    [["apps/web", "apps/api", "packages/ui"]],
  ])("gives the share of the whole die for %p", (paths) => {
    const total = dieBlocks.reduce((sum, { lines }) => sum + lines, 0);
    const blocks = paths.map(onDie);
    const lines = blocks.reduce((sum, block) => sum + block.lines, 0);
    const value = fact(blocks, "Share of everything here");

    expect(value).toMatch(/^\d+\.\d ?%$/);
    expect(Number.parseFloat(value ?? "")).toBe(
      Number(((100 * lines) / total).toFixed(1)),
    );
  });

  test("gives the whole die a share of 100.0", () => {
    expect(fact(dieBlocks, "Share of everything here")).toMatch(/^100\.0 ?%$/);
  });

  test("counts the blocks only when there are several", () => {
    const [a, b, c] = dieBlocks;

    expect(fact([a], "Blocks")).toBeUndefined();
    expect(fact([a, b], "Blocks")).toMatch(/^2\b/);
    expect(fact([a, b, c], "Blocks")).toMatch(/^3\b/);
  });

  test.each([
    "apps/stockwatcher",
    "apps/web",
    "apps/llm-gateway",
    "packages/ui",
  ])("names the two largest neighbours of %s", (path) => {
    const names = largestBeside(onDie(path)).map((block) =>
      block.path.replace(/^[^/]+\//, "").replaceAll("-", " "),
    );
    const value = fact([onDie(path)], "Beside it") ?? "";

    expect(names).toHaveLength(2);
    expect(value.toLowerCase()).toBe(names.join(" and "));
    expect(value.charAt(0)).toBe(value.charAt(0).toUpperCase());
  });

  test("looks beside the first block, not the others", () => {
    const first = onDie("apps/stockwatcher");

    expect(fact([first, onDie("packages/ui")], "Beside it")).toBe(
      fact([first], "Beside it"),
    );
  });
});
