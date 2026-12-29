import { describe, expect, test } from "bun:test";
import { fundHistory, type Payment } from "./fund-history";

const DAY = 86_400_000;
const at = (day: string) => Date.parse(`${day}T14:30:00Z`);
const NOW = at("2026-12-29");

const price = (day: string, close: number) => ({ at: at(day), close });
const paid = (day: string, amount = 1): Payment => ({ at: at(day), amount });
const prices = [price("2026-12-28", 100)];

const history = (payments: Payment[]) =>
  fundHistory(prices, payments, undefined, NOW);

const dividends = (payments: Payment[]) => {
  const { paid, paid1Y, paid3Y } = history(payments) ?? {};
  return { paid, paid1Y, paid3Y };
};

/**
 * `perYear` payments a year for `years` years, the last nominally on `end`.
 * `amount` and `shift` (days off the nominal date) go by how many payments back.
 */
const schedule = (
  end: string,
  perYear: number,
  years: number,
  amount: (back: number) => number = () => 1,
  shift: (back: number) => number = () => 0,
): Payment[] => {
  const last = new Date(at(end));
  return Array.from({ length: perYear * years }, (_, back) => ({
    at:
      Date.UTC(
        last.getUTCFullYear(),
        last.getUTCMonth() - (12 / perYear) * back,
        last.getUTCDate(),
        14,
        30,
      ) +
      shift(back) * DAY,
    amount: amount(back),
  })).reverse();
};

/** Halves every year back: exact in binary. */
const halving = (perYear: number) => (back: number) =>
  2 ** -Math.floor(back / perYear);

describe("closes three and five years ago", () => {
  test("no prices, no history", () => {
    expect(fundHistory([], [paid("2026-12-01")], undefined, NOW)).toBeNull();
  });

  test("one price has nothing before it", () => {
    expect(fundHistory(prices, [], undefined, NOW)).toEqual({
      close3Y: null,
      close5Y: null,
      latest: 100,
      paid: null,
      paid1Y: null,
      paid3Y: null,
      lastPaid: null,
    });
  });

  test("the last close on or before each date, back from the newest price", () => {
    expect(
      fundHistory(
        [
          price("2021-11-30", 40),
          price("2021-12-10", 50),
          price("2021-12-20", 51),
          price("2023-12-11", 60),
          price("2023-12-18", 61),
          price("2026-12-08", 99),
          price("2026-12-15", 100),
        ],
        [],
        undefined,
        NOW,
      ),
    ).toMatchObject({ close5Y: 50, close3Y: 60, latest: 100 });
  });

  test("a close on the very day counts", () => {
    expect(
      fundHistory(
        [
          price("2021-12-08", 40),
          price("2021-12-15", 50),
          price("2023-12-08", 59),
          price("2023-12-15", 60),
          price("2026-12-15", 100),
        ],
        [],
        undefined,
        NOW,
      ),
    ).toMatchObject({ close5Y: 50, close3Y: 60 });
  });

  test("a history shorter than the window has no close for it", () => {
    expect(
      fundHistory(
        [
          price("2021-12-20", 50),
          price("2023-12-01", 60),
          price("2026-12-15", 100),
        ],
        [],
        undefined,
        NOW,
      ),
    ).toMatchObject({ close5Y: null, close3Y: 60 });
    expect(
      fundHistory(
        [price("2023-12-20", 60), price("2026-12-15", 100)],
        [],
        undefined,
        NOW,
      ),
    ).toMatchObject({ close5Y: null, close3Y: null });
  });
});

describe("a jump between two closes", () => {
  const jumped = (closes: [string, number][], maxJump: number) =>
    fundHistory(
      closes.map(([day, close]) => price(day, close)),
      [],
      maxJump,
      NOW,
    );

  test.each([
    ["down", 1000, 100],
    ["up", 10, 100],
  ])(
    "%s by more than the factor cuts off what came before",
    (_, before, after) => {
      expect(
        jumped(
          [
            ["2021-01-04", before],
            ["2023-01-02", before],
            ["2023-06-01", after],
            ["2026-12-15", after],
          ],
          4,
        ),
      ).toMatchObject({ close5Y: null, close3Y: after, latest: after });
    },
  );

  test("a jump inside three years leaves neither close", () => {
    expect(
      jumped(
        [
          ["2021-01-04", 1000],
          ["2025-01-02", 1000],
          ["2025-01-03", 100],
          ["2026-12-15", 110],
        ],
        4,
      ),
    ).toMatchObject({ close5Y: null, close3Y: null, latest: 110 });
  });

  test("the last of several jumps is the one that counts", () => {
    expect(
      jumped(
        [
          ["2020-01-02", 1000],
          ["2020-06-01", 100],
          ["2021-06-01", 100],
          ["2023-01-02", 10],
          ["2026-12-15", 11],
        ],
        4,
      ),
    ).toMatchObject({ close5Y: null, close3Y: 10 });
  });

  test("exactly the factor is not a jump", () => {
    expect(
      jumped(
        [
          ["2021-01-04", 25],
          ["2023-01-02", 100],
          ["2026-12-15", 25],
        ],
        4,
      ),
    ).toMatchObject({ close5Y: 25, close3Y: 100, latest: 25 });
  });

  test("a slow climb past the factor is not a jump", () => {
    expect(
      jumped(
        [
          ["2021-01-04", 10],
          ["2023-01-02", 30],
          ["2025-01-02", 90],
          ["2026-12-15", 200],
        ],
        4,
      ),
    ).toMatchObject({ close5Y: 10, close3Y: 30 });
  });
});

describe("a year of payments", () => {
  const payers: [string, number][] = [
    ["monthly", 12],
    ["quarterly", 4],
    ["twice-yearly", 2],
    ["yearly", 1],
  ];

  test.each(payers)("%s: each year holds exactly its own", (_, perYear) => {
    expect(
      dividends(schedule("2026-12-15", perYear, 6, halving(perYear))),
    ).toEqual({ paid: perYear, paid1Y: perYear / 2, paid3Y: perYear / 8 });
  });

  test.each(payers)(
    "%s: dates up to a week apart between years do not change it",
    (_, perYear) => {
      const shifts = [-3, 0, 4];
      for (const last of shifts)
        for (const before of shifts)
          for (const third of shifts)
            for (const fourth of shifts) {
              const byYear = [last, before, third, fourth, 0, 0];
              const payments = schedule(
                "2026-12-15",
                perYear,
                6,
                halving(perYear),
                (back) => byYear[Math.floor(back / perYear)] ?? 0,
              );
              expect([byYear, dividends(payments)]).toEqual([
                byYear,
                { paid: perYear, paid1Y: perYear / 2, paid3Y: perYear / 8 },
              ]);
            }
    },
  );

  test.each(payers)(
    "%s: holds whatever month the last payment falls in",
    (_, perYear) => {
      for (let month = 1; month <= 12; month += 1) {
        const end = `2026-${String(month).padStart(2, "0")}-28`;
        const payments = schedule(
          end,
          perYear,
          6,
          halving(perYear),
          (back) => ((back * 5) % 7) - 3,
        );
        const result = fundHistory(
          prices,
          payments,
          undefined,
          at(end) + 10 * DAY,
        );
        expect([end, result]).toMatchObject([
          end,
          { paid: perYear, paid1Y: perYear / 2, paid3Y: perYear / 8 },
        ]);
      }
    },
  );

  test("payments may come in any order", () => {
    const payments = schedule("2026-12-15", 4, 6, halving(4));
    const shuffled = [...payments].sort(
      (a, b) => ((a.at / DAY) % 7) - ((b.at / DAY) % 7) || b.at - a.at,
    );
    expect(shuffled).not.toEqual(payments);
    expect(history(shuffled)).toEqual(history(payments));
    expect(history([...payments].reverse())).toEqual(history(payments));
  });

  test("the date of the last payment is given", () => {
    expect(history(schedule("2026-12-15", 4, 2))?.lastPaid).toBe("2026-12-15");
  });
});

describe("years that cannot be compared", () => {
  test("a fund paying for six months has only what it paid", () => {
    expect(dividends(schedule("2026-12-15", 12, 1).slice(-6))).toEqual({
      paid: 6,
      paid1Y: null,
      paid3Y: null,
    });
  });

  test("a year the fund began paying halfway through is unknown", () => {
    // From July 2025 on: half of the year that ended in December 2025.
    expect(dividends(schedule("2026-12-15", 12, 2).slice(-18))).toEqual({
      paid: 12,
      paid1Y: null,
      paid3Y: null,
    });
    // From July 2023 on: half of the year that ended in December 2023.
    expect(dividends(schedule("2026-12-15", 12, 4).slice(-42))).toEqual({
      paid: 12,
      paid1Y: 12,
      paid3Y: null,
    });
  });

  test("a year with no payment near its end is unknown", () => {
    expect(
      dividends([
        paid("2021-12-15"),
        paid("2022-12-15"),
        paid("2023-12-15"),
        paid("2024-12-15"),
        paid("2026-12-15", 2),
      ]),
    ).toEqual({ paid: 2, paid1Y: null, paid3Y: 1 });
  });

  test("a payment half a year off is not near", () => {
    expect(
      dividends([
        paid("2023-06-15"),
        paid("2024-06-15"),
        paid("2025-06-15"),
        paid("2026-06-15"),
        paid("2026-12-15", 2),
      ]),
    ).toEqual({ paid: 3, paid1Y: null, paid3Y: null });
  });
});

describe("a fund that stopped paying", () => {
  test("has no figures, and still the date it last paid", () => {
    // 500 days before now.
    expect(history(schedule("2025-08-16", 4, 6))).toMatchObject({
      paid: null,
      paid1Y: null,
      paid3Y: null,
      lastPaid: "2025-08-16",
    });
  });

  test("a yearly payer waiting for its next payment has not stopped", () => {
    // 360 days before now.
    expect(history(schedule("2026-01-03", 1, 6))).toMatchObject({
      paid: 1,
      paid1Y: 1,
      paid3Y: 1,
      lastPaid: "2026-01-03",
    });
  });
});

describe("amounts of zero and below", () => {
  test("do not count towards a year", () => {
    const payments = schedule("2026-12-15", 4, 6);
    expect(
      history([...payments, paid("2026-11-01", -5), paid("2026-10-02", 0)]),
    ).toEqual(history(payments));
  });

  test("are not the last payment", () => {
    const payments = schedule("2026-12-15", 4, 6);
    expect(
      history([...payments, paid("2026-12-20", 0), paid("2026-12-22", -1)]),
    ).toEqual(history(payments));
  });

  test("alone are no payments at all", () => {
    expect(
      history([paid("2026-12-15", 0), paid("2026-06-15", -1)]),
    ).toMatchObject({ paid: null, paid1Y: null, paid3Y: null, lastPaid: null });
  });
});
