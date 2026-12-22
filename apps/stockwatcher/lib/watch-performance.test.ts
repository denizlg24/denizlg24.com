import { describe, expect, test } from "bun:test";
import type { WatchPosition } from "./models";
import {
  closeOn,
  type DailyClose,
  pruneWatchPositions,
  setWatchPosition,
  sinceEntry,
  type WatchPrice,
  watchPerformance,
  watchWindows,
  windowReturn,
} from "./watch-performance";

type Watchlist = Parameters<typeof watchPerformance>[0];

const close = (date: string, value: number): DailyClose => ({
  time: Date.parse(`${date}T15:00:00Z`) / 1000,
  close: value,
});

const position = (
  side: WatchPosition["side"],
  price: number,
  since = "2026-10-01",
): WatchPosition => ({ side, since, price });

// Wednesday. Closes are flat on every date a week or a month could start from.
const session = "2026-12-16";
const closes = [
  close("2026-11-02", 80),
  close("2026-11-13", 80),
  close("2026-11-16", 80),
  close("2026-11-30", 80),
  close("2026-12-08", 100),
  close("2026-12-09", 100),
  close("2026-12-10", 100),
  close("2026-12-11", 100),
  close("2026-12-14", 104),
  close("2026-12-15", 88),
];
const quote: WatchPrice = { price: 110, previous: 88, session, closes };

describe("sinceEntry", () => {
  test("a long gains with the price", () => {
    expect(sinceEntry(position("long", 100), 110)).toBeCloseTo(10, 9);
    expect(sinceEntry(position("long", 100), 90)).toBeCloseTo(-10, 9);
  });

  test("a short gains against the price", () => {
    expect(sinceEntry(position("short", 100), 110)).toBeCloseTo(-10, 9);
    expect(sinceEntry(position("short", 100), 90)).toBeCloseTo(10, 9);
  });

  test("an unchanged price is zero, an unknown one is null", () => {
    expect(sinceEntry(position("long", 100), 100)).toBeCloseTo(0, 9);
    expect(sinceEntry(position("long", 100), null)).toBeNull();
    expect(sinceEntry(position("short", 100), undefined)).toBeNull();
  });
});

describe("windowReturn", () => {
  test("since is measured from the entry price", () => {
    expect(windowReturn(position("long", 55), quote, "since")).toBeCloseTo(
      100,
      9,
    );
  });

  test("an older entry is measured from the window's starting close", () => {
    const old = position("long", 55);
    expect(windowReturn(old, quote, "day")).toBeCloseTo(
      (110 / 88 - 1) * 100,
      9,
    );
    expect(windowReturn(old, quote, "week")).toBeCloseTo(10, 9);
    expect(windowReturn(old, quote, "month")).toBeCloseTo(37.5, 9);
  });

  test("a short's window return has the opposite sign", () => {
    const old = position("short", 55);
    expect(windowReturn(old, quote, "day")).toBeCloseTo(-25, 9);
    expect(windowReturn(old, quote, "week")).toBeCloseTo(-10, 9);
    expect(windowReturn(old, quote, "month")).toBeCloseTo(-37.5, 9);
  });

  test("an entry this session makes every window start at the entry", () => {
    const fresh = position("long", 100, session);
    for (const window of watchWindows)
      expect(windowReturn(fresh, quote, window)).toBeCloseTo(10, 9);
  });

  test("an entry inside the week starts the week and month, not the day", () => {
    const recent = position("short", 125, "2026-12-14");
    // (125 − 110) / 125
    expect(windowReturn(recent, quote, "week")).toBeCloseTo(12, 9);
    expect(windowReturn(recent, quote, "month")).toBeCloseTo(12, 9);
    expect(windowReturn(recent, quote, "day")).toBeCloseTo(-25, 9);
  });

  test("an entry inside the month starts the month, not the week", () => {
    const recent = position("long", 50, "2026-12-03");
    expect(windowReturn(recent, quote, "month")).toBeCloseTo(120, 9);
    expect(windowReturn(recent, quote, "week")).toBeCloseTo(10, 9);
  });

  test("no quote gives null", () => {
    for (const window of watchWindows)
      expect(windowReturn(position("long", 100), undefined, window)).toBeNull();
  });
});

describe("watchPerformance", () => {
  const priced = (price: number, previous: number): WatchPrice => ({
    price,
    previous,
    session,
    closes: [],
  });
  const prices = new Map([
    ["AAA", priced(110, 100)],
    ["BBB", priced(130, 125)],
    ["CCC", priced(80, 100)],
  ]);
  const symbols = ["AAA", "BBB", "CCC", "GONE", "PLAIN"];

  test("weights every tracked symbol equally, and each leg on its own", () => {
    const result = watchPerformance(
      {
        symbols,
        positions: {
          AAA: position("long", 100),
          BBB: position("long", 100),
          CCC: position("short", 100),
        },
      },
      prices,
    );
    // since: +10, +30, +20
    expect(result.all.since).toBeCloseTo(20, 9);
    expect(result.long.since).toBeCloseTo(20, 9);
    expect(result.short.since).toBeCloseTo(20, 9);
    // day: +10, +4, +20
    expect(result.all.day).toBeCloseTo(34 / 3, 9);
    expect(result.long.day).toBeCloseTo(7, 9);
    expect(result.short.day).toBeCloseTo(20, 9);
    expect([result.all.count, result.long.count, result.short.count]).toEqual([
      3, 2, 1,
    ]);
  });

  test("a symbol without a price does not dilute the average", () => {
    const result = watchPerformance(
      {
        symbols,
        positions: {
          AAA: position("long", 100),
          GONE: position("long", 100),
        },
      },
      prices,
    );
    expect(result.all.since).toBeCloseTo(10, 9);
    expect(result.long.day).toBeCloseTo(10, 9);
  });

  test("a leg with only unpriced symbols is null", () => {
    const result = watchPerformance(
      {
        symbols,
        positions: {
          AAA: position("long", 100),
          GONE: position("short", 100),
        },
      },
      prices,
    );
    expect(result.short.since).toBeNull();
    expect(result.all.since).toBeCloseTo(10, 9);
  });

  test("no positions gives null rather than zero", () => {
    for (const positions of [undefined, {}]) {
      const result = watchPerformance({ symbols, positions }, prices);
      for (const leg of [result.all, result.long, result.short]) {
        expect(leg.count).toBe(0);
        for (const window of watchWindows) expect(leg[window]).toBeNull();
      }
    }
  });
});

describe("editing positions", () => {
  const long = position("long", 100);
  const short = position("short", 50);

  test("pruning drops positions of symbols no longer listed", () => {
    const list: Watchlist = {
      symbols: ["AAA", "NEW"],
      positions: { AAA: long, BBB: short },
    };
    const pruned = pruneWatchPositions(list);
    expect(pruned.positions).toEqual({ AAA: long });
    expect(pruned.symbols).toEqual(["AAA", "NEW"]);
  });

  test("pruning a list with nothing to drop keeps it as it is", () => {
    const list: Watchlist = {
      symbols: ["AAA", "BBB"],
      positions: { AAA: long },
    };
    expect(pruneWatchPositions(list)).toEqual({
      symbols: ["AAA", "BBB"],
      positions: { AAA: long },
    });
    const plain: Watchlist = { symbols: ["AAA"] };
    expect(pruneWatchPositions(plain).symbols).toEqual(["AAA"]);
  });

  test("setting adds or replaces one position", () => {
    const list: Watchlist = {
      symbols: ["AAA", "BBB"],
      positions: { AAA: long },
    };
    expect(setWatchPosition(list, "BBB", short).positions).toEqual({
      AAA: long,
      BBB: short,
    });
    expect(setWatchPosition(list, "AAA", short).positions).toEqual({
      AAA: short,
    });
  });

  test("setting works on a list that had no positions", () => {
    const list: Watchlist = { symbols: ["AAA"] };
    expect(setWatchPosition(list, "AAA", long).positions).toEqual({
      AAA: long,
    });
  });

  test("clearing removes only that position", () => {
    const list: Watchlist = {
      symbols: ["AAA", "BBB"],
      positions: { AAA: long, BBB: short },
    };
    expect(setWatchPosition(list, "AAA", null).positions).toEqual({
      BBB: short,
    });
  });

  test("clearing the last position leaves none", () => {
    const list: Watchlist = { symbols: ["AAA"], positions: { AAA: long } };
    const cleared = setWatchPosition(list, "AAA", null);
    expect(Object.keys(cleared.positions ?? {})).toEqual([]);
    expect(cleared.symbols).toEqual(["AAA"]);
  });
});

describe("closeOn", () => {
  const week = [
    close("2026-12-03", 10),
    close("2026-12-04", 11),
    close("2026-12-07", 12),
  ];

  test("finds the close on the date", () => {
    expect(closeOn(week, "2026-12-04")).toBe(11);
  });

  test("falls back to the last close before a weekend date", () => {
    expect(closeOn(week, "2026-12-06")).toBe(11);
  });

  test("a date after every close takes the latest", () => {
    expect(closeOn(week, "2026-12-31")).toBe(12);
  });

  test("a date before every close has none", () => {
    expect(closeOn(week, "2026-12-02")).toBeNull();
    expect(closeOn([], "2026-12-02")).toBeNull();
  });
});
