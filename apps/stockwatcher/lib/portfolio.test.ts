import { describe, expect, test } from "bun:test";
import { baseValuation, type FxRate } from "./fx-rates";
import type { Quote, Trade } from "./models";
import {
  activeToday,
  positionsFor,
  quotedSymbols,
  sessionOf,
  valuePosition,
} from "./portfolio";

const session = "2026-12-02";

const quote = (price: number, previous: number | null): Quote => ({
  symbol: "AAA",
  name: "AAA",
  currency: "USD",
  exchange: "NMS",
  price,
  previous,
  change: previous == null ? null : price - previous,
  percent: null,
  time: Date.parse(`${session}T18:00:00Z`) / 1000,
  session,
  open: null,
  high: null,
  low: null,
  yearHigh: null,
  yearLow: null,
  volume: null,
  cap: null,
});

let id = 0;
const trade = (
  date: string,
  side: "buy" | "sell",
  quantity: number,
  price: number,
  fees = 0,
): Trade => ({
  id: `t${++id}`,
  bookId: "book",
  symbol: "AAA",
  side,
  quantity,
  price,
  fees,
  currency: "USD",
  date,
});

const value = (trades: Trade[], at: Quote) => {
  const [position] = positionsFor(trades);
  return { position, ...valuePosition(position, at) };
};

describe("session P&L", () => {
  test("a position held overnight moves with the quote's change", () => {
    const v = value([trade("2026-11-02", "buy", 10, 90)], quote(105, 100));
    expect(v.dayChange).toBeCloseTo(50, 9);
    expect(v.dayBase).toBeCloseTo(1000, 9);
    expect(v.dayPercent).toBeCloseTo(5, 9);
  });

  test("shares bought today count from their fill, not the previous close", () => {
    const v = value(
      [trade("2026-11-02", "buy", 10, 90), trade(session, "buy", 10, 102, 1)],
      quote(105, 100),
    );
    // 10 × (105 − 100) + 10 × (105 − 102) − 1 fee
    expect(v.dayChange).toBeCloseTo(79, 9);
    expect(v.dayBase).toBeCloseTo(1000 + 1021, 9);
  });

  test("a position opened today needs no previous close", () => {
    const v = value([trade(session, "buy", 5, 104)], quote(105, null));
    expect(v.dayChange).toBeCloseTo(5, 9);
    expect(v.previousValue).toBe(0);
  });

  test("a held position without a previous close stays unknown", () => {
    const v = value([trade("2026-11-02", "buy", 5, 90)], quote(105, null));
    expect(v.dayChange).toBeNull();
    expect(v.dayPercent).toBeNull();
  });

  test("shares sold today count to their sale price", () => {
    const v = value(
      [trade("2026-11-02", "buy", 10, 90), trade(session, "sell", 4, 103, 1)],
      quote(105, 100),
    );
    // 6 held × 5 + 4 sold × (103 − 100) − 1 fee
    expect(v.dayChange).toBeCloseTo(41, 9);
    expect(v.netFlow).toBeCloseTo(-(4 * 103 - 1), 9);
  });

  test("a position closed today keeps its session P&L", () => {
    const trades = [
      trade("2026-11-02", "buy", 10, 90),
      trade(session, "sell", 10, 98),
    ];
    const at = quote(105, 100);
    const v = value(trades, at);
    expect(v.position.quantity).toBe(0);
    expect(v.marketValue).toBe(0);
    expect(v.dayChange).toBeCloseTo(-20, 9);
    expect(activeToday(v.position, at)).toBe(true);
    expect(quotedSymbols([v.position], "2026-11-25")).toEqual(["AAA"]);
    expect(quotedSymbols([v.position], "2026-12-03")).toEqual([]);
  });

  test("a trade dated after a stale session belongs to it", () => {
    const friday = { ...quote(105, 100), session: "2026-11-27" };
    const v = value(
      [trade("2026-11-02", "buy", 10, 90), trade("2026-11-29", "buy", 2, 104)],
      friday,
    );
    expect(v.dayChange).toBeCloseTo(50 + 2, 9);
  });

  test("falls back to the UTC date of the quote", () => {
    const { session: _, ...rest } = quote(1, 1);
    expect(sessionOf(rest)).toBe(session);
  });
});

describe("base currency day change", () => {
  const rate = (currency: string, now: number, before: number): FxRate => ({
    currency,
    base: "EUR",
    rate: now,
    previousRate: before,
    pair: `${currency}EUR=X`,
    time: 1,
    source: "test",
  });

  test("includes the FX move on overnight holdings only", () => {
    const block = baseValuation(
      [
        {
          currency: "USD",
          positions: 1,
          unpriced: 0,
          marketValue: 2100,
          cost: 1800,
          unrealized: 300,
          // 10 held 100 → 105, plus 10 bought at 105 today
          dayChange: 50,
          previousValue: 1000,
          netFlow: 1050,
          dayBase: 2050,
        },
      ],
      new Map([["USD", rate("USD", 0.9, 0.8)]]),
      "EUR",
    ).block;
    // 2100 × 0.9 − 1000 × 0.8 − 1050 × 0.9
    expect(block.dayChange).toBeCloseTo(1890 - 800 - 945, 6);
    expect(block.dayChangePercent).toBeCloseTo(
      ((1890 - 800 - 945) / (800 + 1050 * 0.9)) * 100,
      1,
    );
  });
});

describe("intraday curve", () => {
  test("ends at the session P&L and starts at the FX gap", async () => {
    const { intradayCurve } = await import("./portfolio-intraday");
    const trades = [
      trade("2026-11-02", "buy", 10, 90),
      trade(session, "buy", 10, 102),
    ];
    const at = quote(105, 100);
    const [position] = positionsFor(trades);
    const t0 = at.time - 3600;
    const curve = intradayCurve({
      positions: [position],
      series: new Map([
        [
          "AAA",
          {
            quote: at,
            points: [
              {
                time: t0,
                open: 100,
                high: 101,
                low: 99,
                close: 100,
                volume: 1,
              },
              {
                time: t0 + 300,
                open: 100,
                high: 104,
                low: 100,
                close: 103,
                volume: 1,
              },
            ],
          },
        ],
      ]),
      rates: new Map([
        [
          "USD",
          {
            currency: "USD",
            base: "USD",
            rate: 1,
            previousRate: 1,
            pair: "identity",
            time: 0,
            source: "same currency",
          },
        ],
      ]),
      base: "USD",
    });
    expect(curve.points[0].pnl).toBeCloseTo(10 * 0 + 10 * (100 - 102), 9);
    expect(curve.dayChange).toBeCloseTo(10 * 5 + 10 * 3, 9);
    expect(curve.dayBase).toBeCloseTo(1000 + 1020, 9);
    expect(curve.missing).toEqual([]);
  });
});
