import { z } from "zod";
import { errorMessage } from "../../../archive/util";
import { cached } from "../cache";
import { readThrough } from "../passthrough";
import { archiveUrl, eftsRetrying, padCik, secText } from "../sec/edgar";
import type { EtfFlowMonth } from "./types";

const REPORTS = 8;

const amount = z.number().nullable();
const flowSchema = z.object({
  sales: amount,
  redemptions: amount,
  reinvested: amount,
});
const reportSchema = z.object({
  seriesId: z.string().nullable(),
  series: z.string().nullable(),
  registrant: z.string().nullable(),
  reportDate: z.string(),
  netAssets: amount,
  /** The quarter's months, oldest first. */
  months: z.array(flowSchema.nullable()),
});
export type FlowReport = z.infer<typeof reportSchema>;

const tag = (xml: string, name: string) =>
  new RegExp(`<(?:\\w+:)?${name}>\\s*([^<]*?)\\s*</`)
    .exec(xml)?.[1]
    ?.replace(/&amp;/g, "&") ?? null;

const attribute = (element: string, name: string) => {
  const raw = new RegExp(`\\b${name}="([^"]*)"`).exec(element)?.[1];
  const value = raw ? Number(raw) : Number.NaN;
  return Number.isFinite(value) ? value : null;
};

/** The fund-level figures of one N-PORT: part A, and the flows of part B. */
export function parseFlowReport(xml: string): FlowReport {
  const head = xml.slice(0, xml.indexOf("<invstOrSecs") >>> 0);
  const netAssets = Number(tag(head, "netAssets") ?? Number.NaN);
  return {
    seriesId: tag(head, "seriesId"),
    series: tag(head, "seriesName"),
    registrant: tag(head, "regName"),
    reportDate: tag(head, "repPdDate") ?? "",
    netAssets: Number.isFinite(netAssets) ? netAssets : null,
    months: [1, 2, 3].map((month) => {
      const element = new RegExp(`<(?:\\w+:)?mon${month}Flow\\b[^>]*>`).exec(
        head,
      )?.[0];
      return element
        ? {
            sales: attribute(element, "sales"),
            redemptions: attribute(element, "redemption"),
            reinvested: attribute(element, "reinvestment"),
          }
        : null;
    }),
  };
}

const monthBefore = (date: string, back: number) => {
  const at = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  at.setUTCMonth(at.getUTCMonth() - back);
  return at.toISOString().slice(0, 7);
};

/** `reports` newest filing first, so an amendment wins over the report it corrects. */
export function monthlyFlows(reports: FlowReport[]): EtfFlowMonth[] {
  const months = new Map<string, EtfFlowMonth>();
  for (const report of reports)
    report.months.forEach((flow, index) => {
      const month = monthBefore(report.reportDate, 2 - index);
      if (!flow || months.has(month)) return;
      const { sales, redemptions, reinvested } = flow;
      months.set(month, {
        month,
        inflow: sales,
        outflow: redemptions,
        reinvested,
        net:
          sales != null && redemptions != null
            ? sales + (reinvested ?? 0) - redemptions
            : null,
      });
    });
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export async function flowReports(
  cik: string,
  seriesId: string,
): Promise<FlowReport[]> {
  const filings = await readThrough({
    source: "etf-nport-filings",
    key: `${padCik(cik)}:${seriesId}`,
    ttlMs: 24 * 3_600_000,
    schema: z.array(z.object({ accession: z.string(), filed: z.string() })),
    load: async () => {
      const found = await eftsRetrying({
        q: `"${seriesId}"`,
        forms: "NPORT-P",
        ciks: padCik(cik),
        dateRange: "custom",
        startdt: new Date(Date.now() - 800 * 86_400_000)
          .toISOString()
          .slice(0, 10),
        enddt: new Date().toISOString().slice(0, 10),
      });
      const unique = new Map(
        found.hits.map((hit) => [
          hit._source.adsh,
          { accession: hit._source.adsh, filed: hit._source.file_date },
        ]),
      );
      return [...unique.values()]
        .sort((a, b) => b.filed.localeCompare(a.filed))
        .slice(0, REPORTS);
    },
  });
  const reports: FlowReport[] = [];
  for (const filing of filings.value) {
    try {
      const report = await cached({
        source: "etf-nport-flows",
        key: filing.accession,
        ttlMs: Number.POSITIVE_INFINITY,
        schema: reportSchema,
        load: async () =>
          parseFlowReport(
            await secText(
              archiveUrl(cik, filing.accession, "primary_doc.xml"),
              { timeoutMs: 90_000, maxBytes: 150_000_000 },
            ),
          ),
      });
      if (report.value.seriesId === seriesId && report.value.reportDate)
        reports.push(report.value);
    } catch (error) {
      console.warn("[markets-relay] N-PORT flows failed", {
        accession: filing.accession,
        error: errorMessage(error).slice(0, 160),
      });
    }
  }
  return reports;
}
