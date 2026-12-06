import { describe, expect, test } from "bun:test";
import { hasRows } from "./coverage-types";

describe("hasRows", () => {
  test("ignores metadata lists outside the named fields", () => {
    const pac = {
      names: ["SPDR S AND P 500 ETF"],
      committees: [],
      contributions: [],
    };
    expect(hasRows(pac, ["committees", "contributions"])).toBe(false);
  });

  test("follows dotted paths", () => {
    expect(
      hasRows({ summaryTable: { rows: [1] } }, ["summaryTable.rows"]),
    ).toBe(true);
    expect(hasRows({ summaryTable: null }, ["summaryTable.rows"])).toBe(false);
  });
});
