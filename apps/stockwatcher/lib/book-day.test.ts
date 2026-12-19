import { describe, expect, test } from "bun:test";
import type { FxRate } from "./fx-rates";
import type { ChartPoint, Quote, Trade } from "./models";
import {
  activeToday,
  bookDay,
  daySession,
  positionsFor,
  valuePosition,
} from "./portfolio";
import { intradayCurve } from "./portfolio-intraday";

const yesterday = "2026-12-08";
const today = "2026-12-09";

const utc = (iso: string) => Date.parse(iso) / 1000;
const HOUR = 3600;

const quote = (overrides: Partial<Quote> = {}): Quote => ({
  symbol: "AAA",
  name: "AAA",
  currency: "USD",
  exchange: "NMS",
  price: 105,
  previous: 100,
  change: 5,
  percent: 5,
  time: utc(`${today}T18:00:00Z`),
  session: today,
  open: null,
  high: null,
  low: null,
  yearHigh: null,
  yearLow: null,
  volume: null,
  cap: null,
  ...overrides,
});

const withoutSession = (q: Quote): Quote => {
  const { session: _, ...rest } = q;
  return rest;
};

const window = (openIso: string, seconds: number, session: string) => {
  const open = utc(openIso);
  return { open, close: open + seconds, session };
};

const roundTheClock = (session: string) =>
  window(`${session}T00:00:00Z`, 23 * HOUR + 59 * 60, session);

let id = 0;
const trade = (
  date: string,
  side: "buy" | "sell",
  quantity: number,
  price: number,
  fees = 0,
  symbol = "AAA",
  currency = "USD",
): Trade => ({
  id: `bd${++id}`,
  bookId: "book",
  symbol,
  side,
  quantity,
  price,
  fees,
  currency,
  date,
});

const single = (trades: Trade[]) => {
  const [position] = positionsFor(trades);
  return position;
};

describe("bookDay", () => {
  test("is undefined for no quotes", () => {
    expect(bookDay([])).toBeUndefined();
  });

  test("is undefined when every quote is missing", () => {
    expect(bookDay([undefined, undefined])).toBeUndefined();
  });

  test("is the latest session among the quotes", () => {
    expect(
      bookDay([
        quote({ session: "2026-12-08" }),
        quote({ session: "2026-12-09" }),
        quote({ session: "2026-12-05" }),
      ]),
    ).toBe("2026-12-09");
  });

  test("skips missing quotes among present ones", () => {
    expect(
      bookDay([undefined, quote({ session: "2026-12-08" }), undefined]),
    ).toBe("2026-12-08");
  });

  test("accepts any iterable of quotes", () => {
    const quotes = new Map([
      ["A", quote({ session: "2026-12-04" })],
      ["B", quote({ session: "2026-12-07" })],
    ]);
    expect(bookDay(quotes.values())).toBe("2026-12-07");
  });

  test("a round-the-clock market never moves the book day", () => {
    expect(
      bookDay([
        quote({ session: yesterday }),
        quote({ session: "2026-12-10", market: roundTheClock("2026-12-10") }),
      ]),
    ).toBe(yesterday);
  });

  test("a market window of exactly 20 hours counts as round the clock", () => {
    expect(
      bookDay([
        quote({ session: yesterday }),
        quote({
          session: today,
          market: window(`${today}T00:00:00Z`, 20 * HOUR, today),
        }),
      ]),
    ).toBe(yesterday);
  });

  test("a market window just under 20 hours moves the book day", () => {
    expect(
      bookDay([
        quote({ session: yesterday }),
        quote({
          session: today,
          market: window(`${today}T00:00:00Z`, 20 * HOUR - 1, today),
        }),
      ]),
    ).toBe(today);
  });

  test("a regular-hours market moves the book day", () => {
    expect(
      bookDay([
        quote({ session: yesterday }),
        quote({
          session: today,
          market: window(`${today}T00:00:00Z`, 6 * HOUR, today),
        }),
      ]),
    ).toBe(today);
  });

  test("a quote without a market window still counts", () => {
    const q = quote({ session: today });
    expect(q.market).toBeUndefined();
    expect(bookDay([quote({ session: yesterday }), q])).toBe(today);
  });

  test("falls back to the UTC date of the last trade without a session", () => {
    expect(
      bookDay([
        quote({ session: yesterday }),
        withoutSession(quote({ time: utc(`${today}T23:30:00Z`) })),
      ]),
    ).toBe(today);
  });

  test("ignores currencies", () => {
    expect(
      bookDay([
        quote({ currency: "JPY", session: today }),
        quote({ currency: "EUR", session: yesterday }),
        quote({ currency: "USD", session: "2026-12-07" }),
      ]),
    ).toBe(today);
  });
});

describe("daySession", () => {
  test("without a day, the quote's own session is current", () => {
    expect(daySession(quote({ session: yesterday }))).toEqual({
      session: yesterday,
      stale: false,
    });
  });

  test("a quote on the book's day is current", () => {
    expect(daySession(quote({ session: today }), today)).toEqual({
      session: today,
      stale: false,
    });
  });

  test("a quote ahead of the book's day keeps its own session", () => {
    expect(daySession(quote({ session: "2026-12-10" }), today)).toEqual({
      session: "2026-12-10",
      stale: false,
    });
  });

  test("a quote behind the book's day is stale on the book's day", () => {
    expect(daySession(quote({ session: yesterday }), today)).toEqual({
      session: today,
      stale: true,
    });
  });

  test("a round-the-clock quote is never stale", () => {
    const q = quote({ session: yesterday, market: roundTheClock(yesterday) });
    expect(daySession(q, today).stale).toBe(false);
  });

  test("uses the UTC date of the last trade when the session is absent", () => {
    const q = withoutSession(quote({ time: utc(`${yesterday}T20:00:00Z`) }));
    expect(daySession(q, today)).toEqual({ session: today, stale: true });
  });
});

describe("valuePosition on the book's day", () => {
  const held = () => single([trade("2026-11-02", "buy", 10, 90)]);

  test("a quote on the book's day moves with its change", () => {
    const v = valuePosition(held(), quote({ session: today }), today);
    expect(v.dayChange).toBeCloseTo(10 * (105 - 100), 9);
    expect(v.dayBase).toBeCloseTo(1000, 9);
    expect(v.dayPercent).toBeCloseTo(5, 9);
  });

  test("a quote on the book's day values the same as without a day", () => {
    const position = single([
      trade("2026-11-02", "buy", 10, 90),
      trade(today, "buy", 10, 102, 1),
    ]);
    const at = quote({ session: today });
    expect(valuePosition(position, at, today)).toEqual(
      valuePosition(position, at),
    );
  });

  test("without a day, a quote from the previous session keeps its move", () => {
    const v = valuePosition(held(), quote({ session: yesterday }));
    expect(v.dayChange).toBeCloseTo(50, 9);
  });

  test("a stale listing contributes no day change", () => {
    const v = valuePosition(held(), quote({ session: yesterday }), today);
    expect(v.dayChange).toBeCloseTo(0, 9);
  });

  test("a stale listing's day starts at its current price", () => {
    const v = valuePosition(held(), quote({ session: yesterday }), today);
    expect(v.dayBase).toBeCloseTo(10 * 105, 9);
    expect(v.previousValue).toBeCloseTo(10 * 105, 9);
  });

  test("a stale listing's day percent is zero", () => {
    const v = valuePosition(held(), quote({ session: yesterday }), today);
    expect(v.dayPercent).toBeCloseTo(0, 9);
  });

  test("the book's day leaves market value and unrealized alone", () => {
    const position = held();
    const at = quote({ session: yesterday });
    const withDay = valuePosition(position, at, today);
    const withoutDay = valuePosition(position, at);
    expect(withDay.marketValue).toBeCloseTo(1050, 9);
    expect(withDay.unrealized).toBeCloseTo(1050 - 900, 9);
    expect(withDay.marketValue).toBe(withoutDay.marketValue);
    expect(withDay.unrealized).toBe(withoutDay.unrealized);
  });

  test("a buy on the book's day before its exchange opens counts from its fill", () => {
    const position = single([
      trade("2026-11-02", "buy", 10, 90),
      trade(today, "buy", 2, 104, 1),
    ]);
    const v = valuePosition(position, quote({ session: yesterday }), today);
    // 12 × 105 − 10 held × 105 − (2 × 104 + 1)
    expect(v.dayChange).toBeCloseTo(12 * 105 - 10 * 105 - (2 * 104 + 1), 9);
  });

  test("a position opened on the book's day before its exchange opens counts from its fill", () => {
    const position = single([trade(today, "buy", 5, 104, 1)]);
    const v = valuePosition(position, quote({ session: yesterday }), today);
    expect(v.dayChange).toBeCloseTo(5 * 105 - (5 * 104 + 1), 9);
  });

  test("a stale pence quote still values a pound position", () => {
    const position = single([
      trade("2026-11-02", "buy", 10, 9, 0, "LLL.L", "GBP"),
    ]);
    const at = quote({
      symbol: "LLL.L",
      currency: "GBp",
      exchange: "LSE",
      price: 1050,
      previous: 1000,
      change: 50,
      session: yesterday,
    });
    const v = valuePosition(position, at, today);
    expect(v.marketValue).toBeCloseTo(105, 9);
    expect(v.unrealized).toBeCloseTo(105 - 90, 9);
    expect(v.dayChange).toBeCloseTo(0, 9);
    expect(v.dayBase).toBeCloseTo(105, 9);
    expect(v.previousValue).toBeCloseTo(105, 9);
    expect(v.dayPercent).toBeCloseTo(0, 9);
  });

  test("a stale pence quote prices a buy on the book's day in pounds", () => {
    const position = single([
      trade("2026-11-02", "buy", 10, 9, 0, "LLL.L", "GBP"),
      trade(today, "buy", 4, 10.2, 0.5, "LLL.L", "GBP"),
    ]);
    const at = quote({
      symbol: "LLL.L",
      currency: "GBp",
      exchange: "LSE",
      price: 1050,
      previous: 1000,
      change: 50,
      session: yesterday,
    });
    const v = valuePosition(position, at, today);
    expect(v.dayChange).toBeCloseTo(
      14 * 10.5 - 10 * 10.5 - (4 * 10.2 + 0.5),
      9,
    );
  });
});

describe("activeToday on the book's day", () => {
  const closedYesterday = () =>
    single([
      trade("2026-11-02", "buy", 10, 90),
      trade(yesterday, "sell", 10, 98),
    ]);

  test("a position closed in yesterday's session is active without a day", () => {
    expect(activeToday(closedYesterday(), quote({ session: yesterday }))).toBe(
      true,
    );
  });

  test("a position closed in yesterday's session is inactive on the next book day", () => {
    expect(
      activeToday(closedYesterday(), quote({ session: yesterday }), today),
    ).toBe(false);
  });

  test("a held position on a stale listing stays active", () => {
    const position = single([trade("2026-11-02", "buy", 10, 90)]);
    expect(activeToday(position, quote({ session: yesterday }), today)).toBe(
      true,
    );
  });

  test("a position closed on the book's day before its exchange opens is active", () => {
    const position = single([
      trade("2026-11-02", "buy", 10, 90),
      trade(today, "sell", 10, 98),
    ]);
    expect(activeToday(position, quote({ session: yesterday }), today)).toBe(
      true,
    );
  });

  test("a position closed before a current listing's session is inactive", () => {
    expect(
      activeToday(closedYesterday(), quote({ session: today }), today),
    ).toBe(false);
  });
});

describe("intraday curve across exchanges", () => {
  const identity: FxRate = {
    currency: "USD",
    base: "USD",
    rate: 1,
    previousRate: 1,
    pair: "identity",
    time: 0,
    source: "same currency",
  };

  const bar = (time: number, close: number): ChartPoint => ({
    time,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1,
  });

  const build = () => {
    const tokyoOpen = utc(`${today}T00:00:00Z`);
    const tokyo = quote({
      symbol: "TTT.T",
      exchange: "JPX",
      price: 105,
      previous: 100,
      time: tokyoOpen + 900,
      session: today,
    });
    const tokyoBars = [
      bar(tokyoOpen, 100),
      bar(tokyoOpen + 300, 102),
      bar(tokyoOpen + 600, 104),
    ];

    const nyOpen = utc(`${yesterday}T14:30:00Z`);
    const ny = quote({
      symbol: "NNN",
      exchange: "NMS",
      price: 50,
      previous: 40,
      time: utc(`${yesterday}T21:00:00Z`),
      session: yesterday,
    });
    const nyBars = [
      bar(nyOpen, 42),
      bar(nyOpen + 300, 45),
      bar(nyOpen + 600, 50),
    ];

    const positions = positionsFor([
      trade("2026-11-02", "buy", 10, 90, 0, "TTT.T"),
      trade("2026-11-02", "buy", 10, 30, 0, "NNN"),
    ]);

    const curve = intradayCurve({
      positions,
      series: new Map([
        ["TTT.T", { quote: tokyo, points: tokyoBars }],
        ["NNN", { quote: ny, points: nyBars }],
      ]),
      rates: new Map([["USD", identity]]),
      base: "USD",
    });
    return { curve, nyBars };
  };

  test("the day change is only the open listing's session P&L", () => {
    const { curve } = build();
    expect(curve.dayChange).toBeCloseTo(10 * (105 - 100), 9);
  });

  test("starts at zero when the open listing opens at its previous close", () => {
    const { curve } = build();
    expect(curve.points.length).toBeGreaterThan(0);
    expect(curve.points[0].pnl).toBeCloseTo(0, 9);
  });

  test("the stale listing's bars are not on the curve", () => {
    const { curve, nyBars } = build();
    const times = new Set(curve.points.map((p) => p.time));
    for (const b of nyBars) expect(times.has(b.time)).toBe(false);
  });
});

describe("a book across Tokyo, Amsterdam, New York and crypto", () => {
  const morning = utc(`${today}T09:00:00Z`);

  const tokyo = quote({
    symbol: "7203.T",
    currency: "JPY",
    exchange: "JPX",
    price: 3100,
    previous: 3000,
    time: utc(`${today}T06:00:00Z`),
    session: today,
    market: window(`${today}T00:00:00Z`, 6 * HOUR, today),
  });
  const amsterdam = quote({
    symbol: "ASML.AS",
    currency: "EUR",
    exchange: "AMS",
    price: 640,
    previous: 650,
    time: morning,
    session: today,
    market: window(`${today}T08:00:00Z`, 8.5 * HOUR, today),
  });
  const newYork = quote({
    symbol: "AAPL",
    currency: "USD",
    exchange: "NMS",
    price: 230,
    previous: 225,
    time: utc(`${yesterday}T21:00:00Z`),
    session: yesterday,
    market: window(`${today}T14:30:00Z`, 6.5 * HOUR, today),
  });
  const bitcoin = quote({
    symbol: "BTC-USD",
    currency: "USD",
    exchange: "CCC",
    price: 90000,
    previous: 88000,
    time: utc("2026-12-10T00:05:00Z"),
    session: "2026-12-10",
    market: roundTheClock("2026-12-10"),
  });

  const day = bookDay([tokyo, amsterdam, newYork, bitcoin, undefined]);

  test("the book's day is the Tokyo and Amsterdam session", () => {
    expect(day).toBe(today);
  });

  test("open exchanges carry their move and New York carries none", () => {
    const toyota = single([
      trade("2026-10-01", "buy", 100, 2800, 0, "7203.T", "JPY"),
    ]);
    const asml = single([
      trade("2026-10-01", "buy", 3, 600, 0, "ASML.AS", "EUR"),
    ]);
    const apple = single([
      trade("2026-10-01", "buy", 20, 200, 0, "AAPL", "USD"),
    ]);

    expect(valuePosition(toyota, tokyo, day).dayChange).toBeCloseTo(
      100 * (3100 - 3000),
      9,
    );
    expect(valuePosition(asml, amsterdam, day).dayChange).toBeCloseTo(
      3 * (640 - 650),
      9,
    );
    expect(valuePosition(apple, newYork, day).dayChange).toBeCloseTo(0, 9);
    expect(valuePosition(apple, newYork, day).marketValue).toBeCloseTo(
      20 * 230,
      9,
    );
  });

  test("crypto keeps its own session and is never stale", () => {
    expect(daySession(bitcoin, day).stale).toBe(false);
  });
});
