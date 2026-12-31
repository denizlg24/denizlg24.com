import { z } from "zod";
import { yahooJson } from "../../yahoo/http";
import { cached } from "../cache";
import { altFetch } from "../http";
import { type Cell, readWorkbook } from "../market/xlsx";
import { type AltResult, AltUnavailable } from "../types";

const marginSchema = z
  .array(
    z.object({
      /** 2026-11 */
      month: z.string(),
      /** USD billions. */
      debt: z.number(),
      /** Free credit in cash and margin accounts, USD billions. */
      credit: z.number(),
      /** S&P 500 at the month's end. */
      stocks: z.number().nullable(),
    }),
  )
  .min(24);
export type MarginRow = z.infer<typeof marginSchema>[number];

/** FINRA's columns: month, debit balances, free credit in cash accounts, then in margin accounts; USD millions. */
export function marginRows(rows: Cell[][]): Omit<MarginRow, "stocks">[] {
  return rows
    .flatMap(([month, debt, cash, margin]) =>
      typeof month === "string" &&
      /^\d{4}-\d{2}$/.test(month) &&
      typeof debt === "number" &&
      typeof cash === "number"
        ? [
            {
              month,
              debt: debt / 1000,
              credit: (cash + (typeof margin === "number" ? margin : 0)) / 1000,
            },
          ]
        : [],
    )
    .sort((a, b) => a.month.localeCompare(b.month));
}

const chart = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          timestamp: z.array(z.number()),
          indicators: z.object({
            quote: z.array(z.object({ close: z.array(z.number().nullable()) })),
          }),
        }),
      )
      .min(1),
  }),
});

async function monthlyStocks() {
  const body = chart.parse(
    await yahooJson("/v8/finance/chart/%5EGSPC", {
      range: "30y",
      interval: "1mo",
    }),
  ).chart.result[0];
  const closes = body?.indicators.quote[0]?.close ?? [];
  const months = new Map<string, number>();
  body?.timestamp.forEach((time, i) => {
    const close = closes[i];
    // A bar opens at New York midnight, still the day before in some zones west of it.
    if (close != null)
      months.set(
        new Date((time + 12 * 3600) * 1000).toISOString().slice(0, 7),
        close,
      );
  });
  return months;
}

export async function marginDebt(): Promise<AltResult<MarginRow[]>> {
  const { value, fetchedAt, stale } = await cached({
    source: "finra.margin",
    key: "monthly",
    ttlMs: 12 * 3_600_000,
    versions: false,
    schema: marginSchema,
    load: async () => {
      const [response, stocks] = await Promise.all([
        altFetch(
          "FINRA",
          "https://www.finra.org/sites/default/files/2021-03/margin-statistics.xlsx",
          { maxBytes: 2_000_000 },
        ),
        monthlyStocks(),
      ]);
      const sheet = readWorkbook(Buffer.from(await response.arrayBuffer()))[0];
      const rows = marginRows(sheet?.rows ?? []);
      if (!rows.length)
        throw new AltUnavailable("FINRA's workbook came in an unknown format.");
      return rows.map((row) => ({
        ...row,
        stocks: stocks.get(row.month) ?? null,
      }));
    },
  });
  return {
    data: value,
    source: "FINRA margin statistics; S&P 500 from Yahoo Finance",
    asOf: value.at(-1) ? `${value.at(-1)?.month}-01` : null,
    fetchedAt,
    stale,
  };
}
