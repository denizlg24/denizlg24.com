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

/** Halves the list by weight, along the longer side, until each block is alone. */
export function placeBlocks(blocks: Block[]): PlacedBlock[] {
  const placed: PlacedBlock[] = [];

  function split(items: Block[], x: number, y: number, w: number, h: number) {
    const [first] = items;
    if (!first) return;
    if (items.length === 1) {
      placed.push({ ...first, x, y, w, h });
      return;
    }
    const total = items.reduce((sum, item) => sum + weight(item), 0);
    let taken = weight(first);
    let index = 1;
    for (; index < items.length - 1; index++) {
      const next = items[index];
      if (!next || taken + weight(next) / 2 >= total / 2) break;
      taken += weight(next);
    }
    const share = total > 0 ? taken / total : index / items.length;
    const head = items.slice(0, index);
    const tail = items.slice(index);
    if (w > h) {
      const cut = snap(w * share);
      split(head, x, y, cut, h);
      split(tail, x + cut, y, w - cut, h);
    } else {
      const cut = snap(h * share);
      split(head, x, y, w, cut);
      split(tail, x, y + cut, w, h - cut);
    }
  }

  const start = snap(FRAME);
  const size = 1 - 2 * start;
  const sorted = [...blocks].sort(
    (a, b) => b.lines - a.lines || a.path.localeCompare(b.path),
  );
  split(sorted, start, start, size, size);
  return placed;
}

export const dieBlocks: PlacedBlock[] = placeBlocks(floorplan);

const byPath = new Map(dieBlocks.map((block) => [block.path, block]));

export function findBlock(path: string): PlacedBlock | undefined {
  return byPath.get(path);
}

export function blockAt(
  blocks: PlacedBlock[],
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
  blocks: PlacedBlock[],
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

/** A right-angled trace between two block centres, as die coordinates. */
export function route(from: PlacedBlock, to: PlacedBlock): [number, number][] {
  const start: [number, number] = [from.x + from.w / 2, from.y + from.h / 2];
  const end: [number, number] = [to.x + to.w / 2, to.y + to.h / 2];
  return [start, [end[0], start[1]], end];
}
