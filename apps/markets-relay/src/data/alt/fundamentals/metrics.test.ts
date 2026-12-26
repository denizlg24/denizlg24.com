import { describe, expect, test } from "bun:test";
import type { FactRow, TagFacts } from "./facts";
import { computeMetrics, type Metrics, trailing } from "./metrics";

type Quarters = [q1: number, q2: number, q3: number, q4?: number];

const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);

/**
 * What a calendar-year filer tags for a flow: each of the first three
 * quarters, the year to date beside the second and third, and the full year.
 */
const flowRows = (years: Record<number, Quarters>): FactRow[] =>
  Object.entries(years).flatMap(([key, [q1, q2, q3, q4]]) => {
    const year = Number(key);
    const from = `${year}-01-01`;
    const rows: FactRow[] = [
      [from, `${year}-03-31`, q1, year, "Q1", "10-Q"],
      [from, `${year}-06-30`, q1 + q2, year, "Q2", "10-Q"],
      [`${year}-04-01`, `${year}-06-30`, q2, year, "Q2", "10-Q"],
      [from, `${year}-09-30`, q1 + q2 + q3, year, "Q3", "10-Q"],
      [`${year}-07-01`, `${year}-09-30`, q3, year, "Q3", "10-Q"],
    ];
    if (q4 !== undefined)
      rows.push([
        from,
        `${year}-12-31`,
        sum([q1, q2, q3, q4]),
        year,
        "FY",
        "10-K",
      ]);
    return rows;
  });

const flow = (tag: string, years: Record<number, Quarters>): TagFacts => ({
  tag,
  unit: "USD",
  rows: flowRows(years),
});

const instant = (tag: string, value: number, end = "2026-09-30"): TagFacts => ({
  tag,
  unit: "USD",
  rows: [[null, end, value, 2026, "Q3", "10-Q"]],
});

/** Average diluted shares: quarters, with year-to-date averages beside them. */
const shares: TagFacts = {
  tag: "WeightedAverageNumberOfDilutedSharesOutstanding",
  unit: "shares",
  rows: [
    ["2025-01-01", "2025-09-30", 104, 2025, "Q3", "10-Q"],
    ["2025-07-01", "2025-09-30", 100, 2025, "Q3", "10-Q"],
    ["2025-01-01", "2025-12-31", 103, 2025, "FY", "10-K"],
    ["2026-01-01", "2026-09-30", 99, 2026, "Q3", "10-Q"],
    ["2026-07-01", "2026-09-30", 97, 2026, "Q3", "10-Q"],
  ],
};

const REVENUE: Record<number, Quarters> = {
  2022: [100, 100, 100, 100],
  2023: [110, 110, 110, 110],
  2024: [120, 120, 120, 140],
  2025: [125, 130, 135, 160],
  2026: [150, 156, 162],
};
/** Fourth quarter of 2025 to the third of 2026. */
const REVENUE_TTM = 160 + 150 + 156 + 162;
const REVENUE_PRIOR = 140 + 125 + 130 + 135;

/** Twelve months to 2026-09-30, summed from quarters: see each line. */
const company = (): TagFacts[] => [
  flow("Revenues", REVENUE),
  // 64 + 60 + 64 + 66 = 254
  flow("GrossProfit", { 2025: [50, 52, 54, 64], 2026: [60, 64, 66] }),
  // 32 + 30 + 31 + 33 = 126; a year earlier 22 + 25 + 26 + 27 = 100
  flow("OperatingIncomeLoss", {
    2024: [20, 20, 20, 22],
    2025: [25, 26, 27, 32],
    2026: [30, 31, 33],
  }),
  // 25 + 24 + 25 + 26 = 100
  flow("NetIncomeLoss", { 2025: [20, 21, 22, 25], 2026: [24, 25, 26] }),
  // 40 + 35 + 35 + 40 = 150
  flow("NetCashProvidedByUsedInOperatingActivities", {
    2025: [30, 30, 30, 40],
    2026: [35, 35, 40],
  }),
  // 13 + 8 + 9 + 10 = 40
  flow("PaymentsToAcquirePropertyPlantAndEquipment", {
    2025: [10, 11, 12, 13],
    2026: [8, 9, 10],
  }),
  // 1 + 1 + 2 + 2 = 6
  flow("InterestExpense", { 2025: [1, 1, 1, 1], 2026: [1, 2, 2] }),
  // 5 + 4 + 6 + 5 = 20
  flow("PaymentsForRepurchaseOfCommonStock", {
    2025: [2, 2, 2, 5],
    2026: [4, 6, 5],
  }),
  // 3 x 4 = 12
  flow("PaymentsOfDividendsCommonStock", {
    2025: [2, 2, 2, 3],
    2026: [3, 3, 3],
  }),
  // 15 + 15 + 16 + 16.8 = 62.8, a tenth of revenue
  flow("ResearchAndDevelopmentExpense", {
    2025: [10, 10, 10, 15],
    2026: [15, 16, 16.8],
  }),
  // 7 + 8 + 8 + 8.4 = 31.4, a twentieth of revenue
  flow("ShareBasedCompensation", {
    2025: [5, 5, 5, 7],
    2026: [8, 8, 8.4],
  }),
  shares,
  instant("Assets", 1_000),
  instant("AssetsCurrent", 300),
  instant("LiabilitiesCurrent", 150),
  instant("StockholdersEquity", 400),
  instant("CashAndCashEquivalentsAtCarryingValue", 50),
  instant("LongTermDebtNoncurrent", 180),
  instant("LongTermDebtCurrent", 20),
];

const without = (...tags: string[]) =>
  company().filter((fact) => !tags.includes(fact.tag));
const replacing = (...facts: TagFacts[]) => [
  ...without(...facts.map((fact) => fact.tag)),
  ...facts,
];

const measured = (facts: TagFacts[]): Metrics => {
  const metrics = computeMetrics(facts);
  if (!metrics) throw new Error("expected metrics, got null");
  return metrics;
};

describe("trailing", () => {
  test("is the fiscal year when nothing is newer", () => {
    const result = trailing(
      flowRows({ 2024: [1, 2, 3, 4], 2025: [5, 6, 7, 8] }),
    );
    expect(result?.value).toBe(26);
    expect(result?.end).toBe("2025-12-31");
  });

  test("rolls the fiscal year forward with a newer first quarter", () => {
    // 400 + 130 - 90
    expect(
      trailing([
        ["2025-01-01", "2025-03-31", 90, 2025, "Q1", "10-Q"],
        ["2025-01-01", "2025-12-31", 400, 2025, "FY", "10-K"],
        ["2026-01-01", "2026-03-31", 130, 2026, "Q1", "10-Q"],
      ]),
    ).toEqual({ value: 440, end: "2026-03-31", basis: "TTM" });
  });

  test("rolls by the year to date, not by the lone quarter beside it", () => {
    // 8 + 9 + 10 + 11, the four latest quarters.
    expect(
      trailing(flowRows({ 2025: [5, 6, 7, 8], 2026: [9, 10, 11] })),
    ).toEqual({ value: 38, end: "2026-09-30", basis: "TTM" });
  });

  test("rolls cash flows, which are only filed as year to date", () => {
    // 100 + 70 - 45
    expect(
      trailing([
        ["2025-01-01", "2025-03-31", 20, 2025, "Q1", "10-Q"],
        ["2025-01-01", "2025-06-30", 45, 2025, "Q2", "10-Q"],
        ["2025-01-01", "2025-09-30", 71, 2025, "Q3", "10-Q"],
        ["2025-01-01", "2025-12-31", 100, 2025, "FY", "10-K"],
        ["2026-01-01", "2026-03-31", 33, 2026, "Q1", "10-Q"],
        ["2026-01-01", "2026-06-30", 70, 2026, "Q2", "10-Q"],
      ]),
    ).toEqual({ value: 125, end: "2026-06-30", basis: "TTM" });
  });

  test("rolls a 52-week year whose quarters shift by a day", () => {
    // 1000 + 320 - 280
    expect(
      trailing([
        ["2024-09-29", "2024-12-28", 280, 2025, "Q1", "10-Q"],
        ["2024-09-29", "2025-09-27", 1_000, 2025, "FY", "10-K"],
        ["2025-09-28", "2025-12-27", 320, 2026, "Q1", "10-Q"],
      ]),
    ).toEqual({ value: 1_040, end: "2025-12-27", basis: "TTM" });
  });

  test("keeps the sign of losses", () => {
    // -50 + -20 - -5
    expect(
      trailing([
        ["2025-01-01", "2025-03-31", -5, 2025, "Q1", "10-Q"],
        ["2025-01-01", "2025-12-31", -50, 2025, "FY", "10-K"],
        ["2026-01-01", "2026-03-31", -20, 2026, "Q1", "10-Q"],
      ])?.value,
    ).toBe(-65);
  });

  test("stays on the fiscal year when the year-earlier stretch is missing", () => {
    expect(
      trailing([
        ["2025-01-01", "2025-12-31", 400, 2025, "FY", "10-K"],
        ["2026-01-01", "2026-06-30", 260, 2026, "Q2", "10-Q"],
      ]),
    ).toEqual({ value: 400, end: "2025-12-31", basis: "FY" });
  });

  test("is null without a usable flow", () => {
    expect(trailing([])).toBeNull();
    expect(
      trailing([[null, "2025-12-31", 400, 2025, "FY", "10-K"]]),
    ).toBeNull();
    expect(
      trailing([["2026-01-01", "2026-03-31", 90, 2026, "Q1", "10-Q"]]),
    ).toBeNull();
  });
});

describe("computeMetrics", () => {
  test("is null when both revenue and net income are missing", () => {
    expect(computeMetrics([])).toBeNull();
    expect(computeMetrics(without("Revenues", "NetIncomeLoss"))).toBeNull();
  });

  test("without revenue, has nulls for revenue and what is measured by it", () => {
    const metrics = measured(without("Revenues"));
    expect(metrics.revenue).toBeNull();
    expect(metrics.revenueGrowth).toBeNull();
    expect(metrics.revenueGrowthQuarter).toBeNull();
    expect(metrics.revenueCagr3y).toBeNull();
    expect(metrics.grossMargin).toBeNull();
    expect(metrics.operatingMargin).toBeNull();
    expect(metrics.operatingMarginChange).toBeNull();
    expect(metrics.netMargin).toBeNull();
    expect(metrics.fcfMargin).toBeNull();
    expect(metrics.researchToRevenue).toBeNull();
    expect(metrics.stockCompToRevenue).toBeNull();
    expect(metrics.netIncome).toBeCloseTo(100, 6);
    expect(metrics.returnOnEquity).toBeCloseTo(25, 6);
    expect(metrics.fcf).toBeCloseTo(110, 6);
  });

  test("without net income, has nulls for it and the returns on it", () => {
    const metrics = measured(without("NetIncomeLoss"));
    expect(metrics.netIncome).toBeNull();
    expect(metrics.netMargin).toBeNull();
    expect(metrics.returnOnEquity).toBeNull();
    expect(metrics.returnOnAssets).toBeNull();
    expect(metrics.revenue).toBeCloseTo(REVENUE_TTM, 6);
    expect(metrics.operatingMargin).toBeCloseTo((100 * 126) / REVENUE_TTM, 6);
  });

  test("states the twelve months its flows cover", () => {
    const metrics = measured(company());
    expect(metrics.asOf).toBe("2026-09-30");
    expect(metrics.basis).toBe("TTM");
    expect(metrics.currency).toBe("USD");
    expect(metrics.revenue).toBeCloseTo(REVENUE_TTM, 6);
    expect(metrics.netIncome).toBeCloseTo(100, 6);
  });

  test("gives margins as a percentage of revenue", () => {
    const metrics = measured(company());
    expect(metrics.grossMargin).toBeCloseTo((100 * 254) / REVENUE_TTM, 6);
    expect(metrics.operatingMargin).toBeCloseTo((100 * 126) / REVENUE_TTM, 6);
    expect(metrics.netMargin).toBeCloseTo((100 * 100) / REVENUE_TTM, 6);
    expect(metrics.fcfMargin).toBeCloseTo((100 * 110) / REVENUE_TTM, 6);
    expect(metrics.researchToRevenue).toBeCloseTo(10, 6);
    expect(metrics.stockCompToRevenue).toBeCloseTo(5, 6);
  });

  test("measures the operating margin's change in percentage points", () => {
    expect(measured(company()).operatingMarginChange).toBeCloseTo(
      (100 * 126) / REVENUE_TTM - (100 * 100) / REVENUE_PRIOR,
      6,
    );
  });

  test("takes capital spending off operating cash flow", () => {
    expect(measured(company()).fcf).toBeCloseTo(110, 6);
  });

  test("has no free cash flow when no capital spending is reported", () => {
    const metrics = measured(
      without("PaymentsToAcquirePropertyPlantAndEquipment"),
    );
    expect(metrics.fcf).toBeNull();
    expect(metrics.fcfMargin).toBeNull();
  });

  test("relates twelve months of profit to the latest balance sheet", () => {
    const metrics = measured(company());
    expect(metrics.returnOnEquity).toBeCloseTo(25, 6);
    expect(metrics.returnOnAssets).toBeCloseTo(10, 6);
    // 126 x 0.79 over 400 + 200 - 50
    expect(metrics.returnOnCapital).toBeCloseTo((100 * 99.54) / 550, 6);
  });

  test("gives leverage and liquidity in plain times", () => {
    const metrics = measured(company());
    expect(metrics.debtToEquity).toBeCloseTo(0.5, 6);
    expect(metrics.currentRatio).toBeCloseTo(2, 6);
    expect(metrics.interestCoverage).toBeCloseTo(21, 6);
  });

  test("nets cash off long-term debt and its current portion", () => {
    expect(measured(company()).netDebt).toBeCloseTo(150, 6);
  });

  test("shows more cash than debt as negative net debt", () => {
    expect(
      measured(replacing(instant("CashAndCashEquivalentsAtCarryingValue", 500)))
        .netDebt,
    ).toBeCloseTo(-300, 6);
  });

  test("has no debt to equity unless equity is positive", () => {
    for (const equity of [0, -120])
      expect(
        measured(replacing(instant("StockholdersEquity", equity))).debtToEquity,
      ).toBeNull();
  });

  test("grows revenue against the twelve months before", () => {
    expect(measured(company()).revenueGrowth).toBeCloseTo(
      100 * (REVENUE_TTM / REVENUE_PRIOR - 1),
      6,
    );
  });

  test("grows the latest quarter against the same one a year earlier", () => {
    // 162 against 135
    expect(measured(company()).revenueGrowthQuarter).toBeCloseTo(20, 6);
  });

  test("compounds revenue between fiscal years three apart", () => {
    // 2022's 400 to 2025's 550
    expect(measured(company()).revenueCagr3y).toBeCloseTo(
      100 * (Math.cbrt(550 / 400) - 1),
      6,
    );
  });

  test("has no three-year growth with a shorter history", () => {
    const { 2025: last, 2026: current } = REVENUE;
    if (!last || !current) throw new Error("fixture years missing");
    expect(
      measured(replacing(flow("Revenues", { 2025: last, 2026: current })))
        .revenueCagr3y,
    ).toBeNull();
  });

  test("compares quarterly diluted shares a year apart", () => {
    // 97 against 100; the year-to-date averages would say 99 against 104.
    expect(measured(company()).shareCountChange).toBeCloseTo(-3, 6);
  });

  test("adds buybacks and dividends, either of which may be absent", () => {
    const buybacks = "PaymentsForRepurchaseOfCommonStock";
    const dividends = "PaymentsOfDividendsCommonStock";
    expect(measured(company()).shareholderReturns).toBeCloseTo(32, 6);
    expect(measured(without(buybacks)).shareholderReturns).toBeCloseTo(12, 6);
    expect(measured(without(dividends)).shareholderReturns).toBeCloseTo(20, 6);
    expect(
      measured(without(buybacks, dividends)).shareholderReturns,
    ).toBeNull();
  });

  test("does not depend on the order tags arrive in", () => {
    expect(computeMetrics(company().reverse())).toEqual(
      computeMetrics(company()),
    );
  });
});

describe("computeMetrics revenue tags", () => {
  const CONTRACT = "RevenueFromContractWithCustomerExcludingAssessedTax";
  const sliver: Record<number, Quarters> = {
    2024: [2, 2, 2, 2],
    2025: [3, 3, 3, 3],
    2026: [3, 3, 3],
  };

  test("takes the largest of the tags covering the same period", () => {
    expect(
      measured([...company(), flow(CONTRACT, sliver)]).revenue,
    ).toBeCloseTo(REVENUE_TTM, 6);
    expect(
      measured(replacing(flow("Revenues", sliver), flow(CONTRACT, REVENUE)))
        .revenue,
    ).toBeCloseTo(REVENUE_TTM, 6);
  });

  test("ignores a larger tag that stopped being reported long ago", () => {
    const abandoned: Record<number, Quarters> = {
      2017: [5_000, 5_000, 5_000, 5_000],
      2018: [6_000, 6_000, 6_000, 6_000],
    };
    const metrics = measured(
      replacing(flow("Revenues", abandoned), flow(CONTRACT, REVENUE)),
    );
    expect(metrics.revenue).toBeCloseTo(REVENUE_TTM, 6);
    expect(metrics.asOf).toBe("2026-09-30");
  });
});

describe("computeMetrics period alignment", () => {
  test("has no margin when its numerator stops before revenue does", () => {
    const metrics = measured(
      replacing(
        flow("GrossProfit", { 2025: [50, 52, 54, 64] }),
        flow("OperatingIncomeLoss", { 2025: [25, 26, 27, 32] }),
      ),
    );
    expect(metrics.grossMargin).toBeNull();
    expect(metrics.operatingMargin).toBeNull();
    expect(metrics.netMargin).toBeCloseTo((100 * 100) / REVENUE_TTM, 6);
  });

  test("uses a balance sheet one quarter behind the flows", () => {
    const metrics = measured(
      replacing(
        instant("StockholdersEquity", 400, "2026-06-30"),
        instant("Assets", 1_000, "2026-06-30"),
      ),
    );
    expect(metrics.returnOnEquity).toBeCloseTo(25, 6);
    expect(metrics.returnOnAssets).toBeCloseTo(10, 6);
  });

  test("ignores a balance sheet three quarters behind the flows", () => {
    // 2025-12-31 is 273 days before 2026-09-30.
    const metrics = measured(
      replacing(
        instant("StockholdersEquity", 400, "2025-12-31"),
        instant("Assets", 1_000, "2025-12-31"),
        instant("AssetsCurrent", 300, "2025-12-31"),
      ),
    );
    expect(metrics.returnOnEquity).toBeNull();
    expect(metrics.returnOnAssets).toBeNull();
    expect(metrics.debtToEquity).toBeNull();
    expect(metrics.currentRatio).toBeNull();
  });
});

describe("computeMetrics with operating income at or above revenue", () => {
  /** Operating income of the twelve months, all but the last quarter fixed. */
  const earning = (total: number) =>
    measured(
      replacing(
        flow("OperatingIncomeLoss", {
          2024: [20, 20, 20, 22],
          2025: [25, 26, 27, 160],
          2026: [150, 156, total - 160 - 150 - 156],
        }),
      ),
    );

  test("treats operating income as unknown", () => {
    for (const total of [REVENUE_TTM, REVENUE_TTM + 50]) {
      const metrics = earning(total);
      expect(metrics.operatingMargin).toBeNull();
      expect(metrics.operatingMarginChange).toBeNull();
      expect(metrics.returnOnCapital).toBeNull();
      expect(metrics.interestCoverage).toBeNull();
    }
  });

  test("leaves the other figures as they were", () => {
    const others = (metrics: Metrics) => {
      const {
        operatingMargin: _margin,
        operatingMarginChange: _change,
        returnOnCapital: _capital,
        interestCoverage: _coverage,
        ...rest
      } = metrics;
      return rest;
    };
    expect(others(earning(REVENUE_TTM))).toEqual(others(measured(company())));
  });

  test("still believes operating income just below revenue", () => {
    const metrics = earning(REVENUE_TTM - 1);
    expect(metrics.operatingMargin).toBeCloseTo((100 * 627) / REVENUE_TTM, 6);
    expect(metrics.returnOnCapital).toBeCloseTo((100 * 627 * 0.79) / 550, 6);
    expect(metrics.interestCoverage).toBeCloseTo(627 / 6, 6);
  });
});

const CONTRACT = "RevenueFromContractWithCustomerExcludingAssessedTax";
const OPERATING_CASH = "NetCashProvidedByUsedInOperatingActivities";

const steady = (perQuarter: number): Record<number, Quarters> => ({
  2024: [perQuarter, perQuarter, perQuarter, perQuarter],
  2025: [perQuarter, perQuarter, perQuarter, perQuarter],
  2026: [perQuarter, perQuarter, perQuarter],
});

describe("computeMetrics for a bank", () => {
  // 67 + 70 + 71 + 72 = 280; a year earlier 63 + 64 + 65 + 66 = 258
  const interest = flow("InterestIncomeExpenseNet", {
    2024: [60, 61, 62, 63],
    2025: [64, 65, 66, 67],
    2026: [70, 71, 72],
  });
  const FEES: Record<number, Quarters> = {
    2024: [30, 31, 32, 33],
    2025: [34, 35, 36, 37],
    2026: [40, 41, 42],
  };
  // 37 + 40 + 41 + 42 = 160; a year earlier 33 + 34 + 35 + 36 = 138
  const fees = flow("NoninterestIncome", FEES);
  const bank = (...facts: TagFacts[]) =>
    measured([...without("Revenues"), ...facts]);

  test("adds net interest and noninterest income into revenue", () => {
    const metrics = bank(interest, fees);
    expect(metrics.revenue).toBeCloseTo(280 + 160, 6);
    expect(metrics.asOf).toBe("2026-09-30");
    expect(metrics.basis).toBe("TTM");
  });

  test("prefers that sum to a smaller contract revenue", () => {
    expect(bank(interest, fees, flow(CONTRACT, steady(5))).revenue).toBeCloseTo(
      440,
      6,
    );
  });

  test("grows the sum against the same sum a year earlier", () => {
    const metrics = bank(interest, fees, flow(CONTRACT, steady(5)));
    expect(metrics.revenueGrowth).toBeCloseTo(100 * (440 / 396 - 1), 6);
    // 72 + 42 against 66 + 36
    expect(metrics.revenueGrowthQuarter).toBeCloseTo(100 * (114 / 102 - 1), 6);
  });

  test("measures margins by the sum", () => {
    const metrics = bank(interest, fees, flow(CONTRACT, steady(5)));
    expect(metrics.netMargin).toBeCloseTo((100 * 100) / 440, 6);
    expect(metrics.fcfMargin).toBeCloseTo((100 * 110) / 440, 6);
  });

  test("derives nothing from only one of the two", () => {
    for (const part of [interest, fees]) {
      const alone = bank(part);
      expect(alone.revenue).toBeNull();
      expect(alone.revenueGrowth).toBeNull();
      expect(alone.netMargin).toBeNull();
      expect(alone.fcfMargin).toBeNull();
      expect(bank(part, flow(CONTRACT, steady(5))).revenue).toBeCloseTo(20, 6);
    }
  });

  test("stops at the last period reported under both tags", () => {
    const { 2024: before, 2025: last } = FEES;
    if (!before || !last) throw new Error("fixture years missing");
    const metrics = bank(
      interest,
      flow("NoninterestIncome", { 2024: before, 2025: last }),
    );
    // 262 + 142 in 2025, 246 + 126 in 2024
    expect(metrics.revenue).toBeCloseTo(404, 6);
    expect(metrics.revenueGrowth).toBeCloseTo(100 * (404 / 372 - 1), 6);
  });

  test("has no growth when the year before lacks one of the tags", () => {
    const { 2025: last, 2026: current } = FEES;
    if (!last || !current) throw new Error("fixture years missing");
    const metrics = bank(
      interest,
      flow("NoninterestIncome", { 2025: last, 2026: current }),
    );
    expect(metrics.revenue).toBeCloseTo(440, 6);
    expect(metrics.revenueGrowth).toBeNull();
  });

  test("uses a larger total the bank tags itself", () => {
    for (const tag of ["Revenues", "RevenuesNetOfInterestExpense"]) {
      const metrics = bank(interest, fees, flow(tag, REVENUE));
      expect(metrics.revenue).toBeCloseTo(REVENUE_TTM, 6);
      expect(metrics.revenueGrowth).toBeCloseTo(
        100 * (REVENUE_TTM / REVENUE_PRIOR - 1),
        6,
      );
      expect(metrics.netMargin).toBeCloseTo((100 * 100) / REVENUE_TTM, 6);
    }
  });

  test("does not count an equal tagged total twice", () => {
    const total: Record<number, Quarters> = {
      2024: [90, 92, 94, 96],
      2025: [98, 100, 102, 104],
      2026: [110, 112, 114],
    };
    for (const tag of ["Revenues", "RevenuesNetOfInterestExpense"])
      expect(bank(interest, fees, flow(tag, total)).revenue).toBeCloseTo(
        440,
        6,
      );
  });

  test("does not depend on the order tags arrive in", () => {
    const facts = [
      ...without("Revenues"),
      interest,
      fees,
      flow(CONTRACT, steady(5)),
    ];
    expect(computeMetrics([...facts].reverse())).toEqual(computeMetrics(facts));
  });
});

describe("computeMetrics for a landlord", () => {
  const LEASE_TAGS = ["OperatingLeaseLeaseIncome", "LeaseIncome"];
  // 88 + 90 + 92 + 94 = 364; a year earlier 80 + 82 + 84 + 86 = 332
  const RENT: Record<number, Quarters> = {
    2024: [74, 76, 78, 80],
    2025: [82, 84, 86, 88],
    2026: [90, 92, 94],
  };
  const landlord = (...facts: TagFacts[]) =>
    measured([...without("Revenues"), ...facts]);

  test("has its lease income as revenue over a small contract revenue", () => {
    for (const tag of LEASE_TAGS) {
      const metrics = landlord(flow(tag, RENT), flow(CONTRACT, steady(3)));
      expect(metrics.revenue).toBeCloseTo(364, 6);
      expect(metrics.revenueGrowth).toBeCloseTo(100 * (364 / 332 - 1), 6);
      expect(metrics.netMargin).toBeCloseTo((100 * 100) / 364, 6);
      expect(metrics.fcfMargin).toBeCloseTo((100 * 110) / 364, 6);
    }
  });

  test("uses a larger total it tags itself", () => {
    for (const tag of LEASE_TAGS)
      expect(
        landlord(flow(tag, RENT), flow("Revenues", REVENUE)).revenue,
      ).toBeCloseTo(REVENUE_TTM, 6);
  });

  test("ignores lease income below the last year's operating cash flow", () => {
    // 10 a quarter against the 130 of 2025
    for (const tag of LEASE_TAGS) {
      const metrics = landlord(flow(tag, steady(10)));
      expect(metrics.revenue).toBeNull();
      expect(metrics.revenueGrowth).toBeNull();
      expect(metrics.netMargin).toBeNull();
      expect(metrics.fcfMargin).toBeNull();
    }
  });

  test("keeps the contract revenue beside a larger lease sideline", () => {
    for (const tag of LEASE_TAGS)
      expect(
        landlord(flow(tag, steady(10)), flow(CONTRACT, steady(3))).revenue,
      ).toBeCloseTo(12, 6);
  });

  test("draws the line at lease income equal to operating cash flow", () => {
    // 2025's operating cash flow is 130.
    for (const tag of LEASE_TAGS) {
      expect(landlord(flow(tag, steady(32.5))).revenue).toBeCloseTo(130, 6);
      expect(landlord(flow(tag, steady(32.25))).revenue).toBeNull();
    }
  });

  test("goes by the last fiscal year, not an earlier one", () => {
    const facts = (cash: Record<number, Quarters>) => [
      ...without("Revenues", OPERATING_CASH),
      flow(OPERATING_CASH, cash),
      flow("OperatingLeaseLeaseIncome", RENT),
    ];
    expect(
      measured(
        facts({
          2024: [250, 250, 250, 250],
          2025: [30, 30, 30, 40],
          2026: [35, 35, 40],
        }),
      ).revenue,
    ).toBeCloseTo(364, 6);
    expect(
      measured(
        facts({
          2024: [30, 30, 30, 40],
          2025: [250, 250, 250, 250],
          2026: [35, 35, 40],
        }),
      ).revenue,
    ).toBeNull();
  });

  test("ignores lease income without a tagged operating cash flow", () => {
    for (const tag of LEASE_TAGS) {
      const metrics = measured([
        ...without("Revenues", OPERATING_CASH),
        flow(tag, RENT),
      ]);
      expect(metrics.revenue).toBeNull();
      expect(metrics.netMargin).toBeNull();
      expect(metrics.fcfMargin).toBeNull();
    }
  });
});

test("computeMetrics leaves an ordinary company with interest and rent as it was", () => {
  expect(
    computeMetrics([
      ...company(),
      flow("InterestIncomeExpenseNet", steady(2)),
      flow("NoninterestIncome", steady(3)),
      flow("OperatingLeaseLeaseIncome", steady(4)),
      flow("LeaseIncome", steady(4)),
    ]),
  ).toEqual(computeMetrics(company()));
});
