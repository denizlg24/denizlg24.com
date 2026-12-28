import { describe, expect, test } from "bun:test";
import { shopKey } from "./identity";
import {
  findRecurring,
  matchOccurrences,
  nextDate,
  occurrences,
  type PaymentLike,
  type Rule,
} from "./recurring";

function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: "rule-1",
    name: "Netflix",
    direction: "out",
    amountMinor: 10_000,
    currency: "EUR",
    cadence: "monthly",
    anchorDate: "2026-01-15",
    endDate: null,
    shopKey: shopKey("NETFLIX"),
    ...overrides,
  };
}

let serial = 0;

function paid(
  date: string,
  amountMinor: number,
  shop = "NETFLIX",
): PaymentLike {
  return {
    id: `payment-${++serial}`,
    accountId: "main",
    date,
    amountMinor,
    currency: "EUR",
    shopKey: shopKey(shop),
    shop,
  };
}

describe("occurrences", () => {
  test("come weekly, with both ends included", () => {
    expect(
      occurrences(
        { cadence: "weekly", anchorDate: "2026-12-01", endDate: null },
        "2026-12-08",
        "2026-12-22",
      ),
    ).toEqual(["2026-12-08", "2026-12-15", "2026-12-22"]);
  });

  test("hold the 31st to shorter months and return to it", () => {
    expect(
      occurrences(
        { cadence: "monthly", anchorDate: "2026-01-31", endDate: null },
        "2026-01-01",
        "2026-05-31",
      ),
    ).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
    ]);
  });

  test("come quarterly and yearly", () => {
    expect(
      occurrences(
        { cadence: "quarterly", anchorDate: "2026-01-31", endDate: null },
        "2026-01-01",
        "2026-12-31",
      ),
    ).toEqual(["2026-01-31", "2026-04-30", "2026-07-31", "2026-10-31"]);
    expect(
      occurrences(
        { cadence: "yearly", anchorDate: "2024-03-10", endDate: null },
        "2025-01-01",
        "2027-03-09",
      ),
    ).toEqual(["2025-03-10", "2026-03-10"]);
  });

  test("never fall before the anchor", () => {
    expect(
      occurrences(
        { cadence: "monthly", anchorDate: "2026-03-05", endDate: null },
        "2026-01-01",
        "2026-04-30",
      ),
    ).toEqual(["2026-03-05", "2026-04-05"]);
  });

  test("stop at the end date", () => {
    expect(
      occurrences(
        { cadence: "monthly", anchorDate: "2026-01-15", endDate: "2026-03-20" },
        "2026-01-01",
        "2026-12-31",
      ),
    ).toEqual(["2026-01-15", "2026-02-15", "2026-03-15"]);
  });

  test("are none in a span between two of them", () => {
    expect(
      occurrences(
        { cadence: "monthly", anchorDate: "2026-01-15", endDate: null },
        "2026-02-16",
        "2026-03-14",
      ),
    ).toEqual([]);
  });
});

describe("nextDate", () => {
  const monthly = {
    cadence: "monthly",
    anchorDate: "2026-01-31",
    endDate: null,
  } as const;

  test("is strictly after today", () => {
    expect(nextDate(monthly, "2026-02-27")).toBe("2026-02-28");
    expect(nextDate(monthly, "2026-02-28")).toBe("2026-03-31");
  });

  test("is the anchor while that is still to come", () => {
    expect(nextDate(monthly, "2025-06-01")).toBe("2026-01-31");
  });

  test("finds a yearly date almost a year away", () => {
    expect(
      nextDate(
        { cadence: "yearly", anchorDate: "2020-12-28", endDate: null },
        "2026-12-28",
      ),
    ).toBe("2027-12-28");
  });

  test("is null once ended", () => {
    const ended = { ...monthly, endDate: "2026-03-15" };
    expect(nextDate(ended, "2026-02-01")).toBe("2026-02-28");
    expect(nextDate(ended, "2026-02-28")).toBeNull();
    expect(nextDate(ended, "2026-06-01")).toBeNull();
  });
});

describe("matchOccurrences", () => {
  const december = { from: "2026-12-01", to: "2026-12-31" };
  const paidIdFor = (payment: PaymentLike, overrides: Partial<Rule> = {}) => {
    const found = matchOccurrences({
      rules: [rule(overrides)],
      payments: [payment],
      ...december,
    });
    expect(found.map(({ date }) => date)).toEqual(["2026-12-15"]);
    return found[0]?.paid?.id ?? null;
  };

  test("leaves an unpaid occurrence with null", () => {
    expect(
      matchOccurrences({ rules: [rule()], payments: [], ...december }),
    ).toEqual([{ rule: rule(), date: "2026-12-15", paid: null }]);
  });

  test.each([
    ["on the day", "2026-12-15", -10_000],
    ["7 days early", "2026-12-08", -10_000],
    ["7 days late", "2026-12-22", -10_000],
    ["35% dearer", "2026-12-15", -13_500],
    ["35% cheaper", "2026-12-15", -6_500],
  ])("is settled by a payment %s", (_, date, amountMinor) => {
    const payment = paid(date, amountMinor);
    expect(paidIdFor(payment)).toBe(payment.id);
  });

  test.each([
    ["8 days early", paid("2026-12-07", -10_000)],
    ["8 days late", paid("2026-12-23", -10_000)],
    ["more than 35% dearer", paid("2026-12-15", -13_501)],
    ["more than 35% cheaper", paid("2026-12-15", -6_499)],
    ["in the other direction", paid("2026-12-15", 10_000)],
    [
      "in another currency",
      { ...paid("2026-12-15", -10_000), currency: "DKK" },
    ],
    [
      "of the same amount to someone else",
      paid("2026-12-15", -10_000, "SPOTIFY"),
    ],
  ])("is not settled by a payment %s", (_, payment) => {
    expect(paidIdFor(payment)).toBeNull();
  });

  test("without a shop key goes by a word of the rule's name", () => {
    const named = { name: "Netflix family", shopKey: null };
    const right = paid("2026-12-15", -10_000, "NETFLIX AMSTERDAM");
    expect(paidIdFor(right, named)).toBe(right.id);
    expect(paidIdFor(paid("2026-12-15", -10_000, "SPOTIFY"), named)).toBeNull();
  });

  test("settles income with money that came in", () => {
    const salary = paid("2026-12-14", 250_000, "ACME PAYROLL");
    expect(
      paidIdFor(salary, {
        direction: "in",
        amountMinor: 250_000,
        name: "Salary",
        shopKey: shopKey("ACME PAYROLL"),
      }),
    ).toBe(salary.id);
  });

  test("uses one payment for one occurrence", () => {
    const found = matchOccurrences({
      rules: [rule(), rule({ id: "rule-2" })],
      payments: [paid("2026-12-15", -10_000)],
      ...december,
    });
    expect(found).toHaveLength(2);
    expect(found.filter((item) => item.paid)).toHaveLength(1);
  });

  test("lists every rule's occurrences by date, each with its own payment", () => {
    const gym = rule({
      id: "gym",
      name: "Fitness",
      shopKey: shopKey("FITNESS WORLD"),
      cadence: "weekly",
      anchorDate: "2026-12-04",
      amountMinor: 900,
    });
    const payments = [
      paid("2026-12-16", -10_000),
      paid("2026-12-18", -900, "FITNESS WORLD"),
      paid("2026-12-04", -900, "FITNESS WORLD"),
      paid("2026-12-11", -900, "FITNESS WORLD"),
    ];
    const found = matchOccurrences({
      rules: [rule(), gym],
      payments,
      ...december,
    });
    expect(found.map((item) => [item.date, item.paid?.date ?? null])).toEqual([
      ["2026-12-04", "2026-12-04"],
      ["2026-12-11", "2026-12-11"],
      ["2026-12-15", "2026-12-16"],
      ["2026-12-18", "2026-12-18"],
      ["2026-12-25", null],
    ]);
  });
});

describe("findRecurring", () => {
  const today = "2026-12-28";
  const series = (dates: string[], amounts: number[], shop = "NETFLIX") =>
    dates.map((date, index) =>
      paid(date, amounts[index] ?? amounts[0] ?? 0, shop),
    );
  const months = ["2026-10-10", "2026-11-10", "2026-12-10"];
  const weeks = [
    "2026-11-24",
    "2026-12-01",
    "2026-12-08",
    "2026-12-15",
    "2026-12-22",
  ];

  test("finds a monthly bill of unchanged price and is sure of it", () => {
    const found = findRecurring(series(months, [-1_099]), today);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      accountId: "main",
      shopKey: shopKey("NETFLIX"),
      direction: "out",
      amountMinor: 1_099,
      currency: "EUR",
      cadence: "monthly",
      sure: true,
    });
  });

  test("expects the next one a month after the last", () => {
    const [found] = findRecurring(series(months, [-1_099]), today);
    expect(found && nextDate({ ...found, endDate: null }, today)).toBe(
      "2027-01-10",
    );
  });

  test("needs three monthly payments", () => {
    expect(findRecurring(series(months.slice(1), [-1_099]), today)).toEqual([]);
  });

  test("needs five weekly payments and is never sure", () => {
    const found = findRecurring(series(weeks, [-900]), today);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      cadence: "weekly",
      amountMinor: 900,
      sure: false,
    });
    expect(findRecurring(series(weeks.slice(1), [-900]), today)).toEqual([]);
  });

  test("needs two yearly payments", () => {
    const found = findRecurring(
      series(["2025-03-10", "2026-03-10"], [-12_000]),
      today,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ cadence: "yearly", amountMinor: 12_000 });
    expect(findRecurring(series(["2026-03-10"], [-12_000]), today)).toEqual([]);
  });

  test("gives the latest price of a bill that crept up", () => {
    const found = findRecurring(
      series(months, [-1_000, -1_000, -1_100]),
      today,
    );
    expect(found[0]?.amountMinor).toBe(1_100);
  });

  test("finds a salary that moves by less than 30%", () => {
    const found = findRecurring(
      series(months, [200_000, 255_000, 200_000], "ACME PAYROLL"),
      today,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ direction: "in", amountMinor: 200_000 });
  });

  test("ignores a monthly payment whose price jumps about", () => {
    expect(
      findRecurring(series(months, [-1_000, -3_000, -5_500]), today),
    ).toEqual([]);
  });

  test("ignores a supermarket visited weekly at varying amounts", () => {
    const amounts = [-4_510, -8_230, -3_105, -12_040, -1_875];
    expect(findRecurring(series(weeks, amounts, "PINGO DOCE"), today)).toEqual(
      [],
    );
  });

  test("ignores a bill that stopped more than two beats ago", () => {
    const old = ["2026-07-10", "2026-08-10", "2026-09-10"];
    expect(findRecurring(series(old, [-1_099]), today)).toEqual([]);
  });

  test("still finds a bill that has missed only one beat", () => {
    const late = ["2026-09-10", "2026-10-10", "2026-11-10"];
    expect(findRecurring(series(late, [-1_099]), today)).toHaveLength(1);
  });

  test("picks the bills out of ordinary spending, whatever the order", () => {
    const rent = ["2026-10-01", "2026-11-01", "2026-12-01"];
    const all = [
      ...series(weeks, [-4_510, -8_230, -3_105, -12_040, -1_875], "PINGO DOCE"),
      ...series(months, [-1_099]),
      ...series(rent, [-85_000], "IMOBILIARIA SILVA"),
      paid("2026-12-03", -2_499, "WORTEN"),
    ];
    const shops = (rows: PaymentLike[]) =>
      findRecurring(rows, today)
        .map((item) => item.shopKey)
        .sort();
    const expected = [shopKey("NETFLIX"), shopKey("IMOBILIARIA SILVA")].sort();
    expect(shops(all)).toEqual(expected);
    expect(shops(all.toReversed())).toEqual(expected);
  });

  test("finds nothing in nothing", () => {
    expect(findRecurring([], today)).toEqual([]);
  });
});
