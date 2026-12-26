import { describe, expect, test } from "bun:test";
import {
  bandOf,
  judgeBands,
  netCalls,
  netDirection,
  netPuts,
  type OptionTrades,
  runningFlow,
  type TradeBands,
  type TradeFlow,
} from "./option-trades";

type Minute = OptionTrades["minutes"][number];

const flow = (parts: Partial<TradeFlow> = {}): TradeFlow => ({
  callBuy: 0,
  callSell: 0,
  putBuy: 0,
  putSell: 0,
  unsigned: 0,
  multiLeg: 0,
  ...parts,
});
const minute = (time: string, parts: Partial<TradeFlow> = {}): Minute => ({
  time,
  ...flow(parts),
});

const mixed = flow({
  callBuy: 1_000,
  callSell: 300,
  putBuy: 450,
  putSell: 50,
});

// Running calls: 500, 500 - 800 = -300, -300, -300 + 1_000 - 100 = 600.
// Running puts: -200, -200 + 700 = 500, 500, 500 + 50 - 650 = -100.
const session: Minute[] = [
  minute("2026-12-23T14:30:00.000Z", {
    callBuy: 600,
    callSell: 100,
    putSell: 200,
    unsigned: 9_000,
  }),
  minute("2026-12-23T14:31:00.000Z", { callSell: 800, putBuy: 700 }),
  minute("2026-12-23T14:35:00.000Z", { unsigned: 4_000, multiLeg: 7_000 }),
  minute("2026-12-23T14:36:00.000Z", {
    callBuy: 1_000,
    callSell: 100,
    putBuy: 50,
    putSell: 650,
    multiLeg: 3_000,
  }),
];

describe("net premium", () => {
  test("net calls are calls bought less calls sold", () => {
    expect(netCalls(mixed)).toBe(700);
  });

  test("net puts are puts bought less puts sold", () => {
    expect(netPuts(mixed)).toBe(400);
  });

  test("net calls and net puts go negative when selling leads", () => {
    const sold = flow({ callBuy: 10, callSell: 25, putBuy: 5, putSell: 45 });
    expect(netCalls(sold)).toBe(-15);
    expect(netPuts(sold)).toBe(-40);
  });

  test("puts never move net calls and calls never move net puts", () => {
    expect(netCalls(flow({ putBuy: 100, putSell: 30 }))).toBe(0);
    expect(netPuts(flow({ callBuy: 100, callSell: 30 }))).toBe(0);
  });

  test("an empty flow nets to zero", () => {
    expect(netCalls(flow())).toBe(0);
    expect(netPuts(flow())).toBe(0);
    expect(netDirection(flow())).toBe(0);
  });
});

describe("net direction", () => {
  test.each([
    ["calls bought are bullish", { callBuy: 100 }, 100],
    ["puts sold are bullish", { putSell: 100 }, 100],
    ["calls sold are bearish", { callSell: 100 }, -100],
    ["puts bought are bearish", { putBuy: 100 }, -100],
  ] satisfies [string, Partial<TradeFlow>, number][])(
    "%s",
    (_name, parts, expected) => {
      expect(netDirection(flow(parts))).toBe(expected);
    },
  );

  test("is bullish premium less bearish premium", () => {
    // (1_000 + 50) - (300 + 450)
    expect(netDirection(mixed)).toBe(300);
  });

  test("a bought straddle has no direction", () => {
    expect(netDirection(flow({ callBuy: 250, putBuy: 250 }))).toBe(0);
  });
});

test("unsigned and multi-leg premium change none of the nets", () => {
  for (const extra of [
    { unsigned: 5_000 },
    { multiLeg: 5_000 },
    { unsigned: 123, multiLeg: 456 },
  ]) {
    const padded = { ...mixed, ...extra };
    expect(netCalls(padded)).toBe(700);
    expect(netPuts(padded)).toBe(400);
    expect(netDirection(padded)).toBe(300);
  }
});

describe("running flow", () => {
  test("no minutes give no points", () => {
    expect(runningFlow([])).toEqual([]);
  });

  test("a single minute is its own running total", () => {
    expect(
      runningFlow([
        minute("2026-12-23T14:30:00.000Z", {
          callBuy: 80,
          callSell: 30,
          putBuy: 10,
          putSell: 25,
        }),
      ]),
    ).toEqual([{ time: Date.UTC(2026, 11, 23, 14, 30), calls: 50, puts: -15 }]);
  });

  test("accumulates net call and put premium minute by minute", () => {
    expect(runningFlow(session)).toEqual([
      { time: Date.UTC(2026, 11, 23, 14, 30), calls: 500, puts: -200 },
      { time: Date.UTC(2026, 11, 23, 14, 31), calls: -300, puts: 500 },
      { time: Date.UTC(2026, 11, 23, 14, 35), calls: -300, puts: 500 },
      { time: Date.UTC(2026, 11, 23, 14, 36), calls: 600, puts: -100 },
    ]);
  });

  test("minutes with only unsigned or multi-leg premium stay flat at zero", () => {
    expect(
      runningFlow([
        minute("2026-12-23T14:30:00.000Z", { unsigned: 900 }),
        minute("2026-12-23T14:31:00.000Z", { multiLeg: 900 }),
      ]),
    ).toEqual([
      { time: Date.UTC(2026, 11, 23, 14, 30), calls: 0, puts: 0 },
      { time: Date.UTC(2026, 11, 23, 14, 31), calls: 0, puts: 0 },
    ]);
  });

  test("the last point equals the nets of the summed flows", () => {
    const sum = (key: keyof TradeFlow) =>
      session.reduce((total, entry) => total + entry[key], 0);
    const total: TradeFlow = {
      callBuy: sum("callBuy"),
      callSell: sum("callSell"),
      putBuy: sum("putBuy"),
      putSell: sum("putSell"),
      unsigned: sum("unsigned"),
      multiLeg: sum("multiLeg"),
    };
    const last = runningFlow(session).at(-1);
    expect(last?.calls).toBe(netCalls(total));
    expect(last?.puts).toBe(netPuts(total));
  });

  test("leaves its input unmodified and gives the same answer twice", () => {
    const input = structuredClone(session);
    const first = runningFlow(input);
    expect(input).toEqual(session);
    expect(runningFlow(input)).toEqual(first);
  });
});

describe("band of a trade", () => {
  type Met = Parameters<typeof bandOf>[0];
  type Band = ReturnType<typeof bandOf>;

  // Quoted 0 at 100, so the price is its own percentage of the spread.
  const met = (parts: Partial<Met> = {}): Met => ({
    aggressor: "mid",
    multiLeg: false,
    price: 50,
    bid: 0,
    ask: 100,
    ...parts,
  });

  test("a buyer paid the ask", () => {
    expect(bandOf(met({ aggressor: "buy", price: 100 }))).toBe("ask");
  });

  test("a seller took the bid", () => {
    expect(bandOf(met({ aggressor: "sell", price: 0 }))).toBe("bid");
  });

  test("an unjudged trade is unknown wherever it printed", () => {
    for (const price of [0, 50, 100])
      expect(bandOf(met({ aggressor: null, price }))).toBe("unknown");
  });

  test("a multi-leg trade is a spread whoever was the aggressor", () => {
    for (const aggressor of ["buy", "sell", "mid", null] as const)
      expect(bandOf(met({ aggressor, multiLeg: true }))).toBe("spreads");
  });

  test("a multi-leg trade is a spread even on a crossed quote", () => {
    expect(bandOf(met({ multiLeg: true, bid: 100, ask: 0 }))).toBe("spreads");
  });

  test.each([
    [1, "nearBid"],
    [44, "nearBid"],
    [45, "middle"],
    [50, "middle"],
    [55, "middle"],
    [56, "nearAsk"],
    [99, "nearAsk"],
  ] satisfies [number, Band][])(
    "between the quotes, %d%% of the way up is %s",
    (price, band) => {
      expect(bandOf(met({ price }))).toBe(band);
    },
  );

  test("the place is measured from the bid, not from zero", () => {
    const quoted = { bid: 10, ask: 12 };
    expect(bandOf(met({ ...quoted, price: 10.5 }))).toBe("nearBid");
    expect(bandOf(met({ ...quoted, price: 11 }))).toBe("middle");
    expect(bandOf(met({ ...quoted, price: 11.5 }))).toBe("nearAsk");
  });

  test("exactly 45% and 55% of a spread in cents are the middle", () => {
    const quoted = { bid: 2, ask: 2.2 };
    expect(bandOf(met({ ...quoted, price: 2.09 }))).toBe("middle");
    expect(bandOf(met({ ...quoted, price: 2.11 }))).toBe("middle");
  });

  test("a locked or crossed quote has no place in the spread", () => {
    expect(bandOf(met({ bid: 5, ask: 5, price: 5 }))).toBe("unknown");
    expect(bandOf(met({ bid: 6, ask: 5, price: 5.5 }))).toBe("unknown");
  });
});

describe("judged bands", () => {
  const bands = (parts: Partial<TradeBands> = {}): TradeBands => ({
    ask: 0,
    nearAsk: 0,
    middle: 0,
    nearBid: 0,
    bid: 0,
    unknown: 0,
    spreads: 0,
    exact: 0,
    ...parts,
  });
  const day = bands({
    ask: 500,
    nearAsk: 120,
    middle: 80,
    nearBid: 200,
    bid: 100,
    unknown: 3_000,
    spreads: 7_000,
    exact: 250,
  });

  test("adds the five sides and leaves out unknown trades and spreads", () => {
    // 500 + 120 + 80 + 200 + 100
    expect(judgeBands(day).judged).toBe(1_000);
  });

  test("net is premium at the ask less premium at the bid", () => {
    expect(judgeBands(day).net).toBe(400);
  });

  test("leaning also counts the premium near either quote", () => {
    // (500 + 120) - (100 + 200)
    expect(judgeBands(day).leaning).toBe(320);
  });

  test("the exact share is of what was judged", () => {
    expect(judgeBands(day).exactShare).toBe(0.25);
  });

  test("nothing judged exactly is a share of zero, not a missing one", () => {
    expect(judgeBands(bands({ middle: 10 })).exactShare).toBe(0);
  });

  test("net and leaning go negative when sellers lead, and may disagree", () => {
    const sold = judgeBands(bands({ ask: 100, bid: 300, nearAsk: 250 }));
    expect(sold.net).toBe(-200);
    expect(sold.leaning).toBe(50);
    expect(judgeBands(bands({ nearBid: 40 })).leaning).toBe(-40);
  });

  test("with nothing judged there is no exact share", () => {
    for (const none of [bands(), bands({ unknown: 900, spreads: 400 })])
      expect(judgeBands(none)).toEqual({
        judged: 0,
        net: 0,
        leaning: 0,
        exactShare: null,
      });
  });
});
