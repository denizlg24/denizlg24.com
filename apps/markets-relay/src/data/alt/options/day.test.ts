import { describe, expect, test } from "bun:test";
import { realisedVolatility } from "./day";

/** Closes that realise the given log returns. */
const closesFrom = (returns: number[], first = 100) => {
  const closes = [first];
  let level = 0;
  for (const change of returns) {
    level += change;
    closes.push(first * Math.exp(level));
  }
  return closes;
};

/** Published to four decimals. */
const rounded = (value: number) => Math.round(value * 10_000) / 10_000;

describe("realisedVolatility", () => {
  test("annualises the sample deviation of daily log returns", () => {
    // Mean 0, squares sum to 4 x 0.01^2, over three degrees of freedom.
    expect(
      realisedVolatility(closesFrom([0.01, -0.01, 0.01, -0.01]), 4),
    ).toBeCloseTo(rounded(0.01 * Math.sqrt(4 / 3) * Math.sqrt(252)), 10);
  });

  test("measures the deviation around the mean return", () => {
    // 1%, 2% and 3%: mean 2%, squares sum to 2 x 0.01^2 over two.
    expect(realisedVolatility(closesFrom([0.01, 0.02, 0.03]), 3)).toBeCloseTo(
      rounded(0.01 * Math.sqrt(252)),
      10,
    );
  });

  test("looks at the last returns of the window only", () => {
    expect(
      realisedVolatility(closesFrom([0.5, -0.4, 0.3, 0.01, 0.02, 0.03]), 3),
    ).toBeCloseTo(rounded(0.01 * Math.sqrt(252)), 10);
  });

  test("needs one more close than the window has returns", () => {
    const closes = closesFrom(
      Array.from({ length: 20 }, (_, i) => (i % 2 ? 0.01 : -0.01)),
    );
    expect(closes).toHaveLength(21);
    expect(realisedVolatility(closes, 20)).not.toBeNull();
    expect(realisedVolatility(closes.slice(1), 20)).toBeNull();
    expect(realisedVolatility([], 20)).toBeNull();
  });

  test("is near zero at a constant growth rate", () => {
    const closes = Array.from({ length: 31 }, (_, i) => 100 * 1.01 ** i);
    expect(realisedVolatility(closes, 30)).toBeCloseTo(0, 6);
  });

  test("does not depend on the price level", () => {
    const returns = [0.02, -0.01, 0.015, -0.03, 0.005];
    const low = realisedVolatility(closesFrom(returns, 5), 5);
    const high = realisedVolatility(closesFrom(returns, 5_000), 5);
    if (low === null || high === null) throw new Error("expected volatility");
    expect(low).toBeCloseTo(high, 10);
  });
});
