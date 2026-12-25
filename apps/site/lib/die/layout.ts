import floorplan from "./floorplan.json";

export interface Block {
  /** Path in the monorepo, such as `apps/web`. */
  path: string;
  lines: number;
  /** Workspace packages it depends on, as paths. */
  uses: string[];
}

/** A block placed on the die; 0,0 is the top left corner and 1,1 the bottom right. */
export interface PlacedBlock extends Block {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The seal ring and bond pads take this much on every side. */
const FRAME = 0.067;
/** Damps the largest blocks so the smallest stay legible. */
const DAMPING = 0.86;

/** Edges sit on a binary grid, so neighbours share them without rounding. */
const GRID = 2 ** 20;
const snap = (value: number) => Math.round(value * GRID) / GRID;

const weight = (block: Block) => block.lines ** DAMPING;

interface Shaped {
  block: Block;
  /** Decides how the die is cut, where `block` decides how much it gets. */
  shape: number;
}

interface Extent {
  w: number;
  h: number;
}

/**
 * Halves the list by weight, along the longer side, until each block is alone.
 *
 * `shape` is an earlier count of the same blocks. The cuts are chosen from it
 * and only placed by the current one, so a block grows where it was instead of
 * the whole die rearranging; blocks it lacks go beside the smallest ones.
 */
export function placeBlocks(
  blocks: readonly Block[],
  shape: readonly Block[] = blocks,
): PlacedBlock[] {
  const placed: PlacedBlock[] = [];

  function split(
    items: Shaped[],
    x: number,
    y: number,
    { w, h }: Extent,
    planned: Extent,
  ) {
    const [first] = items;
    if (!first) return;
    if (items.length === 1) {
      placed.push({ ...first.block, x, y, w, h });
      return;
    }
    const total = items.reduce((sum, item) => sum + item.shape, 0);
    let taken = first.shape;
    let index = 1;
    for (; index < items.length - 1; index++) {
      const next = items[index];
      if (!next || taken + next.shape / 2 >= total / 2) break;
      taken += next.shape;
    }
    const head = items.slice(0, index);
    const tail = items.slice(index);
    const plannedShare = total > 0 ? taken / total : index / items.length;
    const now = items.reduce((sum, item) => sum + weight(item.block), 0);
    const grown = head.reduce((sum, item) => sum + weight(item.block), 0);
    const share = now > 0 ? grown / now : index / items.length;
    // Blocks new since `shape` have no planned area to take a direction from.
    const { w: across, h: down } =
      planned.w * planned.h > 0 ? planned : { w, h };
    if (across > down) {
      const cut = snap(w * share);
      const plan = across * plannedShare;
      split(head, x, y, { w: cut, h }, { w: plan, h: down });
      split(tail, x + cut, y, { w: w - cut, h }, { w: across - plan, h: down });
    } else {
      const cut = snap(h * share);
      const plan = down * plannedShare;
      split(head, x, y, { w, h: cut }, { w: across, h: plan });
      split(tail, x, y + cut, { w, h: h - cut }, { w: across, h: down - plan });
    }
  }

  const start = snap(FRAME);
  const size = 1 - 2 * start;
  const planned = new Map(shape.map((block) => [block.path, weight(block)]));
  const sorted = blocks
    .map((block) => ({ block, shape: planned.get(block.path) ?? 0 }))
    .sort(
      (a, b) =>
        b.shape - a.shape ||
        // Only new blocks: planned ones that tie must not swap as they grow.
        (a.shape === 0 ? b.block.lines - a.block.lines : 0) ||
        a.block.path.localeCompare(b.block.path),
    );
  split(sorted, start, start, { w: size, h: size }, { w: size, h: size });
  return placed;
}

/** The die as last committed; the posters show this one. */
export const dieBlocks: PlacedBlock[] = placeBlocks(floorplan);

/** The die for a newer count, laid out like the committed one. */
export function growDie(counted: readonly Block[]): PlacedBlock[] {
  return placeBlocks(counted, floorplan);
}

export function findBlock(
  path: string,
  die: readonly PlacedBlock[] = dieBlocks,
): PlacedBlock | undefined {
  return die.find((block) => block.path === path);
}

export function blockAt(
  blocks: readonly PlacedBlock[],
  u: number,
  v: number,
): PlacedBlock | undefined {
  return blocks.find(
    (block) =>
      u >= block.x &&
      u < block.x + block.w &&
      v >= block.y &&
      v < block.y + block.h,
  );
}

export function blockName(path: string): string {
  return path.slice(path.indexOf("/") + 1).replaceAll("-", " ");
}

/** Blocks sharing an edge, largest first. */
export function neighbours(
  blocks: readonly PlacedBlock[],
  block: PlacedBlock,
): PlacedBlock[] {
  const near = 1e-6;
  return blocks
    .filter((other) => {
      if (other.path === block.path) return false;
      const overX =
        Math.min(block.x + block.w, other.x + other.w) -
        Math.max(block.x, other.x);
      const overY =
        Math.min(block.y + block.h, other.y + other.h) -
        Math.max(block.y, other.y);
      return (
        (overX > near && Math.abs(overY) < near) ||
        (overY > near && Math.abs(overX) < near)
      );
    })
    .sort((a, b) => b.lines - a.lines);
}

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where a trace may leave a block, as shares of its sides; the centre first. */
const PINS = [0.5, 0.25, 0.75] as const;

function pins(block: PlacedBlock) {
  return PINS.flatMap((across) =>
    PINS.map((down) => ({
      point: [block.x + block.w * across, block.y + block.h * down] as [
        number,
        number,
      ],
      offset: Math.abs(across - 0.5) + Math.abs(down - 0.5),
    })),
  );
}

/** How much of a horizontal or vertical segment runs over the areas. */
function covered(
  from: readonly [number, number],
  to: readonly [number, number],
  areas: readonly Area[],
): number {
  const length = Math.abs(to[0] - from[0]) + Math.abs(to[1] - from[1]);
  return areas.reduce((sum, area) => {
    const span = overlap(from, to, area);
    return span ? sum + (span[1] - span[0]) * length : sum;
  }, 0);
}

/**
 * A right-angled trace between two blocks, as die coordinates: from centre to
 * centre, unless leaving elsewhere or turning the other way crosses less of
 * `avoid`.
 */
export function route(
  from: PlacedBlock,
  to: PlacedBlock,
  avoid: readonly Area[] = [],
): [number, number][] {
  const near = 1e-6;
  // A trace stays within the box around its two blocks.
  const left = Math.min(from.x, to.x);
  const top = Math.min(from.y, to.y);
  const right = Math.max(from.x + from.w, to.x + to.w);
  const bottom = Math.max(from.y + from.h, to.y + to.h);
  const close = avoid.filter(
    ({ x, y, w, h }) => x < right && x + w > left && y < bottom && y + h > top,
  );
  const ends = pins(to);
  const pairs = pins(from)
    .flatMap((start) =>
      ends.map((end) => ({ start, end, offset: start.offset + end.offset })),
    )
    .sort((a, b) => a.offset - b.offset);
  let best: { points: [number, number][]; over: number } | null = null;
  for (const { start, end } of pairs) {
    const corners: [number, number][] = [
      [end.point[0], start.point[1]],
      [start.point[0], end.point[1]],
    ];
    for (const corner of corners) {
      const over =
        covered(start.point, corner, close) + covered(corner, end.point, close);
      if (!best || over < best.over - near) {
        best = { points: [start.point, corner, end.point], over };
      }
      if (over === 0) return best.points;
    }
  }
  return best?.points ?? [];
}

/** The stretches of a right-angled trace that no area covers, in order. */
export function outside(
  points: readonly [number, number][],
  areas: readonly Area[],
): [number, number][][] {
  const stretches: [number, number][][] = [];
  let open: [number, number][] = [];
  const close = () => {
    if (open.length > 1) stretches.push(open);
    open = [];
  };
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];
    if (!from || !to) continue;
    const at = (t: number): [number, number] => [
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t,
    ];
    const hidden = areas
      .flatMap((area) => {
        const span = overlap(from, to, area);
        return span ? [span] : [];
      })
      .sort((a, b) => a[0] - b[0]);
    let reached = 0;
    for (const [enter, leave] of hidden) {
      if (enter > reached) {
        if (open.length === 0) open.push(at(reached));
        open.push(at(enter));
      }
      if (leave > reached) {
        close();
        reached = leave;
      }
    }
    if (reached < 1) {
      if (open.length === 0) open.push(at(reached));
      open.push(to);
    }
  }
  close();
  return stretches;
}

/** The part of a horizontal or vertical segment inside an area, as shares of its length. */
function overlap(
  from: readonly [number, number],
  to: readonly [number, number],
  { x, y, w, h }: Area,
): [number, number] | null {
  let enter = 0;
  let leave = 1;
  for (const [start, end, low, high] of [
    [from[0], to[0], x, x + w],
    [from[1], to[1], y, y + h],
  ] as const) {
    if (start === end) {
      if (start <= low || start >= high) return null;
      continue;
    }
    const a = (low - start) / (end - start);
    const b = (high - start) / (end - start);
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return enter < leave ? [enter, leave] : null;
}
