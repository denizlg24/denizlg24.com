import { describe, expect, test } from "bun:test";
import {
  type Coverage,
  type CoverageAnswer,
  hasRows,
  predictCoverage,
  visibleFunctions,
} from "./coverage-types";
import { type SecurityFunction, securityFunctions } from "./terminal";

const allCodes: SecurityFunction[] = securityFunctions.map(({ code }) => code);

const inOrder = (codes: Iterable<SecurityFunction>) => {
  const wanted = new Set(codes);
  return allCodes.filter((code) => wanted.has(code));
};

describe("hasRows", () => {
  test("ignores metadata lists outside the named fields", () => {
    const pac = {
      names: ["SPDR S AND P 500 ETF"],
      committees: [],
      contributions: [],
    };
    expect(hasRows(pac, ["committees", "contributions"])).toBe(false);
  });

  test("follows dotted paths", () => {
    expect(
      hasRows({ summaryTable: { rows: [1] } }, ["summaryTable.rows"]),
    ).toBe(true);
    expect(hasRows({ summaryTable: null }, ["summaryTable.rows"])).toBe(false);
  });
});

describe("predictCoverage", () => {
  const cases: {
    form: string;
    symbols: string[];
    has: SecurityFunction[];
    lacks: SecurityFunction[];
  }[] = [
    {
      form: "a US stock",
      symbols: ["AAPL", "F", "BRK-B"],
      has: ["FA", "ERN", "OMON", "IVOL"],
      lacks: [],
    },
    {
      form: "a foreign listing",
      symbols: ["ASML.AS", "BP.L", "0700.HK"],
      has: ["FA"],
      lacks: ["OMON", "IVOL"],
    },
    {
      form: "an index",
      symbols: ["^GSPC", "^VIX"],
      has: [],
      lacks: ["FA", "ERN"],
    },
    {
      form: "crypto",
      symbols: ["BTC-USD", "ETH-USD"],
      has: [],
      lacks: ["FA", "OMON"],
    },
    {
      form: "a currency pair",
      symbols: ["EURUSD=X", "GBPUSD=X"],
      has: [],
      lacks: ["FA", "OMON"],
    },
  ];

  for (const { form, symbols, has, lacks } of cases) {
    for (const symbol of symbols) {
      test(`reads ${symbol} as ${form}`, () => {
        const predicted = new Set(predictCoverage(symbol));
        for (const code of ["GP", "DES", ...has] as const) {
          expect([code, predicted.has(code)]).toEqual([code, true]);
        }
        for (const code of lacks) {
          expect([code, predicted.has(code)]).toEqual([code, false]);
        }
      });
    }
  }
});

describe("visibleFunctions", () => {
  const always: SecurityFunction[] = ["GP", "DES", "RELS"];
  const answer = (coverage: Coverage, complete: boolean): CoverageAnswer => ({
    coverage,
    complete,
  });

  test("shows everything without a symbol", () => {
    expect(visibleFunctions(undefined, undefined, "GP")).toEqual(allCodes);
    expect(
      visibleFunctions(undefined, answer({ FA: false }, true), "GP"),
    ).toEqual(allCodes);
  });

  for (const symbol of ["AAPL", "ASML.AS", "^GSPC", "BTC-USD"]) {
    test(`shows the prediction for ${symbol} before any answer`, () => {
      expect(visibleFunctions(symbol, undefined, "GP")).toEqual(
        inOrder([...predictCoverage(symbol), ...always]),
      );
    });
  }

  test("adds the active function to the prediction, in its place", () => {
    expect(predictCoverage("^GSPC")).not.toContain("FA");
    expect(visibleFunctions("^GSPC", undefined, "FA")).toEqual(
      inOrder([...predictCoverage("^GSPC"), ...always, "FA"]),
    );
  });

  for (const complete of [true, false]) {
    const state = complete ? "a complete" : "an incomplete";

    test(`follows ${state} answer and predicts what it leaves out`, () => {
      const predicted = new Set(predictCoverage("^GSPC"));
      expect(predicted.has("FA")).toBe(false);
      expect(
        visibleFunctions("^GSPC", answer({ FA: true }, complete), "GP"),
      ).toEqual(inOrder([...predicted, ...always, "FA"]));

      const stock = predictCoverage("AAPL");
      expect(
        visibleFunctions(
          "AAPL",
          answer({ FA: false, OMON: false, ERN: true }, complete),
          "GP",
        ),
      ).toEqual(
        inOrder([
          ...stock.filter((code) => code !== "FA" && code !== "OMON"),
          ...always,
        ]),
      );
    });

    test(`shows only the fixed functions when ${state} answer denies them all`, () => {
      const denied: Coverage = Object.fromEntries(
        allCodes.map((code) => [code, false]),
      );
      expect(visibleFunctions("AAPL", answer(denied, complete), "GP")).toEqual(
        inOrder(always),
      );
      expect(
        visibleFunctions("AAPL", answer(denied, complete), "OMON"),
      ).toEqual(inOrder([...always, "OMON"]));
    });
  }

  test("shows everything an answer confirms, in the terminal's order", () => {
    const confirmed: Coverage = Object.fromEntries(
      [...allCodes].reverse().map((code) => [code, true]),
    );
    expect(visibleFunctions("^GSPC", answer(confirmed, true), "GP")).toEqual(
      allCodes,
    );
  });

  test("follows the prediction when the answer is empty", () => {
    expect(visibleFunctions("AAPL", answer({}, true), "GP")).toEqual(
      visibleFunctions("AAPL", undefined, "GP"),
    );
  });
});
