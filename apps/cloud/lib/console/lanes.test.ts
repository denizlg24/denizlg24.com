import { describe, expect, test } from "bun:test";

import {
  type LaneColumn,
  type LaneEdgeInput,
  type LaneLayout,
  type LaneNodeInput,
  layoutLanes,
  neighbourhood,
} from "./lanes";

function node(
  id: string,
  lane: number,
  block = 0,
  sortKey = id,
): LaneNodeInput {
  return { id, lane, block, sortKey };
}

function edge(from: string, to: string): LaneEdgeInput {
  return { from, to };
}

function nodeIds(column: LaneColumn | undefined): string[] {
  if (column === undefined) return [];
  return column.slots
    .filter((slot) => slot.kind === "node")
    .map((slot) => slot.id);
}

function columnFor(layout: LaneLayout, lane: number): LaneColumn | undefined {
  return layout.columns.find((column) => column.lane === lane);
}

function edgeIds(layout: LaneLayout): string[] {
  return layout.edges.map((routed) => routed.id).sort();
}

describe("layoutLanes columns", () => {
  test("columns are the distinct lanes in ascending order", () => {
    const layout = layoutLanes(
      [node("a", 5), node("b", -2), node("c", 5), node("d", 10)],
      [],
    );
    expect(layout.columns.map((column) => column.lane)).toEqual([-2, 5, 10]);
  });

  test("lanes with gaps between them produce no empty columns", () => {
    const layout = layoutLanes([node("a", 0), node("b", 10)], [edge("a", "b")]);
    expect(layout.columns.map((column) => column.lane)).toEqual([0, 10]);
    for (const column of layout.columns) {
      expect(column.slots.length).toBeGreaterThan(0);
    }
  });

  test("every node appears exactly once, in its own lane's column", () => {
    const nodes = [node("a", 0), node("b", 1), node("c", 1, 2), node("d", 2)];
    const layout = layoutLanes(nodes, [edge("a", "b"), edge("a", "d")]);
    for (const input of nodes) {
      const holding = layout.columns.filter((column) =>
        column.slots.some(
          (slot) => slot.kind === "node" && slot.id === input.id,
        ),
      );
      expect(holding.map((column) => column.lane)).toEqual([input.lane]);
    }
  });

  test("rows stay grouped by block in ascending block order", () => {
    const layout = layoutLanes(
      [
        node("x3", 0, 3),
        node("x1", 0, 1),
        node("y2", 0, 2),
        node("y1", 0, 1),
        node("z3", 0, 3),
        node("t", 1, 0),
      ],
      [edge("x3", "t"), edge("x1", "t"), edge("y1", "t")],
    );
    const column = columnFor(layout, 0);
    const blocks = (column?.slots ?? [])
      .filter((slot) => slot.kind === "node")
      .map((slot) => slot.block);
    expect(blocks).toEqual([1, 1, 2, 3, 3]);
    const byBlock = new Map<number, string[]>();
    for (const slot of column?.slots ?? []) {
      if (slot.kind !== "node") continue;
      byBlock.set(slot.block, [...(byBlock.get(slot.block) ?? []), slot.id]);
    }
    expect([...(byBlock.get(1) ?? [])].sort()).toEqual(["x1", "y1"]);
    expect(byBlock.get(2)).toEqual(["y2"]);
    expect([...(byBlock.get(3) ?? [])].sort()).toEqual(["x3", "z3"]);
  });

  test("without edges, nodes in a block follow their sortKey", () => {
    const layout = layoutLanes(
      [node("n1", 0, 0, "c"), node("n2", 0, 0, "a"), node("n3", 0, 0, "b")],
      [],
    );
    expect(nodeIds(columnFor(layout, 0))).toEqual(["n2", "n3", "n1"]);
  });
});

describe("layoutLanes determinism", () => {
  const nodes = [
    node("site-a", 0, 0, "site-a"),
    node("site-b", 0, 0, "site-b"),
    node("site-c", 0, 1, "site-c"),
    node("db", 1, 0, "db"),
    node("cache", 1, 0, "cache"),
    node("bucket", 1, 1, "bucket"),
    node("kv", 2, 0, "kv"),
    node("id", 2, 0, "id"),
  ];
  const edges = [
    edge("site-a", "cache"),
    edge("site-b", "db"),
    edge("site-a", "kv"),
    edge("site-c", "kv"),
    edge("site-c", "bucket"),
    edge("db", "id"),
    edge("site-b", "site-c"),
  ];

  test("the columns are the same whatever order nodes and edges arrive in", () => {
    const forward = layoutLanes(nodes, edges);
    const reversed = layoutLanes([...nodes].reverse(), [...edges].reverse());
    const rotated = layoutLanes(
      [...nodes.slice(3), ...nodes.slice(0, 3)],
      [...edges.slice(4), ...edges.slice(0, 4)],
    );
    expect(reversed.columns).toEqual(forward.columns);
    expect(rotated.columns).toEqual(forward.columns);
  });

  test("the whole layout is the same whatever order nodes and edges arrive in", () => {
    const forward = layoutLanes(nodes, edges);
    const reversed = layoutLanes([...nodes].reverse(), [...edges].reverse());
    expect(reversed).toEqual(forward);
  });

  test("the same input twice gives the same layout", () => {
    expect(layoutLanes(nodes, edges)).toEqual(layoutLanes(nodes, edges));
  });
});

describe("layoutLanes edge filtering", () => {
  test("duplicate edges collapse into one", () => {
    const layout = layoutLanes(
      [node("a", 0), node("b", 1)],
      [edge("a", "b"), edge("a", "b"), edge("a", "b")],
    );
    expect(edgeIds(layout)).toEqual(["a->b"]);
  });

  test("self edges are dropped", () => {
    const layout = layoutLanes(
      [node("a", 0), node("b", 1)],
      [edge("a", "a"), edge("a", "b")],
    );
    expect(edgeIds(layout)).toEqual(["a->b"]);
  });

  test("edges naming an unknown node are dropped", () => {
    const layout = layoutLanes(
      [node("a", 0), node("b", 1)],
      [edge("a", "ghost"), edge("ghost", "b"), edge("a", "b")],
    );
    expect(edgeIds(layout)).toEqual(["a->b"]);
    const allSlots = layout.columns.flatMap((column) =>
      column.slots.map((slot) => slot.id),
    );
    expect(allSlots.some((id) => id.includes("ghost"))).toBe(false);
  });

  test("routed edges carry their ends and an id of from->to", () => {
    const layout = layoutLanes([node("a", 0), node("b", 1)], [edge("a", "b")]);
    expect(layout.edges).toHaveLength(1);
    const [routed] = layout.edges;
    expect(routed?.id).toBe("a->b");
    expect(routed?.from).toBe("a");
    expect(routed?.to).toBe("b");
    expect(routed?.sameLane).toBe(false);
  });
});

describe("layoutLanes routing", () => {
  test("an edge between adjacent columns runs straight from end to end", () => {
    const layout = layoutLanes([node("a", 0), node("b", 1)], [edge("a", "b")]);
    expect(layout.edges[0]?.path).toEqual(["a", "b"]);
    for (const column of layout.columns) {
      expect(column.slots.every((slot) => slot.kind === "node")).toBe(true);
    }
  });

  test("an edge skipping a column gets a pass slot in that column", () => {
    const layout = layoutLanes(
      [node("a", 0), node("mid", 1), node("c", 2)],
      [edge("a", "c")],
    );
    const middle = columnFor(layout, 1);
    const passes = (middle?.slots ?? []).filter((slot) => slot.kind === "pass");
    expect(passes).toHaveLength(1);
    const [pass] = passes;
    expect(pass?.id).toBe("pass:1:c");
    if (pass?.kind === "pass") expect(pass.target).toBe("c");
    expect(layout.edges[0]?.path).toEqual(["a", "pass:1:c", "c"]);
  });

  test("an edge skipping two columns gets one pass slot in each column between", () => {
    const layout = layoutLanes(
      [node("a", 0), node("m1", 1), node("m2", 2), node("d", 3)],
      [edge("a", "d")],
    );
    expect(layout.edges[0]?.path).toEqual(["a", "pass:1:d", "pass:2:d", "d"]);
    expect(
      columnFor(layout, 0)?.slots.some((slot) => slot.kind === "pass"),
    ).toBe(false);
    expect(
      columnFor(layout, 3)?.slots.some((slot) => slot.kind === "pass"),
    ).toBe(false);
  });

  test("edges to the same target share the pass slot in each column", () => {
    const layout = layoutLanes(
      [node("a", 0), node("b", 0), node("m1", 1), node("m2", 2), node("d", 3)],
      [edge("a", "d"), edge("b", "d")],
    );
    for (const lane of [1, 2]) {
      const passes = (columnFor(layout, lane)?.slots ?? []).filter(
        (slot) => slot.kind === "pass",
      );
      expect(passes.map((slot) => slot.id)).toEqual([`pass:${lane}:d`]);
    }
    const paths = layout.edges.map((routed) => routed.path);
    for (const path of paths) {
      expect(path.slice(1)).toEqual(["pass:1:d", "pass:2:d", "d"]);
    }
  });

  test("edges to different targets get their own pass slots", () => {
    const layout = layoutLanes(
      [node("a", 0), node("m", 1), node("c", 2), node("d", 2)],
      [edge("a", "c"), edge("a", "d")],
    );
    const passIds = (columnFor(layout, 1)?.slots ?? [])
      .filter((slot) => slot.kind === "pass")
      .map((slot) => slot.id)
      .sort();
    expect(passIds).toEqual(["pass:1:c", "pass:1:d"]);
  });

  test("an edge inside one column is flagged sameLane", () => {
    const layout = layoutLanes(
      [node("a", 0), node("b", 0), node("c", 1)],
      [edge("a", "b"), edge("a", "c")],
    );
    const byId = new Map(layout.edges.map((routed) => [routed.id, routed]));
    expect(byId.get("a->b")?.sameLane).toBe(true);
    expect(byId.get("a->c")?.sameLane).toBe(false);
  });
});

describe("layoutLanes crossing reduction", () => {
  test("A1→B2 plus A2→B1 reorders the B column so the edges do not cross", () => {
    const layout = layoutLanes(
      [
        node("A1", 0, 0, "1"),
        node("A2", 0, 0, "2"),
        node("B1", 1, 0, "1"),
        node("B2", 1, 0, "2"),
      ],
      [edge("A1", "B2"), edge("A2", "B1")],
    );
    expect(nodeIds(columnFor(layout, 0))).toEqual(["A1", "A2"]);
    expect(nodeIds(columnFor(layout, 1))).toEqual(["B2", "B1"]);
  });
});

describe("neighbourhood", () => {
  const layout = layoutLanes(
    [
      node("a", 0),
      node("b", 1),
      node("c", 2),
      node("d", 0),
      node("e", 1),
      node("lone", 2),
    ],
    [edge("a", "b"), edge("b", "c"), edge("d", "e")],
  );

  test("returns the edges touching the id, inbound and outbound", () => {
    const { edges } = neighbourhood(layout.edges, "b");
    expect([...edges].sort()).toEqual(["a->b", "b->c"]);
  });

  test("returns the nodes at the far ends plus the id itself", () => {
    const { nodes } = neighbourhood(layout.edges, "b");
    expect([...nodes].sort()).toEqual(["a", "b", "c"]);
  });

  test("leaves unrelated edges and nodes out", () => {
    const { edges, nodes } = neighbourhood(layout.edges, "a");
    expect([...edges]).toEqual(["a->b"]);
    expect([...nodes].sort()).toEqual(["a", "b"]);
  });

  test("a node without edges is its own neighbourhood", () => {
    const { edges, nodes } = neighbourhood(layout.edges, "lone");
    expect(edges.size).toBe(0);
    expect([...nodes]).toEqual(["lone"]);
  });
});
