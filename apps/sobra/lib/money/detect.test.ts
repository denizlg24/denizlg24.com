import { describe, expect, test } from "bun:test";
import {
  type Candidate,
  detectedRule,
  recurringCandidates,
  type Verdict,
} from "./detect";
import type { PaymentLike } from "./recurring";

const TODAY = "2026-12-28";

let serial = 0;

function paid(
  date: string,
  amountMinor = -1_000,
  overrides: Partial<PaymentLike> = {},
): PaymentLike {
  return {
    id: `payment-${++serial}`,
    accountId: "main",
    date,
    amountMinor,
    currency: "EUR",
    shopKey: "netflix",
    shop: "Netflix",
    ...overrides,
  };
}

const series = (
  dates: readonly string[],
  amountMinor = -1_000,
  overrides: Partial<PaymentLike> = {},
) => dates.map((date) => paid(date, amountMinor, overrides));

function daysAgo(days: number): string {
  return new Date(Date.parse(TODAY) - days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

const MONTHLY = ["2026-09-10", "2026-10-10", "2026-11-10", "2026-12-10"];
const WEEKLY = ["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22"];
const QUARTERLY = ["2026-03-10", "2026-06-10", "2026-09-10", "2026-12-10"];
const YEARLY = ["2024-12-10", "2025-12-10", "2026-12-10"];

describe("recurringCandidates", () => {
  const datesOf = (candidates: readonly Candidate[]) =>
    candidates.map(({ payments }) => payments.map(({ date }) => date));

  test("groups a shop's payments oldest first, whatever the order given", () => {
    const payments = series(MONTHLY);
    const [a, b, c, d] = payments;
    for (const given of [payments, payments.toReversed(), [c, a, d, b]]) {
      const candidates = recurringCandidates(
        given.filter((item) => item !== undefined),
        TODAY,
      );
      expect(candidates).toHaveLength(1);
      expect(candidates[0]?.payments).toEqual(payments);
    }
  });

  test.each([
    ["account", { accountId: "savings" }],
    ["shop", { shopKey: "spotify", shop: "Spotify" }],
    ["currency", { currency: "DKK" }],
  ])("keeps another %s in its own group", (_, overrides) => {
    const mine = series(MONTHLY);
    const other = series(MONTHLY, -1_000, overrides);
    const candidates = recurringCandidates([...mine, ...other], TODAY);
    expect(candidates).toHaveLength(2);
    expect(new Set(candidates.map(({ id }) => id)).size).toBe(2);
    const groups = candidates.map(({ payments }) => payments);
    expect(groups).toContainEqual(mine);
    expect(groups).toContainEqual(other);
  });

  test("keeps refunds apart from purchases", () => {
    const bought = series(MONTHLY);
    const refund = paid("2026-12-12", 1_000);
    const candidates = recurringCandidates([...bought, refund], TODAY);
    expect(candidates.map(({ payments }) => payments)).toEqual([
      bought,
      [refund],
    ]);
    expect(new Set(candidates.map(({ id }) => id)).size).toBe(2);
  });

  test("does not mix up names that only run together the same", () => {
    const candidates = recurringCandidates(
      [
        ["a b", "c"],
        ["a", "b c"],
        ["a:b", "c"],
        ["a", "b:c"],
        ["a|b", "c"],
        ["a", "b|c"],
      ].flatMap(([accountId, shopKey]) =>
        series(MONTHLY, -1_000, { accountId, shopKey }),
      ),
      TODAY,
    );
    expect(candidates).toHaveLength(6);
    expect(new Set(candidates.map(({ id }) => id)).size).toBe(6);
  });

  test("includes a party paid once only in the last 40 days", () => {
    for (const [ago, expected] of [
      [0, 1],
      [39, 1],
      [41, 0],
      [300, 0],
    ] as const) {
      expect(recurringCandidates([paid(daysAgo(ago))], TODAY)).toHaveLength(
        expected,
      );
    }
  });

  test("includes two payments, however old", () => {
    expect(
      datesOf(recurringCandidates(series(["2024-01-05", "2025-01-05"]), TODAY)),
    ).toEqual([["2024-01-05", "2025-01-05"]]);
  });

  test("unless they are less than 5 days apart", () => {
    for (const [second, expected] of [
      ["2026-12-10", 0],
      ["2026-12-11", 0],
      ["2026-12-14", 0],
      ["2026-12-15", 1],
    ] as const) {
      expect(
        recurringCandidates(series(["2026-12-10", second]), TODAY),
      ).toHaveLength(expected);
    }
  });

  test("leaves out everyday shops, typically less than 5 days apart", () => {
    const every = (gap: number, count: number) =>
      series(
        Array.from({ length: count }, (_, index) =>
          daysAgo((count - 1 - index) * gap),
        ),
      );
    expect(recurringCandidates(every(0, 3), TODAY)).toEqual([]);
    expect(recurringCandidates(every(1, 20), TODAY)).toEqual([]);
    expect(recurringCandidates(every(4, 3), TODAY)).toEqual([]);
    expect(recurringCandidates(every(5, 3), TODAY)).toHaveLength(1);
    expect(recurringCandidates(every(7, 10), TODAY)).toHaveLength(1);
  });

  test("judges by the typical gap, not by one odd one", () => {
    const coffeeWithHoliday = [90, 89, 87, 86, 20, 19, 17, 16, 14].map(daysAgo);
    expect(recurringCandidates(series(coffeeWithHoliday), TODAY)).toEqual([]);
    const billPaidTwice = [...MONTHLY, "2026-12-11"];
    expect(recurringCandidates(series(billPaidTwice), TODAY)).toHaveLength(1);
  });

  test("does not mind amounts that vary", () => {
    const payments = MONTHLY.map((date, index) =>
      paid(date, -1_000 * (index * 7 + 1)),
    );
    expect(recurringCandidates(payments, TODAY)).toHaveLength(1);
  });

  test("ignores payments of nothing", () => {
    const old = paid("2026-01-10");
    const nothing = paid(daysAgo(1), 0);
    expect(recurringCandidates([nothing], TODAY)).toEqual([]);
    expect(recurringCandidates([old, nothing], TODAY)).toEqual([]);
    const bills = series(MONTHLY);
    expect(
      recurringCandidates([...bills, nothing], TODAY).map(
        ({ payments }) => payments,
      ),
    ).toEqual([bills]);
  });

  test("gives at most 120 groups, those with most payments first", () => {
    const shop = (index: number) => ({ shopKey: `shop-${index}` });
    const pairs = Array.from({ length: 125 }, (_, index) =>
      series(["2026-11-10", "2026-12-10"], -1_000, shop(index)),
    ).flat();
    const threes = [200, 201, 202].flatMap((index) =>
      series(MONTHLY.slice(1), -1_000, shop(index)),
    );
    const four = series(MONTHLY, -1_000, shop(300));
    const candidates = recurringCandidates(
      [...pairs, ...threes, ...four],
      TODAY,
    );
    expect(candidates).toHaveLength(120);
    expect(
      candidates.slice(0, 5).map(({ payments }) => payments.length),
    ).toEqual([4, 3, 3, 3, 2]);
    expect(new Set(candidates.map(({ id }) => id)).size).toBe(120);
    expect(recurringCandidates(pairs.slice(0, 240), TODAY)).toHaveLength(120);
  });

  test("gives nothing for nothing", () => {
    expect(recurringCandidates([], TODAY)).toEqual([]);
  });

  test("leaves its input alone", () => {
    const payments = [
      ...series(MONTHLY),
      paid("2026-12-12", 1_000),
    ].toReversed();
    const before = structuredClone(payments);
    recurringCandidates(Object.freeze(payments), TODAY);
    expect(payments).toEqual(before);
  });
});

describe("detectedRule", () => {
  const verdict = (overrides: Partial<Verdict> = {}): Verdict => ({
    name: "Netflix",
    cadence: "monthly",
    salary: false,
    ...overrides,
  });
  const detect = (
    payments: PaymentLike[],
    overrides: Partial<Verdict> = {},
    today = TODAY,
  ) => detectedRule({ id: "c-1", payments }, verdict(overrides), today);

  test("describes a bill from its payments and the verdict", () => {
    const payments = series(MONTHLY, -1_299, {
      accountId: "joint",
      currency: "DKK",
      shopKey: "netflix com",
      shop: "Netflix.com",
    });
    expect(detect(payments, { name: "Netflix family" })).toEqual({
      accountId: "joint",
      shopKey: "netflix com",
      name: "Netflix family",
      direction: "out",
      amountMinor: 1_299,
      currency: "DKK",
      cadence: "monthly",
      anchorDate: "2026-09-10",
      sure: false,
      salary: false,
    });
  });

  test("describes money coming in", () => {
    expect(detect(series(MONTHLY, 185_000))).toMatchObject({
      direction: "in",
      amountMinor: 185_000,
    });
  });

  test("expects what is usual, not the last or the average", () => {
    const of = (amounts: number[]) =>
      detect(MONTHLY.map((date, index) => paid(date, amounts[index])))
        ?.amountMinor;
    expect(of([185_000, 185_000, 185_000, 370_000])).toBe(185_000);
    expect(of([-1_299, -1_299, -1_299, -1_599])).toBe(1_599);
    expect(of([-200_000, -220_000, -190_000, -215_000])).toBe(206_250);
  });

  test("is a salary only when told so, coming in, and monthly", () => {
    const salary = (
      payments: PaymentLike[],
      overrides: Partial<Verdict> = {},
    ) => detect(payments, { salary: true, ...overrides })?.salary;
    expect(salary(series(MONTHLY, 185_000))).toBe(true);
    expect(salary(series(MONTHLY, 185_000), { salary: false })).toBe(false);
    expect(salary(series(MONTHLY, -185_000))).toBe(false);
    expect(salary(series(WEEKLY, 45_000), { cadence: "weekly" })).toBe(false);
    expect(salary(series(YEARLY, 45_000), { cadence: "yearly" })).toBe(false);
  });

  describe("the name", () => {
    const nameOf = (name: string, shop = "Netflix") =>
      detect(
        [
          ...series(MONTHLY.slice(0, 3), -1_000, { shop: "Old name" }),
          paid("2026-12-10", -1_000, { shop }),
        ],
        { name },
      )?.name;

    test("is trimmed", () => {
      expect(nameOf("  Netflix family \n")).toBe("Netflix family");
    });

    test.each(["", "   ", "\t\n"])(
      "falls back to the latest shop for %p",
      (name) => {
        expect(nameOf(name, "New name")).toBe("New name");
      },
    );

    test("is trimmed when it is the shop's", () => {
      expect(nameOf("", "  New name ")).toBe("New name");
    });

    test("is 60 characters at most", () => {
      const full = "a".repeat(60);
      expect(nameOf(full)).toBe(full);
      expect(nameOf(`${full}b`)).toBe(full);
    });

    test("is 60 characters at most when it is the shop's", () => {
      expect(nameOf("", `${"a".repeat(60)}b`)).toBe("a".repeat(60));
    });

    test("does not end in a space where it was cut", () => {
      expect(nameOf(`${"a".repeat(59)} ${"b".repeat(20)}`)).toBe(
        "a".repeat(59),
      );
    });
  });

  describe("the rhythm", () => {
    const rhythms = {
      weekly: WEEKLY,
      monthly: MONTHLY,
      quarterly: QUARTERLY,
      yearly: YEARLY,
    };
    const cadences = ["weekly", "monthly", "quarterly", "yearly"] as const;

    test.each(cadences)("%s payments are only that", (actual) => {
      expect(
        cadences.filter((cadence) =>
          detect(series(rhythms[actual]), { cadence }),
        ),
      ).toEqual([actual]);
    });

    test("may be judged from two payments", () => {
      const two = series(MONTHLY.slice(2));
      expect(detect(two)).not.toBeNull();
      expect(detect(two, { cadence: "weekly" })).toBeNull();
      expect(detect(two, { cadence: "yearly" })).toBeNull();
    });

    test("may drift by a few days", () => {
      expect(
        detect(
          series(["2026-09-01", "2026-10-03", "2026-10-30", "2026-12-02"]),
        ),
      ).not.toBeNull();
      expect(
        detect(
          series(["2026-12-01", "2026-12-07", "2026-12-15", "2026-12-22"]),
          {
            cadence: "weekly",
          },
        ),
      ).not.toBeNull();
      expect(
        detect(series(["2024-12-10", "2025-12-14", "2026-12-08"]), {
          cadence: "yearly",
        }),
      ).not.toBeNull();
    });

    test("may have one odd gap", () => {
      const missed = [
        "2026-06-10",
        "2026-07-10",
        "2026-09-10",
        "2026-10-10",
        "2026-11-10",
        "2026-12-10",
      ];
      const extra = [
        "2026-08-10",
        "2026-09-10",
        "2026-09-14",
        "2026-10-10",
        "2026-11-10",
        "2026-12-10",
      ];
      expect(detect(series(missed))).not.toBeNull();
      expect(detect(series(extra))).not.toBeNull();
    });

    test("must keep to the calendar it would follow", () => {
      expect(
        detect(series(["2026-10-01", "2026-11-09", "2026-12-18"])),
      ).toBeNull();
    });

    test("is lost when half of the payments fall away from it", () => {
      const halfOff = ["2026-09-10", "2026-10-10", "2026-11-20", "2026-12-20"];
      const oneOff = ["2026-09-10", "2026-10-20", "2026-11-10", "2026-12-10"];
      expect(detect(series(halfOff))).toBeNull();
      expect(detect(series(oneOff))).not.toBeNull();
    });

    test("fits a salary a day to four around its date, a skipped month and a bonus", () => {
      const around = [
        "2026-07-28",
        "2026-08-27",
        "2026-09-25",
        "2026-10-30",
        "2026-11-27",
        "2026-12-24",
      ];
      const salary = { salary: true };
      expect(detect(series(around, 185_000), salary)).toMatchObject({
        salary: true,
        amountMinor: 185_000,
        anchorDate: "2026-07-28",
      });
      const skipped = around.filter((date) => date !== "2026-09-25");
      expect(detect(series(skipped, 185_000), salary)).not.toBeNull();
      const bonus = around.map((date) =>
        paid(date, date === "2026-11-27" ? 370_000 : 185_000),
      );
      expect(detect(bonus, salary)).not.toBeNull();
    });

    test("on the 31st keeps to the ends of shorter months", () => {
      expect(
        detect(
          series(["2026-08-31", "2026-09-30", "2026-10-31", "2026-11-30"]),
        ),
      ).not.toBeNull();
    });

    test.each(cadences)("of one payment is whatever is said: %s", (cadence) => {
      expect(detect([paid("2026-12-20", -4_500)], { cadence })).toMatchObject({
        cadence,
        amountMinor: 4_500,
        anchorDate: "2026-12-20",
      });
    });
  });

  test.each([
    ["weekly", "2026-12-16", "2026-12-10"],
    ["monthly", "2026-11-05", "2026-09-28"],
    ["quarterly", "2026-08-01", "2026-05-20"],
    ["yearly", "2025-06-01", "2024-11-20"],
  ] as const)(
    "a %s one last paid %s still runs, %s has stopped",
    (cadence, runs, stopped) => {
      expect(detect([paid(runs)], { cadence })).not.toBeNull();
      expect(detect([paid(stopped)], { cadence })).toBeNull();
    },
  );

  test("a steady bill that stopped three months ago is none", () => {
    const payments = series(["2026-07-28", "2026-08-28", "2026-09-28"]);
    expect(detect(payments)).toBeNull();
    expect(detect(payments, {}, "2026-10-28")).not.toBeNull();
  });

  test("no payments make no rule", () => {
    expect(detect([])).toBeNull();
  });
});

test("a year of ordinary spending yields the bills and the salary", () => {
  const months = Array.from(
    { length: 12 },
    (_, index) => `2026-${String(index + 1).padStart(2, "0")}`,
  );
  const as = (shopKey: string) => ({ shopKey, shop: shopKey });
  const pay = months.map((month, index) =>
    paid(`${month}-27`, index === 11 ? 370_000 : 185_000, as("acme")),
  );
  const rent = months.map((month) => paid(`${month}-01`, -65_000, as("rent")));
  const coffee = Array.from({ length: 100 }, (_, index) =>
    paid(daysAgo(index * 2), -150 - index, as("coffee")),
  );
  const candidates = recurringCandidates([...coffee, ...rent, ...pay], TODAY);
  const rules = candidates.map((candidate) =>
    detectedRule(
      candidate,
      { name: "", cadence: "monthly", salary: true },
      TODAY,
    ),
  );
  expect(
    rules
      .map((rule) => [
        rule?.name,
        rule?.direction,
        rule?.amountMinor,
        rule?.salary,
      ])
      .sort(),
  ).toEqual([
    ["acme", "in", 185_000, true],
    ["rent", "out", 65_000, false],
  ]);
});
