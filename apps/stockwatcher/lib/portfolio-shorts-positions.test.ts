import { describe, expect, test } from "bun:test";
import type { Quote, Trade, TradeSide } from "./models";
import {
  activeToday,
  bookPositions,
  exposureOf,
  positionsFor,
  valuePosition,
} from "./portfolio";

const earlier = "2026-11-02";
const session = "2026-12-02";

let id = 0;
const trade = (
  date: string,
  side: TradeSide,
  quantity: number,
  price: number,
  fees = 0,
  overrides: Partial<Trade> = {},
): Trade => ({
  id: `sh${++id}`,
  bookId: "book",
  symbol: "TSLA",
  side,
  quantity,
  price,
  fees,
  currency: "USD",
  date,
  ...overrides,
});

const quote = (
  price: number,
  previous: number | null,
  overrides: Partial<Quote> = {},
): Quote => ({
  symbol: "TSLA",
  name: "Tesla",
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
  ...overrides,
});

const single = (trades: Trade[]) => {
  const positions = positionsFor(trades);
  expect(positions).toHaveLength(1);
  return positions[0];
};

describe("short positions", () => {
  test("a short holds a negative quantity and minus the net proceeds", () => {
    const position = single([trade("2026-11-02", "short", 10, 100, 1)]);
    expect(position.quantity).toBe(-10);
    // −(10 × 100 − 1)
    expect(position.cost).toBeCloseTo(-999, 9);
    expect(position.realized).toBeCloseTo(0, 9);
  });

  test("a partial cover realises its share of the proceeds", () => {
    const position = single([
      trade("2026-11-02", "short", 10, 100, 1),
      trade("2026-11-03", "cover", 4, 90, 2),
    ]);
    // 4/10 × 999 − (4 × 90 + 2)
    expect(position.realized).toBeCloseTo(399.6 - 362, 9);
    expect(position.quantity).toBeCloseTo(-6, 9);
    expect(position.cost).toBeCloseTo(-599.4, 9);
  });

  test("a full cover leaves no quantity and no cost", () => {
    const position = single([
      trade("2026-11-02", "short", 10, 100, 1),
      trade("2026-11-03", "cover", 10, 90, 2),
    ]);
    expect(position.quantity).toBeCloseTo(0, 9);
    expect(position.cost).toBeCloseTo(0, 9);
    // 999 − 902
    expect(position.realized).toBeCloseTo(97, 9);
  });

  test("covering above the short price realises a loss", () => {
    const position = single([
      trade("2026-11-02", "short", 10, 100),
      trade("2026-11-03", "cover", 10, 130),
    ]);
    expect(position.realized).toBeCloseTo(-300, 9);
  });

  test("covering in two parts leaves no residue", () => {
    const position = single([
      trade("2026-11-02", "short", 3, 100, 1),
      trade("2026-11-03", "cover", 1, 90),
      trade("2026-11-04", "cover", 2, 80),
    ]);
    expect(position.quantity).toBeCloseTo(0, 9);
    expect(position.cost).toBeCloseTo(0, 9);
    // 299 − 90 − 160
    expect(position.realized).toBeCloseTo(49, 9);
  });

  test("several shorts average their proceeds", () => {
    const position = single([
      trade("2026-11-02", "short", 10, 100, 1),
      trade("2026-11-03", "short", 10, 110, 1),
      trade("2026-11-04", "cover", 5, 100),
    ]);
    // proceeds 999 + 1099 = 2098; a quarter is covered for 500
    expect(position.quantity).toBeCloseTo(-15, 9);
    expect(position.cost).toBeCloseTo(-1573.5, 9);
    expect(position.realized).toBeCloseTo(524.5 - 500, 9);
  });

  test("a symbol can go long after its short is closed", () => {
    const position = single([
      trade("2026-11-02", "short", 10, 100),
      trade("2026-11-03", "cover", 10, 90),
      trade("2026-11-04", "buy", 5, 95, 1),
    ]);
    expect(position.quantity).toBeCloseTo(5, 9);
    expect(position.cost).toBeCloseTo(476, 9);
    expect(position.realized).toBeCloseTo(100, 9);
  });

  test("a symbol can go short after its long is closed", () => {
    const position = single([
      trade("2026-11-02", "buy", 10, 90),
      trade("2026-11-03", "sell", 10, 100),
      trade("2026-11-04", "short", 4, 105),
    ]);
    expect(position.quantity).toBeCloseTo(-4, 9);
    expect(position.cost).toBeCloseTo(-420, 9);
    expect(position.realized).toBeCloseTo(100, 9);
  });

  test("symbols and currencies are held apart", () => {
    const positions = positionsFor([
      trade("2026-11-02", "short", 10, 100),
      trade("2026-11-02", "buy", 3, 80, 0, { currency: "EUR" }),
      trade("2026-11-02", "buy", 7, 50, 0, { symbol: "AAPL" }),
    ]);
    const quantities = Object.fromEntries(
      positions.map((p) => [`${p.symbol}:${p.currency}`, p.quantity]),
    );
    expect(quantities).toEqual({
      "TSLA:USD": -10,
      "TSLA:EUR": 3,
      "AAPL:USD": 7,
    });
  });

  test("cost less realised P&L always equals the net cash paid in", () => {
    const trades = [
      trade("2026-11-02", "short", 12, 100, 1.5),
      trade("2026-11-03", "short", 8, 111.25, 0.75),
      trade("2026-11-04", "cover", 7, 96.4, 1),
      trade("2026-11-05", "short", 2, 93, 0.1),
      trade("2026-11-06", "cover", 15, 120, 2),
      trade("2026-11-09", "buy", 6, 118, 1),
      trade("2026-11-10", "sell", 4, 125, 1),
      trade("2026-11-11", "sell", 2, 119, 1),
      trade("2026-11-12", "short", 9, 117, 3),
    ];
    for (let n = 1; n <= trades.length; n++) {
      const slice = trades.slice(0, n);
      const paid = slice.reduce(
        (sum, t) =>
          t.side === "buy" || t.side === "cover"
            ? sum + t.quantity * t.price + t.fees
            : sum - t.quantity * t.price + t.fees,
        0,
      );
      const position = single(slice);
      expect(position.cost - position.realized).toBeCloseTo(paid, 6);
    }
  });
});

describe("trade order", () => {
  test("trades apply by date, whatever the input order", () => {
    const position = single([
      trade("2026-11-05", "cover", 4, 90),
      trade("2026-11-02", "short", 10, 100),
    ]);
    expect(position.quantity).toBeCloseTo(-6, 9);
    expect(position.realized).toBeCloseTo(40, 9);
  });

  test("a short and its cover can share a day", () => {
    const position = single([
      trade("2026-11-02", "short", 10, 100),
      trade("2026-11-02", "cover", 10, 90),
    ]);
    expect(position.quantity).toBeCloseTo(0, 9);
    expect(position.realized).toBeCloseTo(100, 9);
  });

  test("a cover entered before its same-day short is refused", () => {
    expect(() =>
      positionsFor([
        trade("2026-11-02", "cover", 10, 90),
        trade("2026-11-02", "short", 10, 100),
      ]),
    ).toThrow();
  });
});

describe("refused trades", () => {
  const refused: [string, Trade[]][] = [
    [
      "selling more than held",
      [trade(earlier, "buy", 10, 100), trade(session, "sell", 11, 100)],
    ],
    ["selling with nothing held", [trade(earlier, "sell", 1, 100)]],
    [
      "shorting while long",
      [trade(earlier, "buy", 10, 100), trade(session, "short", 1, 100)],
    ],
    [
      "buying while short",
      [trade(earlier, "short", 10, 100), trade(session, "buy", 1, 100)],
    ],
    [
      "covering more than is short",
      [trade(earlier, "short", 10, 100), trade(session, "cover", 11, 100)],
    ],
    ["covering with nothing short", [trade(earlier, "cover", 1, 100)]],
    [
      "selling a short position",
      [trade(earlier, "short", 10, 100), trade(session, "sell", 1, 100)],
    ],
    [
      "covering a long position",
      [trade(earlier, "buy", 10, 100), trade(session, "cover", 1, 100)],
    ],
    [
      "covering again after a full cover",
      [
        trade(earlier, "short", 10, 100),
        trade("2026-11-03", "cover", 10, 100),
        trade(session, "cover", 1, 100),
      ],
    ],
  ];
  test.each(refused)("%s", (_, trades) => {
    expect(() => positionsFor(trades)).toThrow();
  });
});

describe("valuing a short", () => {
  test("a falling price gains on the position and on the day", () => {
    const v = valuePosition(
      single([trade(earlier, "short", 10, 100)]),
      quote(90, 95),
    );
    expect(v.marketValue).toBeCloseTo(-900, 9);
    expect(v.unrealized).toBeCloseTo(100, 9);
    expect(v.dayChange).toBeCloseTo(50, 9);
    expect(v.dayPercent).toBeCloseTo((50 / 950) * 100, 9);
  });

  test("a rising price loses on the position and on the day", () => {
    const v = valuePosition(
      single([trade(earlier, "short", 10, 100)]),
      quote(120, 95),
    );
    expect(v.marketValue).toBeCloseTo(-1200, 9);
    expect(v.unrealized).toBeCloseTo(-200, 9);
    expect(v.dayChange).toBeCloseTo(-250, 9);
    expect(v.dayPercent).toBeCloseTo((-250 / 950) * 100, 9);
  });

  test("opening fees come out of the unrealised gain", () => {
    const v = valuePosition(
      single([trade(earlier, "short", 10, 100, 1)]),
      quote(90, 95),
    );
    expect(v.unrealized).toBeCloseTo(99, 9);
  });

  test("a short opened this session is measured from its fill", () => {
    const v = valuePosition(
      single([trade(session, "short", 10, 100, 1)]),
      quote(98, 105),
    );
    // 10 × (100 − 98) − 1 fee; the previous close of 105 is irrelevant
    expect(v.dayChange).toBeCloseTo(19, 9);
    expect(v.dayPercent).toBeGreaterThan(0);
  });

  test("a short opened this session needs no previous close", () => {
    const v = valuePosition(
      single([trade(session, "short", 5, 104)]),
      quote(105, null),
    );
    expect(v.dayChange).toBeCloseTo(-5, 9);
  });

  test("a short held without a previous close has no day change", () => {
    const v = valuePosition(
      single([trade(earlier, "short", 5, 104)]),
      quote(105, null),
    );
    expect(v.dayChange).toBeNull();
    expect(v.dayPercent).toBeNull();
  });

  test("adding to a short counts the addition from its fill", () => {
    const v = valuePosition(
      single([
        trade(earlier, "short", 10, 100),
        trade(session, "short", 5, 97),
      ]),
      quote(90, 95),
    );
    // 10 × (95 − 90) + 5 × (97 − 90)
    expect(v.dayChange).toBeCloseTo(85, 9);
  });

  test("a short covered this session keeps its session P&L", () => {
    const position = single([
      trade(earlier, "short", 10, 100),
      trade(session, "cover", 10, 92, 1),
    ]);
    const at = quote(99, 95);
    const v = valuePosition(position, at);
    expect(v.marketValue).toBeCloseTo(0, 9);
    // 10 × (95 − 92) − 1 fee; the later rise to 99 is not ours
    expect(v.dayChange).toBeCloseTo(29, 9);
    expect(activeToday(position, at)).toBe(true);
  });

  test("a partial cover splits the day between cover price and quote", () => {
    const v = valuePosition(
      single([
        trade(earlier, "short", 10, 100),
        trade(session, "cover", 4, 92),
      ]),
      quote(90, 95),
    );
    // 4 × (95 − 92) + 6 × (95 − 90)
    expect(v.dayChange).toBeCloseTo(42, 9);
  });

  test("a short opened and covered in one session keeps its round trip", () => {
    const v = valuePosition(
      single([
        trade(session, "short", 10, 100, 1),
        trade(session, "cover", 10, 97, 1),
      ]),
      quote(110, 95),
    );
    expect(v.dayChange).toBeCloseTo(28, 9);
  });

  test("turning from long to short in one session adds both legs", () => {
    const v = valuePosition(
      single([
        trade(earlier, "buy", 10, 90),
        trade(session, "sell", 10, 103),
        trade(session, "short", 5, 104),
      ]),
      quote(105, 100),
    );
    expect(v.marketValue).toBeCloseTo(-525, 9);
    // 10 × (103 − 100) + 5 × (104 − 105)
    expect(v.dayChange).toBeCloseTo(25, 9);
  });

  test("a stale listing's short has no day change on the book's day", () => {
    const v = valuePosition(
      single([trade(earlier, "short", 10, 100)]),
      quote(90, 95),
      "2026-12-03",
    );
    expect(v.dayChange).toBeCloseTo(0, 9);
    expect(v.dayPercent).toBeCloseTo(0, 9);
    expect(v.unrealized).toBeCloseTo(100, 9);
  });

  test("long and short of one trade mirror each other", () => {
    const at = quote(93, 95);
    const long = valuePosition(single([trade(earlier, "buy", 10, 100)]), at);
    const short = valuePosition(single([trade(earlier, "short", 10, 100)]), at);
    expect(long.unrealized).toBeCloseTo(-70, 9);
    expect(short.unrealized).toBeCloseTo(70, 9);
    expect(long.dayChange).toBeCloseTo(-20, 9);
    expect(short.dayChange).toBeCloseTo(20, 9);
  });
});

describe("positions across books", () => {
  const books = [{ id: "a" }, { id: "b" }];

  test("longs in one symbol merge", () => {
    const positions = bookPositions(books, [
      trade(earlier, "buy", 10, 100, 0, { bookId: "a" }),
      trade(earlier, "buy", 10, 120, 0, { bookId: "b" }),
    ]);
    expect(positions).toHaveLength(1);
    expect(positions[0].quantity).toBeCloseTo(20, 9);
    expect(positions[0].cost).toBeCloseTo(2200, 9);
  });

  test("shorts in one symbol merge", () => {
    const positions = bookPositions(books, [
      trade(earlier, "short", 10, 100, 0, { bookId: "a" }),
      trade(earlier, "short", 5, 120, 0, { bookId: "b" }),
    ]);
    expect(positions).toHaveLength(1);
    expect(positions[0].quantity).toBeCloseTo(-15, 9);
    expect(positions[0].cost).toBeCloseTo(-1600, 9);
  });

  test("a long is never netted against another book's short", () => {
    const positions = bookPositions(books, [
      trade(earlier, "buy", 10, 100, 0, { bookId: "a" }),
      trade(earlier, "short", 4, 110, 0, { bookId: "b" }),
    ]);
    const sorted = positions
      .map((p) => [p.symbol, p.quantity, p.cost])
      .sort((x, y) => Number(x[1]) - Number(y[1]));
    expect(sorted).toEqual([
      ["TSLA", -4, -440],
      ["TSLA", 10, 1000],
    ]);
  });

  test("equal and opposite books keep both legs", () => {
    const positions = bookPositions(books, [
      trade(earlier, "buy", 10, 100, 0, { bookId: "a" }),
      trade(earlier, "short", 10, 100, 0, { bookId: "b" }),
    ]);
    expect(positions.map((p) => p.quantity).sort((x, y) => x - y)).toEqual([
      -10, 10,
    ]);
  });

  test("the order of the books does not matter", () => {
    const trades = [
      trade(earlier, "buy", 10, 100, 0, { bookId: "a" }),
      trade(earlier, "short", 4, 110, 0, { bookId: "b" }),
      trade(earlier, "short", 3, 120, 0, { bookId: "c" }),
      trade(earlier, "buy", 2, 90, 0, { bookId: "d" }),
    ];
    const summary = (ids: string[]) =>
      bookPositions(
        ids.map((bookId) => ({ id: bookId })),
        trades,
      )
        .map((p) => ({ quantity: p.quantity, cost: p.cost }))
        .sort((x, y) => x.quantity - y.quantity);
    const expected = [
      { quantity: -7, cost: -800 },
      { quantity: 12, cost: 1180 },
    ];
    expect(summary(["a", "b", "c", "d"])).toEqual(expected);
    expect(summary(["d", "c", "b", "a"])).toEqual(expected);
    expect(summary(["b", "a", "d", "c"])).toEqual(expected);
  });
});

describe("exposure", () => {
  const cases: [string, number[], [number, number, number, number]][] = [
    ["nothing", [], [0, 0, 0, 0]],
    ["long only", [600, 400], [1000, 0, 1000, 1000]],
    ["short only", [-300, -200], [0, 500, 500, -500]],
    ["long and short", [1000, -400, 200, -100], [1200, 500, 1700, 700]],
    ["offsetting legs", [1000, -1000], [1000, 1000, 2000, 0]],
  ];
  test.each(cases)("%s", (_, values, [long, short, gross, net]) => {
    const exposure = exposureOf(values);
    expect(exposure.long).toBeCloseTo(long, 9);
    expect(exposure.short).toBeCloseTo(short, 9);
    expect(exposure.gross).toBeCloseTo(gross, 9);
    expect(exposure.net).toBeCloseTo(net, 9);
  });
});
