import { describe, expect, test } from "bun:test";
import type { Cell, Sheet } from "../market/xlsx";
import {
  newestWorkbook,
  parseXetra,
  type XetraProduct,
  xetraIndex,
} from "./xetra";

const HOST = "https://www.cashmarket.deutsche-boerse.com";

describe("the newest workbook on the page", () => {
  const path = (date: string) =>
    `/resource/blob/4242/9f8e7d/data/${date}-ETF-ETP-Statistic.xlsx`;
  const page = (...hrefs: string[]) =>
    `<html><body><ul>${hrefs
      .map((href) => `<li><a class="x" href="${href}">Statistic</a></li>`)
      .join("\n")}</ul></body></html>`;

  test("is the one with the latest date, wherever it stands", () => {
    const newest = {
      url: `${HOST}${path("20261031")}`,
      month: "2026-10",
    };
    const dates = ["20260930", "20261031", "20260831"];
    expect(newestWorkbook(page(...dates.map(path)))).toEqual(newest);
    expect(newestWorkbook(page(...[...dates].reverse().map(path)))).toEqual(
      newest,
    );
    expect(newestWorkbook(page(...[...dates].sort().map(path)))).toEqual(
      newest,
    );
  });

  test("compares years before months", () => {
    expect(
      newestWorkbook(page(path("20251231"), path("20260131"))),
    ).toMatchObject({ month: "2026-01" });
  });

  test("an address that is already absolute stays as it is", () => {
    const url = `${HOST}${path("20261031")}`;
    expect(newestWorkbook(page(url))).toEqual({ url, month: "2026-10" });
  });

  test("other files are passed over", () => {
    expect(
      newestWorkbook(
        page("/data/20261130-Factsheet.pdf", path("20261031"), "/contact"),
      ),
    ).toMatchObject({ month: "2026-10" });
  });

  test("a page without one gives nothing", () => {
    expect(newestWorkbook("")).toBeNull();
    expect(newestWorkbook(page("/contact", "/data/readme.pdf"))).toBeNull();
  });
});

const fundHeadings: Cell[] = [
  null,
  null,
  "Product Name",
  "ISIN",
  "Xetra Ticker",
  "Product Family",
  "ETF Type",
  "Replication",
  "Income Treatment",
  "Trd Cry",
  "Xetra Order Book Turnover (€ m)",
  null,
  "Assets under Management (€ m)",
  "Xetra Liquidity Measure (XLM)*",
];
const otherHeadings: Cell[] = [
  null,
  null,
  "Product Name",
  "ISIN",
  "Xetra Ticker",
  "Product Family",
  "Trd Cry",
  "Xetra Order Book Turnover (€ m)",
  null,
  "Assets under Management (€ m)",
  "Xetra Liquidity Measure (XLM)*",
];

/** One row under `headings`, by heading; the rest stays empty. */
const rowOf = (headings: Cell[], cells: Record<string, Cell>): Cell[] =>
  headings.map((heading) =>
    heading === null ? null : (cells[heading] ?? null),
  );

const allWorld: Record<string, Cell> = {
  "Product Name": "Vanguard FTSE All-World UCITS ETF USD Dis",
  ISIN: "IE00B3RBWM25",
  "Xetra Ticker": "VGWL",
  "Product Family": "Vanguard",
  "ETF Type": "Passive",
  Replication: "Optimised sampling",
  "Income Treatment": "Distributing",
  "Trd Cry": "EUR",
  "Xetra Order Book Turnover (€ m)": 321.5,
  "Assets under Management (€ m)": 1234.5,
  "Xetra Liquidity Measure (XLM)*": 4.25,
};
const gold: Record<string, Cell> = {
  "Product Name": "WisdomTree Physical Gold",
  ISIN: "JE00B1VS3770",
  "Xetra Ticker": "VZLD",
  "Product Family": "WisdomTree",
  "Trd Cry": "EUR",
  "Xetra Order Book Turnover (€ m)": 40,
  "Assets under Management (€ m)": 2500,
  "Xetra Liquidity Measure (XLM)*": 9,
};

const funds = (
  rows: Record<string, Cell>[],
  headings: Cell[] = fundHeadings,
): Sheet => ({
  name: "Exchange Traded Funds",
  rows: [
    ["ETF & ETP Statistic"],
    [],
    headings,
    ...rows.map((row) => rowOf(headings, row)),
  ],
});
const others = (
  name: "Exchange Traded Commodities" | "Exchange Traded Notes",
  rows: Record<string, Cell>[],
): Sheet => ({
  name,
  rows: [otherHeadings, ...rows.map((row) => rowOf(otherHeadings, row))],
});

const allWorldProduct: XetraProduct = {
  ticker: "VGWL",
  isin: "IE00B3RBWM25",
  name: "Vanguard FTSE All-World UCITS ETF USD Dis",
  issuer: "Vanguard",
  assets: 1_234_500_000,
  income: "distributing",
  active: false,
  replication: "Optimised sampling",
};

describe("reading the workbook", () => {
  test("a fund's row gives its product, with assets in euros", () => {
    expect(parseXetra([funds([allWorld])])).toEqual([allWorldProduct]);
  });

  test("commodities and notes have no income, type or replication", () => {
    const expected: XetraProduct = {
      ticker: "VZLD",
      isin: "JE00B1VS3770",
      name: "WisdomTree Physical Gold",
      issuer: "WisdomTree",
      assets: 2_500_000_000,
      income: null,
      active: null,
      replication: null,
    };
    expect(parseXetra([others("Exchange Traded Commodities", [gold])])).toEqual(
      [expected],
    );
    expect(parseXetra([others("Exchange Traded Notes", [gold])])).toEqual([
      expected,
    ]);
  });

  test("columns are found by heading in any order", () => {
    expect(
      parseXetra([funds([allWorld], [...fundHeadings].reverse())]),
    ).toEqual([allWorldProduct]);
  });

  test("income and type are read from their words", () => {
    const products = parseXetra([
      funds([
        { ...allWorld, "Income Treatment": "Accumulating" },
        { ...allWorld, "ETF Type": "Active" },
        { ...allWorld, "Income Treatment": null, "ETF Type": null },
      ]),
    ]);
    expect(products.map(({ income, active }) => ({ income, active }))).toEqual([
      { income: "accumulating", active: false },
      { income: "distributing", active: true },
      { income: null, active: null },
    ]);
  });

  test("assets that are absent or 0 are unknown", () => {
    const products = parseXetra([
      funds([
        { ...allWorld, "Assets under Management (€ m)": null },
        { ...allWorld, "Assets under Management (€ m)": 0 },
        { ...allWorld, "Assets under Management (€ m)": 0.5 },
      ]),
    ]);
    expect(products.map((product) => product.assets)).toEqual([
      null,
      null,
      500_000,
    ]);
  });

  test("a ticker stored as a number is text", () => {
    expect(
      parseXetra([funds([{ ...allWorld, "Xetra Ticker": 1234 }])])[0]?.ticker,
    ).toBe("1234");
  });

  test("rows without a valid ISIN are not products", () => {
    const sheet = funds([
      { "Product Name": "Total", "Assets under Management (€ m)": 99_999 },
      allWorld,
      { ...allWorld, ISIN: "n/a" },
      { ...allWorld, ISIN: "IE00B3RBWM2" },
      { ...allWorld, ISIN: 12345 },
      {},
    ]);
    sheet.rows.push([], ["* XLM of the month"]);
    expect(parseXetra([sheet])).toEqual([allWorldProduct]);
  });

  test("every matching sheet is read, and no other one", () => {
    const products = parseXetra([
      { name: "Cover", rows: [["ETF & ETP Statistic"]] },
      funds([allWorld]),
      others("Exchange Traded Commodities", [gold]),
      others("Exchange Traded Notes", [
        { ...gold, ISIN: "DE000A0S9GB0", "Xetra Ticker": "4GLD" },
      ]),
      {
        ...funds([{ ...allWorld, "Xetra Ticker": "NOPE" }]),
        name: "Designated Sponsors",
      },
    ]);
    expect(products.map((product) => product.ticker).sort()).toEqual([
      "4GLD",
      "VGWL",
      "VZLD",
    ]);
  });

  test("a matching sheet without any headings is an error", () => {
    expect(() =>
      parseXetra([
        { name: "Exchange Traded Funds", rows: [["Nothing"], ["to see"]] },
      ]),
    ).toThrow();
    expect(() =>
      parseXetra([{ name: "Exchange Traded Notes", rows: [] }]),
    ).toThrow();
  });

  test.each(["Product Name", "Xetra Ticker"])(
    "a matching sheet without %s is an error",
    (missing) => {
      expect(() =>
        parseXetra([
          funds(
            [allWorld],
            fundHeadings.filter((heading) => heading !== missing),
          ),
        ]),
      ).toThrow();
    },
  );

  test("one broken sheet is an error even beside a good one", () => {
    expect(() =>
      parseXetra([
        funds([allWorld]),
        { name: "Exchange Traded Commodities", rows: [["Moved"]] },
      ]),
    ).toThrow();
  });
});

describe("finding a fund's product", () => {
  const product = (ticker: string, name: string): XetraProduct => ({
    ...allWorldProduct,
    ticker,
    name,
  });
  const world = product("VGWL", "Vanguard FTSE All-World UCITS ETF USD Dis");
  const sp500 = product("SXR8", "iShares Core S&P 500 UCITS ETF USD (Acc)");
  const bullion = product("4GLD", "Xetra-Gold");
  const lookup = xetraIndex([world, sp500, bullion]);

  test("goes by the Xetra listing, whichever symbol it is", () => {
    expect(
      lookup({ name: "Something else", symbols: ["CSPX.L", "SXR8.DE"] }),
    ).toEqual(sp500);
    expect(lookup({ name: "Something else", symbols: ["4GLD.DE"] })).toEqual(
      bullion,
    );
  });

  test("prefers the listing over the name", () => {
    expect(lookup({ name: world.name, symbols: ["SXR8.DE"] })).toEqual(sp500);
  });

  test("the same ticker on another exchange is not the listing", () => {
    expect(
      lookup({ name: "Something else", symbols: ["SXR8.L", "SXR8"] }),
    ).toBeNull();
  });

  test("falls back to the name, without case or punctuation", () => {
    for (const name of [
      "iShares Core S&P 500 UCITS ETF USD (Acc)",
      "ISHARES CORE S&P 500 UCITS ETF USD (ACC)",
      "iShares Core S&P 500 UCITS ETF USD Acc",
      "iShares Core S&P 500 UCITS ETF, USD (Acc)",
      "iShares Core S&P 500 UCITS ETF - USD (Acc)",
    ])
      expect([name, lookup({ name, symbols: ["CSPX.L"] })]).toEqual([
        name,
        sp500,
      ]);
  });

  test("falls back to the name when no symbol on Xetra is known", () => {
    expect(lookup({ name: world.name, symbols: ["ZZZZ.DE"] })).toEqual(world);
    expect(lookup({ name: world.name, symbols: [] })).toEqual(world);
  });

  test("part of a name is not a match", () => {
    expect(lookup({ name: "iShares Core S&P 500", symbols: [] })).toBeNull();
  });

  test("finds nothing in an empty list", () => {
    expect(xetraIndex([])({ name: "A", symbols: ["A.DE"] })).toBeNull();
  });
});
