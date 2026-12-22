export type Tile<T> = {
  item: T;
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * Squarified treemap (Bruls, Huizing, van Wijk): fills the box with one
 * rectangle per item, area proportional to `size`, kept as square as possible.
 * Items without a positive size are left out.
 */
export function squarify<T>(
  items: T[],
  size: (item: T) => number,
  width: number,
  height: number,
): Tile<T>[] {
  const queue = items
    .map((item) => ({ item, size: size(item) }))
    .filter((entry) => Number.isFinite(entry.size) && entry.size > 0)
    .sort((a, b) => b.size - a.size);
  const total = queue.reduce((sum, entry) => sum + entry.size, 0);
  if (!total || width <= 0 || height <= 0) return [];
  const scale = (width * height) / total;
  const areas = queue.map((entry) => entry.size * scale);
  const tiles: Tile<T>[] = [];
  let x = 0;
  let y = 0;
  let free = { width, height };
  let start = 0;
  while (start < queue.length) {
    const side = Math.min(free.width, free.height);
    let sum = areas[start];
    let end = start + 1;
    const worst = (total: number, last: number) => {
      const depth = total / side;
      return Math.max(
        areas[start] / depth / depth,
        depth / (areas[last] / depth),
      );
    };
    while (
      end < queue.length &&
      worst(sum + areas[end], end) <= worst(sum, end - 1)
    ) {
      sum += areas[end];
      end += 1;
    }
    const depth = side > 0 ? sum / side : 0;
    const across = free.width >= free.height;
    let offset = 0;
    for (let i = start; i < end; i += 1) {
      const length = depth > 0 ? areas[i] / depth : 0;
      tiles.push({
        item: queue[i].item,
        x: across ? x : x + offset,
        y: across ? y + offset : y,
        width: across ? depth : length,
        height: across ? length : depth,
      });
      offset += length;
    }
    if (across) {
      x += depth;
      free = { width: Math.max(0, free.width - depth), height: free.height };
    } else {
      y += depth;
      free = { width: free.width, height: Math.max(0, free.height - depth) };
    }
    start = end;
  }
  return tiles;
}
