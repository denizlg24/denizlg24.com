import { describe, expect, test } from "bun:test";
import { type FundGroup, type FundSource, groupFunds } from "./fund-groups";

type Field = keyof FundGroup;

const unknown: FundGroup = { category: null, family: null };
const of = (
  category: string | null,
  family: string | null = null,
): FundGroup => ({ category, family });

/**
 * A market of funds that records what is asked of it. A screen answers with
 * every fund under the name, unless `screens` says otherwise.
 */
const market = (
  funds: Record<string, FundGroup>,
  screens: Partial<Record<Field, Record<string, string[]>>> = {},
) => {
  const profiled: string[] = [];
  const screened: string[] = [];
  const source: FundSource = {
    profile: async (symbol) => {
      profiled.push(symbol);
      await Bun.sleep(symbol.length % 3);
      return { ...(funds[symbol] ?? unknown) };
    },
    screen: async (field, name) => {
      screened.push(`${field}:${name}`);
      await Bun.sleep(name.length % 2);
      return (
        screens[field]?.[name] ??
        Object.keys(funds).filter((symbol) => funds[symbol]?.[field] === name)
      );
    },
  };
  return { source, profiled, screened, symbols: Object.keys(funds) };
};

const groupOf = (groups: Map<string, FundGroup>, symbol: string) =>
  groups.get(symbol) ?? unknown;

const unique = <T>(items: T[]) => [...new Set(items)];

describe("grouping funds one profile at a time", () => {
  test("a fund settled by others' screens is not profiled", async () => {
    const funds = {
      A: of("X", "P"),
      B: of("X", "P"),
      C: of("X", "Q"),
      D: of("Y", "P"),
      E: of("Y", "Q"),
    };
    const { source, profiled, symbols } = market(funds);
    const groups = await groupFunds(symbols, source, 10, 1);
    // A settles B whole, C's category and D's family; C and D settle E.
    expect(profiled).toEqual(["A", "C", "D"]);
    expect(Object.fromEntries(groups)).toEqual(funds);
  });

  test("a fund sharing one value gets it even when no profile is left for it", async () => {
    const { source, profiled, symbols } = market({
      A: of("X", "P"),
      CATEGORY: of("X", "Q"),
      FAMILY: of("Y", "P"),
      NEITHER: of("Z", "R"),
    });
    const groups = await groupFunds(symbols, source, 1, 1);
    expect(profiled).toEqual(["A"]);
    expect(groupOf(groups, "A")).toEqual(of("X", "P"));
    expect(groupOf(groups, "CATEGORY")).toEqual(of("X", null));
    expect(groupOf(groups, "FAMILY")).toEqual(of(null, "P"));
    expect(groupOf(groups, "NEITHER")).toEqual(unknown);
  });

  test("a later screen does not overwrite what is settled", async () => {
    const { source, symbols } = market(
      { A: of("X", "P"), B: of("X", "P"), C: of("Y", "Q") },
      { category: { Y: ["C", "B", "A"] }, family: { Q: ["B", "A", "C"] } },
    );
    const groups = await groupFunds(symbols, source, 10, 1);
    expect(groupOf(groups, "A")).toEqual(of("X", "P"));
    expect(groupOf(groups, "B")).toEqual(of("X", "P"));
    expect(groupOf(groups, "C")).toEqual(of("Y", "Q"));
  });
});

/** Whatever runs side by side, these hold; undefined is the module's own choice. */
describe.each([[1], [4], [undefined]])(
  "grouping funds with a concurrency of %p",
  (concurrency) => {
    test("a name nothing is screened for still counts for the profiled fund", async () => {
      const { source, symbols } = market(
        { A: of("X", "P"), B: of("X", "Q") },
        { category: { X: [] }, family: { P: [], Q: [] } },
      );
      const groups = await groupFunds(symbols, source, 10, concurrency);
      expect(groupOf(groups, "A")).toEqual(of("X", "P"));
      expect(groupOf(groups, "B")).toEqual(of("X", "Q"));
    });

    test("each name is screened at most once, empty answers included", async () => {
      const { source, screened, symbols } = market(
        {
          A: of("X", "P"),
          B: of("X", "P"),
          C: of("X", "P"),
          D: of("X", "P"),
          E: of("X", "P"),
          F: of("X", "P"),
        },
        { category: { X: [] }, family: { P: [] } },
      );
      await groupFunds(symbols, source, 10, concurrency);
      expect([...screened].sort()).toEqual(["category:X", "family:P"]);
    });

    test("a category and an issuer of the same name are told apart", async () => {
      const { source, screened, symbols } = market({
        A: of("Same", "Same"),
        B: of("Same", "Other"),
        C: of("Else", "Same"),
      });
      const groups = await groupFunds(symbols, source, 10, concurrency);
      expect(screened).toContain("category:Same");
      expect(screened).toContain("family:Same");
      expect(groupOf(groups, "B")).toEqual(of("Same", "Other"));
      expect(groupOf(groups, "C")).toEqual(of("Else", "Same"));
    });

    test("funds nobody asked about are left out", async () => {
      const { source, profiled } = market({
        A: of("X", "P"),
        B: of("X", "P"),
        STRANGER: of("X", "P"),
      });
      const groups = await groupFunds(["B", "A"], source, 10, concurrency);
      expect([...groups.keys()].sort()).toEqual(["A", "B"]);
      expect(profiled).not.toContain("STRANGER");
    });

    test("profiles go in the order given and stop at the limit", async () => {
      const symbols = ["Z", "MM", "A", "KKK", "B", "YY", "C", "D"];
      const { source, profiled } = market(
        Object.fromEntries(
          symbols.map((symbol) => [symbol, of(`c${symbol}`, `f${symbol}`)]),
        ),
      );
      const groups = await groupFunds(symbols, source, 5, concurrency);
      expect(profiled).toEqual(["Z", "MM", "A", "KKK", "B"]);
      expect(symbols.map((symbol) => groupOf(groups, symbol))).toEqual([
        of("cZ", "fZ"),
        of("cMM", "fMM"),
        of("cA", "fA"),
        of("cKKK", "fKKK"),
        of("cB", "fB"),
        unknown,
        unknown,
        unknown,
      ]);
    });

    test("a limit of 0 reads nothing", async () => {
      const { source, profiled, symbols } = market({ A: of("X", "P") });
      const groups = await groupFunds(symbols, source, 0, concurrency);
      expect(profiled).toEqual([]);
      expect(groupOf(groups, "A")).toEqual(unknown);
    });

    test("a fund with no category or issuer is read once and stays unknown", async () => {
      const { source, profiled, screened, symbols } = market({
        BLANK: unknown,
        HALF: of("X", null),
        A: of("X", "P"),
      });
      const groups = await groupFunds(symbols, source, 10, concurrency);
      expect(groupOf(groups, "BLANK")).toEqual(unknown);
      expect(groupOf(groups, "HALF")).toEqual(of("X", null));
      expect(groupOf(groups, "A")).toEqual(of("X", "P"));
      expect(profiled).toEqual(unique(profiled));
      expect([...screened].sort()).toEqual(["category:X", "family:P"]);
    });

    test("a symbol given twice is profiled once", async () => {
      const { source, profiled } = market({ A: unknown, B: of("X", "P") });
      await groupFunds(["A", "A", "B", "B"], source, 10, concurrency);
      expect(profiled).toEqual(["A", "B"]);
    });

    test("a failing profile fails the call", async () => {
      const { source, symbols } = market({ A: of("X", "P"), B: of("Y", "Q") });
      const call = groupFunds(
        symbols,
        {
          ...source,
          profile: async (symbol) => {
            if (symbol === "B") throw new Error("profile down");
            return source.profile(symbol);
          },
        },
        10,
        concurrency,
      );
      await expect(call).rejects.toThrow("profile down");
    });

    test.each(["category", "family"] satisfies Field[])(
      "a failing %s screen fails the call",
      async (broken) => {
        const { source, symbols } = market({ A: of("X", "P") });
        const call = groupFunds(
          symbols,
          {
            ...source,
            screen: async (field, name) => {
              if (field === broken) throw new Error("screen down");
              return source.screen(field, name);
            },
          },
          10,
          concurrency,
        );
        await expect(call).rejects.toThrow("screen down");
      },
    );

    test("nothing asked, nothing read", async () => {
      const { source, profiled, screened } = market({ A: of("X", "P") });
      const groups = await groupFunds([], source, 10, concurrency);
      expect(groups.size).toBe(0);
      expect(profiled).toEqual([]);
      expect(screened).toEqual([]);
    });

    test("a whole market is settled right, without a call repeated", async () => {
      // 7 and 9 share no factor, so the 63 pairs are all different.
      const funds = Object.fromEntries(
        Array.from({ length: 200 }, (_, n) => [
          `F${n}`,
          of(`category ${n % 7}`, `issuer ${n % 9}`),
        ]),
      );
      const { source, profiled, screened, symbols } = market(funds);
      const groups = await groupFunds(symbols, source, 200, concurrency);
      expect(Object.fromEntries(groups)).toEqual(funds);
      expect(profiled).toEqual(unique(profiled));
      expect(profiled).toEqual(
        symbols.filter((symbol) => profiled.includes(symbol)),
      );
      expect(screened).toHaveLength(16);
      expect(screened).toEqual(unique(screened));
      expect(profiled.length).toBeLessThan(symbols.length);
    });
  },
);
