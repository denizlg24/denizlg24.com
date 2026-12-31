import { describe, expect, test } from "bun:test";
import {
  finvizGroups,
  type GroupRow,
  groupViews,
  maps,
  median,
  metrics,
  ranks,
  readableLabels,
  robustDomain,
  viewColumns,
  viewSort,
} from "./groups";

const rows = (values: Record<string, number | null>): GroupRow[] =>
  Object.entries(values).map(([name, value]) => ({
    name,
    values: { "P/E": value },
  }));

const upTo = (count: number) =>
  Array.from({ length: count }, (_, index) => index + 1);

describe("ranks", () => {
  test("places run evenly from the lowest to the highest value", () => {
    const places = ranks(rows({ b: 20, d: 900, a: -5, c: 21, e: 1000 }), "P/E");
    ["a", "b", "c", "d", "e"].forEach((name, index) => {
      expect(places.get(name), name).toBeCloseTo(index / 4, 10);
    });
  });

  test("rows without a value are absent and do not move the others", () => {
    const places = ranks(
      [...rows({ a: 0, gone: null, b: 5 }), { name: "bare", values: {} }],
      "P/E",
    );
    expect([...places].sort()).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
  });

  test("ties share a place between their neighbours", () => {
    const places = ranks(rows({ a: 1, b: 2, c: 2, d: 3 }), "P/E");
    expect(places.get("b")).toBe(places.get("c") ?? Number.NaN);
    expect(places.get("a")).toBe(0);
    expect(places.get("d")).toBe(1);
    expect(places.get("b")).toBeGreaterThan(0);
    expect(places.get("b")).toBeLessThan(1);
  });

  test("a single row sits in the middle", () => {
    expect([...ranks(rows({ a: 7, gone: null }), "P/E")]).toEqual([["a", 0.5]]);
  });

  test("no values, no places", () => {
    expect(ranks([], "P/E").size).toBe(0);
    expect(ranks(rows({ a: 1 }), "P/B").size).toBe(0);
  });
});

test("median takes the middle value by size, or the mean of the middle two", () => {
  expect(median([10, 9, 100])).toBe(10);
  expect(median([100, 2, 10, 4])).toBe(7);
  expect(median([-3])).toBe(-3);
  expect(median([])).toBeNull();
});

test("median leaves its input in order", () => {
  const values = [3, 1, 2];
  median(values);
  expect(values).toEqual([3, 1, 2]);
});

describe("robustDomain", () => {
  test("shows every value, with a little room, when none is an outlier", () => {
    for (const count of [5, 11, 40, 145]) {
      const [low, high] = robustDomain(upTo(count));
      expect(low, `${count} values`).toBeLessThan(1);
      expect(high, `${count} values`).toBeGreaterThan(count);
      expect(high - low, `${count} values`).toBeLessThan(2 * count);
    }
  });

  test("leaves one extreme value outside and keeps the bulk inside", () => {
    const ordinary = upTo(60);
    for (const outlier of [100_000, -100_000]) {
      const [low, high] = robustDomain([...ordinary, outlier]);
      expect(outlier < low || outlier > high, `${outlier}`).toBe(true);
      const inside = ordinary.filter((v) => v >= low && v <= high);
      expect(inside.length, `${outlier}`).toBeGreaterThanOrEqual(48);
    }
  });

  test("equal values still get an axis around them", () => {
    for (const value of [0, 5, -5, 0.01]) {
      const [low, high] = robustDomain([value, value, value]);
      expect(low, `${value}`).toBeLessThan(high);
      expect(low, `${value}`).toBeLessThanOrEqual(value);
      expect(high, `${value}`).toBeGreaterThanOrEqual(value);
    }
  });

  test("no values still give a usable axis", () => {
    const [low, high] = robustDomain([]);
    expect(Number.isFinite(low)).toBe(true);
    expect(Number.isFinite(high)).toBe(true);
    expect(low).toBeLessThan(high);
  });
});

describe("readableLabels", () => {
  const plot = { width: 600, height: 400 };
  const point = (name: string, x: number, y: number, size = 1) => ({
    name,
    x,
    y,
    size,
  });
  const shown = (points: ReturnType<typeof point>[], width = plot.width) =>
    [...readableLabels(points, [0, 100], [0, 100], { ...plot, width })].sort();

  test("shows a lone point well inside the plot", () => {
    expect(shown([point("Energy", 50, 50)])).toEqual(["Energy"]);
  });

  test("shows every point when they are far apart", () => {
    const corners = [
      point("Energy", 25, 25),
      point("Metals", 75, 25),
      point("Retail", 25, 75),
      point("Travel", 75, 75),
    ];
    expect(shown(corners)).toEqual(["Energy", "Metals", "Retail", "Travel"]);
  });

  test("places points by the domains, not from zero", () => {
    expect(
      [
        ...readableLabels(
          [point("Energy", -20, 1010), point("Metals", 20, 1030)],
          [-40, 40],
          [1000, 1040],
          plot,
        ),
      ].sort(),
    ).toEqual(["Energy", "Metals"]);
  });

  test("at one place the larger group wins, whatever the order", () => {
    const large = point("Large", 50, 50, 9);
    const small = point("Small", 50, 50, 2);
    expect(shown([large, small])).toEqual(["Large"]);
    expect(shown([small, large])).toEqual(["Large"]);
  });

  test("three at one place show one, even when they are the same size", () => {
    expect(
      shown([
        point("Small", 50, 50, 1),
        point("Large", 50, 50, 3),
        point("Middle", 50, 50, 2),
      ]),
    ).toEqual(["Large"]);
    expect(
      shown(["Ash", "Elm", "Oak"].map((name) => point(name, 50, 50))),
    ).toHaveLength(1);
  });

  test("labels a few pixels apart collide until the plot is wide enough", () => {
    const pair = [point("Utilities", 50, 50, 2), point("Materials", 52, 50, 1)];
    expect(shown(pair)).toEqual(["Utilities"]);
    expect(shown(pair, 20_000)).toEqual(["Materials", "Utilities"]);
  });

  test("a hidden label takes no room from the next one", () => {
    const row = (gap: number) => [
      point("Utilities", 200, 50, 3),
      point("Materials", 200 + gap, 50, 2),
      point("Transport", 200 + 2 * gap, 50, 1),
    ];
    const inPixels = (points: ReturnType<typeof point>[]) =>
      [...readableLabels(points, [0, 600], [0, 100], plot)].sort();
    const clear = Array.from({ length: 200 }, (_, gap) => gap).find(
      (gap) => inPixels(row(gap).slice(0, 2)).length === 2,
    );
    if (clear === undefined) throw new Error("the pair never came apart");
    expect(inPixels(row(Math.ceil(clear * 0.7)))).toEqual([
      "Transport",
      "Utilities",
    ]);
  });

  test("a label running past the left or right edge is not shown", () => {
    for (const x of [0, 100])
      expect(shown([point("Utilities", x, 50)]), `at ${x}`).toEqual([]);
  });

  test("a label that cannot be printed gives way to a smaller group", () => {
    const long = "Invented Diversified Holdings and Related Financial Services";
    expect(shown([point(long, 10, 50, 9), point("Oak", 10, 50, 1)])).toEqual([
      "Oak",
    ]);
  });

  test("no points, no labels", () => {
    expect(readableLabels([], [0, 100], [0, 100], plot)).toEqual(new Set());
  });

  test("leaves its input in order", () => {
    const points = [
      point("Small", 50, 50, 1),
      point("Large", 20, 20, 3),
      point("Middle", 80, 80, 2),
    ];
    const copy = structuredClone(points);
    readableLabels(points, [0, 100], [0, 100], plot);
    expect(points).toEqual(copy);
  });
});

describe("the tables and maps", () => {
  const known = new Set(metrics.map((metric) => metric.key));

  test("every column and axis is a known metric", () => {
    const named = [
      ...groupViews.flatMap(([view]) => viewColumns[view]),
      ...maps.flatMap((map) => [map.x, map.y]),
    ];
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((key) => !known.has(key))).toEqual([]);
  });

  test("every table sorts by one of its own columns", () => {
    for (const [view] of groupViews)
      expect(viewColumns[view], view).toContain(viewSort[view]);
  });
});

test("links to the same table at Finviz", () => {
  const views = [
    ["overview", "110"],
    ["valuation", "120"],
    ["performance", "140"],
    ["financial", "160"],
  ] as const;
  for (const [view, code] of views) {
    const url = new URL(finvizGroups("industry", view));
    expect(url.hostname.replace(/^www\./, "")).toBe("finviz.com");
    expect(url.pathname).toMatch(/^\/groups/);
    expect(url.searchParams.get("g")).toBe("industry");
    expect(url.searchParams.get("v"), view).toBe(code);
  }
});
