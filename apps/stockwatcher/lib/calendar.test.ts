import { describe, expect, mock, test } from "bun:test";
import type { Report } from "./alt/calendar/types";
import type { EarningsEvent } from "./calendar";

mock.module("server-only", () => ({}));
const { mergeEarnings } = await import("./calendar");

const DAY = "2026-12-29";

const report = (symbol: string, figures: Partial<Report> = {}): Report => ({
  symbol,
  name: `${symbol} Inc.`,
  date: DAY,
  time: "after",
  estimated: false,
  industry: "Semiconductors",
  marketCap: 5e11,
  epsForecast: 2,
  epsActual: null,
  epsSurprise: null,
  salesForecast: null,
  salesActual: null,
  salesSurprise: null,
  reaction: null,
  ...figures,
});

const event = (
  symbol: string,
  figures: Partial<EarningsEvent> = {},
): EarningsEvent => ({
  symbol,
  name: `${symbol} Corporation`,
  date: DAY,
  time: "before",
  marketCap: 4e11,
  epsForecast: 1.5,
  estimates: 12,
  lastYearEps: 1.1,
  quarter: "Sep/2026",
  epsActual: null,
  epsSurprise: null,
  salesForecast: null,
  salesActual: null,
  salesSurprise: null,
  reaction: null,
  estimated: false,
  ...figures,
});

const only = (reports: Report[], listed: EarningsEvent[]): EarningsEvent => {
  const events = mergeEarnings(reports, listed);
  const [first] = events;
  if (!first || events.length !== 1)
    throw new Error(`expected one event, got ${events.length}`);
  return first;
};

describe("one day of earnings from two calendars", () => {
  test("a report keeps its own figures and takes the rest from the listing", () => {
    const figures = {
      epsForecast: 2,
      epsActual: 2.5,
      epsSurprise: 25,
      salesForecast: 1e10,
      salesActual: 1.1e10,
      salesSurprise: 10,
      reaction: -4.2,
      estimated: true,
    };
    // Strict, so an `industry` key would fail it.
    expect(
      mergeEarnings([report("NVDA", figures)], [event("NVDA")]),
    ).toStrictEqual([
      {
        symbol: "NVDA",
        name: "NVDA Inc.",
        date: DAY,
        time: "after",
        marketCap: 5e11,
        ...figures,
        estimates: 12,
        lastYearEps: 1.1,
        quarter: "Sep/2026",
      },
    ]);
  });

  test("a report nobody else lists has no listing figures", () => {
    const merged = only([report("NVDA", { epsActual: 3 })], []);
    expect(merged).toMatchObject({
      symbol: "NVDA",
      epsActual: 3,
      estimates: null,
      lastYearEps: null,
      quarter: null,
    });
    expect(merged).not.toHaveProperty("industry");
  });

  test("a report does not borrow from another symbol", () => {
    const merged = mergeEarnings(
      [report("NVDA", { time: "unknown", epsForecast: null })],
      [event("AMD")],
    );
    expect(merged[0]).toMatchObject({
      symbol: "NVDA",
      time: "unknown",
      epsForecast: null,
      estimates: null,
      lastYearEps: null,
      quarter: null,
    });
  });

  test("an unknown time takes the listed one, a known one stays", () => {
    const listed = [event("NVDA", { time: "before" })];
    expect(only([report("NVDA", { time: "unknown" })], listed).time).toBe(
      "before",
    );
    expect(only([report("NVDA", { time: "after" })], listed).time).toBe(
      "after",
    );
  });

  test("a missing forecast takes the listed one, a forecast of 0 stays", () => {
    const listed = [event("NVDA", { epsForecast: 1.5 })];
    expect(
      only([report("NVDA", { epsForecast: null })], listed).epsForecast,
    ).toBe(1.5);
    expect(only([report("NVDA", { epsForecast: 0 })], listed).epsForecast).toBe(
      0,
    );
  });

  test("a listed event without a report is unchanged", () => {
    const listed = event("AMD", { time: "unknown", quarter: null });
    expect(mergeEarnings([], [listed])).toStrictEqual([listed]);
  });

  test("reports come first, then the listed events left, each symbol once", () => {
    const merged = mergeEarnings(
      [report("NVDA"), report("AVGO"), report("MU")],
      [event("SMALL"), event("MU"), event("NVDA"), event("TINY")],
    );
    expect(merged.map(({ symbol }) => symbol)).toEqual([
      "NVDA",
      "AVGO",
      "MU",
      "SMALL",
      "TINY",
    ]);
    expect(merged.slice(3)).toStrictEqual([event("SMALL"), event("TINY")]);
    for (const entry of merged) expect(entry).not.toHaveProperty("industry");
  });

  test("an empty day is empty", () => {
    expect(mergeEarnings([], [])).toEqual([]);
  });
});
