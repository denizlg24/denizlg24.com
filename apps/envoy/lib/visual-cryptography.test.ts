import { describe, expect, it } from "bun:test";
import {
  CELL_PATTERNS,
  type CellWindow,
  type FillRandom,
  keySheet,
  type Rgb,
  randomSheet,
  settleOffset,
  sheetPixels,
} from "./visual-cryptography";

const WEB_CRYPTO_LIMIT = 65_536;
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

const webCrypto: FillRandom = (bytes) => {
  crypto.getRandomValues(bytes);
};

function constantFill(value: number): FillRandom {
  return (bytes) => {
    bytes.fill(value);
  };
}

function clearDots(first: number, second: number): number {
  const other = CELL_PATTERNS[second];
  return CELL_PATTERNS[first].filter((dot, at) => dot === 0 && other[at] === 0)
    .length;
}

function stackedClearDots(
  file: Uint8Array,
  fileColumns: number,
  window: CellWindow,
  key: Uint8Array,
): number[] {
  return Array.from(key, (index, at) => {
    const column = window.column + (at % window.columns);
    const row = window.row + Math.floor(at / window.columns);
    return clearDots(file[row * fileColumns + column], index);
  });
}

function expectedClearDots(secret: Uint8Array): number[] {
  return Array.from(secret, (value) => (value === 0 ? 2 : 0));
}

describe("cell patterns", () => {
  it("offers six cells of four dots with exactly two inked", () => {
    expect(CELL_PATTERNS).toHaveLength(6);
    for (const pattern of CELL_PATTERNS) {
      expect(pattern).toHaveLength(4);
      expect(pattern.filter((dot) => dot === 1)).toHaveLength(2);
      expect(pattern.filter((dot) => dot === 0)).toHaveLength(2);
    }
  });

  it("never repeats a cell", () => {
    const distinct = new Set(CELL_PATTERNS.map((dots) => dots.join("")));
    expect(distinct.size).toBe(6);
  });

  it("pairs every cell with its complement at index ^ 1", () => {
    for (const index of CELL_PATTERNS.keys()) {
      const complement = CELL_PATTERNS[index].map((dot) => 1 - dot);
      expect(Array.from<number>(CELL_PATTERNS[index ^ 1])).toEqual(complement);
    }
  });
});

describe("random sheet", () => {
  it("is empty for a count of zero", () => {
    expect(randomSheet(0, webCrypto)).toHaveLength(0);
  });

  it.each([
    1,
    2,
    255,
    256,
    WEB_CRYPTO_LIMIT - 1,
    WEB_CRYPTO_LIMIT,
    WEB_CRYPTO_LIMIT + 1,
    200_000,
  ])("returns %d indices between 0 and 5", (count) => {
    const sheet = randomSheet(count, webCrypto);
    expect(sheet).toHaveLength(count);
    expect(sheet.every((index) => index <= 5)).toBe(true);
  });

  it("never asks for more than 65,536 bytes at a time", () => {
    const requests: number[] = [];
    randomSheet(300_000, (bytes) => {
      expect(bytes).toBeInstanceOf(Uint8Array);
      requests.push(bytes.byteLength);
      webCrypto(bytes);
    });
    expect(Math.max(...requests)).toBeLessThanOrEqual(WEB_CRYPTO_LIMIT);
    expect(requests.length).toBeGreaterThanOrEqual(
      Math.ceil(300_000 / WEB_CRYPTO_LIMIT),
    );
  });

  it("discards biasing bytes and requests more", () => {
    let calls = 0;
    const sheet = randomSheet(50, (bytes) => {
      calls += 1;
      bytes.fill(calls <= 3 ? 255 : 0);
    });
    expect(calls).toBeGreaterThan(3);
    expect(sheet).toEqual(randomSheet(50, constantFill(0)));
  });

  it("draws every pattern equally often from uniform bytes", () => {
    // Every byte value occurs equally often in this stream. Mapping all 256
    // values onto six patterns would miss 42,000 by at least 300.
    let next = 0;
    const sheet = randomSheet(252_000, (bytes) => {
      for (const at of bytes.keys()) {
        bytes[at] = next;
        next = (next + 1) % 256;
      }
    });
    const counts = [0, 0, 0, 0, 0, 0];
    for (const index of sheet) counts[index] += 1;
    for (const count of counts) {
      expect(Math.abs(count - 42_000)).toBeLessThanOrEqual(100);
    }
  });
});

describe("key sheet", () => {
  it("leaves two dots clear for secret 0 and none otherwise, for every file pattern", () => {
    const file = Uint8Array.of(0, 1, 2, 3, 4, 5);
    const window: CellWindow = { column: 0, row: 0, columns: 6, rows: 1 };
    for (const value of [0, 1, 2, 255]) {
      const secret = new Uint8Array(6).fill(value);
      const key = keySheet(file, 6, window, secret);
      expect(stackedClearDots(file, 6, window, key)).toEqual(
        expectedClearDots(secret),
      );
    }
  });

  it("lines up with the file for every window inside it", () => {
    const fileColumns = 5;
    const fileRows = 4;
    const file = Uint8Array.of(
      ...[0, 3, 5, 1, 2],
      ...[4, 2, 0, 5, 3],
      ...[1, 5, 4, 2, 0],
      ...[3, 0, 2, 4, 1],
    );
    for (let row = 0; row < fileRows; row++) {
      for (let column = 0; column < fileColumns; column++) {
        for (let rows = 1; rows <= fileRows - row; rows++) {
          for (let columns = 1; columns <= fileColumns - column; columns++) {
            const window: CellWindow = { column, row, columns, rows };
            const secret = Uint8Array.from(
              { length: columns * rows },
              (_, at) => (at % 3 === 0 ? 1 : 0),
            );
            const key = keySheet(file, fileColumns, window, secret);
            expect(key).toHaveLength(columns * rows);
            expect(key.every((index) => index <= 5)).toBe(true);
            expect(stackedClearDots(file, fileColumns, window, key)).toEqual(
              expectedClearDots(secret),
            );
          }
        }
      }
    }
  });

  it("leaves the file, window and secret untouched", () => {
    const file = Uint8Array.of(0, 1, 2, 3, 4, 5);
    const window: CellWindow = { column: 1, row: 0, columns: 2, rows: 2 };
    const secret = Uint8Array.of(1, 0, 0, 1);
    keySheet(file, 3, window, secret);
    expect(file).toEqual(Uint8Array.of(0, 1, 2, 3, 4, 5));
    expect(window).toEqual({ column: 1, row: 0, columns: 2, rows: 2 });
    expect(secret).toEqual(Uint8Array.of(1, 0, 0, 1));
  });
});

describe("sheet pixels", () => {
  const ink: Rgb = [10, 20, 30];
  const paper: Rgb = [200, 210, 220];
  const INK = [10, 20, 30, 255];
  const PAPER = [200, 210, 220, 255];

  it("draws each cell's dots row by row in ink and paper", () => {
    for (const [index, dots] of CELL_PATTERNS.entries()) {
      const pixels = sheetPixels(Uint8Array.of(index), 1, ink, paper);
      expect(Array.from(pixels)).toEqual(
        dots.flatMap((dot) => (dot === 1 ? INK : PAPER)),
      );
    }
  });

  it("lays cells out row by row in an image twice as wide and tall", () => {
    const sheet = Uint8Array.of(0, 1, 2, 3, 4, 5);
    const pixels = sheetPixels(sheet, 3, ink, paper);
    expect(pixels).toHaveLength(6 * 4 * 4);

    const [a, b, c, d, e, f] = CELL_PATTERNS;
    const dots = [
      ...[a[0], a[1], b[0], b[1], c[0], c[1]],
      ...[a[2], a[3], b[2], b[3], c[2], c[3]],
      ...[d[0], d[1], e[0], e[1], f[0], f[1]],
      ...[d[2], d[3], e[2], e[3], f[2], f[3]],
    ];
    expect(Array.from(pixels)).toEqual(
      dots.flatMap((dot) => (dot === 1 ? INK : PAPER)),
    );
  });

  it("has no pixels for an empty sheet", () => {
    expect(sheetPixels(new Uint8Array(0), 3, ink, paper)).toHaveLength(0);
  });
});

describe("two printed sheets", () => {
  it("reveal the secret only where the key lies on the file", () => {
    const fileColumns = 40;
    const file = randomSheet(fileColumns * 30, webCrypto);
    const window: CellWindow = { column: 13, row: 9, columns: 12, rows: 7 };
    const secret = Uint8Array.from({ length: 12 * 7 }, (_, at) =>
      at % 12 === Math.floor(at / 12) ? 1 : 0,
    );
    const key = keySheet(file, fileColumns, window, secret);
    const filePixels = sheetPixels(file, fileColumns, BLACK, WHITE);
    const keyPixels = sheetPixels(key, window.columns, BLACK, WHITE);

    const whiteDots = Array.from(secret, () => 0);
    for (let y = 0; y < window.rows * 2; y++) {
      for (let x = 0; x < window.columns * 2; x++) {
        const fileX = window.column * 2 + x;
        const fileY = window.row * 2 + y;
        const onFile = filePixels[(fileY * fileColumns * 2 + fileX) * 4];
        const onKey = keyPixels[(y * window.columns * 2 + x) * 4];
        if (Math.min(onFile, onKey) === 255) {
          const cell = Math.floor(y / 2) * window.columns + Math.floor(x / 2);
          whiteDots[cell] += 1;
        }
      }
    }
    expect(whiteDots).toEqual(expectedClearDots(secret));
  });
});

describe("settling an offset", () => {
  it.each([
    { name: "zero", offset: 0, expected: 0 },
    { name: "inside the reach", offset: 4, expected: 0 },
    { name: "inside the reach, negative", offset: -4, expected: 0 },
    { name: "exactly at the reach", offset: 5, expected: 0 },
    { name: "exactly at the reach, negative", offset: -5, expected: 0 },
    { name: "just past the reach", offset: 5.5, expected: 5.5 },
    { name: "just past the reach, negative", offset: -5.5, expected: -5.5 },
    { name: "at the maximum", offset: 30, expected: 30 },
    { name: "past the maximum", offset: 31, expected: 30 },
    { name: "at the minimum", offset: -20, expected: -20 },
    { name: "past the minimum", offset: -21, expected: -20 },
  ])("settles an offset $name", ({ offset, expected }) => {
    expect(settleOffset(offset, 5, -20, 30)).toBe(expected);
  });

  it("snaps only an exact zero when the reach is zero", () => {
    expect(settleOffset(0, 0, -20, 30)).toBe(0);
    expect(settleOffset(1, 0, -20, 30)).toBe(1);
    expect(settleOffset(-1, 0, -20, 30)).toBe(-1);
  });

  it("measures the reach before clamping", () => {
    expect(settleOffset(10, 5, -3, 3)).toBe(3);
    expect(settleOffset(-10, 5, -3, 3)).toBe(-3);
  });

  it("settles at zero within reach even when the range excludes zero", () => {
    expect(settleOffset(4, 5, 10, 30)).toBe(0);
  });
});
