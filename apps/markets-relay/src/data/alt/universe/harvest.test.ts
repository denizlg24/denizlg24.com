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
