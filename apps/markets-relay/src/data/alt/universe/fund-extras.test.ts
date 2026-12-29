import { describe, expect, test } from "bun:test";
import { historyFigures, incomeOf } from "./fund-extras";
import type { FundHistory } from "./fund-history";

describe("what a fund does with its income, from its name", () => {
  test.each([
    "iShares Core S&P 500 UCITS ETF USD (Acc)",
    "Vanguard FTSE All-World UCITS ETF USD Acc",
    "Invesco MSCI World UCITS ETF Acc EUR Hedged",
    "HSBC MSCI World UCITS ETF USD Accumulating",
    "Fidelity Global Quality Income UCITS ETF (Accumulation)",
  ])("accumulating: %s", (name) => {
    expect(incomeOf(name)).toBe("accumulating");
  });

  test.each([
    "iShares € Govt Bond 1-3yr UCITS ETF EUR (Dist)",
    "Invesco US Treasury 7-10 Year UCITS ETF Dist",
    "Vanguard FTSE All-World UCITS ETF USD Dis",
    "HSBC MSCI World UCITS ETF USD Distributing",
    "JPM Global Equity Premium Income UCITS ETF USD Inc",
  ])("distributing: %s", (name) => {
    expect(incomeOf(name)).toBe("distributing");
  });

  test.each([
    "iShares Global Income Leaders UCITS ETF",
    "Accenture 2x",
    "Leverage Shares 2x Disney",
    "Distillate US Fundamental Stability ETF",
    "GraniteShares 3x Alphabet Inc Daily ETP",
    "Vanguard S&P 500 ETF",
    "",
  ])("unknown: %s", (name) => {
    expect(incomeOf(name)).toBeNull();
  });
});

describe("figures from a fund's history", () => {
  const full: FundHistory = {
    close3Y: 80,
    close5Y: 40,
    latest: 100,
    paid: 8,
    paid1Y: 5,
    paid3Y: 1,
    lastPaid: "2026-12-15",
  };
  const unknown = {
    return3Y: null,
    return5Y: null,
    paidYield: null,
    dividendGrowth: null,
    dividendGrowth3Y: null,
  };

  test("are in percent", () => {
    const figures = historyFigures(full, 100);
    expect(figures.return3Y).toBeCloseTo(25, 9);
    expect(figures.return5Y).toBeCloseTo(150, 9);
    expect(figures.paidYield).toBeCloseTo(8, 9);
    expect(figures.dividendGrowth).toBeCloseTo(60, 9);
    // Doubling every year for three years.
    expect(figures.dividendGrowth3Y).toBeCloseTo(100, 9);
  });

  test("use today's price, not the history's last", () => {
    const figures = historyFigures(full, 120);
    expect(figures.return3Y).toBeCloseTo(50, 9);
    expect(figures.return5Y).toBeCloseTo(200, 9);
    expect(figures.paidYield).toBeCloseTo(100 / 15, 9);
  });

  test("losses and cuts are negative", () => {
    const figures = historyFigures(
      { ...full, close3Y: 200, paid: 1, paid1Y: 2, paid3Y: 8 },
      100,
    );
    expect(figures.return3Y).toBeCloseTo(-50, 9);
    expect(figures.dividendGrowth).toBeCloseTo(-50, 9);
    expect(figures.dividendGrowth3Y).toBeCloseTo(-50, 9);
  });

  test("without a history there are none", () => {
    expect(historyFigures(null, 100)).toEqual(unknown);
    expect(historyFigures(undefined, 100)).toEqual(unknown);
    expect(historyFigures(null, null)).toEqual(unknown);
  });

  test("without a price only the growth of payments is left", () => {
    const figures = historyFigures(full, null);
    expect(figures).toMatchObject({
      return3Y: null,
      return5Y: null,
      paidYield: null,
    });
    expect(figures.dividendGrowth).toBeCloseTo(60, 9);
    expect(figures.dividendGrowth3Y).toBeCloseTo(100, 9);
  });

  test("a missing input costs only the figure that needs it", () => {
    expect(historyFigures({ ...full, close3Y: null }, 100)).toEqual({
      ...historyFigures(full, 100),
      return3Y: null,
    });
    expect(historyFigures({ ...full, close5Y: null }, 100)).toEqual({
      ...historyFigures(full, 100),
      return5Y: null,
    });
    expect(historyFigures({ ...full, paid1Y: null }, 100)).toEqual({
      ...historyFigures(full, 100),
      dividendGrowth: null,
    });
    expect(historyFigures({ ...full, paid3Y: null }, 100)).toEqual({
      ...historyFigures(full, 100),
      dividendGrowth3Y: null,
    });
    expect(historyFigures({ ...full, paid: null }, 100)).toEqual({
      ...historyFigures(full, 100),
      paidYield: null,
      dividendGrowth: null,
      dividendGrowth3Y: null,
    });
  });

  test.each([10, 59, 141, 1000])(
    "a price of %i after a last close of 100 is a split: only growth is left",
    (price) => {
      const figures = historyFigures(full, price);
      expect(figures).toMatchObject({
        return3Y: null,
        return5Y: null,
        paidYield: null,
      });
      expect(figures.dividendGrowth).toBeCloseTo(60, 9);
      expect(figures.dividendGrowth3Y).toBeCloseTo(100, 9);
    },
  );

  test.each([61, 139])(
    "a price of %i after a last close of 100 is only a move",
    (price) => {
      const figures = historyFigures(full, price);
      expect(figures.return3Y).toBeCloseTo((price / 80 - 1) * 100, 9);
      expect(figures.return5Y).toBeCloseTo((price / 40 - 1) * 100, 9);
      expect(figures.paidYield).toBeCloseTo((8 / price) * 100, 9);
    },
  );
});
