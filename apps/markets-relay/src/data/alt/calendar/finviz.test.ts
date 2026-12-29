import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { embedded, reportOf } from "./finviz";
import { seasonBody } from "./types";

const page = (props: object) =>
  `<!doctype html><html><head><script type="application/ld+json">{"name":"Finviz"}</script><script>var a = {"week":"wrong"};</script></head><body><div id="root"></div><script type="application/json" data-ssr-props="calendar">${JSON.stringify(props)}</script></body></html>`;

describe("embedded", () => {
  const week = z.object({ day: z.string(), count: z.number() });

  test("returns the value under the key", () => {
    expect(
      embedded(
        page({ other: 1, week: { day: "2027-01-14", count: 3 } }),
        "week",
        week,
      ),
    ).toEqual({ day: "2027-01-14", count: 3 });
  });

  test("applies the schema to the value", () => {
    const body = embedded(
      page({
        season: {
          entries: [
            {
              ticker: "JPM",
              company: "JPMorgan Chase",
              earningsDate: "2027-01-14T08:30:00",
              marketCap: 826530,
            },
          ],
          totalsPerDay: { "2027-01-14": 12 },
        },
      }),
      "season",
      seasonBody,
    );
    expect(body.totalsPerDay).toEqual({ "2027-01-14": 12 });
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({
      ticker: "JPM",
      marketCap: 826530,
      epsActual: null,
    });
  });

  test("throws when the script is missing", () => {
    expect(() =>
      embedded("<html><body>Blocked</body></html>", "week", week),
    ).toThrow();
  });

  test("throws when the key is missing", () => {
    expect(() => embedded(page({ other: 1 }), "week", week)).toThrow();
  });

  test("throws when the value does not match the schema", () => {
    expect(() =>
      embedded(page({ week: { day: "2027-01-14", count: "3" } }), "week", week),
    ).toThrow();
  });
});

describe("reportOf", () => {
  type Entry = Parameters<typeof reportOf>[0];

  const bare: Entry = {
    ticker: "JPM",
    company: "JPMorgan Chase",
    earningsDate: "2027-01-14T08:30:00",
    marketCap: null,
    epsEstimate: null,
    epsActual: null,
    salesEstimate: null,
    salesActual: null,
    logo: null,
  };

  test("reads a full entry, with amounts in dollars", () => {
    expect(
      reportOf({
        ...bare,
        marketCap: 826530,
        epsEstimate: 4.85,
        epsActual: 5.23,
        salesEstimate: 46000,
        salesActual: 47500,
        epsSurprise: 7.84,
        salesSurprise: 3.26,
        oneDayPriceReaction: -1.5,
        isEarningDateEstimate: false,
        boxoverData: { industry: "Banks - Diversified" },
      }),
    ).toEqual({
      symbol: "JPM",
      name: "JPMorgan Chase",
      date: "2027-01-14",
      time: "before",
      estimated: false,
      industry: "Banks - Diversified",
      marketCap: 826_530_000_000,
      epsForecast: 4.85,
      epsActual: 5.23,
      epsSurprise: 7.84,
      salesForecast: 46_000_000_000,
      salesActual: 47_500_000_000,
      salesSurprise: 3.26,
      reaction: -1.5,
    });
  });

  test("has null for every missing figure", () => {
    expect(reportOf(bare)).toEqual({
      symbol: "JPM",
      name: "JPMorgan Chase",
      date: "2027-01-14",
      time: "before",
      estimated: false,
      industry: null,
      marketCap: null,
      epsForecast: null,
      epsActual: null,
      epsSurprise: null,
      salesForecast: null,
      salesActual: null,
      salesSurprise: null,
      reaction: null,
    });
  });

  test("reports after the close on the same date", () => {
    expect(
      reportOf({ ...bare, earningsDate: "2027-01-14T16:30:00" }),
    ).toMatchObject({ date: "2027-01-14", time: "after" });
  });

  test("marks an estimated date", () => {
    expect(reportOf({ ...bare, isEarningDateEstimate: true }).estimated).toBe(
      true,
    );
  });

  test("keeps zeros and losses", () => {
    expect(
      reportOf({
        ...bare,
        epsEstimate: -0.12,
        epsActual: 0,
        salesActual: 0,
        epsSurprise: 0,
        oneDayPriceReaction: 0,
      }),
    ).toMatchObject({
      epsForecast: -0.12,
      epsActual: 0,
      salesActual: 0,
      epsSurprise: 0,
      reaction: 0,
    });
  });

  test("scales fractions of a million", () => {
    expect(reportOf({ ...bare, salesActual: 12.34 }).salesActual).toBeCloseTo(
      12_340_000,
      2,
    );
  });
});
