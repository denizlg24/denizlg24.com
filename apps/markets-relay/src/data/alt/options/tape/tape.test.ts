import { describe, expect, test } from "bun:test";
import { midnight, Tape } from "./tape";
import type { Aggressor, Fill, TapeFlow, TapeOrder } from "./types";

const SESSION = "2026-01-15";
const OPEN = 34_200_000;
const ORDINARY = 18;
const SWEEP = 95;
const SPREAD = 130;
const CANCEL = 40;

const CALL = {
  contract: "AAPL260220C00200000",
  side: "call",
  strike: 200,
  expiry: "2026-02-20",
} as const;
const PUT = {
  contract: "AAPL260220P00200000",
  side: "put",
  strike: 200,
  expiry: "2026-02-20",
} as const;

const BUY = { price: 2, bid: 1.5, ask: 2 };
const SELL = { price: 1.5, bid: 1.5, ask: 2 };
const MID = { price: 1.75, bid: 1.5, ask: 2 };
const UNQUOTED = { price: 2, bid: 0, ask: 0 };

let nextSequence = 1;
const fill = (changes: Partial<Fill> = {}): Fill => ({
  ...CALL,
  ...BUY,
  ms: OPEN,
  sequence: nextSequence++,
  condition: ORDINARY,
  size: 10,
  exchange: 1,
  ...changes,
});

const tapeOf = (...batches: Fill[][]) => {
  const tape = new Tape(SESSION, true);
  for (const batch of batches) tape.ingest(batch);
  return tape;
};

const only = <T>(items: T[]): T => {
  const [item] = items;
  if (item === undefined || items.length !== 1)
    throw new Error(`expected one item, got ${items.length}`);
  return item;
};

const NO_FLOW: TapeFlow = {
  callBuy: 0,
  callSell: 0,
  putBuy: 0,
  putSell: 0,
  unsigned: 0,
  multiLeg: 0,
};
const PARTS = [
  "callBuy",
  "callSell",
  "putBuy",
  "putSell",
  "unsigned",
  "multiLeg",
] as const;

const flowSum = (flow: TapeFlow) =>
  PARTS.reduce((sum, part) => sum + flow[part], 0);

const addMinutes = (minutes: TapeFlow[]) => {
  const total = { ...NO_FLOW };
  for (const minute of minutes)
    for (const part of PARTS) total[part] += minute[part];
  return total;
};

/** Everything a tape shows, free of order ids and listing order. */
const snapshot = (tape: Tape) => ({
  summary: tape.summary,
  minutes: tape.byMinute(),
  contracts: tape
    .topContracts(1_000)
    .sort((a, b) => a.contract.localeCompare(b.contract)),
  orders: tape
    .list()
    .map(({ id: _id, ...order }) => order)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
});

const random = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
};
const pick = <T>(items: readonly T[], index: number): T => {
  const item = items[index];
  if (item === undefined) throw new Error(`nothing at ${index}`);
  return item;
};
const shuffled = (fills: Fill[], seed: number) => {
  const next = random(seed);
  return fills
    .map((item) => ({ item, key: next(1_000_000) }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);
};

/** A busy session in prices and sizes that add up exactly in binary. */
const busySession = (count: number, seed: number) => {
  const next = random(seed);
  let ms = OPEN;
  return Array.from({ length: count }, () => {
    ms += pick([0, 3, 120, 299, 450, 20_000], next(6));
    return fill({
      ...pick([CALL, PUT], next(2)),
      ...pick([BUY, SELL, MID, UNQUOTED], next(4)),
      ms,
      condition: pick([18, 18, 95, 126, 128, 130, 35, 145, 146, 2], next(10)),
      size: pick([1, 7, 40, 100, 600], next(5)),
      exchange: next(16),
    });
  });
};

const expectedAggressor = ({ condition, price, bid, ask }: Fill): Aggressor => {
  if (condition === 145) return "buy";
  if (condition === 146) return "sell";
  if (condition === 2 || ask === 0) return null;
  if (price >= ask) return "buy";
  return price <= bid ? "sell" : "mid";
};
const expectedPart = (item: Fill): keyof TapeFlow => {
  if ([35, 130].includes(item.condition)) return "multiLeg";
  const aggressor = expectedAggressor(item);
  if (aggressor === "buy") return item.side === "call" ? "callBuy" : "putBuy";
  if (aggressor === "sell")
    return item.side === "call" ? "callSell" : "putSell";
  return "unsigned";
};

describe("totals", () => {
  test("an empty tape is all zeroes", () => {
    const tape = tapeOf([]);
    expect(tape.summary).toEqual({
      flow: NO_FLOW,
      volume: 0,
      premium: 0,
      callVolume: 0,
      putVolume: 0,
      sweepPremium: 0,
      blockPremium: 0,
      trades: 0,
    });
    expect(tape.list()).toEqual([]);
    expect(tape.topContracts(10)).toEqual([]);
    expect(tape.listedFrom).toBe(0);
  });

  const placed: [string, Partial<Fill>, keyof TapeFlow, number][] = [
    ["a bought call", { ...CALL, ...BUY }, "callBuy", 2_000],
    ["a sold call", { ...CALL, ...SELL }, "callSell", 1_500],
    ["a bought put", { ...PUT, ...BUY }, "putBuy", 2_000],
    ["a sold put", { ...PUT, ...SELL }, "putSell", 1_500],
    ["a print between the quotes", MID, "unsigned", 1_750],
    ["a print without a quote", UNQUOTED, "unsigned", 2_000],
    ["a late print at the ask", { condition: 13 }, "unsigned", 2_000],
    ["a multi-leg print at the ask", { condition: SPREAD }, "multiLeg", 2_000],
    [
      "a multi-leg print at the bid",
      { ...PUT, ...SELL, condition: 35 },
      "multiLeg",
      1_500,
    ],
    [
      "a multi-leg print between the quotes",
      { ...MID, condition: 147 },
      "multiLeg",
      1_750,
    ],
  ];
  test.each(placed)(
    "%s counts once, in its part",
    (_name, changes, part, premium) => {
      const { flow, premium: total } = tapeOf([fill(changes)]).summary;
      expect(flow).toEqual({ ...NO_FLOW, [part]: premium });
      expect(total).toBe(premium);
    },
  );

  test("volumes count contracts and trades count prints", () => {
    const { summary } = tapeOf([
      fill({ ...CALL, size: 3 }),
      fill({ ...CALL, size: 4, condition: SPREAD }),
      fill({ ...PUT, size: 11 }),
    ]);
    expect(summary).toMatchObject({
      volume: 18,
      callVolume: 7,
      putVolume: 11,
      trades: 3,
    });
  });

  test("sweep and block premium add up their own prints", () => {
    const { summary } = tapeOf([
      fill({ condition: SWEEP, size: 10 }),
      fill({ condition: 126, size: 20, ms: OPEN + 5_000 }),
      fill({ condition: SWEEP, size: 500, ms: OPEN + 10_000 }),
      fill({ size: 600, ms: OPEN + 15_000 }),
      fill({ size: 499, ms: OPEN + 20_000 }),
    ]);
    expect(summary.sweepPremium).toBe(2_000 + 4_000 + 100_000);
    expect(summary.blockPremium).toBe(100_000 + 120_000);
  });

  test("minutes ascend and split at the minute", () => {
    const minutes = tapeOf([
      fill({ ms: OPEN + 60_000, size: 2 }),
      fill({ ms: OPEN + 59_999, size: 3 }),
      fill({ ms: OPEN, size: 5 }),
    ])
      .byMinute()
      .filter((minute) => flowSum(minute) > 0);
    expect(minutes.map((minute) => minute.callBuy)).toEqual([1_600, 400]);
    const times = minutes.map((minute) => minute.time);
    expect(times).toEqual([...times].sort());
  });

  test("a whole session agrees with its prints added up one by one", () => {
    const fills = busySession(3_000, 7);
    const flow = { ...NO_FLOW };
    let volume = 0;
    let sweepPremium = 0;
    let blockPremium = 0;
    for (const item of fills) {
      const premium = item.price * item.size * 100;
      flow[expectedPart(item)] += premium;
      volume += item.size;
      if ([95, 126, 128].includes(item.condition)) sweepPremium += premium;
      if (item.size >= 100 && premium >= 100_000) blockPremium += premium;
    }
    const tape = tapeOf(fills);
    expect(tape.summary).toMatchObject({
      flow,
      volume,
      sweepPremium,
      blockPremium,
      premium: flowSum(flow),
      trades: fills.length,
    });
    expect(tape.summary.callVolume + tape.summary.putVolume).toBe(volume);
    expect(addMinutes(tape.byMinute())).toEqual(flow);

    const orders = tape.list();
    const total = (value: (order: TapeOrder) => number) =>
      orders.reduce((sum, order) => sum + value(order), 0);
    expect(total((order) => order.size)).toBe(volume);
    expect(total((order) => order.premium)).toBeCloseTo(flowSum(flow), 4);
    expect(total((order) => order.fills)).toBe(fills.length);
  });
});

describe("repeated and unordered fills", () => {
  test("a fill seen twice counts once", () => {
    const item = fill();
    const once = snapshot(tapeOf([item]));
    expect(snapshot(tapeOf([item, { ...item }]))).toEqual(once);
    expect(snapshot(tapeOf([item], [{ ...item }]))).toEqual(once);
  });

  test("like fills with their own sequence all count", () => {
    expect(tapeOf([fill(), fill()]).summary.trades).toBe(2);
  });

  test("overlapping polls equal one complete poll", () => {
    const fills = busySession(600, 11);
    const tape = new Tape(SESSION, true);
    for (let from = 0; from < fills.length; from += 50)
      tape.ingest(fills.slice(Math.max(0, from - 30), from + 50));
    expect(snapshot(tape)).toEqual(snapshot(tapeOf(fills)));
  });

  test("the order within a batch does not matter", () => {
    const fills = busySession(600, 13);
    const expected = snapshot(tapeOf(fills));
    for (const seed of [1, 2, 3])
      expect(snapshot(tapeOf(shuffled(fills, seed)))).toEqual(expected);
    expect(snapshot(tapeOf([...fills].reverse()))).toEqual(expected);
  });

  test("settling changes nothing already counted or listed", () => {
    const tape = tapeOf(busySession(300, 17));
    const before = structuredClone(snapshot(tape));
    tape.settle(57_600_000);
    expect(snapshot(tape)).toEqual(before);
  });
});

describe("orders", () => {
  const sweep = (after: number, changes: Partial<Fill> = {}) =>
    fill({ condition: SWEEP, ms: OPEN + after, ...changes });
  const sizes = (tape: Tape) =>
    tape
      .list()
      .map((order) => order.size)
      .sort((a, b) => a - b);

  test("a single print is an order of its own", () => {
    expect(only(tapeOf([fill()]).list())).toMatchObject({
      ...CALL,
      ...BUY,
      size: 10,
      premium: 2_000,
      aggressor: "buy",
      sweep: false,
      block: false,
      multiLeg: false,
      fills: 1,
      exchanges: 1,
    });
  });

  test("sweep fills join into one order", () => {
    const order = only(
      tapeOf([
        sweep(0, { size: 10, price: 2, exchange: 4 }),
        sweep(100, { size: 30, price: 2.4, exchange: 7 }),
        sweep(200, { size: 10, price: 2, exchange: 4 }),
      ]).list(),
    );
    expect(order).toMatchObject({
      size: 50,
      aggressor: "buy",
      sweep: true,
      fills: 3,
      exchanges: 2,
    });
    expect(order.premium).toBeCloseTo(11_200, 6);
    expect(order.price).toBeCloseTo(2.24, 6);
    expect(Date.parse(order.time)).toBe(Date.parse("2026-01-15T14:30:00Z"));
  });

  test("the 300 ms run from the previous fill, not the first", () => {
    expect(sizes(tapeOf([sweep(0), sweep(300), sweep(600)]))).toEqual([30]);
  });

  test("301 ms apart are two orders", () => {
    expect(sizes(tapeOf([sweep(0), sweep(301)]))).toEqual([10, 10]);
  });

  test.each<[string, Partial<Fill>]>([
    ["contract", PUT],
    ["aggressor", SELL],
    ["condition", { condition: 126 }],
  ])("another %s is another order", (_name, changes) => {
    expect(sizes(tapeOf([sweep(0), sweep(10, changes)]))).toEqual([10, 10]);
  });

  test("prints of other contracts in between do not split a sweep", () => {
    expect(
      sizes(tapeOf([sweep(0), sweep(50, { ...PUT, size: 1 }), sweep(100)])),
    ).toEqual([1, 20]);
  });

  test("ordinary fills join only at the same millisecond", () => {
    expect(sizes(tapeOf([fill(), fill()]))).toEqual([20]);
    expect(sizes(tapeOf([fill(), fill({ ms: OPEN + 1 })]))).toEqual([10, 10]);
  });

  test("ordinary fills at one millisecond stay apart by contract and side", () => {
    expect(sizes(tapeOf([fill(), fill(PUT), fill(SELL)]))).toEqual([
      10, 10, 10,
    ]);
  });

  test("fills join across two polls", () => {
    const order = only(
      tapeOf([sweep(0, { exchange: 1 })], [sweep(250, { exchange: 2 })]).list(),
    );
    expect(order).toMatchObject({
      size: 20,
      premium: 4_000,
      fills: 2,
      exchanges: 2,
    });
    expect(only(tapeOf([fill()], [fill()]).list()).size).toBe(20);
  });

  test("small prints do not add up to a block", () => {
    const tape = tapeOf([sweep(0, { size: 400 }), sweep(10, { size: 400 })]);
    expect(only(tape.list())).toMatchObject({ size: 800, block: false });
    expect(tape.summary.blockPremium).toBe(0);
  });

  test("one block print makes the order a block", () => {
    const tape = tapeOf([
      sweep(0, { size: 5 }),
      sweep(10, { size: 500 }),
      sweep(20, { size: 5 }),
    ]);
    expect(only(tape.list())).toMatchObject({ size: 510, block: true });
    expect(tape.summary.blockPremium).toBe(100_000);
  });

  test("a multi-leg order says so", () => {
    expect(only(tapeOf([fill({ condition: SPREAD })]).list())).toMatchObject({
      multiLeg: true,
      sweep: false,
    });
  });

  test("a minimum premium leaves out smaller orders", () => {
    const tape = tapeOf([
      fill({ size: 10 }),
      fill({ size: 20, ms: OPEN + 1 }),
      fill({ size: 30, ms: OPEN + 2 }),
    ]);
    const listed = (minimum: number) =>
      tape
        .list(minimum)
        .map((order) => order.premium)
        .sort((a, b) => a - b);
    expect(listed(4_000)).toEqual([4_000, 6_000]);
    expect(listed(4_000.01)).toEqual([6_000]);
    expect(listed(6_001)).toEqual([]);
  });
});

describe("cancels", () => {
  const cancel = (after: number, changes: Partial<Fill> = {}) =>
    fill({ condition: CANCEL, ms: OPEN + after, ...changes });
  const other = fill({ ms: OPEN + 500, size: 3, price: 2.5 });

  test.each([40, 41, 42, 43, 44])(
    "condition %d takes the print back as if never traded",
    (condition) => {
      const printed = fill({ size: 600 });
      const expected = snapshot(tapeOf([other]));
      const cancelled = snapshot(
        tapeOf([printed, other, cancel(1_000, { condition, size: 600 })]),
      );
      expect(cancelled.summary).toEqual(expected.summary);
      expect(cancelled.orders).toEqual(expected.orders);
      expect(cancelled.minutes.filter((minute) => flowSum(minute) > 0)).toEqual(
        expected.minutes,
      );
      expect(cancelled.contracts).toEqual(expected.contracts);
    },
  );

  test("a cancel in a later poll finds its print", () => {
    const { summary, orders } = snapshot(
      tapeOf([fill(), other], [cancel(90_000)]),
    );
    const expected = snapshot(tapeOf([other]));
    expect(summary).toEqual(expected.summary);
    expect(orders).toEqual(expected.orders);
  });

  test("a cancelled sweep leaves no sweep premium", () => {
    const { summary } = tapeOf([fill({ condition: SWEEP }), cancel(1_000)]);
    expect(summary).toMatchObject({
      sweepPremium: 0,
      premium: 0,
      volume: 0,
      trades: 0,
    });
  });

  test("of like prints the latest goes", () => {
    const tape = tapeOf([
      fill({ ms: OPEN }),
      fill({ ms: OPEN + 60_000 }),
      cancel(120_000),
    ]);
    expect(Date.parse(only(tape.list()).time)).toBe(
      Date.parse("2026-01-15T14:30:00Z"),
    );
    expect(tape.summary.volume).toBe(10);
  });

  test("a print after the cancel stays", () => {
    const tape = tapeOf([cancel(0), fill({ ms: OPEN + 1_000 })]);
    expect(tape.summary).toMatchObject({ trades: 1, premium: 2_000 });
    expect(tape.list()).toHaveLength(1);
  });

  test("each cancel takes back one print", () => {
    const prints = [0, 1_000, 2_000].map((after) => fill({ ms: OPEN + after }));
    const tape = tapeOf([...prints, cancel(3_000), cancel(3_001)]);
    expect(tape.summary.trades).toBe(1);
    expect(tape.list()).toHaveLength(1);
  });

  test("a cancel polled twice takes back one print", () => {
    const again = cancel(3_000);
    const prints = [fill(), fill({ ms: OPEN + 1_000 })];
    expect(tapeOf([...prints, again], [{ ...again }]).summary.trades).toBe(1);
  });

  test.each<[string, Partial<Fill>]>([
    ["contract", PUT],
    ["size", { size: 11 }],
    ["price", { price: 1.95 }],
  ])("a cancel of another %s changes nothing", (_name, changes) => {
    const printed = fill();
    const expected = structuredClone(snapshot(tapeOf([printed])));
    expect(snapshot(tapeOf([printed, cancel(1_000, changes)]))).toEqual(
      expected,
    );
  });
});

describe("contracts", () => {
  test("rank by premium with the largest first", () => {
    const tape = tapeOf([
      fill({ size: 10 }),
      fill({ ...PUT, size: 30 }),
      fill({ contract: "AAPL260220C00210000", strike: 210, size: 20 }),
    ]);
    expect(tape.topContracts(10).map((item) => item.premium)).toEqual([
      6_000, 4_000, 2_000,
    ]);
    expect(tape.topContracts(2).map((item) => item.contract)).toEqual([
      PUT.contract,
      "AAPL260220C00210000",
    ]);
  });

  test("bought and sold volume leave out multi-leg prints", () => {
    const [item] = tapeOf([
      fill({ size: 5 }),
      fill({ ...SELL, size: 7, ms: OPEN + 10 }),
      fill({ ...MID, size: 11, ms: OPEN + 20 }),
      fill({ size: 13, condition: SPREAD, ms: OPEN + 30 }),
      fill({ ...SELL, size: 17, condition: SPREAD, ms: OPEN + 40 }),
    ]).topContracts(1);
    expect(item).toMatchObject({
      ...CALL,
      volume: 53,
      buyVolume: 5,
      sellVolume: 7,
    });
  });

  test("last is the latest price whatever order the fills came in", () => {
    const [item] = tapeOf([
      fill({ price: 2.2, ms: OPEN + 2_000 }),
      fill({ price: 2.6, ms: OPEN + 1_000 }),
      fill({ price: 2.1, ms: OPEN }),
    ]).topContracts(1);
    expect(item?.last).toBe(2.2);
  });
});

describe("New York time", () => {
  test.each([
    ["2026-01-15", "2026-01-15T14:30:00Z"],
    ["2026-07-15", "2026-07-15T13:30:00Z"],
    ["2026-03-06", "2026-03-06T14:30:00Z"],
    ["2026-03-09", "2026-03-09T13:30:00Z"],
    ["2026-10-30", "2026-10-30T13:30:00Z"],
    ["2026-11-02", "2026-11-02T14:30:00Z"],
  ])("the open on %s is %s", (session, instant) => {
    const tape = new Tape(session);
    tape.ingest([fill({ ms: OPEN })]);
    const { time } = only(tape.list());
    expect(time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);
    expect(Date.parse(time)).toBe(Date.parse(instant));
    expect(midnight(session) + OPEN).toBe(Date.parse(instant));
  });

  test("order times keep their milliseconds", () => {
    const { time } = only(tapeOf([fill({ ms: OPEN + 471 })]).list());
    expect(Date.parse(time)).toBe(Date.parse("2026-01-15T14:30:00.471Z"));
  });
});

describe("a long tape", () => {
  const COUNT = 60_000;
  /** One order each: small ones, and every 500th worth $50,000 or more. */
  const flood = () =>
    Array.from({ length: COUNT }, (_, index) =>
      fill({
        ms: OPEN + index * 300 + (index % 7),
        size: index % 500 === 0 ? 250 + (index % 11) : 1 + (index % 90),
      }),
    );
  const poll = (tape: Tape, fills: Fill[]) => {
    for (let from = 0; from < fills.length; from += 2_000)
      tape.ingest(fills.slice(from, from + 2_000));
    return tape;
  };
  const instants = (orders: TapeOrder[]) =>
    new Set(orders.map((order) => Date.parse(order.time)));
  const instantOf = (item: Fill) =>
    Date.parse("2026-01-15T05:00:00Z") + item.ms;
  const premiumOf = (item: Fill) => item.price * item.size * 100;

  test("stops listing only orders below listedFrom", () => {
    const fills = flood();
    const tape = poll(new Tape(SESSION), fills);
    expect(tape.listedFrom > 0).toBe(tape.list().length < COUNT);
    const listed = instants(tape.list());
    expect(
      fills.filter(
        (item) =>
          premiumOf(item) >= tape.listedFrom && !listed.has(instantOf(item)),
      ),
    ).toEqual([]);
  });

  test("still lists the newest orders, however small", () => {
    const fills = flood();
    const listed = instants(poll(new Tape(SESSION), fills).list());
    expect(
      fills.slice(-100).filter((item) => !listed.has(instantOf(item))),
    ).toEqual([]);
  });

  test("still counts every print", () => {
    const fills = flood();
    const tape = poll(new Tape(SESSION), fills);
    const premium = fills.reduce((sum, item) => sum + premiumOf(item), 0);
    const volume = fills.reduce((sum, item) => sum + item.size, 0);
    expect(tape.summary).toMatchObject({
      premium,
      volume,
      trades: COUNT,
      flow: { ...NO_FLOW, callBuy: premium },
    });
    expect(addMinutes(tape.byMinute()).callBuy).toBe(premium);
    expect(only(tape.topContracts(5))).toMatchObject({ volume, premium });
  });

  const afterFlood = OPEN + COUNT * 300;
  const early = (size: number) => fill({ ...PUT, ms: OPEN - 1_000, size });
  const cancelOf = (print: Fill) =>
    fill({ ...PUT, size: print.size, condition: CANCEL, ms: afterFlood });
  const putsListed = (tape: Tape) =>
    tape.list().filter((order) => order.side === "put").length;

  test("a cancel of a print no longer listed changes nothing", () => {
    const small = early(1);
    const tape = poll(new Tape(SESSION), [small, ...flood()]);
    expect(putsListed(tape)).toBe(0);
    expect(tape.listedFrom).toBeGreaterThan(premiumOf(small));
    const before = structuredClone(snapshot(tape));
    tape.ingest([cancelOf(small)]);
    expect(snapshot(tape)).toEqual(before);
  });

  test("a cancel takes back an old print large enough to stay listed", () => {
    const fills = flood();
    const large = early(5_000);
    const tape = poll(new Tape(SESSION), [large, ...fills]);
    expect(putsListed(tape)).toBe(1);
    tape.ingest([cancelOf(large)]);
    expect(putsListed(tape)).toBe(0);
    expect(tape.summary).toEqual(poll(new Tape(SESSION), fills).summary);
  });

  test("a cancel takes back a small print recent enough to stay listed", () => {
    const fills = flood();
    const recent = fill({ ...PUT, size: 1, ms: afterFlood - 100 });
    const tape = poll(new Tape(SESSION), [...fills, recent]);
    expect(tape.listedFrom).toBeGreaterThan(premiumOf(recent));
    expect(putsListed(tape)).toBe(1);
    tape.ingest([cancelOf(recent)]);
    expect(putsListed(tape)).toBe(0);
    expect(tape.summary).toEqual(poll(new Tape(SESSION), fills).summary);
  });

  test("with keepAll a cancel takes back any print, however old and small", () => {
    const fills = flood();
    const small = early(1);
    const tape = poll(new Tape(SESSION, true), [small, ...fills]);
    tape.ingest([cancelOf(small)]);
    expect(putsListed(tape)).toBe(0);
    expect(tape.summary).toEqual(poll(new Tape(SESSION, true), fills).summary);
  });

  test("keepAll drops nothing", () => {
    const tape = poll(new Tape(SESSION, true), flood());
    expect(tape.listedFrom).toBe(0);
    expect(tape.list()).toHaveLength(COUNT);
  });
});
