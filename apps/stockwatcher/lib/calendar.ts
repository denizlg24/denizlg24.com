import "server-only";
import { z } from "zod";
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

async function earningsOn(date: string): Promise<EarningsEvent[]> {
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
          },
        ]
      : [],
  );
}

/** US earnings for each weekday in [from, from + days), from Nasdaq. */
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
      result.status === "fulfilled" ? result.value : [],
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
];
