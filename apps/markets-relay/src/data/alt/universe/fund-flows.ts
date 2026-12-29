import { z } from "zod";
import { cached, peekCached } from "../cache";
import { secJson, secRange, secText } from "../sec/edgar";
import { fundListSchema } from "../sec/nport";
import { streamLines, zipDirectory, zipEntryStream } from "../sec/zip";
import { AltUnavailable } from "../types";

const PAGE =
  "https://www.sec.gov/data-research/sec-markets-data/form-n-port-data-sets";
/** A year of reports, and one more for funds that file late. */
const QUARTERS = 5;

export type SeriesReport = {
  seriesId: string;
  /** The last day of the third month, YYYY-MM-DD. */
  date: string;
  filed: string;
  netAssets: number;
  /** Money in less money out, reinvested dividends included; oldest month first. */
  net: [number | null, number | null, number | null];
};

const flowSchema = z.object({
  /** The month the figures close, 2026-07. */
  month: z.string(),
  /** Percent of the fund's net assets at the end of `month`. */
  quarter: z.number(),
  year: z.number().nullable(),
});
export type FundFlow = z.infer<typeof flowSchema>;

const monthsBefore = (month: string, back: number) => {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - back);
  return date.toISOString().slice(0, 7);
};

/** Each series' latest quarter and year of flows. An amended report replaces the first. */
export function seriesFlows(reports: SeriesReport[]): Map<string, FundFlow> {
  const series = new Map<string, SeriesReport[]>();
  for (const report of reports) {
    const held = series.get(report.seriesId);
    if (held) held.push(report);
    else series.set(report.seriesId, [report]);
  }
  const flows = new Map<string, FundFlow>();
  for (const [id, filed] of series) {
    const newestFirst = [...filed].sort((a, b) =>
      b.filed.localeCompare(a.filed),
    );
    const latest = newestFirst.reduce((best, report) =>
      report.date > best.date ? report : best,
    );
    const net = new Map<string, number>();
    for (const report of newestFirst)
      report.net.forEach((value, index) => {
        const month = monthsBefore(report.date.slice(0, 7), 2 - index);
        if (value != null && !net.has(month)) net.set(month, value);
      });
    const last = latest.date.slice(0, 7);
    const over = (months: number) => {
      let total = 0;
      for (let back = 0; back < months; back++) {
        const value = net.get(monthsBefore(last, back));
        if (value === undefined) return null;
        total += value;
      }
      return (total / latest.netAssets) * 100;
    };
    const quarter = latest.netAssets > 0 ? over(3) : null;
    if (quarter != null)
      flows.set(id, { month: last, quarter, year: over(12) });
  }
  return flows;
}

const MONTHS = "JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC";
/** `31-MAY-2026` as 2026-05-31. */
const isoDate = (text: string | undefined) => {
  const [, day, name = "", year] =
    /^(\d{2})-([A-Z]{3})-(\d{4})$/.exec(text ?? "") ?? [];
  const month = MONTHS.indexOf(name) / 3 + 1;
  return day && month >= 1
    ? `${year}-${String(month).padStart(2, "0")}-${day}`
    : "";
};

async function* table(url: string, name: string, columns: string[]) {
  const range = (bytes: string) => secRange(url, bytes);
  const entry = (await zipDirectory(range)).get(name);
  if (!entry) throw new AltUnavailable(`The N-PORT data set has no ${name}.`);
  let at: number[] | null = null;
  for await (const line of streamLines(await zipEntryStream(range, entry))) {
    const cells = line.split("\t");
    if (!at) {
      at = columns.map((column) => cells.indexOf(column));
      if (at.includes(-1))
        throw new AltUnavailable("The N-PORT data set changed shape.");
      continue;
    }
    yield at.map((index) => cells[index] ?? "");
  }
}

const amount = (text: string | undefined) => {
  const value = text ? Number(text) : Number.NaN;
  return Number.isFinite(value) ? value : null;
};
const netOf = (
  sales: string | undefined,
  reinvested: string | undefined,
  redeemed: string | undefined,
) => {
  const [into, out] = [amount(sales), amount(redeemed)];
  return into == null || out == null
    ? null
    : into + (amount(reinvested) ?? 0) - out;
};

/** One quarter's reports, from the two small tables of an archive of 450 MB. */
async function quarterReports(url: string): Promise<SeriesReport[]> {
  const submissions = new Map<string, { date: string; filed: string }>();
  for await (const [accession = "", filed, date] of table(
    url,
    "SUBMISSION.tsv",
    ["ACCESSION_NUMBER", "FILING_DATE", "REPORT_DATE"],
  ))
    submissions.set(accession, { date: isoDate(date), filed: isoDate(filed) });
  const reports: SeriesReport[] = [];
  const flows = [1, 2, 3].flatMap((month) =>
    ["SALES", "REINVESTMENT", "REDEMPTION"].map(
      (kind) => `${kind}_FLOW_MON${month}`,
    ),
  );
  for await (const [accession = "", seriesId = "", assets, ...cells] of table(
    url,
    "FUND_REPORTED_INFO.tsv",
    ["ACCESSION_NUMBER", "SERIES_ID", "NET_ASSETS", ...flows],
  )) {
    const submission = submissions.get(accession);
    const netAssets = amount(assets);
    if (!submission?.date || !/^S\d+$/.test(seriesId) || !netAssets) continue;
    reports.push({
      seriesId,
      ...submission,
      netAssets,
      net: [
        netOf(cells[0], cells[1], cells[2]),
        netOf(cells[3], cells[4], cells[5]),
        netOf(cells[6], cells[7], cells[8]),
      ],
    });
  }
  return reports;
}

const SOURCE = "sec-nport-bulk";
const KEY = "flows";
const flowsSchema = z.record(z.string(), flowSchema);
export const peekFundFlows = () => peekCached(SOURCE, KEY, flowsSchema);

/** Flows of every US fund that reports to the SEC, by ticker. */
export const fundFlows = () =>
  cached({
    source: SOURCE,
    key: KEY,
    ttlMs: 7 * 86_400_000,
    schema: flowsSchema,
    versions: false,
    load: async () => {
      const page = await secText(PAGE);
      const urls = [
        ...new Set(
          [...page.matchAll(/href="([^"]*\d{4}q\d_nport\.zip)"/g)].map(
            ([, href = ""]) => new URL(href, PAGE).href,
          ),
        ),
      ]
        .sort()
        .slice(-QUARTERS);
      if (!urls.length)
        throw new AltUnavailable("The SEC lists no N-PORT data sets.");
      const reports: SeriesReport[] = [];
      for (const url of urls) reports.push(...(await quarterReports(url)));
      const flows = seriesFlows(reports);
      const { fields, data } = await secJson(
        "https://www.sec.gov/files/company_tickers_mf.json",
        fundListSchema,
        { maxBytes: 20_000_000 },
      );
      const [series, symbol] = [
        fields.indexOf("seriesId"),
        fields.indexOf("symbol"),
      ];
      return Object.fromEntries(
        data.flatMap((row) => {
          const flow = flows.get(String(row[series]));
          return flow ? [[String(row[symbol]).toUpperCase(), flow]] : [];
        }),
      );
    },
  });
