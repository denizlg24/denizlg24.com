import { describe, expect, it } from "bun:test";

import { rangeHours } from "./range-picker";

describe("rangeHours", () => {
  it.each([
    ["1", 1],
    ["6", 6],
    ["24", 24],
    ["168", 168],
  ])("reads %s as %d hours", (raw, hours) => {
    expect(rangeHours(raw)).toBe(hours);
  });

  it.each(["", "2", "12", "48", "0", "-1", "abc", "1.5", "7d", "24h", "1e1"])(
    "falls back to six hours for %j",
    (raw) => {
      expect(rangeHours(raw)).toBe(6);
    },
  );
});
