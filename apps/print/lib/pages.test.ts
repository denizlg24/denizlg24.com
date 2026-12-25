import { describe, expect, it } from "bun:test";

import { parsePages, sheetCount } from "./pages";

describe("parsePages", () => {
  it("reads ranges and single pages", () => {
    expect(parsePages("1-3, 5", 10)).toEqual([1, 2, 3, 5]);
  });

  it("reads one page", () => {
    expect(parsePages("4", 10)).toEqual([4]);
  });

  it("puts pages in ascending order, by number", () => {
    expect(parsePages("10, 9, 2, 1", 10)).toEqual([1, 2, 9, 10]);
    expect(parsePages("8-10, 1-2", 10)).toEqual([1, 2, 8, 9, 10]);
  });

  it("names a page once however often it was typed", () => {
    expect(parsePages("2, 2, 1-3, 3-4", 10)).toEqual([1, 2, 3, 4]);
  });

  it("gives the same pages whatever order the parts are typed in", () => {
    const expected = [1, 2, 3, 5, 7, 8];
    for (const input of ["1-3,5,7-8", "7-8,5,1-3", "5,7-8,1-3", "5,1-3,7-8"]) {
      expect(parsePages(input, 8)).toEqual(expected);
    }
  });

  it("ignores spaces around numbers, commas and dashes", () => {
    expect(parsePages("  1 - 3 ,  5  ", 10)).toEqual([1, 2, 3, 5]);
  });

  it("reads an en dash as a hyphen", () => {
    expect(parsePages("1–3", 10)).toEqual([1, 2, 3]);
    expect(parsePages("1 – 3, 5-6", 10)).toEqual([1, 2, 3, 5, 6]);
  });

  it("ignores stray empty parts", () => {
    expect(parsePages("1, 2,", 10)).toEqual([1, 2]);
    expect(parsePages(",1,, 3 , ,", 10)).toEqual([1, 3]);
  });

  it("allows a range of one page", () => {
    expect(parsePages("2-2", 10)).toEqual([2]);
  });

  it("allows the first and last page", () => {
    expect(parsePages("1-4", 4)).toEqual([1, 2, 3, 4]);
    expect(parsePages("4", 4)).toEqual([4]);
    expect(parsePages("1", 1)).toEqual([1]);
  });

  it.each(["", "   ", ",", " , , "])("is null for %p: no page", (input) => {
    expect(parsePages(input, 10)).toBeNull();
  });

  it.each([
    "abc",
    "1, x",
    "two",
    "1.5",
    "1-2.5",
    "-3",
    "3-",
    "-",
    "1--3",
    "1-2-3",
    "+2",
    "1e1",
    "0x2",
    "1;2",
    "#1",
  ])("is null for %p: not a page or a range", (input) => {
    expect(parsePages(input, 20)).toBeNull();
  });

  it("does not run two numbers together over a space", () => {
    expect(parsePages("1 2", 20)).toBeNull();
    expect(parsePages("1-1 2", 20)).toBeNull();
  });

  it("is null when a range runs backwards", () => {
    expect(parsePages("3-1", 10)).toBeNull();
    expect(parsePages("1, 5-4", 10)).toBeNull();
  });

  it.each(["0", "0-2", "1, 0"])(
    "is null for %p: there is no page 0",
    (input) => {
      expect(parsePages(input, 10)).toBeNull();
    },
  );

  it.each(["5", "1-5", "1, 5", "5-6"])(
    "is null for %p in a document of four pages",
    (input) => {
      expect(parsePages(input, 4)).toBeNull();
    },
  );

  it("is null for enormous pages without counting up to them", () => {
    expect(parsePages("1-9999999999", 5)).toBeNull();
    expect(parsePages("99999999999999999999999", 5)).toBeNull();
  });

  it("finds no page in a document without any", () => {
    expect(parsePages("1", 0)).toBeNull();
  });
});

describe("sheetCount", () => {
  it("uses a sheet a page on one side", () => {
    expect(sheetCount(1, 1, false)).toBe(1);
    expect(sheetCount(5, 1, false)).toBe(5);
    expect(sheetCount(5, 3, false)).toBe(15);
  });

  it("puts two pages on a sheet when double sided", () => {
    expect(sheetCount(4, 1, true)).toBe(2);
    expect(sheetCount(2, 1, true)).toBe(1);
  });

  it("gives an odd last page its own sheet", () => {
    expect(sheetCount(1, 1, true)).toBe(1);
    expect(sheetCount(5, 1, true)).toBe(3);
  });

  it("starts every copy on a new sheet", () => {
    expect(sheetCount(1, 2, true)).toBe(2);
    expect(sheetCount(3, 2, true)).toBe(4);
    expect(sheetCount(5, 3, true)).toBe(9);
  });
});
