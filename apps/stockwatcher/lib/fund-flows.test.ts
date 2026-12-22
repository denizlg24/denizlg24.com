import { describe, expect, test } from "bun:test";
import type { EtfFlowDay, EtfFlowMonth } from "./alt/market/finviz-types";
import {
  assetsBefore,
  dailyFlows,
  type FlowHeadline,
  type FlowUnit,
  flowHeadlines,
  flowUnits,
  type HeadlineWindow,
  headlineWindows,
  monthlyFlows,
  periodKey,
  rangeStart,
  shiftMonths,
} from "./fund-flows";

const day = (
  date: string,
  flow: number | null,
  netAssets = 1000,
): EtfFlowDay => ({
  date,
  flow,
  netAssets,
  nav: 10,
  sharesOutstanding: netAssets / 10,
});

const month = (
  name: string,
  fields: Partial<Omit<EtfFlowMonth, "month">>,
): EtfFlowMonth => ({
  month: name,
  inflow: null,
  outflow: null,
  reinvested: null,
  net: null,
  ...fields,
});

/** Every weekday from `from` to `to`, inclusive. */
const weekdays = (from: string, to: string) => {
  const dates: string[] = [];
  for (
    let time = Date.parse(`${from}T00:00:00Z`);
    time <= Date.parse(`${to}T00:00:00Z`);
    time += 86_400_000
  ) {
    const date = new Date(time);
    if (date.getUTCDay() % 6 !== 0) dates.push(date.toISOString().slice(0, 10));
  }
  return dates;
};

const total = (values: (number | null)[]) =>
  values.reduce<number>((sum, value) => sum + (value ?? 0), 0);

describe("dates and periods", () => {
  test("moving by months stays inside the target month", () => {
    expect(shiftMonths("2026-03-31", -1)).toBe("2026-02-28");
    expect(shiftMonths("2024-03-31", -1)).toBe("2024-02-29");
    expect(shiftMonths("2026-07-15", -1)).toBe("2026-06-15");
    expect(shiftMonths("2026-01-31", -3)).toBe("2025-10-31");
    expect(shiftMonths("2024-02-29", -12)).toBe("2023-02-28");
    expect(shiftMonths("2025-12-31", 2)).toBe("2026-02-28");
    expect(shiftMonths("2026-07-15", 0)).toBe("2026-07-15");
  });

  test("ranges reach back from their end", () => {
    const end = "2026-07-15";
    expect(rangeStart("1M", end)).toBe("2026-06-15");
    expect(rangeStart("3M", end)).toBe("2026-04-15");
    expect(rangeStart("6M", end)).toBe("2026-01-15");
    expect(rangeStart("1Y", end)).toBe("2025-07-15");
    expect(rangeStart("3Y", end)).toBe("2023-07-15");
    expect(rangeStart("5Y", end)).toBe("2021-07-15");
    expect(rangeStart("ALL", end)).toBeNull();
  });

  test("year to date keeps every day of the year and none before it", () => {
    const start = rangeStart("YTD", "2026-07-15");
    expect(start).toBe("2025-12-31");
  });

  test("a date falls in its day, Monday, month, quarter and year", () => {
    const keys = (date: string) =>
      flowUnits.map((unit) => periodKey(date, unit));
    // 15 July 2026 is a Wednesday
    expect(keys("2026-07-15")).toEqual([
      "2026-07-15",
      "2026-07-13",
      "2026-07",
      "2026-Q3",
      "2026",
    ]);
  });

  test("a week runs Monday to Sunday, across a new year too", () => {
    expect(periodKey("2026-07-13", "week")).toBe("2026-07-13");
    expect(periodKey("2026-07-19", "week")).toBe("2026-07-13");
    expect(periodKey("2026-07-20", "week")).toBe("2026-07-20");
    // 1 January 2026 is a Thursday
    expect(periodKey("2026-01-01", "week")).toBe("2025-12-29");
  });

  test("quarters turn over between their last and first months", () => {
    const quarters: [string, string][] = [
      ["2026-01-01", "2026-Q1"],
      ["2026-03-31", "2026-Q1"],
      ["2026-04-01", "2026-Q2"],
      ["2026-06-30", "2026-Q2"],
      ["2026-09-30", "2026-Q3"],
      ["2026-10-01", "2026-Q4"],
      ["2026-12-31", "2026-Q4"],
    ];
    for (const [date, quarter] of quarters)
      expect(periodKey(date, "quarter")).toBe(quarter);
  });
});

describe("daily flows by period", () => {
  test("weeks sum their days, in order, with a running total", () => {
    const result = dailyFlows(
      [
        day("2026-07-09", 5), // Thursday
        day("2026-07-10", -2), // Friday
        day("2026-07-13", 10), // Monday
        day("2026-07-14", -30),
        day("2026-07-20", 4), // Monday
      ],
      "week",
    );
    expect(result.map((p) => [p.period, p.flow, p.cumulative])).toEqual([
      ["2026-07-06", 3, 3],
      ["2026-07-13", -20, -17],
      ["2026-07-20", 4, -13],
    ]);
  });

  test("months, quarters and years sum the days that fall in them", () => {
    const daily = [
      day("2025-12-31", 1),
      day("2026-01-02", 2),
      day("2026-03-31", 4),
      day("2026-04-01", 8),
      day("2026-04-02", 16),
    ];
    const sums = (unit: FlowUnit) =>
      dailyFlows(daily, unit).map((p) => [p.period, p.flow]);
    expect(sums("month")).toEqual([
      ["2025-12", 1],
      ["2026-01", 2],
      ["2026-03", 4],
      ["2026-04", 24],
    ]);
    expect(sums("quarter")).toEqual([
      ["2025-Q4", 1],
      ["2026-Q1", 6],
      ["2026-Q2", 24],
    ]);
    expect(sums("year")).toEqual([
      ["2025", 1],
      ["2026", 30],
    ]);
  });

  test("whatever the period, the running total ends at the sum of every day", () => {
    const daily = weekdays("2024-11-04", "2026-03-31").map((date, i) =>
      day(date, ((i * 37) % 101) - 45),
    );
    const everything = total(daily.map((d) => d.flow));
    for (const unit of flowUnits) {
      const result = dailyFlows(daily, unit);
      expect(total(result.map((p) => p.flow))).toBe(everything);
      expect(result[result.length - 1].cumulative).toBe(everything);
      const periods = result.map((p) => p.period);
      expect(periods).toEqual([...periods].sort());
      expect(new Set(periods).size).toBe(periods.length);
    }
  });

  test("a missing flow is counted, not taken as zero, and does not break the sum", () => {
    const result = dailyFlows(
      [
        day("2026-07-06", 5),
        day("2026-07-07", null),
        day("2026-07-08", -1),
        day("2026-07-13", null),
        day("2026-07-14", null),
        day("2026-07-20", 6),
      ],
      "week",
    );
    expect(result.map((p) => [p.flow, p.missing])).toEqual([
      [4, 1],
      [null, 2],
      [6, 0],
    ]);
    expect(result[1].percentOfAssets).toBeNull();
    expect(result[2].cumulative).toBe(10);
  });

  test("days that cancel out are a zero flow, not a missing one", () => {
    const [week] = dailyFlows(
      [day("2026-07-06", 5), day("2026-07-07", -5)],
      "week",
    );
    expect(week.flow).toBe(0);
    expect(week.missing).toBe(0);
  });

  test("percent of assets is the flow over what the fund held going in", () => {
    // 50 on 2000 is 2.5%; the 4000 at the period's end is not the base.
    const result = dailyFlows(
      [
        day("2026-06-30", 0, 2000),
        day("2026-07-01", 20, 2000),
        day("2026-07-31", 30, 4000),
      ],
      "month",
    );
    expect(result[1].percentOfAssets).toBeCloseTo(2.5, 10);
  });

  test("an outflow is a negative percent of assets", () => {
    const result = dailyFlows(
      [day("2026-06-30", 0, 500), day("2026-07-01", -20, 500)],
      "day",
    );
    expect(result[1].percentOfAssets).toBeCloseTo(-4, 10);
  });

  test("a fund with no assets has no percent rather than an infinite one", () => {
    const result = dailyFlows(
      [day("2026-06-30", 0, 0), day("2026-07-01", 20, 0)],
      "month",
    );
    for (const { percentOfAssets } of result)
      expect(percentOfAssets).toBeNull();
  });

  test("assets, shares and NAV are those of the period's last day", () => {
    const [july] = dailyFlows(
      [
        {
          date: "2026-07-01",
          flow: 1,
          netAssets: 100,
          nav: 10,
          sharesOutstanding: 10,
        },
        {
          date: "2026-07-31",
          flow: 1,
          netAssets: 240,
          nav: 12,
          sharesOutstanding: 20,
        },
      ],
      "month",
    );
    expect(july.netAssets).toBe(240);
    expect(july.nav).toBe(12);
    expect(july.sharesOutstanding).toBe(20);
  });

  test("a range leaves out its start date and restarts the running total", () => {
    const result = dailyFlows(
      [
        day("2026-07-01", 100, 1000),
        day("2026-07-02", 7, 1000),
        day("2026-07-03", 3, 1000),
      ],
      "day",
      "2026-07-01",
    );
    expect(result.map((p) => [p.period, p.cumulative])).toEqual([
      ["2026-07-02", 7],
      ["2026-07-03", 10],
    ]);
  });

  test("no days, or none in range, give no periods", () => {
    for (const unit of flowUnits) {
      expect(dailyFlows([], unit)).toEqual([]);
      expect(dailyFlows([day("2026-07-01", 1)], unit, "2026-07-01")).toEqual(
        [],
      );
    }
  });
});

describe("reported monthly flows", () => {
  const reported = [
    month("2025-12", { inflow: 50, outflow: 20, reinvested: 1, net: 31 }),
    month("2026-01", { inflow: 100, outflow: 40, reinvested: 2, net: 62 }),
    month("2026-02", { inflow: 10, outflow: 70, reinvested: 0, net: -60 }),
    month("2026-03", { inflow: 30, outflow: 30, reinvested: 3, net: 3 }),
    month("2026-04", { inflow: 5, outflow: 1, reinvested: 0, net: 4 }),
  ];

  test("quarters sum gross sales, redemptions, reinvestment and net", () => {
    const result = monthlyFlows(reported, "quarter");
    expect(
      result.map((p) => [
        p.period,
        p.from,
        p.to,
        p.months,
        p.inflow,
        p.outflow,
        p.reinvested,
        p.net,
        p.cumulative,
      ]),
    ).toEqual([
      ["2025-Q4", "2025-12", "2025-12", 1, 50, 20, 1, 31, 31],
      ["2026-Q1", "2026-01", "2026-03", 3, 140, 140, 5, 5, 36],
      ["2026-Q2", "2026-04", "2026-04", 1, 5, 1, 0, 4, 40],
    ]);
  });

  test("months stay as reported and years sum them", () => {
    expect(
      monthlyFlows(reported, "month").map((p) => [p.period, p.net]),
    ).toEqual([
      ["2025-12", 31],
      ["2026-01", 62],
      ["2026-02", -60],
      ["2026-03", 3],
      ["2026-04", 4],
    ]);
    expect(
      monthlyFlows(reported, "year").map((p) => [p.period, p.net, p.months]),
    ).toEqual([
      ["2025", 31, 1],
      ["2026", 9, 4],
    ]);
  });

  test("reported gross figures are used even when they disagree with the net's sign", () => {
    const [february] = monthlyFlows([reported[2]], "month");
    expect(february.inflow).toBe(10);
    expect(february.outflow).toBe(70);
  });

  test("without gross figures, inflow and outflow stay unknown while the net still sums", () => {
    const [quarter] = monthlyFlows(
      [
        month("2026-01", { net: 10 }),
        month("2026-02", { net: -4 }),
        month("2026-03", { net: 6 }),
      ],
      "quarter",
    );
    expect(quarter.net).toBe(12);
    expect(quarter.inflow).toBeNull();
    expect(quarter.outflow).toBeNull();
  });

  test("an unreported month does not break the quarter's net", () => {
    const [quarter] = monthlyFlows(
      [
        month("2026-01", { net: 10 }),
        month("2026-02", {}),
        month("2026-03", { net: -4 }),
      ],
      "quarter",
    );
    expect(quarter.net).toBe(6);
    expect(quarter.cumulative).toBe(6);
  });

  test("a month with nothing reported has an unknown net, not zero", () => {
    const [january] = monthlyFlows([month("2026-01", {})], "month");
    expect(january.net).toBeNull();
    expect(january.percentOfAssets).toBeNull();
  });

  test("a range starts with the month after the one its start falls in", () => {
    const result = monthlyFlows(reported, "month", "2026-01-15");
    expect(result.map((p) => [p.period, p.cumulative])).toEqual([
      ["2026-02", -60],
      ["2026-03", -57],
      ["2026-04", -53],
    ]);
  });

  test("percent of assets uses the assets at the start of the period", () => {
    // Q1's net of 5 on the 200 held when January began is 2.5%.
    const held: Record<string, number> = { "2026-01": 200, "2026-04": 400 };
    const result = monthlyFlows(
      reported,
      "quarter",
      null,
      (name) => held[name] ?? null,
    );
    expect(result[0].percentOfAssets).toBeNull();
    expect(result[1].percentOfAssets).toBeCloseTo(2.5, 10);
    expect(result[2].percentOfAssets).toBeCloseTo(1, 10);
  });

  test("no months give no periods", () => {
    expect(monthlyFlows([], "month")).toEqual([]);
    expect(monthlyFlows([], "quarter")).toEqual([]);
    expect(monthlyFlows([], "year")).toEqual([]);
  });
});

describe("assets before a month", () => {
  test("are those of the last published day before it began", () => {
    const before = assetsBefore([
      day("2026-01-30", 0, 100),
      day("2026-02-26", 0, 200),
      day("2026-02-27", 0, 300),
      day("2026-03-02", 0, 400),
    ]);
    expect(before("2026-02")).toBe(100);
    expect(before("2026-03")).toBe(300);
    expect(before("2026-04")).toBe(400);
  });

  test("are unknown before the daily series starts", () => {
    expect(assetsBefore([day("2026-01-30", 0, 100)])("2026-01")).toBeNull();
    expect(assetsBefore([])("2026-01")).toBeNull();
  });
});

describe("headline flows", () => {
  const find = (headlines: FlowHeadline[], window: HeadlineWindow) =>
    headlines.find((headline) => headline.window === window);

  const dates = weekdays("2025-01-02", "2026-03-31");
  const daily = dates.map((date, i) => day(date, ((i * 7) % 23) - 9));
  const since = (after: string) =>
    total(daily.filter((d) => d.date > after).map((d) => d.flow));

  const monthly = Array.from({ length: 15 }, (_, i) =>
    month(
      `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`,
      { inflow: 100 * (i + 1), outflow: 0, reinvested: 0, net: 100 * (i + 1) },
    ),
  );

  test("daily figures fill every window they reach back over", () => {
    const headlines = flowHeadlines(daily, []);
    expect(headlines.map((h) => h.window)).toEqual([...headlineWindows]);
    // Windows ending Tuesday 31 March 2026
    const starts: [HeadlineWindow, string][] = [
      ["1D", "2026-03-30"],
      ["1W", "2026-03-24"],
      ["1M", "2026-02-28"],
      ["3M", "2025-12-31"],
      ["YTD", "2025-12-31"],
      ["1Y", "2025-03-31"],
    ];
    for (const [window, start] of starts) {
      const headline = find(headlines, window);
      expect([window, headline?.net]).toEqual([window, since(start)]);
      expect(headline?.source).toBe("daily");
      expect(headline?.to).toBe("2026-03-31");
      expect(headline?.percentOfAssets).toBeCloseTo(since(start) / 10, 10);
    }
  });

  test("reported months stand in when there are no daily figures", () => {
    // Nets run 100 for January 2025 to 1500 for March 2026.
    const headlines = flowHeadlines([], monthly);
    const expected: [HeadlineWindow, number][] = [
      ["1M", 1500],
      ["3M", 1300 + 1400 + 1500],
      ["YTD", 1300 + 1400 + 1500],
      ["1Y", ((400 + 1500) * 12) / 2],
    ];
    for (const [window, net] of expected) {
      const headline = find(headlines, window);
      expect([window, headline?.net]).toEqual([window, net]);
      expect(headline?.source).toBe("monthly");
      expect(headline?.to).toBe("2026-03");
    }
    for (const window of ["1D", "1W"] satisfies HeadlineWindow[]) {
      expect(find(headlines, window)?.net).toBeNull();
      expect(find(headlines, window)?.source).toBeNull();
    }
  });

  test("daily figures that start inside a window leave it to the months", () => {
    const recent = daily.filter((d) => d.date >= "2026-03-16");
    const headlines = flowHeadlines(recent, monthly);
    expect(find(headlines, "1D")?.source).toBe("daily");
    expect(find(headlines, "1W")?.source).toBe("daily");
    expect(find(headlines, "1W")?.net).toBe(since("2026-03-24"));
    expect(find(headlines, "1M")?.source).toBe("monthly");
    expect(find(headlines, "1M")?.net).toBe(1500);
    expect(find(headlines, "1Y")?.source).toBe("monthly");
  });

  test("a window with a month missing stays unknown", () => {
    const gappy = monthly.filter((m) => m.month !== "2025-08");
    const headlines = flowHeadlines([], gappy);
    expect(find(headlines, "1Y")?.net).toBeNull();
    expect(find(headlines, "1Y")?.source).toBeNull();
    expect(find(headlines, "3M")?.net).toBe(4200);
  });

  test("a fund with nothing published has no figures", () => {
    for (const headline of flowHeadlines([], [])) {
      expect(headline.net).toBeNull();
      expect(headline.to).toBeNull();
      expect(headline.source).toBeNull();
      expect(headline.percentOfAssets).toBeNull();
    }
  });
});
