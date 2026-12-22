/**
 * The lanes map's layout: fixed columns, rows ordered by barycenter to cut
 * crossings, edges that skip a column routed through a pass-through slot in
 * it. Pure and deterministic: the same nodes and edges always give the same
 * picture, whatever order they arrive in.
 */

export interface LaneNodeInput {
  id: string;
  /** Column; any integers, only their order matters. */
  lane: number;
  /** Sub-block inside a lane, drawn in ascending order with a gap between. */
  block: number;
  /** Initial order inside a block before crossing reduction. */
  sortKey: string;
}

export interface LaneEdgeInput {
  from: string;
  to: string;
}

export type LaneSlot =
  | { kind: "node"; id: string; block: number }
  /** An edge passing through this column; one per target per column. */
  | { kind: "pass"; id: string; block: number; target: string };

export interface LaneColumn {
  lane: number;
  slots: LaneSlot[];
}

export interface RoutedEdge {
  /** `${from}->${to}` */
  id: string;
  from: string;
  to: string;
  /** Slot ids the edge runs through, from first to last, one per column. */
  path: string[];
  /** Both ends in one column: drawn as an arc, not routed through slots. */
  sameLane: boolean;
}

export interface LaneLayout {
  columns: LaneColumn[];
  edges: RoutedEdge[];
}

const SWEEPS = 4;

interface Slot {
  id: string;
  block: number;
  sortKey: string;
  pass: string | null;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function passId(target: string, column: number): string {
  return `pass:${column}:${target}`;
}

export function layoutLanes(
  nodes: readonly LaneNodeInput[],
  edges: readonly LaneEdgeInput[],
): LaneLayout {
  const byId = new Map<string, LaneNodeInput>();
  for (const node of nodes) byId.set(node.id, node);

  const laneValues = [...new Set(nodes.map((node) => node.lane))].sort(
    (a, b) => a - b,
  );
  const columnOf = new Map(laneValues.map((lane, index) => [lane, index]));
  const column = (id: string): number => {
    const node = byId.get(id);
    return node === undefined ? -1 : (columnOf.get(node.lane) ?? -1);
  };

  const columns: Slot[][] = laneValues.map(() => []);
  for (const node of nodes) {
    columns[column(node.id)]?.push({
      id: node.id,
      block: node.block,
      sortKey: node.sortKey,
      pass: null,
    });
  }

  const unique = new Map<string, LaneEdgeInput>();
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    unique.set(`${edge.from}->${edge.to}`, edge);
  }
  const sortedEdges = [...unique.entries()].sort(([a], [b]) =>
    compareText(a, b),
  );

  const routed: RoutedEdge[] = [];
  // Adjacent-column segments, used for ordering.
  const segments: [string, string][] = [];
  const passes = new Set<string>();

  for (const [id, edge] of sortedEdges) {
    const start = column(edge.from);
    const end = column(edge.to);
    if (start === end) {
      routed.push({ id, ...edge, path: [edge.from, edge.to], sameLane: true });
      continue;
    }
    const step = end > start ? 1 : -1;
    const path = [edge.from];
    for (let index = start + step; index !== end; index += step) {
      const pass = passId(edge.to, index);
      if (!passes.has(pass)) {
        passes.add(pass);
        columns[index]?.push({
          id: pass,
          block: 0,
          sortKey: `~${edge.to}`,
          pass: edge.to,
        });
      }
      path.push(pass);
    }
    path.push(edge.to);
    for (let index = 0; index < path.length - 1; index += 1) {
      const a = path[index];
      const b = path[index + 1];
      if (a !== undefined && b !== undefined) segments.push([a, b]);
    }
    routed.push({ id, ...edge, path, sameLane: false });
  }

  const neighbours = new Map<string, string[]>();
  for (const [a, b] of segments) {
    neighbours.set(a, [...(neighbours.get(a) ?? []), b]);
    neighbours.set(b, [...(neighbours.get(b) ?? []), a]);
  }

  const position = new Map<string, number>();
  const columnIndex = new Map<string, number>();
  const record = () => {
    columns.forEach((slots, index) => {
      slots.forEach((slot, row) => {
        position.set(slot.id, row);
        columnIndex.set(slot.id, index);
      });
    });
  };

  for (const slots of columns) {
    slots.sort(
      (a, b) =>
        a.block - b.block ||
        compareText(a.sortKey, b.sortKey) ||
        compareText(a.id, b.id),
    );
  }
  record();

  const reorder = (index: number, towards: number) => {
    const slots = columns[index];
    if (!slots) return;
    const bary = new Map<string, number>();
    for (const slot of slots) {
      const near = (neighbours.get(slot.id) ?? []).filter(
        (other) => columnIndex.get(other) === towards,
      );
      const current = position.get(slot.id) ?? 0;
      bary.set(
        slot.id,
        near.length === 0
          ? current
          : near.reduce((sum, other) => sum + (position.get(other) ?? 0), 0) /
              near.length,
      );
    }
    slots.sort(
      (a, b) =>
        a.block - b.block ||
        (bary.get(a.id) ?? 0) - (bary.get(b.id) ?? 0) ||
        (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0) ||
        compareText(a.id, b.id),
    );
    slots.forEach((slot, row) => position.set(slot.id, row));
  };

  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    for (let index = 1; index < columns.length; index += 1) {
      reorder(index, index - 1);
    }
    for (let index = columns.length - 2; index >= 0; index -= 1) {
      reorder(index, index + 1);
    }
  }

  return {
    columns: columns.map((slots, index) => ({
      lane: laneValues[index] ?? index,
      slots: slots.map(
        (slot): LaneSlot =>
          slot.pass === null
            ? { kind: "node", id: slot.id, block: slot.block }
            : {
                kind: "pass",
                id: slot.id,
                block: slot.block,
                target: slot.pass,
              },
      ),
    })),
    edges: routed,
  };
}

/** Edges touching `id` and the ids at their other ends, for hover focus. */
export function neighbourhood(
  edges: readonly RoutedEdge[],
  id: string,
): { edges: Set<string>; nodes: Set<string> } {
  const touching = new Set<string>();
  const nodes = new Set<string>([id]);
  for (const edge of edges) {
    if (edge.from === id || edge.to === id) {
      touching.add(edge.id);
      nodes.add(edge.from);
      nodes.add(edge.to);
    }
  }
  return { edges: touching, nodes };
}
