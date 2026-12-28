import { describe, expect, test } from "bun:test";
import {
  type Candidate,
  detectedRule,
  recurringCandidates,
  steadyBeat,
  type Verdict,
} from "./detect";
import { matchOccurrences, type PaymentLike } from "./recurring";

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

const apart = (left: string, right: string) =>
  Math.abs(Date.parse(left) - Date.parse(right)) / 86_400_000;

/** The first is off; the other three are a month apart. */
const FIRST_OFF = ["2026-09-14", "2026-10-03", "2026-11-02", "2026-12-03"];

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

    test("needs more than half of the payments on its calendar", () => {
      // No day of the month is within 7 of both the 1st and the 16th.
      const half = ["2026-09-01", "2026-10-01", "2026-11-16", "2026-12-16"];
      expect(detect(series(half))).toBeNull();
      const own = series(["2026-10-10", "2026-11-10", "2026-12-10"]);
      const beside = (dates: string[]) =>
        [...own, ...series(dates, -5_000)].sort((a, b) =>
          a.date.localeCompare(b.date),
        );
      expect(detect(beside(["2026-10-25", "2026-11-25"]))).toMatchObject({
        amountMinor: 1_000,
      });
      expect(
        detect(beside(["2026-10-25", "2026-11-25", "2026-12-25"])),
      ).toBeNull();
    });

    test("is not monthly when the same price comes midway as well", () => {
      const dates = [
        "2026-10-10",
        "2026-10-25",
        "2026-11-10",
        "2026-11-25",
        "2026-12-10",
      ];
      expect(detect(series(dates))).toBeNull();
      const nearly = dates.map((date, index) =>
        paid(date, -1_000 - index * 10),
      );
      expect(detect(nearly)).toBeNull();
    });

    test("needs two payments on it, not two on one beat", () => {
      expect(detect(series(["2026-12-01", "2026-12-14"]))).toBeNull();
    });

    test("needs four payments on it when weekly", () => {
      const weekly = (dates: string[]) =>
        detect(series(dates), { cadence: "weekly" });
      expect(weekly(["2026-12-17", "2026-12-22"])).toBeNull();
      expect(weekly(WEEKLY.slice(-2))).toBeNull();
      expect(weekly(WEEKLY.slice(-3))).toBeNull();
      expect(weekly(WEEKLY)).not.toBeNull();
      // Four in all, but the 18th is on no beat of the other three.
      expect(
        weekly(["2026-12-08", "2026-12-15", "2026-12-18", "2026-12-22"]),
      ).toBeNull();
    });

    test("is not slower than payments that come evenly", () => {
      const every = (gap: number, count: number) =>
        series(
          Array.from({ length: count }, (_, index) =>
            daysAgo(2 + (count - 1 - index) * gap),
          ),
        );
      expect(
        detect(series(["2026-11-28", "2026-12-12", "2026-12-26"])),
      ).toBeNull();
      for (const count of [3, 4, 5, 6, 9, 14]) {
        expect(detect(every(14, count)), `fortnightly ${count}`).toBeNull();
        expect(detect(every(7, count)), `weekly ${count}`).toBeNull();
        expect(
          detect(every(30, count), { cadence: "quarterly" }),
          `monthly ${count}`,
        ).toBeNull();
      }
      expect(detect(every(7, 9), { cadence: "weekly" })).not.toBeNull();
      expect(detect(every(30, 9))).not.toBeNull();
    });

    test("may miss one beat when two gaps speak for it", () => {
      const late = ["2026-09-10", "2026-11-10", "2026-12-10"];
      expect(detect(series(late))).not.toBeNull();
      expect(detect(series(["2026-08-10", ...late]))).not.toBeNull();
      expect(detect(series(["2026-10-10", "2026-12-10"]))).toBeNull();
    });

    test("is not monthly when paid every second month", () => {
      expect(
        detect(
          series(["2026-06-10", "2026-08-10", "2026-10-10", "2026-12-10"]),
        ),
      ).toBeNull();
    });

    test.each([
      ["weekly", 2],
      ["monthly", 7],
      ["quarterly", 10],
      ["yearly", 15],
    ] as const)(
      "anchors a regular %s one within %i days of its first payment",
      (cadence, window) => {
        const payments = series(rhythms[cadence]);
        const anchor = detect(payments, { cadence })?.anchorDate;
        expect(anchor).toBeDefined();
        expect(
          apart(anchor ?? "", payments[0]?.date ?? ""),
        ).toBeLessThanOrEqual(window);
      },
    );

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
      const rule = detect(series(around, 185_000), salary);
      expect(rule).toMatchObject({ salary: true, amountMinor: 185_000 });
      expect(apart(rule?.anchorDate ?? "", "2026-07-28")).toBeLessThanOrEqual(
        7,
      );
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

  describe("a bill with other charges beside it", () => {
    /** The dates of the payments this rule would settle. */
    const settled = (
      payments: PaymentLike[],
      overrides: Partial<Verdict> = {},
    ) => {
      const found = detect(payments, overrides);
      if (!found) return null;
      return matchOccurrences({
        rules: [{ ...found, id: "rule-1", endDate: null }],
        payments,
        from: "2023-01-01",
        to: "2026-12-31",
      }).flatMap(({ paid: payment }) => (payment ? [payment.date] : []));
    };

    test("is found when only the first payment is off", () => {
      const dates = settled(series(FIRST_OFF, -1_299));
      expect(dates).toEqual(expect.arrayContaining(FIRST_OFF.slice(1)));
    });

    test("is found among them, at its own price", () => {
      const payments = [
        paid("2026-10-19", -39_720),
        paid("2026-10-20", -19_151),
        paid("2026-11-05", -8_991),
        paid("2026-11-19", -79_435),
        paid("2026-12-19", -79_430),
      ];
      expect(detect(payments)).toMatchObject({
        amountMinor: 79_430,
        direction: "out",
        cadence: "monthly",
      });
      expect(settled(payments)).toEqual(
        expect.arrayContaining(["2026-11-19", "2026-12-19"]),
      );
    });

    test("is found when an equal charge came days before it began", () => {
      expect(
        detect(series(["2026-10-27", "2026-11-02", "2026-12-01"], -109_800)),
      ).toMatchObject({ amountMinor: 109_800 });
    });

    test("takes its price from its own payments only", () => {
      const beside = [paid("2026-11-25", -5_000), paid("2026-12-25", -5_000)];
      const withBeside = (own: PaymentLike[]) =>
        [...own, ...beside].sort((a, b) => a.date.localeCompare(b.date));
      expect(detect(withBeside(series(MONTHLY)))?.amountMinor).toBe(1_000);
      const varying = MONTHLY.map((date, index) =>
        paid(date, [-200_000, -220_000, -190_000, -215_000][index]),
      );
      expect(detect(withBeside(varying))?.amountMinor).toBe(206_250);
    });

    test.each([
      ["nearer to the day than", ["2026-12-10", "2026-12-12"]],
      ["just after", ["2026-12-12", "2026-12-10"]],
      ["just before", ["2026-12-08", "2026-12-10"]],
    ])("is told by its amount from a charge %s it", (_, [other, own]) => {
      const payments = [
        paid("2026-11-10", -1_000),
        paid(other ?? "", -5_000),
        paid(own ?? "", -1_000),
      ].sort((a, b) => a.date.localeCompare(b.date));
      expect(detect(payments)?.amountMinor).toBe(1_000);
      expect(settled(payments)).toEqual(["2026-11-10", own ?? ""]);
    });

    test("is told by its amount every month, not only the last", () => {
      const payments = [
        paid("2026-09-10", -5_000),
        paid("2026-09-12", -1_000),
        paid("2026-10-10", -1_000),
        paid("2026-11-10", -5_000),
        paid("2026-11-12", -1_000),
        paid("2026-12-10", -1_000),
        paid("2026-12-12", -5_000),
      ];
      expect(detect(payments)?.amountMinor).toBe(1_000);
    });

    test("is found when weekly too", () => {
      const dates = [...WEEKLY, "2026-12-11"].sort();
      expect(settled(series(dates), { cadence: "weekly" })).toEqual(
        expect.arrayContaining(WEEKLY),
      );
    });

    test("has stopped when its own payments have, whatever came later", () => {
      const own = ["2026-07-10", "2026-08-10", "2026-09-10"];
      expect(detect(series([...own, "2026-12-25"]))).toBeNull();
      expect(
        detect(series([...own, "2026-10-25"]), {}, "2026-10-28"),
      ).not.toBeNull();
    });

    test("always yields a rule that settles its own payments", () => {
      let state = 23;
      const pick = (below: number) => {
        state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
        return Math.floor((state / 2 ** 32) * below);
      };
      const on = (month: number, date: number) =>
        new Date(Date.UTC(2026, month, date)).toISOString().slice(0, 10);
      for (let round = 0; round < 300; round++) {
        const date = 8 + pick(12);
        const count = 3 + pick(7);
        const months = Array.from(
          { length: count },
          (_, at) => 12 - count + at,
        );
        const own = months.map((month) => on(month, date + pick(3) - 1));
        // Half a month away, so on no calendar that fits the bill.
        const beside = months
          .slice(0, -1)
          .filter(() => pick(2) === 0)
          .map((month) => on(month, date + 15));
        const payments = [
          ...series(own, -1_000),
          ...series(beside, -5_000),
        ].sort((a, b) => a.date.localeCompare(b.date));
        const hint = JSON.stringify({ own, beside });
        expect(detect(payments)?.amountMinor, hint).toBe(1_000);
        expect(settled(payments), hint).toEqual(own);
      }
    });
  });

  test("no payments make no rule", () => {
    expect(detect([])).toBeNull();
  });
});

describe("steadyBeat", () => {
  const beat = (dates: readonly string[], today = TODAY) =>
    steadyBeat(series(dates), today);

  test.each([
    ["weekly", WEEKLY],
    ["monthly", MONTHLY],
    ["quarterly", QUARTERLY],
    ["yearly", YEARLY],
  ] as const)("is %s when every payment keeps to it", (cadence, dates) => {
    expect(beat(dates)).toBe(cadence);
  });

  test.each([
    ["monthly", MONTHLY],
    ["quarterly", QUARTERLY],
    ["yearly", YEARLY],
  ] as const)("is %s from two payments on", (cadence, dates) => {
    expect(beat(dates.slice(-2))).toBe(cadence);
  });

  test("is weekly from four payments on", () => {
    expect(beat(WEEKLY.slice(-2))).toBeNull();
    expect(beat(WEEKLY.slice(-3))).toBeNull();
    expect(beat(["2026-12-17", "2026-12-22"])).toBeNull();
    expect(beat(["2026-11-24", ...WEEKLY])).toBe("weekly");
  });

  test("allows a few days' drift", () => {
    expect(beat(["2026-11-01", "2026-12-02"])).toBe("monthly");
    expect(beat(FIRST_OFF.slice(1))).toBe("monthly");
    expect(beat(["2026-09-01", "2026-10-03", "2026-10-30", "2026-12-02"])).toBe(
      "monthly",
    );
  });

  test("does not mind the amounts", () => {
    const payments = MONTHLY.map((date, index) =>
      paid(date, -100 * 9 ** index),
    );
    expect(steadyBeat(payments, TODAY)).toBe("monthly");
  });

  test.each([
    ["the first is off", FIRST_OFF],
    ["one falls beside it", [...MONTHLY, "2026-12-24"]],
    [
      "one falls between",
      ["2026-10-10", "2026-10-25", "2026-11-10", "2026-12-10"],
    ],
    [
      "a beat was missed",
      ["2026-08-10", "2026-09-10", "2026-11-10", "2026-12-10"],
    ],
    ["they are two months apart", ["2026-10-10", "2026-12-10"]],
    ["they are 39 days apart", ["2026-10-01", "2026-11-09", "2026-12-18"]],
    ["they are days apart", ["2026-12-10", "2026-12-13"]],
    ["it has stopped", ["2026-07-10", "2026-08-10", "2026-09-10"]],
    ["there is one", ["2026-12-10"]],
    ["there are none", []],
  ])("is null when %s", (_, dates) => {
    expect(beat(dates)).toBeNull();
  });

  test("judges stopping by the day it is asked", () => {
    const dates = ["2026-07-10", "2026-08-10", "2026-09-10"];
    expect(beat(dates, "2026-10-01")).toBe("monthly");
  });

  test("never names a cadence detectedRule would refuse", () => {
    for (const dates of [WEEKLY, MONTHLY, QUARTERLY, YEARLY]) {
      const payments = series(dates);
      const cadence = steadyBeat(payments, TODAY);
      expect(cadence).not.toBeNull();
      if (!cadence) continue;
      expect(
        detectedRule(
          { id: "c-1", payments },
          { name: "", cadence, salary: false },
          TODAY,
        ),
      ).not.toBeNull();
    }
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
