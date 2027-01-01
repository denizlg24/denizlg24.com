import { describe, expect, test } from "bun:test";
import { shopKey } from "./identity";
import {
  findRecurring,
  matchOccurrences,
  nextDate,
  occurrences,
  type PaymentLike,
  type Rule,
  usualAmount,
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

  describe("a payment already tied to the rule", () => {
    const tied = (
      payment: PaymentLike,
      recurringId: string | null = "rule-1",
    ) => ({
      ...payment,
      recurringId,
    });

    test.each([-30_000, -500, -13_501])("settles it at %i", (amountMinor) => {
      const payment = tied(paid("2026-12-15", amountMinor));
      expect(paidIdFor(payment)).toBe(payment.id);
    });

    test("still has to fit in every other way", () => {
      const far = -30_000;
      for (const payment of [
        paid("2026-12-15", 30_000),
        paid("2026-12-07", far),
        paid("2026-12-23", far),
        paid("2026-12-15", far, "SPOTIFY"),
        { ...paid("2026-12-15", far), currency: "DKK" },
      ]) {
        expect(paidIdFor(tied(payment))).toBeNull();
      }
    });

    test.each(["rule-2", null])("to %p instead needs a near amount", (id) => {
      expect(paidIdFor(tied(paid("2026-12-15", -13_501), id))).toBeNull();
      const near = tied(paid("2026-12-15", -13_500), id);
      expect(paidIdFor(near)).toBe(near.id);
    });

    test("settles only one occurrence", () => {
      const found = matchOccurrences({
        rules: [rule({ cadence: "weekly", anchorDate: "2026-12-01" })],
        payments: [tied(paid("2026-12-08", -30_000))],
        ...december,
      });
      expect(found.length).toBe(5);
      expect(found.filter((item) => item.paid)).toHaveLength(1);
    });
  });

  test("is not settled by another shop paid through the same service", () => {
    const spotify = { name: "Spotify", shopKey: shopKey("PAYPAL SPOTIFY") };
    expect(
      paidIdFor(paid("2026-12-15", -10_000, "PAYPAL EBAY"), spotify),
    ).toBeNull();
    const direct = paid("2026-12-15", -10_000, "SPOTIFY");
    expect(paidIdFor(direct, spotify)).toBe(direct.id);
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

describe("usualAmount", () => {
  test("is the only amount there is", () => {
    expect(usualAmount([1_099])).toBe(1_099);
  });

  test("is a steady price", () => {
    expect(usualAmount([1_099, 1_099])).toBe(1_099);
    expect(usualAmount(Array.from({ length: 9 }, () => 1_099))).toBe(1_099);
  });

  test.each([
    ["rises", [1_299, 1_299, 1_299, 1_599], 1_599],
    ["rises after only two", [1_000, 1_000, 1_200], 1_200],
    ["rises by 35%", [1_000, 1_000, 1_000, 1_350], 1_350],
    ["falls", [1_000, 1_000, 1_000, 800], 800],
    ["falls by 35%", [1_000, 1_000, 1_000, 650], 650],
  ])("is the new price when a steady one %s", (_, amounts, expected) => {
    expect(usualAmount(amounts)).toBe(expected);
  });

  test.each([
    ["a double salary", [185_000, 185_000, 185_000, 370_000], 185_000],
    ["one after only two", [185_000, 185_000, 370_000], 185_000],
    ["one just past 35%", [1_000, 1_000, 1_000, 1_351], 1_000],
    ["a far smaller one", [1_000, 1_000, 1_000, 200], 1_000],
  ])("stays at the steady price after %s", (_, amounts, expected) => {
    expect(usualAmount(amounts)).toBe(expected);
  });

  test("averages a salary that differs every time", () => {
    // (2000 + 2200 + 1900 + 2150) / 4 = 2062.50
    expect(usualAmount([200_000, 220_000, 190_000, 215_000])).toBe(206_250);
    expect(usualAmount([1_000, 1_200])).toBe(1_100);
  });

  test("rounds the average to the nearest cent", () => {
    // 3310 / 3 = 1103.33 and 3311 / 3 = 1103.67
    expect(usualAmount([1_000, 1_100, 1_210])).toBe(1_103);
    expect(usualAmount([1_000, 1_100, 1_211])).toBe(1_104);
  });

  test("leaves a bonus month out of the average", () => {
    // The same four as above, so the same 2062.50.
    expect(usualAmount([200_000, 220_000, 410_000, 190_000, 215_000])).toBe(
      206_250,
    );
    expect(usualAmount([200_000, 220_000, 190_000, 410_000, 215_000])).toBe(
      206_250,
    );
  });

  test("is the steady price again after a bonus month", () => {
    expect(usualAmount([185_000, 185_000, 370_000, 185_000])).toBe(185_000);
    expect(usualAmount([185_000, 185_000, 370_000, 185_000, 185_000])).toBe(
      185_000,
    );
  });

  test("looks at the last six only", () => {
    // 6540 / 6; the two old ones would be near enough to count.
    const recent = [1_000, 1_100, 1_210, 1_050, 1_160, 1_020];
    expect(usualAmount(recent)).toBe(1_090);
    expect(usualAmount([1_400, 1_400, ...recent])).toBe(1_090);
  });

  test("is the latest when each is within 5% of its neighbour", () => {
    expect(usualAmount([1_000, 1_040])).toBe(1_040);
    expect(usualAmount([1_000, 1_050])).toBe(1_050);
    expect(usualAmount([1_000, 950])).toBe(950);
    expect(usualAmount([1_000, 1_040, 1_080])).toBe(1_080);
  });

  test.each([
    ["a rise", [1_000, 1_000, 1_200, 1_200], 1_200],
    ["a rise after one", [1_000, 1_200, 1_200], 1_200],
    ["a fall", [1_000, 1_000, 800, 800], 800],
    ["a rise of 35%", [1_000, 1_000, 1_350, 1_350], 1_350],
  ])("is the new price once %s has held", (_, amounts, expected) => {
    expect(usualAmount(amounts)).toBe(expected);
  });

  test("forgets a change from before the last six", () => {
    expect(usualAmount([900, 1_000, 1_000, 1_000, 1_000, 1_200, 1_200])).toBe(
      1_200,
    );
  });

  test("averages amounts that changed more than once, even if the last two are close", () => {
    // (1500 + 1700 + 2000 + 2050) / 4 = 1812.50
    expect(usualAmount([150_000, 170_000, 200_000, 205_000])).toBe(181_250);
    // (10 + 12 + 10 + 10.20) / 4 = 10.55
    expect(usualAmount([1_000, 1_200, 1_000, 1_020])).toBe(1_055);
    // The same four with a bonus month among them.
    expect(usualAmount([150_000, 170_000, 400_000, 200_000, 205_000])).toBe(
      181_250,
    );
  });

  test("is the average just past 5%", () => {
    expect(usualAmount([1_000, 1_052])).toBe(1_026);
  });

  test("is a whole number between the recent least and most, and leaves its input alone", () => {
    let state = 11;
    const pick = (below: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((state / 2 ** 32) * below);
    };
    for (let round = 0; round < 500; round++) {
      const spread = [2, 40, 5_000][pick(3)] ?? 2;
      const amounts = Array.from(
        { length: 1 + pick(10) },
        () => 1_000 + pick(spread),
      );
      const before = [...amounts];
      const usual = usualAmount(amounts);
      const recent = before.slice(-6);
      const hint = JSON.stringify({ before, usual });
      expect(Number.isInteger(usual), hint).toBe(true);
      expect(usual, hint).toBeGreaterThanOrEqual(Math.min(...recent));
      expect(usual, hint).toBeLessThanOrEqual(Math.max(...recent));
      expect(amounts).toEqual(before);
    }
  });
});

test("the same merchant charging a different account leaves the bill open", () => {
  const date = "2026-03-15";
  const matched = matchOccurrences({
    rules: [rule({ accountId: "other" })],
    payments: [paid(date, -10000)],
    from: date,
    to: date,
  });
  expect(matched[0]?.paid).toBeNull();
});
