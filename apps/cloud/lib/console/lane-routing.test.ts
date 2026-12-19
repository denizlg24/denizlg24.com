import { describe, expect, test } from "bun:test";

import {
  type RoutedHop,
  type RouteEdge,
  type RouteOptions,
  routeHops,
  type SlotPosition,
  spreadPorts,
} from "./lane-routing";

const OPTIONS: RouteOptions = { step: 10, maxSpan: 100 };

function slots(
  entries: [id: string, column: number, y: number, pass?: boolean][],
): Map<string, SlotPosition> {
  return new Map(
    entries.map(([id, column, y, pass]) => [
      id,
      { column, y, pass: pass ?? false },
    ]),
  );
}

function hopOf(
  hops: readonly RoutedHop[],
  edge: string,
  from: string,
): RoutedHop {
  const hop = hops.find((h) => h.edge === edge && h.from === from);
  if (!hop) throw new Error(`no hop ${edge} from ${from}`);
  return hop;
}

function ascending(list: readonly number[]): number[] {
  return [...list].sort((a, b) => a - b);
}

function expectEvenlySpacedInUnit(tracks: readonly number[]): void {
  const sorted = ascending(tracks);
  for (const t of sorted) {
    expect(t).toBeGreaterThan(0);
    expect(t).toBeLessThan(1);
  }
  expect(new Set(sorted).size).toBe(sorted.length);
  for (let i = 2; i < sorted.length; i += 1) {
    const gap = (sorted[i] ?? 0) - (sorted[i - 1] ?? 0);
    const first = (sorted[1] ?? 0) - (sorted[0] ?? 0);
    expect(gap).toBeCloseTo(first, 9);
  }
  expect((sorted[0] ?? 0) + (sorted[sorted.length - 1] ?? 0)).toBeCloseTo(1, 9);
}

describe("spreadPorts", () => {
  test("no ports is empty", () => {
    expect(spreadPorts(0, 10, 100)).toEqual([]);
  });

  test("one port sits on the centre", () => {
    expect(spreadPorts(1, 10, 100)).toEqual([0]);
  });

  test("ports are step apart, centred on zero", () => {
    expect(ascending(spreadPorts(2, 10, 100))).toEqual([-5, 5]);
    expect(ascending(spreadPorts(3, 10, 100))).toEqual([-10, 0, 10]);
    expect(ascending(spreadPorts(4, 10, 100))).toEqual([-15, -5, 5, 15]);
  });

  test("the gap shrinks to fit maxSpan", () => {
    expect(ascending(spreadPorts(3, 10, 8))).toEqual([-4, 0, 4]);
    expect(ascending(spreadPorts(5, 10, 20))).toEqual([-10, -5, 0, 5, 10]);
  });

  test("a span exactly step × (n - 1) keeps the step", () => {
    expect(ascending(spreadPorts(3, 10, 20))).toEqual([-10, 0, 10]);
  });

  test("the spread never exceeds maxSpan and always sums to zero", () => {
    for (const n of [2, 3, 5, 8, 13]) {
      const ports = ascending(spreadPorts(n, 12, 40));
      expect(ports).toHaveLength(n);
      const span = (ports[n - 1] ?? 0) - (ports[0] ?? 0);
      expect(span).toBeLessThanOrEqual(40 + 1e-9);
      expect(ports.reduce((sum, p) => sum + p, 0)).toBeCloseTo(0, 9);
    }
  });
});

describe("routeHops", () => {
  test("a single edge between two columns is one straight hop in the lower gutter", () => {
    const hops = routeHops(
      [{ id: "e1", path: ["a", "b"] }],
      slots([
        ["a", 0, 0],
        ["b", 1, 100],
      ]),
      OPTIONS,
    );
    expect(hops).toHaveLength(1);
    const [hop] = hops;
    expect(hop?.edge).toBe("e1");
    expect(hop?.from).toBe("a");
    expect(hop?.to).toBe("b");
    expect(hop?.gutter).toBe(0);
    expect(hop?.y1).toBe(0);
    expect(hop?.y2).toBe(100);
    expect(hop?.track).toBeCloseTo(0.5, 9);
  });

  test("gives one hop per consecutive slot pair in different columns", () => {
    const hops = routeHops(
      [{ id: "e1", path: ["a", "p", "c"] }],
      slots([
        ["a", 0, 0],
        ["p", 1, 50, true],
        ["c", 2, 100],
      ]),
      OPTIONS,
    );
    expect(hops.map((h) => [h.from, h.to, h.gutter])).toEqual(
      expect.arrayContaining([
        ["a", "p", 0],
        ["p", "c", 1],
      ]),
    );
    expect(hops).toHaveLength(2);
  });

  test("consecutive slots in the same column make no hop", () => {
    const hops = routeHops(
      [{ id: "e1", path: ["x", "y"] }],
      slots([
        ["x", 1, 0],
        ["y", 1, 100],
      ]),
      OPTIONS,
    );
    expect(hops).toEqual([]);
  });

  test("a hop running to a lower column sits in that lower column's gutter", () => {
    const hops = routeHops(
      [{ id: "back", path: ["c", "d"] }],
      slots([
        ["c", 2, 0],
        ["d", 1, 100],
      ]),
      OPTIONS,
    );
    expect(hops).toHaveLength(1);
    expect(hops[0]?.gutter).toBe(1);
  });

  test("ports entering a node are ordered by source y", () => {
    const hops = routeHops(
      [
        { id: "e1", path: ["s1", "t"] },
        { id: "e2", path: ["s2", "t"] },
        { id: "e3", path: ["s3", "t"] },
      ],
      slots([
        ["s1", 0, 0],
        ["s2", 0, 200],
        ["s3", 0, 100],
        ["t", 1, 100],
      ]),
      OPTIONS,
    );
    expect(hopOf(hops, "e1", "s1").y2).toBe(90);
    expect(hopOf(hops, "e3", "s3").y2).toBe(100);
    expect(hopOf(hops, "e2", "s2").y2).toBe(110);
    expect(hopOf(hops, "e1", "s1").y1).toBe(0);
    expect(hopOf(hops, "e2", "s2").y1).toBe(200);
    expect(hopOf(hops, "e3", "s3").y1).toBe(100);
  });

  test("ports leaving a node are ordered by target y", () => {
    const hops = routeHops(
      [
        { id: "e1", path: ["s", "t1"] },
        { id: "e2", path: ["s", "t2"] },
        { id: "e3", path: ["s", "t3"] },
      ],
      slots([
        ["s", 0, 100],
        ["t1", 1, 0],
        ["t2", 1, 200],
        ["t3", 1, 50],
      ]),
      OPTIONS,
    );
    expect(hopOf(hops, "e1", "s").y1).toBe(90);
    expect(hopOf(hops, "e3", "s").y1).toBe(100);
    expect(hopOf(hops, "e2", "s").y1).toBe(110);
  });

  test("a crowded node squeezes its ports into maxSpan", () => {
    const sources: [string, number, number][] = [0, 1, 2, 3, 4].map((i) => [
      `s${i}`,
      0,
      i * 100,
    ]);
    const hops = routeHops(
      sources.map(([id]) => ({ id: `e-${id}`, path: [id, "t"] })),
      slots([...sources, ["t", 1, 500]]),
      { step: 10, maxSpan: 20 },
    );
    expect(hops.map((h) => h.y2).sort((a, b) => a - b)).toEqual([
      490, 495, 500, 505, 510,
    ]);
  });

  test("ports of one node are distinct when there is more than one", () => {
    const hops = routeHops(
      [
        { id: "e1", path: ["s1", "t"] },
        { id: "e2", path: ["s2", "t"] },
      ],
      slots([
        ["s1", 0, 100],
        ["s2", 0, 100],
        ["t", 1, 100],
      ]),
      OPTIONS,
    );
    const ys = hops.map((h) => h.y2);
    expect(new Set(ys).size).toBe(2);
    expect(ascending(ys)).toEqual([95, 105]);
  });

  test("a pass slot keeps each edge's incoming offset outbound", () => {
    const hops = routeHops(
      [
        { id: "e", path: ["a", "p", "c"] },
        { id: "f", path: ["b", "p", "d"] },
      ],
      slots([
        ["a", 0, 0],
        ["b", 0, 200],
        ["p", 1, 100, true],
        ["c", 2, 300],
        ["d", 2, -100],
      ]),
      OPTIONS,
    );
    expect(hopOf(hops, "e", "a").y2).toBe(95);
    expect(hopOf(hops, "f", "b").y2).toBe(105);
    expect(hopOf(hops, "e", "p").y1).toBe(95);
    expect(hopOf(hops, "f", "p").y1).toBe(105);
  });

  test("hops in one gutter get evenly spaced, distinct tracks", () => {
    const hops = routeHops(
      [
        { id: "e1", path: ["a1", "b1"] },
        { id: "e2", path: ["a2", "b2"] },
        { id: "e3", path: ["a3", "b3"] },
        { id: "e4", path: ["a4", "b4"] },
      ],
      slots([
        ["a1", 0, 0],
        ["a2", 0, 10],
        ["a3", 0, 300],
        ["a4", 0, 310],
        ["b1", 1, 100],
        ["b2", 1, 200],
        ["b3", 1, 150],
        ["b4", 1, 50],
      ]),
      OPTIONS,
    );
    expectEvenlySpacedInUnit(hops.map((h) => h.track));
  });

  test("downward hops take the first tracks by y2 descending, then upward hops by y2 ascending", () => {
    const hops = routeHops(
      [
        { id: "e1", path: ["a1", "b1"] },
        { id: "e2", path: ["a2", "b2"] },
        { id: "e3", path: ["a3", "b3"] },
        { id: "e4", path: ["a4", "b4"] },
      ],
      slots([
        ["a1", 0, 0],
        ["a2", 0, 10],
        ["a3", 0, 300],
        ["a4", 0, 310],
        ["b1", 1, 100],
        ["b2", 1, 200],
        ["b3", 1, 150],
        ["b4", 1, 50],
      ]),
      OPTIONS,
    );
    const order = [...hops]
      .sort((a, b) => a.track - b.track)
      .map((h) => h.edge);
    expect(order).toEqual(["e2", "e1", "e4", "e3"]);
  });

  test("tracks are spaced per gutter, not across the whole map", () => {
    const hops = routeHops(
      [
        { id: "e1", path: ["a", "p", "c"] },
        { id: "e2", path: ["b", "d"] },
      ],
      slots([
        ["a", 0, 0],
        ["b", 0, 200],
        ["p", 1, 50, true],
        ["d", 1, 300],
        ["c", 2, 100],
      ]),
      OPTIONS,
    );
    const gutter0 = hops.filter((h) => h.gutter === 0).map((h) => h.track);
    const gutter1 = hops.filter((h) => h.gutter === 1).map((h) => h.track);
    expect(gutter0).toHaveLength(2);
    expect(gutter1).toHaveLength(1);
    expectEvenlySpacedInUnit(gutter0);
    expect(gutter1[0]).toBeCloseTo(0.5, 9);
  });

  test("the output does not depend on the order of the edges", () => {
    const edges: RouteEdge[] = [
      { id: "e1", path: ["a1", "p", "c1"] },
      { id: "e2", path: ["a2", "b2"] },
      { id: "e3", path: ["a3", "b2"] },
      { id: "e4", path: ["a1", "b4"] },
      { id: "e5", path: ["a2", "p2", "c1"] },
    ];
    const positions = slots([
      ["a1", 0, 0],
      ["a2", 0, 100],
      ["a3", 0, 100],
      ["p", 1, 40, true],
      ["p2", 1, 60, true],
      ["b2", 1, 150],
      ["b4", 1, 0],
      ["c1", 2, 80],
    ]);
    const forward = routeHops(edges, positions, OPTIONS);
    const reversed = routeHops([...edges].reverse(), positions, OPTIONS);
    const rotated = routeHops(
      [...edges.slice(2), ...edges.slice(0, 2)],
      positions,
      OPTIONS,
    );
    expect(reversed).toEqual(forward);
    expect(rotated).toEqual(forward);
  });

  test("no edges give no hops", () => {
    expect(routeHops([], slots([["a", 0, 0]]), OPTIONS)).toEqual([]);
  });
});
