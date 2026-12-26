import { describe, expect, test } from "bun:test";
import { toFill } from "./ibkr";
import { Tape } from "./tape";
import type { Aggressor, Fill } from "./types";

const SESSION = "2026-01-15";
const OPEN = 34_200_000;
const SWEEP = 95;

let nextSequence = 0;
const fill = (changes: Partial<Fill> = {}): Fill => ({
  contract: "NVDA270115C00145000",
  side: "call",
  strike: 145,
  expiry: "2027-01-15",
  ms: OPEN,
  sequence: nextSequence++,
  condition: 0,
  size: 10,
  exchange: 1,
  price: 2,
  bid: 1.5,
  ask: 2,
  ...changes,
});

const separate = (...batches: Fill[][]) => {
  const tape = new Tape(SESSION, true, false);
  for (const batch of batches) tape.ingest(batch);
  return tape;
};

const only = <T>(items: T[]): T => {
  const [item] = items;
  if (item === undefined || items.length !== 1)
    throw new Error(`expected one item, got ${items.length}`);
  return item;
};
const sizes = (tape: Tape) =>
  tape
    .list()
    .map((order) => order.size)
    .sort((a, b) => a - b);

/** Everything a tape shows, free of order ids and listing order. */
const snapshot = (tape: Tape) => ({
  summary: tape.summary,
  minutes: tape.byMinute(),
  orders: tape
    .list()
    .map(({ id: _id, ...order }) => order)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
});

describe("fills kept apart", () => {
  test("fills at one millisecond are orders of their own", () => {
    const tape = separate([
      fill({ size: 1 }),
      fill({ size: 2 }),
      fill({ size: 3 }),
    ]);
    expect(sizes(tape)).toEqual([1, 2, 3]);
    for (const order of tape.list())
      expect(order).toMatchObject({ fills: 1, exchanges: 1 });
    expect(tape.summary).toMatchObject({ volume: 6, trades: 3 });
  });

  test("fills of a sweep are orders of their own, still marked sweeps", () => {
    const tape = separate([
      fill({ condition: SWEEP, size: 1, exchange: 1 }),
      fill({ condition: SWEEP, size: 2, exchange: 2 }),
      fill({ condition: SWEEP, size: 3, exchange: 3, ms: OPEN + 100 }),
    ]);
    expect(sizes(tape)).toEqual([1, 2, 3]);
    expect(tape.list().every((order) => order.sweep)).toBe(true);
  });

  test("fills at one millisecond in separate calls stay apart", () => {
    const tape = separate([fill({ size: 1 })], [fill({ size: 2 })]);
    expect(sizes(tape)).toEqual([1, 2]);
  });

  test("each order has its own id", () => {
    const orders = separate([fill(), fill(), fill()]).list();
    expect(new Set(orders.map((order) => order.id)).size).toBe(3);
  });

  test("the same fills join when joining is left on", () => {
    const tape = new Tape(SESSION, true);
    tape.ingest([fill({ size: 1 }), fill({ size: 2 })]);
    expect(sizes(tape)).toEqual([3]);
  });

  test("a fill seen twice still counts once", () => {
    const seen = fill();
    const tape = separate([seen], [seen]);
    expect(only(tape.list()).size).toBe(10);
    expect(tape.summary.trades).toBe(1);
  });
});

describe("the source's own side", () => {
  // At the ask and at the bid; 10 contracts at $2 or $1.50, 100 shares each.
  const AT_ASK = { price: 2, premium: 2_000 };
  const AT_BID = { price: 1.5, premium: 1_500 };
  const cases: [
    Aggressor,
    typeof AT_ASK,
    "call" | "put",
    "callBuy" | "callSell" | "putBuy" | "putSell" | "unsigned",
  ][] = [
    ["sell", AT_ASK, "call", "callSell"],
    ["sell", AT_ASK, "put", "putSell"],
    ["buy", AT_BID, "call", "callBuy"],
    ["buy", AT_BID, "put", "putBuy"],
    ["mid", AT_ASK, "call", "unsigned"],
    [null, AT_ASK, "call", "unsigned"],
    [null, AT_BID, "put", "unsigned"],
  ];
  test.each(cases)(
    "%p beats a quote that says otherwise (%o, %s)",
    (aggressor, { price, premium }, side, part) => {
      const tape = separate([fill({ aggressor, price, side })]);
      expect(only(tape.list()).aggressor).toBe(aggressor);
      expect(tape.summary.flow).toEqual({
        callBuy: 0,
        callSell: 0,
        putBuy: 0,
        putSell: 0,
        unsigned: 0,
        multiLeg: 0,
        [part]: premium,
      });
    },
  );

  test("the quote decides when the source gives none", () => {
    expect(only(separate([fill()]).list()).aggressor).toBe("buy");
    expect(only(separate([fill({ price: 1.5 })]).list()).aggressor).toBe(
      "sell",
    );
  });

  test("contracts add up the source's side", () => {
    const tape = separate([
      fill({ aggressor: "sell", size: 4 }),
      fill({ aggressor: "buy", price: 1.5, size: 3 }),
      fill({ aggressor: null, size: 2 }),
    ]);
    expect(only(tape.topContracts(10))).toMatchObject({
      volume: 9,
      buyVolume: 3,
      sellVolume: 4,
    });
  });
});

describe("averaged quotes", () => {
  test("an averaged fill makes an averaged order", () => {
    expect(only(separate([fill({ averaged: true })]).list()).averaged).toBe(
      true,
    );
  });

  test("absent means not averaged", () => {
    expect(only(separate([fill()]).list()).averaged).toBe(false);
    expect(only(separate([fill({ averaged: false })]).list()).averaged).toBe(
      false,
    );
  });

  test("orders at one millisecond keep their own mark", () => {
    const tape = separate([
      fill({ size: 1, averaged: true }),
      fill({ size: 2 }),
    ]);
    const marks = tape.list().map((order) => [order.size, order.averaged]);
    expect(Object.fromEntries(marks)).toEqual({ 1: true, 2: false });
  });
});

describe("fills loaded from the latest back", () => {
  const sides: Aggressor[] = ["buy", "sell", "mid", null];
  // Whole seconds, several fills to each, prices that add up exactly.
  const session = Array.from({ length: 400 }, (_, index) =>
    fill({
      ms: OPEN + Math.floor(index / 3) * 7_000,
      sequence: index % 3,
      size: (index % 11) + 1,
      price: index % 2 === 0 ? 2 : 1.5,
      exchange: index % 5,
      aggressor: sides[index % 4],
      averaged: index % 4 !== 0,
    }),
  );
  const pages = (size: number) =>
    Array.from({ length: Math.ceil(session.length / size) }, (_, page) =>
      session.slice(page * size, (page + 1) * size),
    );
  const expected = snapshot(separate(session));

  test("the session adds up to its fills", () => {
    const premium = session.reduce(
      (sum, item) => sum + item.size * item.price * 100,
      0,
    );
    expect(expected.summary).toMatchObject({ trades: 400, premium });
    expect(expected.orders).toHaveLength(400);
  });

  test.each([1, 50, 100])(
    "newest page first, %d fills to a page, shows the same",
    (size) => {
      expect(snapshot(separate(...pages(size).reverse()))).toEqual(expected);
    },
  );

  test("pages overlapping at their edges show the same", () => {
    const overlapping = pages(50).map((_, page) =>
      session.slice(page * 50, (page + 1) * 50 + 5),
    );
    expect(snapshot(separate(...overlapping.reverse()))).toEqual(expected);
  });

  test("minutes ascend although the newest came first", () => {
    const times = separate(...pages(50).reverse())
      .byMinute()
      .map((minute) => minute.time);
    expect(times).toEqual([...times].sort());
    expect(new Set(times).size).toBe(times.length);
  });
});

describe("IBKR's own fills", () => {
  type IbkrFill = Parameters<typeof toFill>[0];
  const CALL = {
    contract: "NVDA270115C00145000",
    side: "call",
    strike: 145,
    expiry: "2027-01-15",
  } as const;
  const PUT = {
    contract: "NVDA270115P00145000",
    side: "put",
    strike: 145,
    expiry: "2027-01-15",
  } as const;

  let nextTrade = 0;
  const trade = (changes: Partial<IbkrFill> = {}): IbkrFill => ({
    ms: OPEN,
    sequence: nextTrade++,
    size: 10,
    exchange: "CBOE",
    price: 2,
    bid: 1.5,
    ask: 2,
    aggressor: "buy",
    averaged: false,
    condition: "",
    ...changes,
  });
  const shown = (...trades: IbkrFill[]) =>
    separate(trades.map((item) => toFill(item, CALL)));
  const flow = {
    callBuy: 0,
    callSell: 0,
    putBuy: 0,
    putSell: 0,
    unsigned: 0,
    multiLeg: 0,
  };

  test("a trade and its contract come through as they are", () => {
    const {
      condition: _condition,
      exchange: _exchange,
      ...rest
    } = trade({
      ms: OPEN + 61_000,
      sequence: 4,
      size: 7,
      price: 1.8,
      bid: 1.6,
      ask: 1.9,
      aggressor: "mid",
      averaged: true,
    });
    expect(
      toFill({ ...rest, condition: "", exchange: "ISE" }, PUT),
    ).toMatchObject({ ...PUT, ...rest });
  });

  test.each([..."fghijklmnopqrstu"])("%s is part of a spread", (condition) => {
    const tape = shown(trade({ condition }));
    expect(only(tape.list())).toMatchObject({ multiLeg: true, sweep: false });
    expect(tape.summary.flow).toEqual({ ...flow, multiLeg: 2_000 });
  });

  test.each(["S", "b", "d"])("%s is a sweep", (condition) => {
    const tape = shown(trade({ condition }));
    expect(only(tape.list())).toMatchObject({
      multiLeg: false,
      sweep: true,
      aggressor: "buy",
    });
    expect(tape.summary).toMatchObject({
      sweepPremium: 2_000,
      flow: { ...flow, callBuy: 2_000 },
    });
  });

  test.each(["a", "c", "e", "I", "J", "v", ""])(
    "%p is an ordinary trade",
    (condition) => {
      const tape = shown(trade({ condition, aggressor: "sell" }));
      expect(only(tape.list())).toMatchObject({
        multiLeg: false,
        sweep: false,
        aggressor: "sell",
      });
      expect(tape.summary).toMatchObject({
        trades: 1,
        sweepPremium: 0,
        flow: { ...flow, callSell: 2_000 },
      });
    },
  );

  test.each(["B", "D", "F", "H"])(
    "%s is a late report without a side",
    (condition) => {
      const given: Aggressor[] = ["buy", "sell", "mid", null];
      for (const aggressor of given) {
        const tape = shown(trade({ condition, aggressor }));
        expect(only(tape.list())).toMatchObject({
          aggressor: null,
          multiLeg: false,
          sweep: false,
        });
        expect(tape.summary).toMatchObject({
          trades: 1,
          flow: { ...flow, unsigned: 2_000 },
        });
      }
    },
  );

  describe.each(["A", "C", "E", "G"])("%s", (condition) => {
    const cancel = (changes: Partial<IbkrFill> = {}) =>
      trade({ condition, ms: OPEN + 60_000, ...changes });

    test("takes back the earlier print", () => {
      const tape = shown(
        trade(),
        trade({ size: 3, ms: OPEN + 1_000 }),
        cancel(),
      );
      expect(sizes(tape)).toEqual([3]);
      expect(tape.summary).toMatchObject({
        trades: 1,
        volume: 3,
        premium: 600,
      });
    });

    test("finds a print loaded after it, on an earlier page", () => {
      const tape = separate(
        [toFill(cancel(), CALL)],
        [toFill(trade(), CALL), toFill(trade({ size: 3 }), CALL)],
      );
      expect(sizes(tape)).toEqual([3]);
      expect(tape.summary).toMatchObject({ trades: 1, volume: 3 });
    });

    test("leaves prints of another size, price or contract", () => {
      const tape = separate([
        toFill(trade({ size: 11 }), CALL),
        toFill(trade({ size: 10, price: 1.95 }), CALL),
        toFill(trade({ size: 10 }), PUT),
        toFill(cancel(), CALL),
      ]);
      expect(sizes(tape)).toEqual([10, 10, 11]);
      expect(tape.summary.trades).toBe(3);
    });

    test("leaves a later print", () => {
      const tape = shown(cancel(), trade({ ms: OPEN + 120_000 }));
      expect(tape.summary).toMatchObject({ trades: 1, volume: 10 });
    });
  });

  const exchanges = [
    "AMEX",
    "BATS",
    "BOX",
    "CBOE",
    "CBOE2",
    "EDGX",
    "EMERALD",
    "GEMINI",
    "ISE",
    "MEMX",
    "MERCURY",
    "MIAX",
    "NASDAQBX",
    "NASDAQOM",
    "PEARL",
    "PHLX",
    "PSE",
    "SAPPHIRE",
  ];
  const numbered = (exchange: string) =>
    toFill(trade({ exchange }), CALL).exchange;

  test("different exchange names stay different", () => {
    expect(new Set(exchanges.map(numbered)).size).toBe(exchanges.length);
  });

  test("one exchange name stays one exchange", () => {
    const first = exchanges.map(numbered);
    expect(exchanges.map(numbered)).toEqual(first);
    expect([...exchanges].reverse().map(numbered).reverse()).toEqual(first);
  });

  test("a sweep joined over three exchanges counts three", () => {
    const tape = new Tape(SESSION, true);
    tape.ingest(
      ["CBOE", "ISE", "PHLX", "ISE"].map((exchange) =>
        toFill(trade({ condition: "S", exchange }), CALL),
      ),
    );
    expect(only(tape.list())).toMatchObject({ fills: 4, exchanges: 3 });
  });
});
