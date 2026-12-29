import { describe, expect, test } from "bun:test";
import { type Harvested, harvest } from "./harvest";

const NOW = Date.UTC(2026, 11, 29, 12);
const DAY = 86_400_000;
const MAX_AGE = 7 * DAY;

type Answer = number | null | "fails";
type Options = Partial<
  Pick<
    Parameters<typeof harvest<number>>[0],
    "limit" | "concurrency" | "saveEvery" | "giveUpAfter"
  >
>;

const aged = (days: number, value: number | null = 1) => ({
  at: NOW - days * DAY,
  value,
});

/** One read at a time, so the order of the reads can be compared. */
async function run(
  symbols: string[],
  held: Harvested<number>,
  answer: (symbol: string) => Answer = () => 5,
  options: Options = {},
) {
  const asked: string[] = [];
  const saves: Harvested<number>[] = [];
  const result = await harvest<number>({
    symbols,
    held,
    read: async (symbol) => {
      asked.push(symbol);
      const value = answer(symbol);
      if (value === "fails") throw new Error(`${symbol} is down`);
      return value;
    },
    save: async (entries) => {
      saves.push(structuredClone(entries));
    },
    maxAgeMs: MAX_AGE,
    limit: 1000,
    concurrency: 1,
    now: () => NOW,
    ...options,
  });
  return { result, asked, saves, saved: saves.at(-1) };
}

const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => `S${index}`);

describe("which symbols a harvest reads", () => {
  test("never-read ones in the order given, then the stalest", async () => {
    const { asked } = await run(["OLD", "NEW2", "OLDEST", "NEW1", "OLDER"], {
      OLD: aged(8),
      OLDEST: aged(30),
      OLDER: aged(10),
    });
    expect(asked).toEqual(["NEW2", "NEW1", "OLDEST", "OLDER", "OLD"]);
  });

  test("a symbol is due from exactly the maximum age", async () => {
    const { asked, result } = await run(["YOUNG", "DUE"], {
      YOUNG: { at: NOW - MAX_AGE + 1, value: 1 },
      DUE: { at: NOW - MAX_AGE, value: 1 },
    });
    expect(asked).toEqual(["DUE"]);
    expect(result).toEqual({ read: 1, failed: 0, left: 0 });
  });

  test("no more than the limit, the most urgent first", async () => {
    const { asked, result } = await run(
      ["STALE", "A", "FRESH", "B", "C"],
      { STALE: aged(20), FRESH: aged(1) },
      () => 5,
      { limit: 2 },
    );
    expect(asked).toEqual(["A", "B"]);
    expect(result).toEqual({ read: 2, failed: 0, left: 2 });
  });

  test("a failed read uses up the limit too", async () => {
    const { asked } = await run(
      numbered(5),
      {},
      (symbol) => (symbol === "S0" ? "fails" : 5),
      { limit: 2 },
    );
    expect(asked.length).toBeLessThanOrEqual(2);
  });

  test("a limit of 0 reads nothing and leaves everything due", async () => {
    const { asked, result, saves } = await run(
      ["A", "B"],
      { B: aged(20) },
      () => 5,
      { limit: 0 },
    );
    expect(asked).toEqual([]);
    expect(saves).toEqual([]);
    expect(result).toEqual({ read: 0, failed: 0, left: 2 });
  });

  test("a symbol given twice is read and counted once", async () => {
    const all = await run(["A", "B", "A", "A"], {});
    expect(all.asked).toEqual(["A", "B"]);
    expect(all.result).toEqual({ read: 2, failed: 0, left: 0 });
    const cut = await run(["A", "A", "B", "B"], {}, () => 5, { limit: 1 });
    expect(cut.asked).toEqual(["A"]);
    expect(cut.result).toEqual({ read: 1, failed: 0, left: 1 });
  });

  test("repeated runs get through everything once", async () => {
    const symbols = numbered(7);
    let held: Harvested<number> = {};
    const asked: string[] = [];
    for (let left = symbols.length; left > 0; ) {
      const pass = await run(symbols, held, () => 5, { limit: 3 });
      asked.push(...pass.asked);
      held = pass.saved ?? held;
      expect(pass.result.left).toBeLessThan(left);
      left = pass.result.left;
    }
    expect(asked).toEqual(symbols);
    expect((await run(symbols, held)).asked).toEqual([]);
  });

  test("no more at once than the concurrency", async () => {
    let running = 0;
    let most = 0;
    const result = await harvest<number>({
      symbols: numbered(20),
      held: {},
      read: async () => {
        running += 1;
        most = Math.max(most, running);
        await Promise.resolve();
        await Promise.resolve();
        running -= 1;
        return 1;
      },
      save: async () => {},
      maxAgeMs: MAX_AGE,
      limit: 1000,
      concurrency: 3,
      now: () => NOW,
    });
    expect(result).toEqual({ read: 20, failed: 0, left: 0 });
    expect(most).toBeLessThanOrEqual(3);
  });
});

describe("what a harvest saves", () => {
  test("old and new entries together, dated by the clock", async () => {
    const { saved } = await run(["FRESH", "STALE", "NEW"], {
      FRESH: aged(1, 10),
      STALE: aged(9, 20),
    });
    expect(saved).toEqual({
      FRESH: aged(1, 10),
      STALE: { at: NOW, value: 5 },
      NEW: { at: NOW, value: 5 },
    });
  });

  test("symbols no longer wanted are dropped", async () => {
    const { saved } = await run(["NEW", "KEPT"], {
      GONE: aged(1),
      KEPT: aged(1, 3),
    });
    expect(saved).toEqual({
      NEW: { at: NOW, value: 5 },
      KEPT: aged(1, 3),
    });
  });

  test("a stale entry the limit left out keeps its old value", async () => {
    const { saved } = await run(
      ["NEW", "STALE"],
      { STALE: aged(9, 2) },
      () => 5,
      {
        limit: 1,
      },
    );
    expect(saved).toEqual({
      NEW: { at: NOW, value: 5 },
      STALE: aged(9, 2),
    });
  });

  test("null is an answer: stored, and not asked again until stale", async () => {
    const { saved, result } = await run(["A"], {}, () => null);
    expect(saved).toEqual({ A: { at: NOW, value: null } });
    expect(result).toEqual({ read: 1, failed: 0, left: 0 });
    expect((await run(["A"], { A: aged(6, null) })).asked).toEqual([]);
    expect((await run(["A"], { A: aged(8, null) })).asked).toEqual(["A"]);
  });

  test("null replaces an older value", async () => {
    const { saved } = await run(["A"], { A: aged(8, 4) }, () => null);
    expect(saved).toEqual({ A: { at: NOW, value: null } });
  });

  test("nothing when nothing is due", async () => {
    const { saves, result } = await run(["A"], { A: aged(1), GONE: aged(1) });
    expect(saves).toEqual([]);
    expect(result).toEqual({ read: 0, failed: 0, left: 0 });
  });

  test("nothing when there are no symbols", async () => {
    const { saves, result } = await run([], {});
    expect(saves).toEqual([]);
    expect(result).toEqual({ read: 0, failed: 0, left: 0 });
  });

  test("nothing when every read failed", async () => {
    const { saves } = await run(["A", "B"], { B: aged(9) }, () => "fails");
    expect(saves).toEqual([]);
  });

  test("along the way as well as at the end", async () => {
    const symbols = numbered(7);
    const { saves, saved } = await run(symbols, {}, () => 5, { saveEvery: 2 });
    expect(saves.length).toBeGreaterThan(1);
    expect(Object.keys(saves[0] ?? {}).length).toBeLessThan(symbols.length);
    expect(Object.keys(saved ?? {}).sort()).toEqual(symbols);
  });

  test("the held entries are left as they were", async () => {
    const held: Harvested<number> = {
      STALE: aged(9, 2),
      GONE: aged(1),
      DOWN: aged(12, 3),
    };
    const before = structuredClone(held);
    await run(["NEW", "STALE", "DOWN"], held, (symbol) =>
      symbol === "DOWN" ? "fails" : 5,
    );
    expect(held).toEqual(before);
  });
});

describe("failing reads", () => {
  test("keep the previous entry and are counted", async () => {
    const { saved, result } = await run(
      ["OK", "DOWN", "NEVER"],
      { DOWN: aged(9, 7) },
      (symbol) => (symbol === "OK" ? 5 : "fails"),
    );
    expect(saved).toEqual({ OK: { at: NOW, value: 5 }, DOWN: aged(9, 7) });
    expect(result.failed).toBe(2);
    expect(result.read).toBe(1);
  });

  test("are still not read, so they are left", async () => {
    const { result } = await run(["OK", "DOWN"], {}, (symbol) =>
      symbol === "OK" ? 5 : "fails",
    );
    expect(result).toEqual({ read: 1, failed: 1, left: 1 });
  });

  test("are due again on the next run", async () => {
    const symbols = ["OK", "DOWN", "NEVER"];
    const { saved } = await run(symbols, { DOWN: aged(9, 7) }, (symbol) =>
      symbol === "OK" ? 5 : "fails",
    );
    expect((await run(symbols, saved ?? {})).asked).toEqual(["NEVER", "DOWN"]);
  });

  test("many in a row end the run early, and what was read is saved", async () => {
    const symbols = numbered(300);
    const { asked, saved, result } = await run(
      symbols,
      {},
      (symbol) => (symbol === "S0" || symbol === "S1" ? 5 : "fails"),
      { giveUpAfter: 4 },
    );
    expect(result.read).toBe(2);
    expect(result.failed).toBeGreaterThanOrEqual(4);
    expect(asked.length).toBeLessThan(50);
    expect(saved).toEqual({
      S0: { at: NOW, value: 5 },
      S1: { at: NOW, value: 5 },
    });
  });

  test("end a run with several reads at once early too", async () => {
    const { asked } = await run(numbered(300), {}, () => "fails", {
      giveUpAfter: 4,
      concurrency: 4,
    });
    expect(asked.length).toBeGreaterThanOrEqual(4);
    expect(asked.length).toBeLessThan(50);
  });

  test("a success starts the count again", async () => {
    const symbols = numbered(30);
    const { asked, result } = await run(
      symbols,
      {},
      (symbol) => (Number(symbol.slice(1)) % 3 === 2 ? 5 : "fails"),
      { giveUpAfter: 3 },
    );
    expect(asked).toEqual(symbols);
    expect(result.read).toBe(10);
    expect(result.failed).toBe(20);
  });

  test("a null answer is a success to that count", async () => {
    const symbols = numbered(12);
    const { asked } = await run(
      symbols,
      {},
      (symbol) => (Number(symbol.slice(1)) % 3 === 2 ? null : "fails"),
      { giveUpAfter: 3 },
    );
    expect(asked).toEqual(symbols);
  });
});

describe("symbols that always fail, ahead of the others", () => {
  const GIVE_UP = 4;
  const bad = (count: number) =>
    Array.from({ length: count }, (_, index) => `BAD${index}`);
  const good = numbered(100);
  const answer = (symbol: string): Answer =>
    symbol.startsWith("BAD") ? "fails" : 5;
  const answered = Object.fromEntries(
    good.map((symbol) => [symbol, { at: NOW, value: 5 }]),
  );
  const cases = [GIVE_UP, GIVE_UP + 1, GIVE_UP * 2].flatMap((count) =>
    [1, 4].map((concurrency): [number, number] => [count, concurrency]),
  );

  test.each(cases)(
    "%i never-read ones do not keep the rest from being read, %i at once",
    async (count, concurrency) => {
      const { result, saved } = await run(
        [...bad(count), ...good],
        {},
        answer,
        {
          giveUpAfter: GIVE_UP,
          concurrency,
        },
      );
      expect(result).toEqual({ read: 100, failed: count, left: count });
      expect(saved).toEqual(answered);
    },
  );

  test.each(cases)(
    "%i stale ones do not keep the rest from being read, %i at once",
    async (count, concurrency) => {
      const down = Object.fromEntries(
        bad(count).map((symbol, index) => [symbol, aged(60 - index, 7)]),
      );
      const stale = Object.fromEntries(
        good.map((symbol) => [symbol, aged(10, 2)]),
      );
      const { result, saved } = await run(
        [...good, ...bad(count)],
        { ...stale, ...down },
        answer,
        { giveUpAfter: GIVE_UP, concurrency },
      );
      expect(result).toEqual({ read: 100, failed: count, left: count });
      expect(saved).toEqual({ ...answered, ...down });
    },
  );

  test("never-read ones do not hold up stale ones", async () => {
    const stale = Object.fromEntries(
      good.map((symbol) => [symbol, aged(10, 2)]),
    );
    const { result, saved } = await run([...bad(6), ...good], stale, answer, {
      giveUpAfter: GIVE_UP,
    });
    expect(result).toEqual({ read: 100, failed: 6, left: 6 });
    expect(saved).toEqual(answered);
  });

  test("they are due again on the next run, and nothing else is", async () => {
    const symbols = [...bad(6), ...good];
    const { saved } = await run(symbols, {}, answer, { giveUpAfter: GIVE_UP });
    const next = await run(symbols, saved ?? {}, () => 5, {
      giveUpAfter: GIVE_UP,
    });
    expect([...next.asked].sort()).toEqual(bad(6));
    expect(next.result).toEqual({ read: 6, failed: 0, left: 0 });
  });

  test("the limit still holds, and what it leaves goes to the rest", async () => {
    const { asked, result } = await run([...bad(8), ...good], {}, answer, {
      giveUpAfter: GIVE_UP,
      limit: 30,
    });
    expect(asked.length).toBeLessThanOrEqual(30);
    // 30 reads, of which the 8 bad ones can take no more than 8.
    expect(result.read).toBeGreaterThanOrEqual(22);
    expect(result.read + result.left).toBe(108);
  });
});

describe("a source that is down", () => {
  const GIVE_UP = 4;
  /** The stop may come late, by a few dozen reads. */
  const SLACK = GIVE_UP + 48;

  test.each([1, 4])(
    "stops the run early and keeps the previous entries, %i at once",
    async (concurrency) => {
      const symbols = numbered(1000);
      const held = Object.fromEntries(
        symbols.map((symbol) => [symbol, aged(10, 2)]),
      );
      const before = structuredClone(held);
      const { asked, result, saved } = await run(symbols, held, () => "fails", {
        giveUpAfter: GIVE_UP,
        concurrency,
      });
      expect(asked.length).toBeGreaterThanOrEqual(GIVE_UP);
      expect(asked.length).toBeLessThanOrEqual(SLACK);
      expect(result).toEqual({ read: 0, failed: asked.length, left: 1000 });
      expect(saved ?? held).toEqual(before);
    },
  );

  test.each([1, 4])(
    "part-way through stops the run early and saves what was read, %i at once",
    async (concurrency) => {
      const symbols = numbered(1000);
      const held = Object.fromEntries(
        symbols.map((symbol) => [symbol, aged(10, 2)]),
      );
      const answered = new Set<string>();
      const { asked, result, saved } = await run(
        symbols,
        held,
        (symbol) => {
          if (answered.size === 100) return "fails";
          answered.add(symbol);
          return 5;
        },
        { giveUpAfter: GIVE_UP, concurrency },
      );
      expect(asked.length).toBeLessThanOrEqual(100 + SLACK);
      expect(result.read).toBe(100);
      expect(result.left).toBe(900);
      expect(saved).toEqual(
        Object.fromEntries(
          symbols.map((symbol) => [
            symbol,
            answered.has(symbol) ? { at: NOW, value: 5 } : aged(10, 2),
          ]),
        ),
      );
    },
  );

  test("after bad symbols were passed over still stops the run early", async () => {
    const bad = Array.from({ length: 6 }, (_, index) => `BAD${index}`);
    let answers = 0;
    const { asked, result, saved } = await run(
      [...bad, ...numbered(1000)],
      {},
      (symbol) => {
        if (symbol.startsWith("BAD") || answers === 50) return "fails";
        answers += 1;
        return 5;
      },
      { giveUpAfter: GIVE_UP },
    );
    expect(result.read).toBe(50);
    expect(asked.length).toBeLessThanOrEqual(6 + 50 + SLACK);
    expect(Object.keys(saved ?? {})).toHaveLength(50);
  });
});
