import { describe, expect, test } from "bun:test";
import {
  type Block,
  blockAt,
  blockName,
  dieBlocks,
  findBlock,
  neighbours,
  type PlacedBlock,
  placeBlocks,
  route,
} from "./layout";

const EPSILON = 1e-9;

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
  function expectRightAngled(from: PlacedBlock, to: PlacedBlock) {
    const points = route(from, to);
    const first = points[0];
    const last = points[points.length - 1];

    expect(first[0]).toBeCloseTo(from.x + from.w / 2, 9);
    expect(first[1]).toBeCloseTo(from.y + from.h / 2, 9);
    expect(last[0]).toBeCloseTo(to.x + to.w / 2, 9);
    expect(last[1]).toBeCloseTo(to.y + to.h / 2, 9);
    const slanted = points
      .slice(1)
      .filter(
        ([x, y], i) =>
          Math.abs(x - points[i][0]) > EPSILON &&
          Math.abs(y - points[i][1]) > EPSILON,
      );
    expect(slanted).toEqual([]);
  }

  test("runs at right angles between any two centres on the die", () => {
    for (const from of dieBlocks)
      for (const to of dieBlocks) if (from !== to) expectRightAngled(from, to);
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
});
