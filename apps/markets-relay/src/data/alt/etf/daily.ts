import { z } from "zod";
import { cached } from "../cache";
import { altFetch, altText } from "../http";
import { excelDate, readWorkbook } from "../market/xlsx";
import { readThrough } from "../passthrough";
import { AltUnavailable } from "../types";
import { type Observation, observationSchema } from "./types";

/** About two years of sessions. */
const KEPT_DAYS = 520;
const HOURS_6 = 6 * 3_600_000;

const dailySchema = z.object({
  fund: z.string(),
  issuer: z.string(),
  source: z.string(),
  observations: z.array(observationSchema),
});
export type DailySeries = z.infer<typeof dailySchema>;

const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const pad = (value: string) => value.padStart(2, "0");

/** "Dec 21, 2026" and "21-Dec-2026" as ISO dates. */
function isoDate(text: string) {
  const us = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(text);
  const dashed = /^(\d{1,2})-([A-Z][a-z]{2})-(\d{4})$/.exec(text);
  const [name, day, year] = us
    ? [us[1], us[2], us[3]]
    : [dashed?.[2], dashed?.[1], dashed?.[3]];
  const month = name ? months.indexOf(name) + 1 : 0;
  return month && day && year
    ? `${year}-${pad(String(month))}-${pad(day)}`
    : null;
}

const newest = (observations: Observation[]) =>
  observations.sort((a, b) => a[0].localeCompare(b[0])).slice(-KEPT_DAYS);

const productSchema = z.object({
  localExchangeTicker: z.string().nullish(),
  fundName: z.string().nullish(),
});
const productsSchema = z.record(
  z.string(),
  z.object({ id: z.string(), fund: z.string() }),
);

async function isharesProducts() {
  const result = await cached({
    source: "ishares-products",
    key: "us",
    ttlMs: 24 * 3_600_000,
    schema: productsSchema,
    versions: false,
    load: async () => {
      const text = await altText(
        "iShares",
        "https://www.ishares.com/us/product-screener/product-screener-v3.1.jsn?dcrPath=/templatedata/config/product-screener-v3/data/en/us-ishares/ishares-product-screener-backend-config&siteEntryPassthrough=true",
        { timeoutMs: 45_000, maxBytes: 20_000_000 },
      );
      const rows = z.record(z.string(), productSchema).parse(JSON.parse(text));
      const products: z.infer<typeof productsSchema> = {};
      for (const [id, row] of Object.entries(rows))
        if (row.localExchangeTicker && /^\d+$/.test(id))
          products[row.localExchangeTicker.toUpperCase()] = {
            id,
            fund: row.fundName ?? row.localExchangeTicker,
          };
      return products;
    },
  });
  return result.value;
}

/** Rows of the "Historical" sheet in the SpreadsheetML behind the fund page's data download. */
export function parseIsharesHistory(xml: string): Observation[] {
  const start = xml.indexOf('ss:Name="Historical"');
  if (start < 0) return [];
  const sheet = xml.slice(start, xml.indexOf("</ss:Worksheet>", start));
  let columns: { date: number; nav: number; shares: number } | null = null;
  const out: Observation[] = [];
  for (const [, row = ""] of sheet.matchAll(
    /<ss:Row\b[^>]*>(.*?)<\/ss:Row>/gs,
  )) {
    const cells = [...row.matchAll(/<ss:Data\b[^>]*>(.*?)<\/ss:Data>/gs)].map(
      ([, value = ""]) => value.trim(),
    );
    if (!columns) {
      const found = {
        date: cells.indexOf("As Of"),
        nav: cells.indexOf("NAV per Share"),
        shares: cells.indexOf("Shares Outstanding"),
      };
      if (found.date >= 0 && found.nav >= 0 && found.shares >= 0)
        columns = found;
      continue;
    }
    const date = isoDate(cells[columns.date] ?? "");
    const nav = Number(cells[columns.nav]);
    const shares = Number(cells[columns.shares]);
    if (date && nav > 0 && shares > 0) out.push([date, nav, shares]);
  }
  return out;
}

async function ishares(symbol: string): Promise<DailySeries | null> {
  const product = (await isharesProducts())[symbol];
  if (!product) return null;
  const url = `https://www.blackrock.com/varnish-api/blk-one01-product-data/product-data/api/v1/get-fund-document?${new URLSearchParams(
    {
      appType: "PRODUCT_PAGE",
      appSubType: "ISHARES",
      targetSite: "us-ishares",
      locale: "en_US",
      portfolioId: product.id,
      component: "fundDownload",
      userType: "individual",
    },
  )}`;
  const xml = await altText("iShares", url, {
    timeoutMs: 60_000,
    maxBytes: 40_000_000,
  });
  const observations = newest(parseIsharesHistory(xml));
  if (!observations.length)
    throw new AltUnavailable("iShares sent no share history.");
  return {
    fund: product.fund,
    issuer: "iShares (BlackRock)",
    source: "iShares fund data download: daily NAV and shares outstanding",
    observations,
  };
}

async function ssga(symbol: string): Promise<DailySeries | null> {
  if (!/^[A-Z]{1,5}$/.test(symbol)) return null;
  let file: ArrayBuffer;
  try {
    const response = await altFetch(
      "State Street",
      `https://www.ssga.com/us/en/intermediary/library-content/products/fund-data/etfs/us/navhist-us-en-${symbol.toLowerCase()}.xlsx`,
      { timeoutMs: 45_000, maxBytes: 10_000_000 },
    );
    if (!response.headers.get("content-type")?.includes("sheet")) return null;
    file = await response.arrayBuffer();
  } catch (error) {
    if (error instanceof AltUnavailable && error.status === 404) return null;
    throw error;
  }
  const rows = readWorkbook(Buffer.from(file))[0]?.rows ?? [];
  const header = rows.findIndex(
    (row) => row[0] === "Date" && row.includes("Shares Outstanding"),
  );
  if (header < 0) throw new AltUnavailable("State Street changed its file.");
  const navAt = rows[header]!.indexOf("NAV");
  const sharesAt = rows[header]!.indexOf("Shares Outstanding");
  const observations: Observation[] = [];
  for (const row of rows.slice(header + 1)) {
    const date =
      typeof row[0] === "number" ? excelDate(row[0]) : isoDate(row[0] ?? "");
    const nav = Number(row[navAt]);
    const shares = Number(row[sharesAt]);
    if (date && nav > 0 && shares > 0) observations.push([date, nav, shares]);
  }
  const name = rows.find((row) => row[0] === "Fund Name:")?.[1];
  return {
    fund: typeof name === "string" ? name : symbol,
    issuer: "State Street SPDR",
    source: "State Street NAV history: daily NAV and shares outstanding",
    observations: newest(observations),
  };
}

/** Null for a fund whose issuer publishes no daily share count here. */
export async function dailySeries(symbol: string) {
  const result = await readThrough({
    source: "etf-daily",
    key: symbol,
    ttlMs: HOURS_6,
    schema: dailySchema.nullable(),
    versions: false,
    load: async () => (await ishares(symbol)) ?? (await ssga(symbol)),
  });
  return result;
}
