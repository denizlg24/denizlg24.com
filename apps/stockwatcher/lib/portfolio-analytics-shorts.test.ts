import { describe, expect, test } from "bun:test";
import {
  concentration,
  exposures,
  type Holding,
  type HoldingProfile,
  rebalance,
} from "./portfolio-analytics";

const holding = (symbol: string, quantity: number, price: number): Holding => ({
  symbol,
  quantity,
  price,
  marketValue: quantity * price,
  dayChange: 0,
});

const profile = (symbol: string, sector: string): HoldingProfile => ({
  symbol,
  name: null,
  assetType: "Equity",
  sector,
  industry: null,
  country: null,
  marketCap: null,
  beta: null,
  forwardPE: null,
  dividendYield: null,
  exDividendDate: null,
  high52: null,
  low52: null,
  average50: null,
  average200: null,
  shortPercentOfFloat: null,
  nextEarnings: null,
  lastSurprise: null,
});

const profiles = new Map([
  ["A", profile("A", "Technology")],
  ["B", profile("B", "Technology")],
  ["C", profile("C", "Healthcare")],
]);

const sectorWeights = (holdings: Holding[]) =>
  Object.fromEntries(
    exposures(holdings, profiles, "sector").map((b) => [b.key, b.weight]),
  );

describe("exposure weights with shorts", () => {
  test("a short weighs its absolute value over gross", () => {
    const weights = sectorWeights([
      holding("A", 10, 60),
      holding("C", -4, 100),
    ]);
    expect(weights.Technology).toBeCloseTo(60, 9);
    expect(weights.Healthcare).toBeCloseTo(40, 9);
  });

  test("a long and a short in one bucket add up instead of netting", () => {
    const weights = sectorWeights([
      holding("A", 10, 60),
      holding("B", -3, 100),
      holding("C", 1, 100),
    ]);
    expect(weights.Technology).toBeCloseTo(90, 9);
    expect(weights.Healthcare).toBeCloseTo(10, 9);
  });

  test("a book of shorts has positive weights", () => {
    const weights = sectorWeights([
      holding("A", -3, 100),
      holding("C", -1, 100),
    ]);
    expect(weights.Technology).toBeCloseTo(75, 9);
    expect(weights.Healthcare).toBeCloseTo(25, 9);
  });

  test("weights stay between 0 and 100 when the book nets to zero", () => {
    const buckets = exposures(
      [holding("A", 10, 100), holding("B", -2, 100), holding("C", -8, 100)],
      profiles,
      "sector",
    );
    for (const bucket of buckets) {
      expect(bucket.weight).toBeGreaterThanOrEqual(0);
      expect(bucket.weight).toBeLessThanOrEqual(100);
    }
    expect(buckets.reduce((sum, b) => sum + b.weight, 0)).toBeCloseTo(100, 9);
  });
});

describe("net exposure of a bucket", () => {
  const sectorNets = (holdings: Holding[]) =>
    Object.fromEntries(
      exposures(holdings, profiles, "sector").map((b) => [b.key, b.net]),
    );

  test("is long minus short over the book's gross", () => {
    const nets = sectorNets([
      holding("A", 10, 60),
      holding("B", -3, 100),
      holding("C", 1, 100),
    ]);
    // gross 1,000: (600 − 300) and 100
    expect(nets.Technology).toBeCloseTo(30, 9);
    expect(nets.Healthcare).toBeCloseTo(10, 9);
  });

  test("is negative where shorts outweigh longs", () => {
    const nets = sectorNets([
      holding("A", 1, 100),
      holding("B", -4, 100),
      holding("C", 5, 100),
    ]);
    expect(nets.Technology).toBeCloseTo(-30, 9);
    expect(nets.Healthcare).toBeCloseTo(50, 9);
  });

  test("is zero for a hedged bucket that still has weight", () => {
    const [bucket] = exposures(
      [holding("A", 10, 100), holding("B", -10, 100)],
      profiles,
      "sector",
    );
    expect(bucket.net).toBeCloseTo(0, 9);
    expect(bucket.weight).toBeCloseTo(100, 9);
  });

  test("equals the weight in a long-only book and its opposite in a short-only one", () => {
    const long = [holding("A", 3, 100), holding("C", 1, 100)];
    const short = [holding("A", -3, 100), holding("C", -1, 100)];
    expect(sectorNets(long).Technology).toBeCloseTo(75, 9);
    expect(sectorNets(long).Healthcare).toBeCloseTo(25, 9);
    expect(sectorNets(short).Technology).toBeCloseTo(-75, 9);
    expect(sectorNets(short).Healthcare).toBeCloseTo(-25, 9);
  });

  test.each(["sector", "country", "asset", "size"] as const)(
    "sums to the book's net over gross by %s",
    (key) => {
      const buckets = exposures(
        [holding("A", 10, 60), holding("B", -3, 100), holding("C", 1, 100)],
        profiles,
        key,
      );
      // (600 − 300 + 100) / 1,000
      expect(buckets.reduce((sum, b) => sum + b.net, 0)).toBeCloseTo(40, 9);
      expect(buckets.reduce((sum, b) => sum + b.weight, 0)).toBeCloseTo(100, 9);
    },
  );
});

describe("concentration with shorts", () => {
  test("a short can be the largest position", () => {
    const result = concentration([
      holding("A", 3, 100),
      holding("B", -6, 100),
      holding("C", 1, 100),
    ]);
    expect(result.largest?.symbol).toBe("B");
    expect(result.largest?.weight).toBeCloseTo(60, 9);
    expect(result.top5).toBeCloseTo(100, 9);
    expect(result.effective).toBeCloseTo(1 / (0.36 + 0.09 + 0.01), 6);
  });

  test("equal and opposite positions count as two", () => {
    const result = concentration([
      holding("A", 10, 100),
      holding("B", -10, 100),
    ]);
    expect(result.positions).toBe(2);
    expect(result.largest?.weight).toBeCloseTo(50, 9);
    expect(result.effective).toBeCloseTo(2, 6);
  });
});

describe("rebalancing around shorts", () => {
  const positions = [holding("A", 10, 50), holding("T", -2, 100)];
  const prices = new Map([["C", 10]]);
  const cases: [string, Record<string, number>][] = [
    ["untargeted", { A: 50, C: 50 }],
    ["given a target", { A: 50, T: 50 }],
    ["given a zero target", { A: 100, T: 0 }],
  ];

  test.each(cases)("a short %s is listed but never ordered", (_, targets) => {
    const plan = rebalance(positions, targets, prices, 0, true);
    expect(plan.orders.map((order) => order.symbol)).not.toContain("T");
    expect(plan.shorts).toEqual(["T"]);
  });

  test("the long side is still rebalanced", () => {
    const plan = rebalance(positions, { A: 0 }, prices, 0, true);
    expect(plan.orders.find((order) => order.symbol === "A")?.delta).toBe(-10);
  });

  test("a long-only book lists no shorts", () => {
    const plan = rebalance([holding("A", 10, 50)], { A: 100 }, prices, 0, true);
    expect(plan.shorts).toEqual([]);
  });
});
