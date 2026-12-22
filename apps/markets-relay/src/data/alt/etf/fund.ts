import { z } from "zod";
import { errorMessage } from "../../../archive/util";
import { relayGet } from "../../local";
import { cached } from "../cache";
import { fundListSchema, fundRow } from "../sec/nport";
import { type AltResult, AltUnavailable } from "../types";
import { type DailySeries, dailySeries } from "./daily";
import { dailyFlows } from "./flows";
import { type FlowReport, flowReports, monthlyFlows } from "./monthly";
import type { EtfFlows } from "./types";

const soft = <T>(label: string, run: Promise<T>): Promise<T | null> =>
  run.catch((error) => {
    console.warn("[markets-relay] fund flow source failed", {
      label,
      error: errorMessage(error).slice(0, 160),
    });
    return null;
  });

const instrumentSchema = z.object({
  symbol: z.object({
    name: z.string().nullish(),
    assetType: z.string().nullish(),
  }),
});

/** How many share classes report under one series; `fundRow` has loaded the list. */
async function shareClasses(seriesId: string) {
  const list = await cached({
    source: "sec-fund-tickers",
    key: "company_tickers_mf",
    ttlMs: 86_400_000,
    schema: fundListSchema,
    load: async () => {
      throw new AltUnavailable("The SEC fund list is not loaded.");
    },
  });
  const at = list.value.fields.indexOf("seriesId");
  return list.value.data.filter((row) => row[at] === seriesId).length;
}

export async function etfFlows(symbol: string): Promise<AltResult<EtfFlows>> {
  const [daily, row, instrument] = await Promise.all([
    soft("daily", dailySeries(symbol)),
    soft("fund list", fundRow(symbol)),
    soft(
      "instrument",
      relayGet(
        instrumentSchema,
        `/v1/instruments/${encodeURIComponent(symbol)}`,
        {},
      ),
    ),
  ]);
  const series: DailySeries | null = daily?.value ?? null;
  const seriesId = row?.seriesId ?? null;
  const listed = /etf|fund/i.test(instrument?.symbol.assetType ?? "");
  if (!series && !seriesId && !listed) {
    // An outage in any of the three lookups is not evidence against a fund.
    if (!daily || !instrument)
      throw new AltUnavailable("Fund data is unavailable right now.");
    throw new AltUnavailable(`${symbol} is not a fund.`, 404, false);
  }
  const reports: FlowReport[] =
    row && seriesId
      ? ((await soft("nport", flowReports(row.cik, seriesId))) ?? [])
      : [];
  const monthly = monthlyFlows(reports);
  const latest = [...reports].sort((a, b) =>
    b.reportDate.localeCompare(a.reportDate),
  )[0];
  const days = series ? dailyFlows(series.observations) : [];
  const classes = seriesId
    ? ((await soft("classes", shareClasses(seriesId))) ?? 1)
    : 1;
  return {
    data: {
      symbol,
      fund: series?.fund ?? latest?.series ?? instrument?.symbol.name ?? symbol,
      issuer: series?.issuer ?? latest?.registrant ?? null,
      currency: "USD",
      daily: days,
      monthly,
      netAssets: days.at(-1)?.netAssets ?? latest?.netAssets ?? null,
      dailySource: days.length ? (series?.source ?? null) : null,
      monthlySource: monthly.length
        ? `SEC Form N-PORT part B${classes > 1 ? `, the whole fund including all ${classes} share classes` : ""}`
        : null,
    },
    source: "Fund issuers' daily files and SEC EDGAR Form N-PORT",
    asOf: days.at(-1)?.date ?? latest?.reportDate ?? null,
    fetchedAt: daily?.fetchedAt ?? Date.now(),
    stale: daily?.stale ?? false,
  };
}
