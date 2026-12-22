import { marketFinancialsSchema } from "@repo/markets/schemas";
import { z } from "zod";
import { errorMessage } from "../../../archive/util";
import { relayGet } from "../../local";
import { lookupCik } from "../../sec-data";
import { cached } from "../cache";
import { readThrough } from "../passthrough";
import {
  archiveUrl,
  eftsRetrying,
  padCik,
  recentFilings,
  secText,
} from "../sec/edgar";
import { type AltResult, AltUnavailable } from "../types";
import { periodicRatings, type Statement, termSheetRatings } from "./parse";
import { syntheticRating } from "./synthetic";
import {
  type AgencyRating,
  agencies,
  agencyRatingSchema,
  type DebtRatings,
  debtRatingsSchema,
} from "./types";

const TERM_SHEET_LIMIT = 10;
const TERM_SHEETS_WITH_RATINGS = 4;
const YEAR = 365 * 86_400_000;
/** An older statement stays in the history: agencies have moved on since. */
const CURRENT_FOR = 3 * YEAR;

const soft = <T>(label: string, run: Promise<T>): Promise<T | null> =>
  run.catch((error) => {
    console.warn("[markets-relay] ratings source failed", {
      label,
      error: errorMessage(error).slice(0, 160),
    });
    return null;
  });

type Document = { file: string; accession: string; form: string; date: string };

/** What one filing says, extracted once: filings never change. */
async function statements(
  cik: string,
  document: Document,
  parse: (html: string) => Statement[],
): Promise<AgencyRating[]> {
  const url = archiveUrl(cik, document.accession, document.file);
  const result = await cached({
    source: "ratings-filing",
    key: `${padCik(cik)}:${document.accession}:${document.file}`,
    ttlMs: Number.POSITIVE_INFINITY,
    schema: z.array(agencyRatingSchema),
    load: async () =>
      parse(
        await secText(url, { timeoutMs: 90_000, maxBytes: 60_000_000 }),
      ).map((found) => ({
        ...found,
        date: document.date,
        form: document.form,
        url,
      })),
  });
  return result.value;
}

async function search(cik: string, window: boolean) {
  const params: Record<string, string> = {
    q: "ratings",
    forms: "FWP",
    ciks: padCik(cik),
  };
  if (window) {
    params.dateRange = "custom";
    params.startdt = new Date(Date.now() - 5 * YEAR).toISOString().slice(0, 10);
    params.enddt = new Date().toISOString().slice(0, 10);
  }
  return eftsRetrying(params);
}

async function fromTermSheets(cik: string) {
  let found = await search(cik, true);
  if (!found.hits.length) found = await search(cik, false);
  const documents = new Map<string, Document>();
  for (const hit of [...found.hits].sort((a, b) =>
    b._source.file_date.localeCompare(a._source.file_date),
  )) {
    const [, file] = hit._id.split(":");
    if (file && /\.(htm|html|txt)$/i.test(file))
      documents.set(hit._source.adsh, {
        file,
        accession: hit._source.adsh,
        form: hit._source.form,
        date: hit._source.file_date,
      });
  }
  const out: AgencyRating[] = [];
  let rated = 0;
  for (const document of [...documents.values()].slice(0, TERM_SHEET_LIMIT)) {
    const ratings = await soft(
      document.accession,
      statements(cik, document, termSheetRatings),
    );
    if (!ratings?.length) continue;
    out.push(...ratings);
    if (++rated >= TERM_SHEETS_WITH_RATINGS) break;
  }
  return out;
}

async function fromPeriodicReports(cik: string) {
  const list = await recentFilings(
    cik,
    (form) => form === "10-K" || form === "10-Q",
    "periodic",
    6 * 3_600_000,
  );
  const latest = ["10-K", "10-Q"].flatMap(
    (form) => list.value.filings.find((filing) => filing.form === form) ?? [],
  );
  const out: AgencyRating[] = [];
  for (const filing of latest) {
    const ratings = await soft(
      filing.accession,
      statements(
        cik,
        {
          file: filing.primaryDocument,
          accession: filing.accession,
          form: filing.form,
          date: filing.filed,
        },
        periodicRatings,
      ),
    );
    out.push(...(ratings ?? []));
  }
  return out;
}

const instrumentSchema = z.object({
  profile: z.object({ sector: z.string().nullish() }).nullish(),
});
const statsSchema = z.object({
  financialCurrency: z.string().nullish(),
  valuation: z.object({ marketCap: z.number().nullish() }),
});

async function fundamentals(
  symbol: string,
): Promise<Pick<DebtRatings, "debt" | "synthetic" | "syntheticNote">> {
  const path = encodeURIComponent(symbol);
  const statement = (name: "income" | "balance") =>
    soft(
      name,
      relayGet(marketFinancialsSchema, `/v1/financials/${path}`, {
        statement: name,
        frequency: "yearly",
      }),
    );
  const [income, balance, stats, instrument] = await Promise.all([
    statement("income"),
    statement("balance"),
    soft("stats", relayGet(statsSchema, `/v1/stats/${path}`, {})),
    soft(
      "instrument",
      relayGet(instrumentSchema, `/v1/instruments/${path}`, {}),
    ),
  ]);
  const year = income?.periods[0];
  const sheet = balance?.periods[0]?.values;
  const sum = (...values: (number | undefined)[]) =>
    values.every((value) => value === undefined)
      ? null
      : values.reduce<number>((total, value) => total + (value ?? 0), 0);
  const total =
    sheet?.TotalDebt ??
    sum(
      sheet?.LongTermDebtAndCapitalLeaseObligation,
      sheet?.CurrentDebtAndCapitalLeaseObligation,
    );
  const cash = sheet?.CashAndCashEquivalents;
  const ebitda = year?.values.EBITDA ?? year?.values.NormalizedEBITDA;
  const equity = sheet?.StockholdersEquity;
  const debt = {
    total,
    net:
      sheet?.NetDebt ??
      (total != null && cash !== undefined ? total - cash : null),
    toEbitda: total != null && ebitda && ebitda > 0 ? total / ebitda : null,
    toEquity: total != null && equity && equity > 0 ? total / equity : null,
    currency: stats?.financialCurrency ?? null,
  };

  const none = (syntheticNote: string) => ({
    debt,
    synthetic: null,
    syntheticNote,
  });
  if (instrument?.profile?.sector === "Financial Services")
    return none(
      "Financial company: interest is an operating cost, so coverage says nothing about its credit.",
    );
  if (!year) return none("No income statement is available.");
  const ebit = year.values.EBIT;
  const interest = year.values.InterestExpense;
  if (!interest)
    return none(
      `No interest expense is reported for the year to ${year.date}.`,
    );
  if (ebit === undefined)
    return none(`No EBIT is reported for the year to ${year.date}.`);
  const marketCap = stats?.valuation.marketCap;
  if (!marketCap) return none("Market cap is unavailable.");
  if (ebit <= 0)
    return none(
      `Operating loss in the year to ${year.date}: coverage cannot be estimated from it.`,
    );
  return {
    debt,
    synthetic: syntheticRating(ebit, interest, marketCap, `FY to ${year.date}`),
    syntheticNote: null,
  };
}

async function build(symbol: string): Promise<DebtRatings> {
  const company = await lookupCik(symbol);
  if (!company)
    throw new AltUnavailable(
      `${symbol} is not an SEC-registered company.`,
      404,
      false,
    );
  const [sheets, reports, figures] = await Promise.all([
    soft("fwp", fromTermSheets(company.cik)),
    soft("periodic", fromPeriodicReports(company.cik)),
    fundamentals(symbol),
  ]);
  // Both failing is an outage, not an unrated issuer, and must not be cached.
  if (!sheets && !reports)
    throw new AltUnavailable("SEC EDGAR is unavailable right now.");
  const history = [...(sheets ?? []), ...(reports ?? [])].sort((a, b) =>
    b.date.localeCompare(a.date),
  );
  const since = new Date(Date.now() - CURRENT_FOR).toISOString().slice(0, 10);
  return {
    symbol,
    latest: agencies.flatMap(
      (agency) =>
        history.find((item) => item.agency === agency && item.date >= since) ??
        [],
    ),
    history,
    ...figures,
  };
}

export async function issuerRatings(
  symbol: string,
): Promise<AltResult<DebtRatings>> {
  const result = await readThrough({
    source: "ratings-issuer",
    key: symbol,
    ttlMs: 24 * 3_600_000,
    schema: debtRatingsSchema,
    load: () => build(symbol),
  });
  return {
    data: result.value,
    source:
      "Agency ratings as issuers state them in SEC filings; synthetic rating from Yahoo Finance statements and Damodaran's coverage table (January 2026)",
    asOf: result.value.history[0]?.date ?? null,
    fetchedAt: result.fetchedAt,
    stale: result.stale,
  };
}
