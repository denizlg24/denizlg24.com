import "server-only";
import { z } from "zod";
import { type Report, reportsSchema } from "./alt/calendar/types";
import { relayDataset } from "./relay-datasets";

export type EarningsEvent = {
  date: string;
  symbol: string;
  name: string;
  time: "before" | "after" | "unknown";
  marketCap: number | null;
  epsForecast: number | null;
  estimates: number | null;
  lastYearEps: number | null;
  quarter: string | null;
  epsActual: number | null;
  /** Percent of the forecast, like `salesSurprise`. */
  epsSurprise: number | null;
  /** USD, like `salesActual`. */
  salesForecast: number | null;
  salesActual: number | null;
  salesSurprise: number | null;
  /** The stock's move in the session after the report, percent. */
  reaction: number | null;
  /** The day is an estimate, not the company's announcement. */
  estimated: boolean;
};
const unreported = {
  epsActual: null,
  epsSurprise: null,
  salesForecast: null,
  salesActual: null,
  salesSurprise: null,
  reaction: null,
  estimated: false,
};

const nasdaqRow = z.object({
  symbol: z.string().nullish(),
  name: z.string().nullish(),
  time: z.string().nullish(),
  marketCap: z.string().nullish(),
  epsForecast: z.string().nullish(),
  noOfEsts: z.string().nullish(),
  lastYearEPS: z.string().nullish(),
  fiscalQuarterEnding: z.string().nullish(),
});
const nasdaqResponse = z.object({
  data: z.object({ rows: z.array(nasdaqRow).nullish() }).nullish(),
});

const money = (value: string | null | undefined) => {
  if (!value || value === "N/A") return null;
  const negative = /\(.*\)/.test(value) || value.trim().startsWith("-");
  const parsed = Number(value.replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(parsed) || value.replace(/[^0-9.]/g, "") === "")
    return null;
  return negative ? -parsed : parsed;
};

async function nasdaqOn(date: string): Promise<EarningsEvent[]> {
  const { data: body } = await relayDataset(
    "nasdaq.earnings",
    { date },
    nasdaqResponse,
  ).catch(() => {
    throw new Error("Earnings calendar is unavailable.");
  });
  return (body.data?.rows ?? []).flatMap((row): EarningsEvent[] =>
    row.symbol
      ? [
          {
            date,
            symbol: row.symbol.trim().toUpperCase().replace("/", "-"),
            name: row.name?.trim() ?? row.symbol,
            time:
              row.time === "time-pre-market"
                ? "before"
                : row.time === "time-after-hours"
                  ? "after"
                  : "unknown",
            marketCap: money(row.marketCap),
            epsForecast: money(row.epsForecast),
            estimates: money(row.noOfEsts),
            lastYearEps: money(row.lastYearEPS),
            quarter: row.fiscalQuarterEnding ?? null,
            ...unreported,
          },
        ]
      : [],
  );
}

/**
 * One day from both calendars. Finviz has actuals and reactions but only the
 * 50 largest companies; Nasdaq has everyone, last year's figure and no actuals.
 */
export function mergeEarnings(
  reports: Report[],
  listed: EarningsEvent[],
): EarningsEvent[] {
  const extra = new Map(listed.map((event) => [event.symbol, event]));
  const known = new Set(reports.map((report) => report.symbol));
  return [
    ...reports.map((report): EarningsEvent => {
      const { industry: _, ...figures } = report;
      const more = extra.get(report.symbol);
      return {
        ...figures,
        time: report.time === "unknown" && more ? more.time : report.time,
        epsForecast: report.epsForecast ?? more?.epsForecast ?? null,
        estimates: more?.estimates ?? null,
        lastYearEps: more?.lastYearEps ?? null,
        quarter: more?.quarter ?? null,
      };
    }),
    ...listed.filter((event) => !known.has(event.symbol)),
  ];
}

/** Nasdaq hangs for minutes when it does not want a caller, and only adds to the rest. */
const NASDAQ_WAIT_MS = 5_000;

async function earningsOn(date: string) {
  const nasdaq = nasdaqOn(date).catch(() => null);
  const finviz = await relayDataset(
    "calendar.earnings",
    { date },
    reportsSchema,
  ).catch(() => null);
  const listed = finviz
    ? await Promise.race([
        nasdaq,
        new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), NASDAQ_WAIT_MS),
        ),
      ])
    : await nasdaq;
  if (!finviz && !listed) throw new Error("Earnings calendar is unavailable.");
  const events = mergeEarnings(finviz?.data.reports ?? [], listed ?? []);
  return {
    events,
    total: Math.max(finviz?.data.totals[date] ?? 0, events.length),
  };
}

/** US earnings for each weekday in [from, from + days). */
export async function earningsCalendar(from: string, days: number) {
  const start = new Date(`${from}T12:00:00Z`);
  const dates: string[] = [];
  for (let i = 0; dates.length < days && i < days * 2; i++) {
    const day = new Date(start.getTime() + i * 86400000);
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6)
      dates.push(day.toISOString().slice(0, 10));
  }
  const results = await Promise.allSettled(dates.map(earningsOn));
  return {
    dates,
    events: results.flatMap((result) =>
      result.status === "fulfilled" ? result.value.events : [],
    ),
    /** Companies reporting each day, listed in `events` or not. */
    totals: Object.fromEntries(
      results.flatMap((result, index) =>
        result.status === "fulfilled"
          ? [[dates[index], result.value.total] as const]
          : [],
      ),
    ),
    failed: dates.filter((_, i) => results[i].status === "rejected"),
  };
}

/** FOMC meetings as published by the Federal Reserve (decision on day two). */
export const fomcMeetings = [
  "2026-01-28",
  "2026-03-18",
  "2026-04-29",
  "2026-06-17",
  "2026-07-29",
  "2026-09-16",
  "2026-10-28",
  "2026-12-09",
  "2027-01-27",
  "2027-03-17",
  "2027-04-28",
  "2027-06-09",
  "2027-07-28",
  "2027-09-15",
  "2027-10-27",
  "2027-11-17",
];
