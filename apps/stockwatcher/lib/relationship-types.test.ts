import { describe, expect, test } from "bun:test";
import { maxCustomPeers, parseCustomPeers } from "./relationship-types";

describe("parseCustomPeers", () => {
  test("normalises, drops the viewed ticker and invalid symbols, sorts", () => {
    expect(parseCustomPeers(" msft,aapl,,MSFT,bad sym,^GSPC", "AAPL")).toEqual([
      "MSFT",
      "^GSPC",
    ]);
  });

  test("caps the set so the cache key stays bounded", () => {
    const many = Array.from({ length: 40 }, (_, i) => `T${i}`).join(",");
    expect(parseCustomPeers(many, "AAPL")).toHaveLength(maxCustomPeers);
  });

  test("empty input", () => {
    expect(parseCustomPeers(null, "AAPL")).toEqual([]);
  });
});
