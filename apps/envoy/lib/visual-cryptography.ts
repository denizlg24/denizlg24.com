/**
 * Two-sheet visual cryptography (Naor and Shamir, 1994). A secret cell becomes
 * 2x2 dots on each of two sheets, always two inked and two clear. Stacked, a
 * blank cell keeps two clear dots and a secret cell keeps none. Either sheet
 * alone is uniformly random.
 */

/** Inked dots of a cell: top left, top right, bottom left, bottom right. An index and `index ^ 1` are complements. */
export const CELL_PATTERNS = [
  [1, 1, 0, 0],
  [0, 0, 1, 1],
  [1, 0, 1, 0],
  [0, 1, 0, 1],
  [1, 0, 0, 1],
  [0, 1, 1, 0],
] as const;

export type FillRandom = (bytes: Uint8Array<ArrayBuffer>) => void;
export type Rgb = readonly [number, number, number];

export interface CellWindow {
  column: number;
  row: number;
  columns: number;
  rows: number;
}

const RANDOM_CHUNK = 65_536;
/** Largest multiple of six that fits a byte; higher bytes would favour some patterns. */
const UNBIASED_LIMIT = 252;

export function randomSheet(count: number, fillRandom: FillRandom) {
  const sheet = new Uint8Array(count);
  let filled = 0;
  while (filled < count) {
    const bytes = new Uint8Array(
      Math.min(RANDOM_CHUNK, Math.ceil((count - filled) * 1.05) + 16),
    );
    fillRandom(bytes);
    for (const byte of bytes) {
      if (filled === count) break;
      if (byte < UNBIASED_LIMIT) sheet[filled++] = byte % CELL_PATTERNS.length;
    }
  }
  return sheet;
}

/** The sheet that reveals `secret` (non-zero is inked) when laid over `window` of the file sheet. */
export function keySheet(
  file: Uint8Array,
  fileColumns: number,
  window: CellWindow,
  secret: Uint8Array,
) {
  const key = new Uint8Array(window.columns * window.rows);
  for (let row = 0; row < window.rows; row++) {
    for (let column = 0; column < window.columns; column++) {
      const index = row * window.columns + column;
      const pattern =
        file[(window.row + row) * fileColumns + window.column + column] ?? 0;
      key[index] = secret[index] ? pattern ^ 1 : pattern;
    }
  }
  return key;
}

/** RGBA pixels, one per dot: `columns * 2` wide. */
export function sheetPixels(
  sheet: Uint8Array,
  columns: number,
  ink: Rgb,
  paper: Rgb,
) {
  const width = columns * 2;
  const pixels = new Uint8ClampedArray(sheet.length * 16);
  for (const [cell, index] of sheet.entries()) {
    const x = (cell % columns) * 2;
    const y = Math.floor(cell / columns) * 2;
    for (const [dot, inked] of (CELL_PATTERNS[index] ?? []).entries()) {
      const at = ((y + (dot >> 1)) * width + x + (dot % 2)) * 4;
      pixels.set(inked ? ink : paper, at);
      pixels[at + 3] = 255;
    }
  }
  return pixels;
}

/** Zero when the key is within `reach` of aligned, otherwise the offset held inside its track. */
export function settleOffset(
  offset: number,
  reach: number,
  min: number,
  max: number,
) {
  if (Math.abs(offset) <= reach) return 0;
  return Math.min(max, Math.max(min, offset));
}
