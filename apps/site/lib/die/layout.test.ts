import { describe, expect, test } from "bun:test";
import {
  type Area,
  type Block,
  blockAt,
  blockName,
  dieBlocks,
  findBlock,
  growDie,
  neighbours,
  outside,
  type PlacedBlock,
  placeBlocks,
  route,
} from "./layout";

const EPSILON = 1e-9;

type Point = [number, number];

function block(path: string, lines: number, uses: string[] = []): Block {
  return { path, lines, uses };
}

function placed(
  path: string,
  lines: number,
  [x, y, w, h]: [number, number, number, number],
): PlacedBlock {
  return { path, lines, uses: [], x, y, w, h };
}

function area(x: number, y: number, w: number, h: number): Area {
  return { x, y, w, h };
}

/** Deterministic, so a failure reproduces. */
function randomInts(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

function legs(points: readonly Point[]): [Point, Point][] {
  return points.slice(1).map((to, i) => [points[i], to]);
}

function runLength(points: readonly Point[]) {
  return legs(points).reduce(
    (sum, [a, b]) => sum + Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]),
    0,
  );
}

function strictlyInside([px, py]: Point, { x, y, w, h }: Area) {
  return (
    px > x + EPSILON &&
    px < x + w - EPSILON &&
    py > y + EPSILON &&
    py < y + h - EPSILON
  );
}

/** Length lying strictly inside the union of the areas, piece by piece between their edges. */
function coveredLength(points: readonly Point[], areas: readonly Area[]) {
  let total = 0;
  for (const [a, b] of legs(points)) {
    const axis = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 0 : 1;
    const low = Math.min(a[axis], b[axis]);
    const high = Math.max(a[axis], b[axis]);
    const cuts = areas
      .flatMap(({ x, y, w, h }) => (axis === 0 ? [x, x + w] : [y, y + h]))
      .filter((cut) => cut > low && cut < high);
    const stops = [low, ...cuts, high].toSorted((m, n) => m - n);
    for (let i = 1; i < stops.length; i++) {
      const middle = (stops[i - 1] + stops[i]) / 2;
      const point: Point = axis === 0 ? [middle, a[1]] : [a[0], middle];
      if (areas.some((one) => strictlyInside(point, one)))
        total += stops[i] - stops[i - 1];
    }
  }
  return total;
}

/** Deterministic, so a failure reproduces. */
function randomBlocks(seed: number, count: number, maxLines: number): Block[] {
  let state = seed;
  return Array.from({ length: count }, (_, index) => {
    state = (state * 48271) % 2147483647;
    return block(`apps/b${index}`, 1 + (state % maxLines));
  });
}

const mixed = [
  block("apps/web", 900, ["packages/ui", "packages/schemas"]),
  block("packages/ui", 300),
  block("packages/schemas", 120),
  block("apps/api", 640, ["packages/schemas"]),
  block("apps/dz", 7),
];

const layouts: [string, Block[]][] = [
  ["one block", [block("apps/web", 10)]],
  ["two blocks", [block("apps/web", 10), block("apps/api", 90)]],
  ["a mixed set", mixed],
  ["equal blocks", Array.from({ length: 7 }, (_, i) => block(`apps/${i}`, 50))],
  [
    "one giant among crumbs",
    [
      block("apps/giant", 1_000_000),
      ...Array.from({ length: 9 }, (_, i) => block(`apps/${i}`, 1)),
    ],
  ],
  ["many blocks", randomBlocks(7, 60, 200_000)],
  ["many blocks with ties", randomBlocks(11, 60, 5)],
];

function extent(blocks: PlacedBlock[]) {
  return {
    left: Math.min(...blocks.map((b) => b.x)),
    top: Math.min(...blocks.map((b) => b.y)),
    right: 1 - Math.max(...blocks.map((b) => b.x + b.w)),
    bottom: 1 - Math.max(...blocks.map((b) => b.y + b.h)),
  };
}

function overlapLength(a: number, aSize: number, b: number, bSize: number) {
  return Math.min(a + aSize, b + bSize) - Math.max(a, b);
}

function overlaps(a: PlacedBlock, b: PlacedBlock) {
  return (
    overlapLength(a.x, a.w, b.x, b.w) > EPSILON &&
    overlapLength(a.y, a.h, b.y, b.h) > EPSILON
  );
}

function shareEdge(a: PlacedBlock, b: PlacedBlock) {
  const acrossX = overlapLength(a.x, a.w, b.x, b.w);
  const acrossY = overlapLength(a.y, a.h, b.y, b.h);
  return (
    (Math.abs(acrossX) < EPSILON && acrossY > EPSILON) ||
    (Math.abs(acrossY) < EPSILON && acrossX > EPSILON)
  );
}

function byPath(blocks: PlacedBlock[]) {
  return blocks.toSorted((a, b) => (a.path < b.path ? -1 : 1));
}

function paths(blocks: PlacedBlock[]) {
  return blocks.map(({ path }) => path);
}

function onDie(path: string): PlacedBlock {
  const found = findBlock(path);
  if (!found) throw new Error(`${path} is not on the die`);
  return found;
}

const diePairs = dieBlocks.flatMap((from) =>
  dieBlocks.filter((to) => to !== from).map((to) => ({ from, to })),
);

/** Every 17th pair: each block still starts several traces, and CI stays quick. */
function samplePairs(offset = 0) {
  return diePairs.filter((_, index) => index % 17 === offset % 17);
}

describe("placeBlocks", () => {
  test("places nothing for no blocks", () => {
    expect(placeBlocks([])).toEqual([]);
  });

  test("gives a single block the whole inner square", () => {
    const [only] = placeBlocks([block("apps/web", 10)]);

    expect(only.x).toBeGreaterThan(0);
    expect(only.x).toBeLessThan(0.1);
    expect(only.y).toBeCloseTo(only.x, 9);
    expect(only.w).toBeCloseTo(1 - 2 * only.x, 9);
    expect(only.h).toBeCloseTo(1 - 2 * only.x, 9);
  });

  test("does not change its input", () => {
    const input = structuredClone(mixed);

    placeBlocks(input);

    expect(input).toEqual(mixed);
  });

  test.each(layouts)(
    "places every block once with its data: %s",
    (_, blocks) => {
      const data = placeBlocks(blocks).map(({ path, lines, uses }) => ({
        path,
        lines,
        uses,
      }));

      expect(data).toHaveLength(blocks.length);
      expect(data).toEqual(expect.arrayContaining(blocks));
    },
  );

  test.each(layouts)("leaves the same margin on all sides: %s", (_, blocks) => {
    const { left, top, right, bottom } = extent(placeBlocks(blocks));

    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(0.1);
    expect(top).toBeCloseTo(left, 9);
    expect(right).toBeCloseTo(left, 9);
    expect(bottom).toBeCloseTo(left, 9);
  });

  test.each(layouts)("overlaps no two blocks: %s", (_, blocks) => {
    const result = placeBlocks(blocks);
    const clashes = result.flatMap((a, i) =>
      result
        .slice(i + 1)
        .filter((b) => overlaps(a, b))
        .map((b) => `${a.path} x ${b.path}`),
    );

    expect(clashes).toEqual([]);
  });

  test.each(layouts)("fills the square inside the margin: %s", (_, blocks) => {
    const result = placeBlocks(blocks);
    const side = 1 - 2 * extent(result).left;
    const covered = result.reduce((sum, { w, h }) => sum + w * h, 0);

    expect(covered).toBeCloseTo(side * side, 9);
  });

  test.each(layouts)(
    "never gives more lines a smaller area: %s",
    (_, blocks) => {
      const result = placeBlocks(blocks);
      const inverted = result.flatMap((a) =>
        result
          .filter((b) => a.lines > b.lines && a.w * a.h < b.w * b.h - EPSILON)
          .map((b) => `${a.path} < ${b.path}`),
      );

      expect(inverted).toEqual([]);
    },
  );

  test.each(layouts)("ignores the order of its input: %s", (_, blocks) => {
    const expected = byPath(placeBlocks(blocks));
    const half = Math.floor(blocks.length / 2);

    expect(byPath(placeBlocks(blocks.toReversed()))).toEqual(expected);
    expect(
      byPath(placeBlocks([...blocks.slice(half), ...blocks.slice(0, half)])),
    ).toEqual(expected);
  });

  test.each<[string, Block[]]>([
    ["one empty block among others", [...mixed, block("apps/empty", 0)]],
    ["only empty blocks", [block("apps/a", 0), block("apps/b", 0)]],
  ])("keeps every rectangle inside the unit square: %s", (_, blocks) => {
    const result = placeBlocks(blocks);

    expect(result).toHaveLength(blocks.length);
    for (const { x, y, w, h } of result) {
      expect(x).toBeGreaterThan(0);
      expect(y).toBeGreaterThan(0);
      expect(w).toBeGreaterThanOrEqual(0);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThan(1);
      expect(y + h).toBeLessThan(1);
    }
  });
});

/** What the committed floorplan counted, as a fresh count would list it. */
function committedCounts(): Block[] {
  return dieBlocks.map(({ path, lines, uses }) => ({
    path,
    lines,
    uses: [...uses],
  }));
}

function recount(change: (lines: number, index: number) => number): Block[] {
  return committedCounts().map((b, i) => ({
    ...b,
    lines: Math.round(change(b.lines, i)),
  }));
}

/**
 * The die's areas follow a power of the lines. The power is read off the
 * committed chip as a least-squares slope, so grown dies are held to its rule.
 */
const areaPower = (() => {
  const points = dieBlocks.map(({ lines, w, h }) => ({
    x: Math.log(lines),
    y: Math.log(w * h),
  }));
  const mean = (values: number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const mx = mean(points.map(({ x }) => x));
  const my = mean(points.map(({ y }) => y));
  return (
    points.reduce((sum, { x, y }) => sum + (x - mx) * (y - my), 0) /
    points.reduce((sum, { x }) => sum + (x - mx) ** 2, 0)
  );
})();

/** Largest relative error between a block's area and the one its lines call for. */
function worstAreaError(blocks: readonly PlacedBlock[]) {
  const total = blocks.reduce((sum, b) => sum + b.lines ** areaPower, 0);
  const covered = blocks.reduce((sum, { w, h }) => sum + w * h, 0);
  return Math.max(
    ...blocks.map(({ lines, w, h }) => {
      const wanted = (covered * lines ** areaPower) / total;
      return Math.abs((w * h) / wanted - 1);
    }),
  );
}

function clashes(blocks: readonly PlacedBlock[]) {
  return blocks.flatMap((a, i) =>
    blocks
      .slice(i + 1)
      .filter((b) => overlaps(a, b))
      .map((b) => `${a.path} x ${b.path}`),
  );
}

/** The sides of `b` that `a` lies wholly on. */
function sides(a: PlacedBlock, b: PlacedBlock) {
  return [
    a.x + a.w <= b.x + EPSILON && "left",
    b.x + b.w <= a.x + EPSILON && "right",
    a.y + a.h <= b.y + EPSILON && "above",
    b.y + b.h <= a.y + EPSILON && "below",
  ].filter((side) => side !== false);
}

/**
 * Pairs that no longer lie on any side of each other they lay on before.
 * Resizing within one arrangement keeps the cut between every pair, so it
 * leaves none.
 */
function rearranged(
  before: readonly PlacedBlock[],
  after: readonly PlacedBlock[],
) {
  const now = new Map(after.map((b) => [b.path, b]));
  return before.flatMap((a, i) =>
    before.slice(i + 1).flatMap((b) => {
      const nextA = now.get(a.path);
      const nextB = now.get(b.path);
      if (!nextA || !nextB) return [];
      const kept = sides(nextA, nextB);
      return sides(a, b).some((side) => kept.includes(side))
        ? []
        : [`${a.path} | ${b.path}`];
    }),
  );
}

/** Farthest any edge of any block went, as a fraction of the die. */
function farthestMove(
  before: readonly PlacedBlock[],
  after: readonly PlacedBlock[],
) {
  const now = new Map(after.map((b) => [b.path, b]));
  return Math.max(
    ...before.map((a) => {
      const b = now.get(a.path);
      if (!b) throw new Error(`${a.path} is gone`);
      return Math.max(
        Math.abs(a.x - b.x),
        Math.abs(a.y - b.y),
        Math.abs(a.x + a.w - b.x - b.w),
        Math.abs(a.y + a.h - b.y - b.h),
      );
    }),
  );
}

describe("placeBlocks with a shape", () => {
  const resized = [
    block("apps/web", 20, ["packages/ui"]),
    block("packages/ui", 800),
    block("packages/schemas", 500),
    block("apps/api", 90),
    block("apps/dz", 700),
  ];

  test("is the plain placement when the shape is the blocks themselves", () => {
    for (const [, blocks] of layouts) {
      expect(placeBlocks(blocks, blocks)).toEqual(placeBlocks(blocks));
    }
  });

  test("returns the blocks' own data, not the shape's", () => {
    const data = placeBlocks(resized, mixed).map(({ path, lines, uses }) => ({
      path,
      lines,
      uses,
    }));

    expect(data).toHaveLength(resized.length);
    expect(data).toEqual(expect.arrayContaining(resized));
  });

  test("sizes by the blocks and tiles the same square", () => {
    const result = placeBlocks(resized, mixed);
    const { left, top, right, bottom } = extent(result);
    const plain = extent(placeBlocks(mixed)).left;

    for (const side of [left, top, right, bottom])
      expect(side).toBeCloseTo(plain, 9);
    expect(clashes(result)).toEqual([]);
    expect(result.reduce((sum, { w, h }) => sum + w * h, 0)).toBeCloseTo(
      (1 - 2 * plain) ** 2,
      9,
    );
    expect(worstAreaError(result)).toBeLessThan(0.001);
  });

  test("arranges by the shape, however different the sizes", () => {
    expect(rearranged(placeBlocks(mixed), placeBlocks(resized, mixed))).toEqual(
      [],
    );
  });

  test("changes neither argument", () => {
    const blocks = structuredClone(resized);
    const shape = structuredClone(mixed);

    placeBlocks(blocks, shape);

    expect(blocks).toEqual(resized);
    expect(shape).toEqual(mixed);
  });
});

describe("growDie", () => {
  const random = randomInts(29);
  const NEW = block("apps/brand-new", 12_000, ["packages/ui"]);
  const biggest = dieBlocks.toSorted((a, b) => b.lines - a.lines)[0].path;

  const counts: [string, Block[]][] = [
    ["the committed counts", committedCounts()],
    ["a few percent more on some", recount((n, i) => (i % 3 ? n : n * 1.04))],
    ["everything doubled", recount((n) => n * 2)],
    [
      "uneven growth",
      recount((n) => n * (1 + random(300) / 100) + random(500)),
    ],
    ["some shrinking", recount((n, i) => (i % 2 ? n * 0.6 : n * 1.1))],
    ["ranks turned upside down", recount((n) => 20_000_000 / n)],
    ["a new block", [...committedCounts(), NEW]],
    ["a new block of one line", [...committedCounts(), { ...NEW, lines: 1 }]],
    [
      "a new block larger than any",
      [...committedCounts(), { ...NEW, lines: 400_000 }],
    ],
    [
      "several new blocks",
      [
        NEW,
        ...committedCounts(),
        block("packages/a-new", 300),
        block("packages/z-new", 300),
      ],
    ],
    [
      "the largest block gone",
      committedCounts().filter(({ path }) => path !== biggest),
    ],
    [
      "every other block gone and one new",
      [...committedCounts().filter((_, i) => i % 2), NEW],
    ],
    ["only new blocks", [NEW, block("apps/other-new", 4000)]],
    ["one committed block", committedCounts().slice(3, 4)],
  ];

  test("gives the committed chip for the committed counts", () => {
    expect(byPath(growDie(committedCounts()))).toEqual(byPath(dieBlocks));
  });

  test("places nothing for an empty count", () => {
    expect(growDie([])).toEqual([]);
  });

  test.each(counts)("holds exactly what was counted: %s", (_, counted) => {
    const data = growDie(counted).map(({ path, lines, uses }) => ({
      path,
      lines,
      uses,
    }));

    expect(data).toHaveLength(counted.length);
    expect(data).toEqual(expect.arrayContaining(counted));
  });

  test.each(counts)("overlaps no two blocks: %s", (_, counted) => {
    expect(clashes(growDie(counted))).toEqual([]);
  });

  test.each(counts)("fills the committed bounds: %s", (_, counted) => {
    const grown = growDie(counted);
    const bounds = extent(grown);
    const committed = extent(dieBlocks);

    expect(bounds.left).toBeCloseTo(committed.left, 9);
    expect(bounds.top).toBeCloseTo(committed.top, 9);
    expect(bounds.right).toBeCloseTo(committed.right, 9);
    expect(bounds.bottom).toBeCloseTo(committed.bottom, 9);
    expect(grown.reduce((sum, { w, h }) => sum + w * h, 0)).toBeCloseTo(
      (1 - 2 * committed.left) ** 2,
      9,
    );
  });

  test("sizes the committed chip by the rule the grown ones are held to", () => {
    expect(worstAreaError(dieBlocks)).toBeLessThan(0.001);
  });

  test.each(counts)(
    "sizes blocks as the committed chip does: %s",
    (_, counted) => {
      // A one-line block is a few grid steps wide, so its rounding is coarser.
      const tolerance = counted.some(({ lines }) => lines < 100) ? 0.02 : 0.001;

      expect(worstAreaError(growDie(counted))).toBeLessThan(tolerance);
    },
  );

  test("makes any block that gains lines larger", () => {
    const stuck = dieBlocks.flatMap((before) => {
      const grown = growDie(
        committedCounts().map((b) =>
          b.path === before.path
            ? { ...b, lines: Math.ceil(b.lines * 1.05) }
            : b,
        ),
      );
      const after = findBlock(before.path, grown);
      return after && after.w * after.h > before.w * before.h
        ? []
        : [before.path];
    });

    expect(stuck).toEqual([]);
  });

  /*
   * A group of blocks gaining at most 5% changes its share of the die by less
   * than that, so within one arrangement no edge has reason to go further.
   */
  test.each<[string, Block[]]>([
    ["every third", recount((n, i) => (i % 3 ? n : n * 1.04))],
    ["the first half", recount((n, i) => (i < 34 ? n * 1.05 : n))],
    ["uneven", recount((n) => n * (1 + random(50) / 1000))],
    [
      "each smaller block overtaking the next larger",
      recount((n, i) => (i % 2 ? n * 1.05 : n)),
    ],
  ])("keeps every block near its place in modest growth: %s", (_, counted) => {
    const grown = growDie(counted);

    expect(farthestMove(dieBlocks, grown)).toBeLessThan(0.05);
    expect(rearranged(dieBlocks, grown)).toEqual([]);
  });

  /** The committed chip after one block gained lines, for each block in turn. */
  function eachGrown(gain: (lines: number) => number) {
    return dieBlocks.map(({ path }) => ({
      path,
      grown: growDie(
        committedCounts().map((b) =>
          b.path === path ? { ...b, lines: gain(b.lines) } : b,
        ),
      ),
    }));
  }

  test("keeps every block near its place when any one grows 5%", () => {
    const moved = eachGrown((n) => Math.ceil(n * 1.05))
      .filter(({ grown }) => farthestMove(dieBlocks, grown) >= 0.05)
      .map(({ path }) => path);

    expect(moved).toEqual([]);
  });

  test.each<[string, (lines: number) => number]>([
    ["one line", (n) => n + 1],
    ["5%", (n) => Math.ceil(n * 1.05)],
  ])("swaps no two blocks when any one gains %s", (_, gain) => {
    const swapped = eachGrown(gain).flatMap(({ path, grown }) =>
      rearranged(dieBlocks, grown).map((pair) => `${path} grew: ${pair}`),
    );

    expect(swapped).toEqual([]);
  });

  test.each(counts)("ignores the order of the count: %s", (_, counted) => {
    const expected = byPath(growDie(counted));
    const half = Math.floor(counted.length / 2);

    expect(byPath(growDie(counted.toReversed()))).toEqual(expected);
    expect(
      byPath(growDie([...counted.slice(half), ...counted.slice(0, half)])),
    ).toEqual(expected);
  });

  test("changes neither the committed die nor the count", () => {
    const committed = structuredClone(dieBlocks);
    const counted = [...recount((n) => n * 3), NEW].slice(5);
    const original = structuredClone(counted);

    growDie(counted);

    expect(dieBlocks).toEqual(committed);
    expect(counted).toEqual(original);
  });
});

describe("blockAt", () => {
  const blocks = placeBlocks(mixed);

  test("finds each block under its own centre", () => {
    for (const b of [...blocks, ...dieBlocks]) {
      const source = blocks.includes(b) ? blocks : dieBlocks;
      expect(blockAt(source, b.x + b.w / 2, b.y + b.h / 2)?.path).toBe(b.path);
    }
  });

  test("finds nothing in the margin", () => {
    const inMargin = extent(blocks).left / 2;

    expect(blockAt(blocks, inMargin, 0.5)).toBeUndefined();
    expect(blockAt(blocks, 1 - inMargin, 0.5)).toBeUndefined();
    expect(blockAt(blocks, 0.5, inMargin)).toBeUndefined();
    expect(blockAt(blocks, 0.5, 1 - inMargin)).toBeUndefined();
  });

  test.each([
    [0, 0],
    [1, 1],
    [-0.5, 0.5],
    [1.5, 0.5],
    [0.5, -0.5],
    [0.5, 1.5],
  ])("finds nothing at %p, %p", (u, v) => {
    expect(blockAt(blocks, u, v)).toBeUndefined();
  });

  test("finds nothing on an empty die", () => {
    expect(blockAt([], 0.5, 0.5)).toBeUndefined();
  });

  test("gives a point on a shared edge or corner to exactly one block", () => {
    const quarters = [
      placed("a", 1, [0.125, 0.125, 0.375, 0.375]),
      placed("b", 1, [0.5, 0.125, 0.375, 0.375]),
      placed("c", 1, [0.125, 0.5, 0.375, 0.375]),
      placed("d", 1, [0.5, 0.5, 0.375, 0.375]),
    ];
    for (const [u, v] of [
      [0.5, 0.25],
      [0.5, 0.75],
      [0.25, 0.5],
      [0.75, 0.5],
      [0.5, 0.5],
    ]) {
      const owners = quarters.filter((one) => blockAt([one], u, v));
      expect(owners).toHaveLength(1);
      expect(blockAt(quarters, u, v)).toBe(owners[0]);
    }
  });

  test("gives every shared edge of the real die to exactly one block", () => {
    const wrong: string[] = [];
    for (const a of dieBlocks) {
      for (const b of dieBlocks) {
        if (a === b || !shareEdge(a, b)) continue;
        const besideX = Math.abs(a.x + a.w - b.x) < EPSILON;
        const besideY = Math.abs(a.y + a.h - b.y) < EPSILON;
        if (!besideX && !besideY) continue;
        const middle = besideX
          ? (Math.max(a.y, b.y) + Math.min(a.y + a.h, b.y + b.h)) / 2
          : (Math.max(a.x, b.x) + Math.min(a.x + a.w, b.x + b.w)) / 2;
        for (const edge of besideX ? [a.x + a.w, b.x] : [a.y + a.h, b.y]) {
          const [u, v] = besideX ? [edge, middle] : [middle, edge];
          const owners = [a, b].filter((one) => blockAt([one], u, v));
          const found = blockAt(dieBlocks, u, v);
          if (owners.length !== 1 || found !== owners[0])
            wrong.push(`${a.path} | ${b.path}: ${owners.length} owners`);
        }
      }
    }

    expect(wrong).toEqual([]);
  });
});

describe("the committed floorplan", () => {
  test("is a valid placement", () => {
    const { left, top, right, bottom } = extent(dieBlocks);
    const covered = dieBlocks.reduce((sum, { w, h }) => sum + w * h, 0);

    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(0.1);
    for (const side of [top, right, bottom]) expect(side).toBeCloseTo(left, 9);
    expect(covered).toBeCloseTo((1 - 2 * left) ** 2, 9);
    expect(new Set(paths(dieBlocks)).size).toBe(dieBlocks.length);
  });

  test("holds every package its blocks depend on", () => {
    const known = new Set(paths(dieBlocks));
    const missing = dieBlocks.flatMap(({ path, uses }) =>
      uses.filter((used) => !known.has(used)).map((used) => `${path}: ${used}`),
    );

    expect(missing).toEqual([]);
  });

  test("leaves this site out", () => {
    expect(paths(dieBlocks)).not.toContain("apps/site");
    expect(findBlock("apps/site")).toBeUndefined();
  });
});

describe("findBlock", () => {
  test("finds every block on the die by its path", () => {
    for (const b of dieBlocks) expect(findBlock(b.path)).toEqual(b);
  });

  test.each(["", "apps", "web", "apps/nothing"])(
    "finds nothing for %p",
    (path) => {
      expect(findBlock(path)).toBeUndefined();
    },
  );

  test("looks in the die it is given", () => {
    const web = placed("apps/web", 5, [0.1, 0.1, 0.4, 0.8]);
    const fresh = placed("apps/brand-new", 6, [0.5, 0.1, 0.4, 0.8]);

    expect(findBlock("apps/web", [fresh, web])).toEqual(web);
    expect(findBlock("apps/brand-new", [fresh, web])).toEqual(fresh);
    expect(findBlock("apps/api", [fresh, web])).toBeUndefined();
    expect(findBlock("apps/web", [])).toBeUndefined();
  });
});

describe("blockName", () => {
  test.each([
    ["apps/llm-gateway", "llm gateway"],
    ["apps/web", "web"],
    ["packages/expo-ios-targets", "expo ios targets"],
  ])("reads %s as %s", (path, name) => {
    expect(blockName(path)).toBe(name);
  });
});

describe("neighbours", () => {
  const topLeft = placed("a", 10, [0.1, 0.1, 0.4, 0.4]);
  const topRight = placed("b", 40, [0.5, 0.1, 0.4, 0.4]);
  const bottomLeft = placed("c", 30, [0.1, 0.5, 0.4, 0.4]);
  const bottomRight = placed("d", 20, [0.5, 0.5, 0.4, 0.4]);
  const grid = [topLeft, bottomLeft, bottomRight, topRight];

  test("lists the largest first and leaves out corner contact", () => {
    expect(paths(neighbours(grid, topLeft))).toEqual(["b", "c"]);
    expect(paths(neighbours(grid, topRight))).toEqual(["d", "a"]);
    expect(paths(neighbours(grid, bottomLeft))).toEqual(["d", "a"]);
    expect(paths(neighbours(grid, bottomRight))).toEqual(["b", "c"]);
  });

  test("counts an edge shared only in part", () => {
    const tall = placed("tall", 5, [0.1, 0.1, 0.3, 0.8]);
    const upper = placed("upper", 1, [0.4, 0.1, 0.5, 0.2]);
    const lower = placed("lower", 2, [0.4, 0.3, 0.5, 0.6]);
    const blocks = [tall, upper, lower];

    expect(paths(neighbours(blocks, tall))).toEqual(["lower", "upper"]);
  });

  test("ignores a block across a gap", () => {
    const left = placed("left", 1, [0.1, 0.1, 0.3, 0.8]);
    const right = placed("right", 1, [0.6, 0.1, 0.3, 0.8]);

    expect(neighbours([left, right], left)).toEqual([]);
  });

  test("ignores a block in line with an edge but further along it", () => {
    const left = placed("left", 1, [0.1, 0.1, 0.4, 0.2]);
    const right = placed("right", 1, [0.5, 0.6, 0.4, 0.2]);

    expect(neighbours([left, right], left)).toEqual([]);
  });

  test("a block alone has none", () => {
    expect(neighbours([topLeft], topLeft)).toEqual([]);
  });

  test("finds exactly the blocks sharing an edge on the real die", () => {
    for (const b of dieBlocks) {
      const expected = dieBlocks.filter((o) => o !== b && shareEdge(b, o));
      expect(paths(neighbours(dieBlocks, b)).toSorted()).toEqual(
        paths(expected).toSorted(),
      );
    }
  });

  test("lists the real die's neighbours by size", () => {
    for (const b of dieBlocks) {
      const lines = neighbours(dieBlocks, b).map((n) => n.lines);
      expect(lines).toEqual(lines.toSorted((x, y) => y - x));
    }
  });

  test("is symmetric and never includes the block itself", () => {
    for (const b of dieBlocks) {
      const beside = neighbours(dieBlocks, b);
      expect(paths(beside)).not.toContain(b.path);
      for (const n of beside)
        expect(paths(neighbours(dieBlocks, n))).toContain(b.path);
    }
  });
});

describe("route", () => {
  function slanted(points: readonly Point[]) {
    return legs(points).some(
      ([a, b]) =>
        Math.abs(a[0] - b[0]) > EPSILON && Math.abs(a[1] - b[1]) > EPSILON,
    );
  }

  function atCentre([x, y]: Point, block: PlacedBlock) {
    return (
      Math.abs(x - (block.x + block.w / 2)) < EPSILON / 2 &&
      Math.abs(y - (block.y + block.h / 2)) < EPSILON / 2
    );
  }

  function plainFaults(from: PlacedBlock, to: PlacedBlock) {
    const points = route(from, to);
    const faults: string[] = [];
    if (!atCentre(points[0], from)) faults.push("starts off-centre");
    if (!atCentre(points[points.length - 1], to))
      faults.push("ends off-centre");
    if (slanted(points)) faults.push("slants");
    return faults.map((fault) => `${from.path} > ${to.path} ${fault}`);
  }

  function expectRightAngled(from: PlacedBlock, to: PlacedBlock) {
    expect(plainFaults(from, to)).toEqual([]);
  }

  test("runs at right angles between any two centres on the die", () => {
    expect(diePairs.flatMap(({ from, to }) => plainFaults(from, to))).toEqual(
      [],
    );
  });

  test("runs between blocks in the same row or column", () => {
    const a = placed("a", 1, [0.1, 0.1, 0.2, 0.2]);

    expectRightAngled(a, placed("b", 1, [0.6, 0.1, 0.2, 0.2]));
    expectRightAngled(a, placed("c", 1, [0.1, 0.6, 0.2, 0.2]));
  });

  test("runs the other way too", () => {
    expectRightAngled(onDie("packages/ui"), onDie("apps/web"));
    expectRightAngled(onDie("apps/web"), onDie("packages/ui"));
  });

  function within([x, y]: Point, block: PlacedBlock) {
    return (
      x > block.x &&
      x < block.x + block.w &&
      y > block.y &&
      y < block.y + block.h
    );
  }

  function traceFaults(points: Point[], from: PlacedBlock, to: PlacedBlock) {
    const faults: string[] = [];
    if (points.length !== 3) faults.push(`has ${points.length} points`);
    if (slanted(points)) faults.push("slants");
    if (!within(points[0], from)) faults.push("starts outside its block");
    if (!within(points[points.length - 1], to))
      faults.push("ends outside its block");
    return faults.map((fault) => `${from.path} > ${to.path} ${fault}`);
  }

  function expectTrace(from: PlacedBlock, to: PlacedBlock, avoid: Area[]) {
    const points = route(from, to, avoid);
    expect(traceFaults(points, from, to)).toEqual([]);
    return points;
  }

  const upperLeft = placed("a", 1, [0.125, 0.125, 0.25, 0.25]);
  const lowerRight = placed("b", 1, [0.625, 0.625, 0.25, 0.25]);
  const upperRight = placed("c", 1, [0.625, 0.125, 0.25, 0.25]);
  const lowerLeft = placed("d", 1, [0.125, 0.625, 0.25, 0.25]);

  const pairs: [string, PlacedBlock, PlacedBlock][] = [
    ["down right", upperLeft, lowerRight],
    ["up left", lowerRight, upperLeft],
    ["down left", upperRight, lowerLeft],
    ["up right", lowerLeft, upperRight],
  ];

  test.each(pairs)(
    "turns the other way when its corner is taken: %s",
    (_, from, to) => {
      const [, [x, y]] = route(from, to);
      const onCorner = area(x - 0.125, y - 0.125, 0.25, 0.25);

      const points = expectTrace(from, to, [onCorner]);

      expect(coveredLength(points, [onCorner])).toBeCloseTo(0, 9);
    },
  );

  test.each<[string, PlacedBlock, PlacedBlock, Area]>([
    ["a row", upperLeft, upperRight, area(0.4375, 0.21875, 0.125, 0.0625)],
    ["a column", upperLeft, lowerLeft, area(0.21875, 0.4375, 0.0625, 0.125)],
  ])(
    "leaves off-centre to pass a small area between blocks in %s",
    (_, a, b, between) => {
      for (const [from, to] of [
        [a, b],
        [b, a],
      ]) {
        expect(coveredLength(route(from, to), [between])).toBeCloseTo(0.125, 9);

        const points = expectTrace(from, to, [between]);

        expect(coveredLength(points, [between])).toBeCloseTo(0, 9);
      }
    },
  );

  test.each(pairs)(
    "starts and ends beside a small plate on each block's centre: %s",
    (_, from, to) => {
      const plates = [from, to].map(({ x, y, w, h }) =>
        area(x + w / 2 - 0.03125, y + h / 2 - 0.015625, 0.0625, 0.03125),
      );

      const points = expectTrace(from, to, plates);

      expect(coveredLength(points, plates)).toBeCloseTo(0, 9);
    },
  );

  test.each<[string, PlacedBlock, PlacedBlock, Area[]]>([
    [
      "a row",
      upperLeft,
      upperRight,
      [
        area(0.4375, 0.25, 0.125, 0.25),
        area(0.484375, 0.125, 0.03125, 0.09375),
      ],
    ],
    [
      "a column",
      upperLeft,
      lowerLeft,
      [
        area(0.25, 0.4375, 0.25, 0.125),
        area(0.125, 0.484375, 0.09375, 0.03125),
      ],
    ],
  ])(
    "does not cross a small area to get off the edge of a larger one: %s",
    (_, a, b, areas) => {
      for (const [from, to] of [
        [a, b],
        [b, a],
      ])
        expect(coveredLength(expectTrace(from, to, areas), areas)).toBeCloseTo(
          0,
          9,
        );
    },
  );

  test("ignores an area the plain trace does not touch", () => {
    const clear = [
      area(0.4375, 0.4375, 0.125, 0.125),
      area(0.9375, 0.9375, 0.03125, 0.03125),
    ];
    for (const [, from, to] of pairs)
      expect(route(from, to, clear)).toEqual(route(from, to));
  });

  test("keeps the plain trace between blocks on the die when nothing is on it", () => {
    const changed: string[] = [];
    for (const { from, to } of samplePairs()) {
      const plain = route(from, to);
      const clear = dieBlocks.filter((b) => coveredLength(plain, [b]) === 0);
      const kept = clear.map(({ x, y, w, h }) =>
        area(x + w / 4, y + h / 4, w / 2, h / 2),
      );
      if (!Bun.deepEquals(route(from, to, kept), plain))
        changed.push(`${from.path} > ${to.path}`);
    }

    expect(changed).toEqual([]);
  });

  test.each([3, 17, 101])(
    "never runs over more of the areas than the plain trace: seed %p",
    (seed) => {
      const next = randomInts(seed);
      const worse: string[] = [];
      for (const { from, to } of samplePairs(seed)) {
        const plates = dieBlocks
          .filter(() => next(3) > 0)
          .map(({ x, y, w, h }) => {
            const width = (w * (1 + next(9))) / 10;
            const height = (h * (1 + next(9))) / 10;
            return area(
              x + ((w - width) * next(11)) / 10,
              y + ((h - height) * next(11)) / 10,
              width,
              height,
            );
          });
        const plain = coveredLength(route(from, to), plates);
        const points = route(from, to, plates);
        const routed = coveredLength(points, plates);
        worse.push(...traceFaults(points, from, to));
        if (routed > plain + 1e-7)
          worse.push(`${from.path} > ${to.path}: ${routed} > ${plain}`);
      }

      expect(worse).toEqual([]);
    },
  );
});

describe("outside", () => {
  const across: Point[] = [
    [0.125, 0.25],
    [0.625, 0.25],
  ];
  const bent: Point[] = [...across, [0.625, 0.75]];

  function expectStretches(actual: Point[][], expected: Point[][]) {
    const rounded = (stretches: Point[][]) =>
      stretches.map((points) =>
        points.map((point) => point.map((value) => Number(value.toFixed(9)))),
      );
    expect(rounded(actual)).toEqual(rounded(expected));
  }

  function backwards(stretches: Point[][]) {
    return stretches.map((points) => points.toReversed()).toReversed();
  }

  const cases: [string, Point[], Area[], Point[][]][] = [
    ["keeps everything when there are no areas", bent, [], [bent]],
    [
      "keeps everything, corner included, when the area is elsewhere",
      bent,
      [area(0.125, 0.5, 0.25, 0.25)],
      [bent],
    ],
    [
      "cuts a segment at the area's edges",
      across,
      [area(0.25, 0.125, 0.125, 0.25)],
      [
        [
          [0.125, 0.25],
          [0.25, 0.25],
        ],
        [
          [0.375, 0.25],
          [0.625, 0.25],
        ],
      ],
    ],
    [
      "keeps the corner in the stretch after a cut on the first leg",
      bent,
      [area(0.25, 0.125, 0.125, 0.25)],
      [
        [
          [0.125, 0.25],
          [0.25, 0.25],
        ],
        [
          [0.375, 0.25],
          [0.625, 0.25],
          [0.625, 0.75],
        ],
      ],
    ],
    [
      "cuts both legs, in order",
      bent,
      [area(0.5, 0.5, 0.25, 0.125), area(0.25, 0.125, 0.125, 0.25)],
      [
        [
          [0.125, 0.25],
          [0.25, 0.25],
        ],
        [
          [0.375, 0.25],
          [0.625, 0.25],
          [0.625, 0.5],
        ],
        [
          [0.625, 0.625],
          [0.625, 0.75],
        ],
      ],
    ],
    [
      "leaves nothing of a line covered by one area",
      bent,
      [area(0, 0, 1, 1)],
      [],
    ],
    [
      "leaves nothing of a line covered by several areas together",
      bent,
      [area(0, 0.125, 0.75, 0.25), area(0.5, 0.3125, 0.25, 0.5)],
      [],
    ],
    [
      "trims a covered start",
      bent,
      [area(0, 0.125, 0.25, 0.25)],
      [
        [
          [0.25, 0.25],
          [0.625, 0.25],
          [0.625, 0.75],
        ],
      ],
    ],
    [
      "trims a covered end",
      bent,
      [area(0.5, 0.5, 0.25, 0.5)],
      [
        [
          [0.125, 0.25],
          [0.625, 0.25],
          [0.625, 0.5],
        ],
      ],
    ],
    [
      "leaves one stretch per leg when the corner is covered",
      bent,
      [area(0.5, 0.125, 0.25, 0.25)],
      [
        [
          [0.125, 0.25],
          [0.5, 0.25],
        ],
        [
          [0.625, 0.375],
          [0.625, 0.75],
        ],
      ],
    ],
    [
      "drops only the leg an area covers when the other runs along its edge",
      bent,
      [area(0.5, 0.125, 0.125, 0.25)],
      [
        [
          [0.125, 0.25],
          [0.5, 0.25],
        ],
        [
          [0.625, 0.25],
          [0.625, 0.75],
        ],
      ],
    ],
  ];

  test.each(cases)("%s", (_, points, areas, expected) => {
    expectStretches(outside(points, areas), expected);
  });

  test.each(cases)("%s, travelling backwards", (_, points, areas, expected) => {
    expectStretches(outside(points.toReversed(), areas), backwards(expected));
  });

  test.each<[string, Area[]]>([
    [
      "overlapping",
      [area(0.25, 0.125, 0.125, 0.25), area(0.3125, 0, 0.1875, 0.5)],
    ],
    [
      "nested",
      [area(0.25, 0.125, 0.25, 0.25), area(0.3125, 0.1875, 0.0625, 0.125)],
    ],
    [
      "adjacent",
      [area(0.25, 0.125, 0.125, 0.25), area(0.375, 0.125, 0.125, 0.25)],
    ],
    [
      "repeated",
      [area(0.25, 0.125, 0.25, 0.25), area(0.25, 0.125, 0.25, 0.25)],
    ],
    [
      "chained",
      [
        area(0.25, 0.125, 0.125, 0.25),
        area(0.4375, 0.125, 0.0625, 0.25),
        area(0.3125, 0.125, 0.15625, 0.25),
      ],
    ],
  ])("treats %s areas as their union, in any order", (_, areas) => {
    const expected: Point[][] = [
      [
        [0.125, 0.25],
        [0.25, 0.25],
      ],
      [
        [0.5, 0.25],
        [0.625, 0.25],
      ],
    ];

    expectStretches(outside(across, areas), expected);
    expectStretches(outside(across, areas.toReversed()), expected);
  });

  test.each<[string, Area]>([
    ["running along its top", area(0.25, 0.25, 0.125, 0.25)],
    ["running along its bottom", area(0.25, 0.125, 0.125, 0.125)],
    ["starting on its edge", area(0, 0.125, 0.125, 0.25)],
    ["ending on its edge", area(0.625, 0.125, 0.125, 0.25)],
    ["meeting its corner", area(0.625, 0.25, 0.125, 0.125)],
  ])("is not covered by an area it only touches: %s", (_, touching) => {
    expectStretches(outside(across, [touching]), [across]);
    expectStretches(outside(across.toReversed(), [touching]), [
      across.toReversed(),
    ]);
  });

  function onStretch([x, y]: Point, stretches: Point[][]) {
    return stretches.some((points) =>
      legs(points).some(
        ([a, b]) =>
          x >= Math.min(a[0], b[0]) - EPSILON &&
          x <= Math.max(a[0], b[0]) + EPSILON &&
          y >= Math.min(a[1], b[1]) - EPSILON &&
          y <= Math.max(a[1], b[1]) + EPSILON,
      ),
    );
  }

  /** Lines sit on odd 64ths and area edges on 32nds, so no line runs along an edge. */
  function randomCase(next: (below: number) => number) {
    const points: Point[] = [
      [(2 * next(32) + 1) / 64, (2 * next(32) + 1) / 64],
    ];
    let axis = next(2);
    for (let count = 1 + next(5); count > 0; count--) {
      const last = points[points.length - 1];
      const moved: Point = [last[0], last[1]];
      moved[axis] = ((last[axis] * 64 + 2 * (1 + next(31))) % 64) / 64;
      points.push(moved);
      axis = 1 - axis;
    }
    const areas = Array.from({ length: next(7) }, () => {
      const x = next(31);
      const y = next(31);
      return area(
        x / 32,
        y / 32,
        (1 + next(Math.min(16, 32 - x))) / 32,
        (1 + next(Math.min(16, 32 - y))) / 32,
      );
    });
    return { points, areas };
  }

  test("keeps exactly the points no area covers on random lines", () => {
    const next = randomInts(29);
    const wrong: string[] = [];
    for (let run = 0; run < 500; run++) {
      const { points, areas } = randomCase(next);
      const stretches = outside(points, areas);
      const name = JSON.stringify({ points, areas, stretches });

      if (stretches.some((stretch) => stretch.length < 2))
        wrong.push(`short stretch: ${name}`);
      const kept = stretches.reduce((sum, one) => sum + runLength(one), 0);
      const expected = runLength(points) - coveredLength(points, areas);
      if (Math.abs(kept - expected) > EPSILON)
        wrong.push(`keeps ${kept}, not ${expected}: ${name}`);

      for (const [a, b] of legs(points))
        for (let step = 0; step < 40; step++) {
          const t = (step + 0.37) / 40;
          const point: Point = [
            a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t,
          ];
          const covered = areas.some((one) => strictlyInside(point, one));
          if (onStretch(point, stretches) === covered)
            wrong.push(`${point} covered=${covered}: ${name}`);
        }
    }

    expect(wrong.slice(0, 3)).toEqual([]);
  });

  test("keeps what the plates leave of traces on the die", () => {
    const plates = dieBlocks.map(({ x, y, w, h }) =>
      area(x + w / 4, y + h / 4, w / 2, h / 2),
    );
    const wrong: string[] = [];
    for (const { from, to } of samplePairs()) {
      const points = route(from, to, plates);
      const stretches = outside(points, plates);
      const kept = stretches.reduce((sum, one) => sum + runLength(one), 0);
      const expected = runLength(points) - coveredLength(points, plates);
      const over = stretches.some((one) => coveredLength(one, plates) > 1e-7);
      if (over || Math.abs(kept - expected) > 1e-7)
        wrong.push(`${from.path} > ${to.path}: ${kept}, not ${expected}`);
    }

    expect(wrong).toEqual([]);
  });
});
