import { describe, expect, test } from "bun:test";
import { contracts, futuresProducts, rollYield } from "./futures";

describe("futures contracts", () => {
  const gold = futuresProducts.find((p) => p.root === "GC");
  const crude = futuresProducts.find((p) => p.root === "CL");

  test("lists only the product's delivery months, across the year end", () => {
    if (!gold) throw new Error("GC missing");
    expect(
      contracts(gold, 4, new Date("2026-11-29T00:00:00Z")).map((c) => c.symbol),
    ).toEqual(["GCZ26.CMX", "GCG27.CMX", "GCJ27.CMX", "GCM27.CMX"]);
  });

  test("monthly products start at the current month", () => {
    if (!crude) throw new Error("CL missing");
    const [first, second] = contracts(
      crude,
      2,
      new Date("2026-11-29T00:00:00Z"),
    );
    expect(first).toMatchObject({ symbol: "CLX26.NYM", month: "2026-11" });
    expect(second.symbol).toBe("CLZ26.NYM");
  });

  test("roll yield is positive in backwardation and annualised", () => {
    expect(
      rollYield(
        { month: "2027-01", price: 101 },
        { month: "2027-02", price: 100 },
      ),
    ).toBeCloseTo(0.12, 6);
    expect(
      rollYield(
        { month: "2027-01", price: 100 },
        { month: "2027-07", price: 105 },
      ),
    ).toBeLessThan(0);
    expect(
      rollYield(
        { month: "2027-01", price: 100 },
        { month: "2027-01", price: 100 },
      ),
    ).toBeNull();
  });
});
