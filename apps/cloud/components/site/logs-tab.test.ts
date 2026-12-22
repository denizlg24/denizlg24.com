import { describe, expect, test } from "bun:test";

import { TAIL_SIZES, tailFrom } from "./logs-tab";

describe("tailFrom", () => {
  test("offers 100, 500, 1000 and 5000", () => {
    expect([...TAIL_SIZES]).toEqual([100, 500, 1000, 5000]);
  });

  test.each([
    ["100", 100],
    ["500", 500],
    ["1000", 1000],
    ["5000", 5000],
  ])("%p is %i", (value, size) => {
    expect(tailFrom(value)).toBe(size);
  });

  test.each(["", "0", "200", "-100", "10000", "abc", "1000rows", "50"])(
    "%p is the default 500",
    (value) => {
      expect(tailFrom(value)).toBe(500);
    },
  );
});
