/**
 * Where each edge of the lanes map attaches and turns, so that no two edges
 * share a line: every edge gets its own port on a node it starts or ends at
 * (spread around the row's centre), keeps one offset through a pass slot, and
 * every hop between two columns gets its own vertical track in that gutter.
 * Pure and deterministic: ties break on the edge id.
 */

export interface RouteEdge {
  id: string;
  /** Slot ids from source to target, one per column (`RoutedEdge.path`). */
  path: readonly string[];
}

export interface SlotPosition {
  /** Vertical centre of the slot's row. */
  y: number;
  column: number;
  /** A pass-through slot: an edge enters and leaves it at one offset. */
  pass: boolean;
}

export interface RoutedHop {
  edge: string;
  from: string;
  to: string;
  /** The gutter right of this column carries the hop's vertical run. */
  gutter: number;
  /** Where the hop leaves `from` and reaches `to`, ports applied. */
  y1: number;
  y2: number;
  /** Position of the vertical run across its gutter, in (0, 1). */
  track: number;
}

export interface RouteOptions {
  /** Preferred distance between neighbouring ports. */
  step: number;
  /** Ports of one node never spread wider than this, centre to centre. */
  maxSpan: number;
}

interface Hop {
  edge: string;
  from: string;
  to: string;
  gutter: number;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Offsets for `count` ports centred on zero, `step` apart within `maxSpan`. */
export function spreadPorts(
  count: number,
  step: number,
  maxSpan: number,
): number[] {
  if (count <= 1) return count === 1 ? [0] : [];
  const gap = Math.min(step, maxSpan / (count - 1));
  return Array.from(
    { length: count },
    (_, index) => (index - (count - 1) / 2) * gap,
  );
}

export function routeHops(
  edges: readonly RouteEdge[],
  positions: ReadonlyMap<string, SlotPosition>,
  options: RouteOptions,
): RoutedHop[] {
  const hops: Hop[] = [];
  for (const edge of [...edges].sort((a, b) => compare(a.id, b.id))) {
    for (let index = 0; index < edge.path.length - 1; index += 1) {
      const from = edge.path[index];
      const to = edge.path[index + 1];
      if (from === undefined || to === undefined) continue;
      const a = positions.get(from);
      const b = positions.get(to);
      if (!a || !b || a.column === b.column) continue;
      hops.push({
        edge: edge.id,
        from,
        to,
        gutter: Math.min(a.column, b.column),
      });
    }
  }

  const baseY = (slot: string) => positions.get(slot)?.y ?? 0;

  // Ports entering each slot, ordered by where the hop comes from.
  const entering = new Map<string, Hop[]>();
  const leaving = new Map<string, Hop[]>();
  for (const hop of hops) {
    entering.set(hop.to, [...(entering.get(hop.to) ?? []), hop]);
    leaving.set(hop.from, [...(leaving.get(hop.from) ?? []), hop]);
  }
  const inPort = new Map<string, number>();
  const outPort = new Map<string, number>();
  const key = (slot: string, edge: string) => `${slot}\n${edge}`;

  for (const [slot, list] of entering) {
    const ordered = [...list].sort(
      (a, b) => baseY(a.from) - baseY(b.from) || compare(a.edge, b.edge),
    );
    const offsets = spreadPorts(ordered.length, options.step, options.maxSpan);
    ordered.forEach((hop, index) => {
      inPort.set(key(slot, hop.edge), offsets[index] ?? 0);
    });
  }
  for (const [slot, list] of leaving) {
    if (positions.get(slot)?.pass) {
      for (const hop of list) {
        outPort.set(key(slot, hop.edge), inPort.get(key(slot, hop.edge)) ?? 0);
      }
      continue;
    }
    const ordered = [...list].sort(
      (a, b) => baseY(a.to) - baseY(b.to) || compare(a.edge, b.edge),
    );
    const offsets = spreadPorts(ordered.length, options.step, options.maxSpan);
    ordered.forEach((hop, index) => {
      outPort.set(key(slot, hop.edge), offsets[index] ?? 0);
    });
  }

  const placed = hops.map((hop) => ({
    ...hop,
    y1: baseY(hop.from) + (outPort.get(key(hop.from, hop.edge)) ?? 0),
    y2: baseY(hop.to) + (inPort.get(key(hop.to, hop.edge)) ?? 0),
  }));

  // Within a gutter, hops running down take tracks with the lowest end on
  // the left and hops running up the highest end on the left: converging and
  // diverging bundles then nest instead of crossing.
  const tracks = new Map<string, number>();
  const byGutter = new Map<number, typeof placed>();
  for (const hop of placed) {
    byGutter.set(hop.gutter, [...(byGutter.get(hop.gutter) ?? []), hop]);
  }
  for (const list of byGutter.values()) {
    const down = list
      .filter((hop) => hop.y2 >= hop.y1)
      .sort((a, b) => b.y2 - a.y2 || b.y1 - a.y1 || compare(a.edge, b.edge));
    const up = list
      .filter((hop) => hop.y2 < hop.y1)
      .sort((a, b) => a.y2 - b.y2 || a.y1 - b.y1 || compare(a.edge, b.edge));
    const ordered = [...down, ...up];
    ordered.forEach((hop, index) => {
      tracks.set(
        `${hop.edge}\n${hop.from}`,
        (index + 1) / (ordered.length + 1),
      );
    });
  }

  return placed.map((hop) => ({
    ...hop,
    track: tracks.get(`${hop.edge}\n${hop.from}`) ?? 0.5,
  }));
}
