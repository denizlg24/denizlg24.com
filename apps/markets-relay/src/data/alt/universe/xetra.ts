import { z } from "zod";
import { cached, peekCached } from "../cache";
import { altFetch, altText } from "../http";
import { type Cell, readWorkbook, type Sheet } from "../market/xlsx";
import { AltUnavailable } from "../types";
import { nameKey } from "./europe";

const PAGE =
  "https://www.cashmarket.deutsche-boerse.com/cash-en/Data-Tech/statistics/etf-etp-statistics";
const LABEL = "Deutsche Börse";

const productSchema = z.object({
  /** Xetra's code: `EUNL` is EUNL.DE at Yahoo. */
  ticker: z.string(),
  isin: z.string(),
  name: z.string(),
  issuer: z.string().nullable(),
  /** Of this share class, in EUR. */
  assets: z.number().nullable(),
  /** What it does with income; null for products that have none. */
  income: z.enum(["distributing", "accumulating"]).nullable(),
  active: z.boolean().nullable(),
  replication: z.string().nullable(),
});
export type XetraProduct = z.infer<typeof productSchema>;
const listSchema = z.object({
  /** The month the figures close, 2026-10. */
  month: z.string(),
  products: z.array(productSchema),
});
export type XetraList = z.infer<typeof listSchema>;

const textOf = (cell: Cell | undefined) =>
  typeof cell === "string" && cell.trim() ? cell.trim() : null;

/** Every ETF, ETC and ETN of the monthly workbook. Columns are found by their headings. */
export function parseXetra(sheets: Sheet[]): XetraProduct[] {
  return sheets
    .filter(({ name }) => /^exchange traded/i.test(name))
    .flatMap(({ rows }) => {
      const top = rows.findIndex((row) => row.includes("ISIN"));
      const headings = (rows[top] ?? []).map((cell) => String(cell ?? ""));
      const at = (pattern: RegExp) =>
        headings.findIndex((heading) => pattern.test(heading));
      const isin = at(/^isin$/i);
      // The commodity and note sheets head their names with the sheet's title.
      const name = at(/^(product name|exchange traded .*)$/i);
      const ticker = at(/xetra ticker/i);
      const assets = at(/assets under management/i);
      const issuer = at(/product family/i);
      if (top < 0 || isin < 0 || name < 0 || ticker < 0 || assets < 0)
        throw new AltUnavailable(`${LABEL}'s ETF statistics changed shape.`);
      const kind = at(/etf type/i);
      const replication = at(/replication/i);
      const income = at(/income treatment/i);
      return rows.slice(top + 1).flatMap((row): XetraProduct[] => {
        const code = textOf(row[isin]);
        const symbol = textOf(row[ticker]) ?? String(row[ticker] ?? "");
        if (!code || !/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(code) || !symbol)
          return [];
        const size = row[assets];
        const treatment = textOf(row[income]);
        const type = textOf(row[kind]);
        return [
          {
            ticker: symbol,
            isin: code,
            name: textOf(row[name]) ?? symbol,
            issuer: textOf(row[issuer]),
            assets:
              typeof size === "number" && size > 0
                ? Math.round(size * 1e6)
                : null,
            income: /^dist/i.test(treatment ?? "")
              ? "distributing"
              : /^acc/i.test(treatment ?? "")
                ? "accumulating"
                : null,
            active: type ? /^active/i.test(type) : null,
            replication: textOf(row[replication]),
          },
        ];
      });
    });
}

/** The newest workbook the page links: their names start with the month's last day. */
export function newestWorkbook(html: string, base = PAGE) {
  const [newest] = [
    ...html.matchAll(/href="([^"]*\/(\d{8})-ETF-ETP-Statistic\.xlsx)"/gi),
  ]
    .map(([, href = "", date = ""]) => ({
      url: new URL(href, base).href,
      month: `${date.slice(0, 4)}-${date.slice(4, 6)}`,
    }))
    .sort((a, b) => b.month.localeCompare(a.month));
  return newest ?? null;
}

/** Below this the workbook was read wrong: Xetra trades over 3,000 products. */
const MIN_PRODUCTS = 1500;

const SOURCE = "xetra-etf";
const KEY = "monthly";
export const peekXetra = () => peekCached(SOURCE, KEY, listSchema);
export const xetraList = () =>
  cached({
    source: SOURCE,
    key: KEY,
    ttlMs: 2 * 86_400_000,
    schema: listSchema,
    versions: false,
    load: async () => {
      const workbook = newestWorkbook(await altText(LABEL, PAGE));
      if (!workbook)
        throw new AltUnavailable(`${LABEL} lists no ETF statistics.`);
      const file = await altFetch(LABEL, workbook.url, {
        timeoutMs: 60_000,
        maxBytes: 30_000_000,
      });
      const products = parseXetra(
        readWorkbook(Buffer.from(await file.arrayBuffer())),
      );
      if (products.length < MIN_PRODUCTS)
        throw new AltUnavailable(
          `${LABEL}'s ETF statistics hold only ${products.length} products.`,
        );
      return { month: workbook.month, products };
    },
  });

/** Finds a fund by its Xetra ticker, else by its name, which other exchanges share. */
export function xetraIndex(products: XetraProduct[]) {
  const byTicker = new Map(products.map((item) => [`${item.ticker}.DE`, item]));
  const byName = new Map(
    products.map((item) => [
      nameKey({ symbol: item.ticker, longName: item.name }),
      item,
    ]),
  );
  return (fund: { name: string; symbols: string[] }): XetraProduct | null => {
    for (const symbol of fund.symbols) {
      const hit = byTicker.get(symbol);
      if (hit) return hit;
    }
    return byName.get(nameKey({ symbol: "", longName: fund.name })) ?? null;
  };
}
