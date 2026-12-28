import { describe, expect, test } from "bun:test";
import {
  type Bill,
  type Budget,
  budgetResult,
  carryOver,
  perDay,
  roundLimit,
  type Spend,
  sumSpent,
} from "./budgets";

const month = { startDay: 1 };
const FOOD = "food";

function spend(
  date: string,
  spentMinor: number,
  overrides: Partial<Spend> = {},
): Spend {
  return { date, spentMinor, categoryId: FOOD, bill: false, ...overrides };
}

function budget(overrides: Partial<Budget> = {}): Budget {
  return {
    id: "budget-1",
    limitMinor: 40_000,
    rollover: "none",
    startDate: "2026-12-01",
    categoryIds: [FOOD],
    ...overrides,
  };
}

function result(input: {
  spends?: Spend[];
  bills?: Bill[];
  today?: string;
  since?: string | null;
  budget?: Partial<Budget>;
}) {
  return budgetResult({
    budget: budget(input.budget),
    spends: input.spends ?? [],
    bills: input.bills ?? [],
    month,
    today: input.today ?? "2026-12-10",
    since: input.since ?? null,
  });
}

/** One payment of `amount` on every day from `from` to `to`. */
function daily(from: string, to: string, amount: number): Spend[] {
  const spends: Spend[] = [];
  for (let at = Date.parse(from); at <= Date.parse(to); at += 86_400_000) {
    spends.push(spend(new Date(at).toISOString().slice(0, 10), amount));
  }
  return spends;
}

describe("sumSpent", () => {
  test("adds the period's spending, both ends included, less refunds", () => {
    expect(
      sumSpent(
        [
          spend("2026-11-30", 1),
          spend("2026-12-01", 1_000),
          spend("2026-12-15", -300),
          spend("2026-12-31", 2_000),
          spend("2027-01-01", 5),
        ],
        { start: "2026-12-01", end: "2026-12-31" },
      ),
    ).toBe(2_700);
  });

  test("is zero with no spending", () => {
    expect(sumSpent([], { start: "2026-12-01", end: "2026-12-31" })).toBe(0);
  });
});

describe("carryOver into December", () => {
  const carry = (
    rollover: Budget["rollover"],
    october: number,
    november: number,
    startDate = "2026-10-01",
  ) =>
    carryOver({
      budget: { limitMinor: 10_000, rollover, startDate },
      spends: [
        spend("2026-10-31", october),
        spend("2026-11-10", november),
        spend("2026-12-02", 9_999),
      ],
      month,
      period: { start: "2026-12-01", end: "2026-12-31" },
    });

  test("is nothing without rollover", () => {
    expect(carry("none", 7_000, 5_000)).toBe(0);
    expect(carry("none", 17_000, 15_000)).toBe(0);
  });

  test("adds up leftovers over months", () => {
    // 100 - 70 = 30 left, then 130 - 50 = 80.
    expect(carry("surplus", 7_000, 5_000)).toBe(8_000);
    expect(carry("both", 7_000, 5_000)).toBe(8_000);
  });

  test("spends an earlier leftover before going into debt", () => {
    // 30 left, then 130 - 110 = 20.
    expect(carry("surplus", 7_000, 11_000)).toBe(2_000);
    expect(carry("both", 7_000, 11_000)).toBe(2_000);
  });

  test("drops a debt with surplus and keeps it with both", () => {
    // October is 50 over; November alone leaves 40.
    expect(carry("surplus", 15_000, 6_000)).toBe(4_000);
    expect(carry("both", 15_000, 6_000)).toBe(-1_000);
    expect(carry("surplus", 10_000, 15_000)).toBe(0);
    expect(carry("both", 10_000, 15_000)).toBe(-5_000);
  });

  test("ignores months that ended before the budget began", () => {
    expect(carry("both", 50_000, 6_000, "2026-11-01")).toBe(4_000);
    expect(carry("both", 6_000, 6_000, "2026-12-01")).toBe(0);
  });

  test("counts the month whose last day is the start date", () => {
    expect(carry("both", 6_000, 6_000, "2026-10-31")).toBe(8_000);
  });
});

describe("carryOver from an opening amount", () => {
  const carry = (
    rollover: Budget["rollover"],
    openingMinor: number | undefined,
    during: "november" | "december" = "december",
  ) =>
    carryOver({
      budget: {
        limitMinor: 10_000,
        rollover,
        startDate: "2026-11-15",
        openingMinor,
      },
      spends: [spend("2026-10-20", 90_000), spend("2026-11-20", 12_000)],
      month,
      period:
        during === "november"
          ? { start: "2026-11-01", end: "2026-11-30" }
          : { start: "2026-12-01", end: "2026-12-31" },
    });

  test("is that amount in the month the budget starts in", () => {
    expect(carry("surplus", 5_000, "november")).toBe(5_000);
    expect(carry("both", 5_000, "november")).toBe(5_000);
    expect(carry("both", -5_000, "november")).toBe(-5_000);
  });

  test("goes on from it afterwards", () => {
    // 50 carried in + 100 limit - 120 spent = 30.
    expect(carry("surplus", 5_000)).toBe(3_000);
    expect(carry("both", 5_000)).toBe(3_000);
    // -50 + 100 - 120 = -70.
    expect(carry("both", -5_000)).toBe(-7_000);
  });

  test("still never carries a debt with surplus", () => {
    // 10 + 100 - 120 = -10.
    expect(carry("surplus", 1_000)).toBe(0);
    expect(carry("both", 1_000)).toBe(-1_000);
  });

  test("is zero when left out", () => {
    expect(carry("both", undefined)).toBe(-2_000);
    expect(carry("both", 0)).toBe(-2_000);
    expect(carry("both", undefined, "november")).toBe(0);
  });

  test("is ignored without rollover", () => {
    expect(carry("none", 5_000)).toBe(0);
    expect(carry("none", 5_000, "november")).toBe(0);
  });

  test("counts in what a budget has available", () => {
    expect(
      result({ budget: { rollover: "surplus", openingMinor: 7_000 } }),
    ).toMatchObject({
      carryMinor: 7_000,
      availableMinor: 47_000,
      leftMinor: 47_000,
    });
  });
});

describe("budgetResult", () => {
  test("counts only the budget's own categories", () => {
    const { spentMinor, billsMinor } = result({
      budget: { categoryIds: [FOOD, "eating-out"] },
      spends: [
        spend("2026-12-02", 1_000),
        spend("2026-12-03", 500, { categoryId: "eating-out" }),
        spend("2026-12-04", 7_000, { categoryId: "travel" }),
        spend("2026-12-05", 9_000, { categoryId: null }),
      ],
      bills: [
        { date: "2026-12-20", amountMinor: 2_000, categoryId: FOOD },
        { date: "2026-12-21", amountMinor: 1_500, categoryId: "eating-out" },
        { date: "2026-12-22", amountMinor: 4_000, categoryId: "travel" },
        { date: "2026-12-23", amountMinor: 3_000, categoryId: null },
      ],
    });
    expect(spentMinor).toBe(1_500);
    expect(billsMinor).toBe(3_500);
  });

  test("counts only this month", () => {
    expect(
      result({ spends: [spend("2026-11-30", 5_000), spend("2026-12-01", 700)] })
        .spentMinor,
    ).toBe(700);
  });

  test("lets a refund lower what was spent", () => {
    const { spentMinor, leftMinor } = result({
      spends: [spend("2026-12-02", 3_000), spend("2026-12-05", -1_200)],
    });
    expect(spentMinor).toBe(1_800);
    expect(leftMinor).toBe(38_200);
  });

  test("leaves limit plus carry less spent", () => {
    expect(
      result({
        budget: { rollover: "both", startDate: "2026-11-01" },
        spends: [spend("2026-11-10", 45_000), spend("2026-12-02", 3_000)],
        since: "2026-11-01",
      }),
    ).toMatchObject({
      carryMinor: -5_000,
      availableMinor: 35_000,
      spentMinor: 3_000,
      leftMinor: 32_000,
    });
  });

  test("is all zero but the limit when untouched", () => {
    expect(result({})).toEqual({
      carryMinor: 0,
      availableMinor: 40_000,
      spentMinor: 0,
      leftMinor: 40_000,
      billsMinor: 0,
      forecastMinor: 0,
    });
  });
});

describe("the forecast", () => {
  test("is spent plus bills on the last day", () => {
    expect(
      result({
        spends: daily("2026-12-01", "2026-12-31", 500),
        bills: [{ date: "2026-12-31", amountMinor: 2_000, categoryId: FOOD }],
        today: "2026-12-31",
      }).forecastMinor,
    ).toBe(31 * 500 + 2_000);
  });

  test("includes the bills still to come", () => {
    const bill = { date: "2026-12-20", amountMinor: 3_000, categoryId: FOOD };
    const spends = daily("2026-12-01", "2026-12-10", 500);
    expect(result({ spends, bills: [bill] }).forecastMinor).toBe(
      result({ spends }).forecastMinor + 3_000,
    );
  });

  test("does not extrapolate one payment over a quarter of the limit", () => {
    expect(
      result({ spends: [spend("2026-12-05", 10_001)] }).forecastMinor,
    ).toBe(10_001);
  });

  test("does not extrapolate a recurring bill", () => {
    expect(
      result({ spends: [spend("2026-12-05", 5_000, { bill: true })] })
        .forecastMinor,
    ).toBe(5_000);
  });

  test("does extrapolate everyday spending", () => {
    expect(
      result({ spends: daily("2026-12-01", "2026-12-10", 500) }).forecastMinor,
    ).toBeGreaterThan(5_000);
  });

  test("follows a steady pace to about pace times days", () => {
    const forecast = result({
      spends: daily("2026-09-01", "2026-12-10", 1_000),
      since: "2026-09-01",
    }).forecastMinor;
    expect(Math.abs(forecast - 31_000)).toBeLessThanOrEqual(1_550);
  });

  test("follows this month's pace alone without history", () => {
    const thisMonth = daily("2026-12-01", "2026-12-10", 1_000);
    const forecast = result({ spends: thisMonth }).forecastMinor;
    expect(Math.abs(forecast - 31_000)).toBeLessThanOrEqual(1_550);
    expect(
      result({
        spends: [...daily("2026-09-01", "2026-11-30", 5_000), ...thisMonth],
      }).forecastMinor,
    ).toBe(forecast);
  });

  test("looks no further back than three months", () => {
    const recent = daily("2026-09-01", "2026-12-10", 1_000);
    const forecast = result({
      spends: recent,
      since: "2026-06-01",
    }).forecastMinor;
    expect(
      result({
        spends: [...daily("2026-06-01", "2026-08-31", 5_000), ...recent],
        since: "2026-06-01",
      }).forecastMinor,
    ).toBe(forecast);
  });

  test("is never below spent plus bills when nothing is refunded", () => {
    let state = 5;
    const pick = (below: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((state / 2 ** 32) * below);
    };
    const day = (number: number) => String(number).padStart(2, "0");
    for (let round = 0; round < 300; round++) {
      const today = 1 + pick(31);
      const spends = Array.from({ length: pick(25) }, () => {
        const monthNumber = 9 + pick(4);
        const last = monthNumber === 12 ? today : 30;
        return spend(
          `2026-${day(monthNumber)}-${day(1 + pick(last))}`,
          1 + pick(15_000),
          { bill: pick(5) === 0, categoryId: pick(4) === 0 ? "travel" : FOOD },
        );
      });
      const bills = Array.from({ length: pick(3) }, () => ({
        date: `2026-12-${day(today + pick(32 - today))}`,
        amountMinor: 1 + pick(8_000),
        categoryId: FOOD,
      }));
      const outcome = result({
        spends,
        bills,
        today: `2026-12-${day(today)}`,
        since: pick(2) === 0 ? null : "2026-09-01",
      });
      const hint = JSON.stringify({ today, spends, bills, outcome });
      const floor = outcome.spentMinor + outcome.billsMinor;
      expect(outcome.forecastMinor, hint).toBeGreaterThanOrEqual(floor);
      if (today === 31) expect(outcome.forecastMinor, hint).toBe(floor);
      expect(Number.isInteger(outcome.forecastMinor), hint).toBe(true);
    }
  });
});

describe("roundLimit", () => {
  test.each([
    [0, 500],
    [1, 500],
    [500, 500],
    [501, 1_000],
    [9_500, 9_500],
    [9_501, 10_000],
    [10_000, 10_000],
    [10_001, 11_000],
    [99_000, 99_000],
    [99_001, 100_000],
    [100_000, 100_000],
    [100_001, 105_000],
    [105_000, 105_000],
  ])("rounds %i up to %i", (minor, expected) => {
    expect(roundLimit(minor)).toBe(expected);
  });
});

describe("perDay", () => {
  const spread = (leftMinor: number, billsMinor: number, today: string) =>
    perDay({ leftMinor, billsMinor, today, end: "2026-12-31" });

  test("spreads what is left after bills over the days, today included", () => {
    expect(spread(10_000, 1_000, "2026-12-28")).toBe(2_250);
  });

  test("gives it all on the last day", () => {
    expect(spread(10_000, 1_000, "2026-12-31")).toBe(9_000);
  });

  test("rounds down", () => {
    expect(spread(1_000, 0, "2026-12-29")).toBe(333);
  });

  test("is never negative", () => {
    expect(spread(1_000, 5_000, "2026-12-20")).toBe(0);
    expect(spread(-4_000, 0, "2026-12-20")).toBe(0);
  });
});
