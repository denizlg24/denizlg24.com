import type { EtfFlowDay, EtfFlowMonth } from "./alt/market/finviz-types";

export const flowUnits = ["day", "week", "month", "quarter", "year"] as const;
export type FlowUnit = (typeof flowUnits)[number];
export const flowUnitLabels: Record<FlowUnit, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
};
export const flowRanges = [
  "1M",
  "3M",
  "6M",
  "YTD",
  "1Y",
  "3Y",
  "5Y",
  "ALL",
] as const;
export type FlowRange = (typeof flowRanges)[number];

const parse = (date: string) => new Date(`${date}T00:00:00Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

/** `date` moved by whole months, kept inside the target month (31 Mar − 1M is 28 Feb). */
export function shiftMonths(date: string, months: number) {
  const from = parse(date);
  const target = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months, 1),
  );
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(from.getUTCDate(), last));
  return iso(target);
}
const shiftDays = (date: string, days: number) => {
  const value = parse(date);
  value.setUTCDate(value.getUTCDate() + days);
  return iso(value);
};

/** Flows dated after this belong to the range ending at `end`; null keeps all. */
export function rangeStart(range: FlowRange, end: string): string | null {
  switch (range) {
    case "1M":
      return shiftMonths(end, -1);
    case "3M":
      return shiftMonths(end, -3);
    case "6M":
      return shiftMonths(end, -6);
    case "YTD":
      return `${Number(end.slice(0, 4)) - 1}-12-31`;
    case "1Y":
      return shiftMonths(end, -12);
    case "3Y":
      return shiftMonths(end, -36);
    case "5Y":
      return shiftMonths(end, -60);
    case "ALL":
      return null;
  }
}

/** The period a date falls in: a day, the week's Monday, 2026-07, 2026-Q3 or 2026. */
export function periodKey(date: string, unit: FlowUnit) {
  switch (unit) {
    case "day":
      return date;
    case "week": {
      const day = parse(date).getUTCDay();
      return shiftDays(date, -((day + 6) % 7));
    }
    case "month":
      return date.slice(0, 7);
    case "quarter":
      return `${date.slice(0, 4)}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
    case "year":
      return date.slice(0, 4);
  }
}

/** Sum of what is known; null when nothing is. */
const total = (values: (number | null)[]) => {
  const known = values.filter((value): value is number => value != null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

const group = <T>(rows: T[], key: (row: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const list = groups.get(key(row));
    if (list) list.push(row);
    else groups.set(key(row), [row]);
  }
  return [...groups];
};

export type FlowPeriod = {
  period: string;
  start: string;
  end: string;
  flow: number | null;
  /** Running total from the first period shown. */
  cumulative: number | null;
  /** Flow over the net assets at the start of the period, percent. */
  percentOfAssets: number | null;
  /** At the period's last published day. */
  netAssets: number;
  sharesOutstanding: number;
  nav: number;
  /** Days in the period without a flow figure. */
  missing: number;
};

/** Daily net flows summed into periods, for the days after `after`. */
export function dailyFlows(
  daily: EtfFlowDay[],
  unit: FlowUnit,
  after: string | null = null,
): FlowPeriod[] {
  const all = daily.toSorted((a, b) => a.date.localeCompare(b.date));
  const first = after == null ? 0 : all.findIndex((row) => row.date > after);
  if (first < 0) return [];
  const rows = all.slice(first);
  let assets = all[first - 1]?.netAssets ?? null;
  let running = 0;
  return group(rows, (row) => periodKey(row.date, unit)).map(
    ([period, days]) => {
      const last = days[days.length - 1];
      const flow = total(days.map((day) => day.flow));
      running += flow ?? 0;
      const base = assets;
      assets = last.netAssets;
      return {
        period,
        start: days[0].date,
        end: last.date,
        flow,
        cumulative: flow == null ? null : running,
        percentOfAssets: flow != null && base ? (flow / base) * 100 : null,
        netAssets: last.netAssets,
        sharesOutstanding: last.sharesOutstanding,
        nav: last.nav,
        missing: days.filter((day) => day.flow == null).length,
      };
    },
  );
}

export type GrossFlowPeriod = {
  period: string;
  /** First and last month covered, YYYY-MM. */
  from: string;
  to: string;
  inflow: number | null;
  outflow: number | null;
  reinvested: number | null;
  net: number | null;
  cumulative: number | null;
  percentOfAssets: number | null;
  months: number;
};

/**
 * Reported monthly sales and redemptions summed into months, quarters or
 * years, for months after the one `after` falls in. `assetsAt` gives the net
 * assets at the start of a month, when known.
 */
export function monthlyFlows(
  monthly: EtfFlowMonth[],
  unit: Exclude<FlowUnit, "day" | "week">,
  after: string | null = null,
  assetsAt: (month: string) => number | null = () => null,
): GrossFlowPeriod[] {
  const cut = after?.slice(0, 7);
  const rows = monthly
    .filter((row) => !cut || row.month > cut)
    .toSorted((a, b) => a.month.localeCompare(b.month));
  let running = 0;
  return group(rows, (row) => periodKey(`${row.month}-01`, unit)).map(
    ([period, months]) => {
      const net = total(months.map((row) => row.net));
      running += net ?? 0;
      const base = assetsAt(months[0].month);
      return {
        period,
        from: months[0].month,
        to: months[months.length - 1].month,
        inflow: total(months.map((row) => row.inflow)),
        outflow: total(months.map((row) => row.outflow)),
        reinvested: total(months.map((row) => row.reinvested)),
        net,
        cumulative: net == null ? null : running,
        percentOfAssets: net != null && base ? (net / base) * 100 : null,
        months: months.length,
      };
    },
  );
}

/** Net assets on the last published day before a month; null before the daily series starts. */
export const assetsBefore = (daily: EtfFlowDay[]) => {
  const rows = daily.toSorted((a, b) => a.date.localeCompare(b.date));
  return (month: string) =>
    rows.findLast((row) => row.date < `${month}-01`)?.netAssets ?? null;
};

export const headlineWindows = ["1D", "1W", "1M", "3M", "YTD", "1Y"] as const;
export type HeadlineWindow = (typeof headlineWindows)[number];
export type FlowHeadline = {
  window: HeadlineWindow;
  net: number | null;
  /** Last day (daily) or month (monthly) the figure covers. */
  to: string | null;
  source: "daily" | "monthly" | null;
  percentOfAssets: number | null;
};

const windowMonths = { "1M": 1, "3M": 3, "1Y": 12 } as const;

function monthsNeeded(window: HeadlineWindow, latest: string) {
  if (window === "1D" || window === "1W") return null;
  if (window === "YTD") return Number(latest.slice(5, 7));
  return windowMonths[window];
}

/**
 * Net flow over each headline window. Daily figures are used only when they
 * reach back over the whole window; otherwise the reported months stand in
 * when every month of the window is there, and the rest stay null.
 */
export function flowHeadlines(
  daily: EtfFlowDay[],
  monthly: EtfFlowMonth[],
): FlowHeadline[] {
  const days = daily.toSorted((a, b) => a.date.localeCompare(b.date));
  const months = monthly.toSorted((a, b) => a.month.localeCompare(b.month));
  const lastDay = days.at(-1);
  const lastMonth = months.at(-1);
  return headlineWindows.map((window): FlowHeadline => {
    if (lastDay) {
      const after =
        window === "1D"
          ? (days.at(-2)?.date ?? null)
          : window === "1W"
            ? shiftDays(lastDay.date, -7)
            : rangeStart(window, lastDay.date);
      // The day before the window sets its opening assets and share count.
      const opening = after && days.findLast((row) => row.date <= after);
      if (after && opening) {
        const inside = days.filter((row) => row.date > after);
        const net = total(inside.map((row) => row.flow));
        if (net != null)
          return {
            window,
            net,
            to: lastDay.date,
            source: "daily",
            percentOfAssets: opening.netAssets
              ? (net / opening.netAssets) * 100
              : null,
          };
      }
    }
    const count = lastMonth ? monthsNeeded(window, lastMonth.month) : null;
    if (lastMonth && count) {
      const first = shiftMonths(`${lastMonth.month}-01`, 1 - count).slice(0, 7);
      const inside = months.filter((row) => row.month >= first);
      if (inside.length === count && inside.every((row) => row.net != null))
        return {
          window,
          net: total(inside.map((row) => row.net)),
          to: lastMonth.month,
          source: "monthly",
          percentOfAssets: null,
        };
    }
    return { window, net: null, to: null, source: null, percentOfAssets: null };
  });
}
