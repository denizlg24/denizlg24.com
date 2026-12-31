import { z } from "zod";
import { fredSeries, type MacroObservation } from "../../fred";
import { cached } from "../cache";
import { altFetch } from "../http";
import { readWorkbook } from "../market/xlsx";
import { type AltResult, AltUnavailable } from "../types";
import { type Reading, readings } from "./calendar";

type Group =
  | "Business surveys"
  | "Inflation"
  | "Jobs"
  | "Growth"
  | "Housing"
  | "Credit";
type Entry = {
  key: string;
  name: string;
  group: Group;
  unit: string;
  digits: number;
  /** Whether a higher figure is good news for growth; null when it cuts both ways. */
  higherIsBetter: boolean | null;
  /** A level that splits expansion from contraction. */
  threshold?: number;
  fred?: string;
  /** Year-on-year percent, or the change on the period before. */
  change?: "year" | "period";
  scale?: number;
  /** The survey column of the New York Fed's workbook. */
  survey?: number;
  /** The calendar event with the consensus, and the figures themselves when FRED has none. */
  event?: string;
  /** Calendar figures in the entry's unit. */
  eventScale?: number;
  link?: string;
};

const te = (slug: string) =>
  `https://tradingeconomics.com/united-states/${slug}`;
const ism = (
  sector: "Manufacturing" | "Services",
  item: string,
  slug: string,
  higherIsBetter: boolean | null = true,
): Entry => ({
  key: `ism-${sector}-${item}`.toLowerCase().replaceAll(" ", "-"),
  name: `ISM ${sector} ${item}`,
  group: "Business surveys",
  unit: "pts",
  digits: 1,
  higherIsBetter,
  threshold: 50,
  event: `ISM ${sector} ${item}`,
  link: te(slug),
});
const credit = (key: string, name: string, fred: string): Entry => ({
  key,
  name,
  group: "Credit",
  unit: "%",
  digits: 2,
  higherIsBetter: false,
  fred,
});

export const catalog: Entry[] = [
  ism("Manufacturing", "PMI", "business-confidence"),
  ism("Manufacturing", "New Orders", "ism-manufacturing-new-orders"),
  ism("Manufacturing", "Employment", "ism-manufacturing-employment"),
  ism("Manufacturing", "Prices", "ism-manufacturing-prices", false),
  ism("Services", "PMI", "non-manufacturing-pmi"),
  ism("Services", "New Orders", "ism-non-manufacturing-new-orders"),
  ism("Services", "Employment", "ism-non-manufacturing-employment"),
  ism("Services", "Prices", "ism-non-manufacturing-prices", false),
  {
    key: "core-cpi",
    name: "Core CPI",
    group: "Inflation",
    unit: "% y/y",
    digits: 1,
    higherIsBetter: false,
    fred: "CPILFESL",
    change: "year",
    event: "Core Inflation Rate YoY",
    link: te("core-inflation-rate"),
  },
  {
    key: "core-pce",
    name: "Core PCE prices",
    group: "Inflation",
    unit: "% y/y",
    digits: 1,
    higherIsBetter: false,
    fred: "PCEPILFE",
    change: "year",
    event: "Core PCE Price Index YoY",
    link: te("core-pce-price-index-annual-change"),
  },
  {
    key: "expectations-1y",
    name: "Expected inflation, 1 year",
    group: "Inflation",
    unit: "%",
    digits: 1,
    higherIsBetter: false,
    survey: 1,
  },
  {
    key: "expectations-3y",
    name: "Expected inflation, 3 years",
    group: "Inflation",
    unit: "%",
    digits: 1,
    higherIsBetter: false,
    survey: 2,
    link: te("inflation-expectations-3y"),
  },
  {
    key: "payrolls",
    name: "Nonfarm payrolls",
    group: "Jobs",
    unit: "k m/m",
    digits: 0,
    higherIsBetter: true,
    threshold: 0,
    fred: "PAYEMS",
    change: "period",
    event: "Non Farm Payrolls",
    eventScale: 1e-3,
    link: te("non-farm-payrolls"),
  },
  {
    key: "adp",
    name: "ADP employment",
    group: "Jobs",
    unit: "k m/m",
    digits: 0,
    higherIsBetter: true,
    threshold: 0,
    fred: "ADPMNUSNERSA",
    change: "period",
    scale: 1e-3,
    event: "ADP Employment Change",
    eventScale: 1e-3,
    link: te("adp-employment-change"),
  },
  {
    key: "unemployment",
    name: "Unemployment rate",
    group: "Jobs",
    unit: "%",
    digits: 1,
    higherIsBetter: false,
    fred: "UNRATE",
    event: "Unemployment Rate",
    link: te("unemployment-rate"),
  },
  {
    key: "hourly-earnings",
    name: "Average hourly earnings",
    group: "Jobs",
    unit: "% y/y",
    digits: 1,
    higherIsBetter: null,
    fred: "CES0500000003",
    change: "year",
    event: "Average Hourly Earnings YoY",
    link: te("average-hourly-earnings-yoy"),
  },
  {
    key: "gdp",
    name: "Real GDP",
    group: "Growth",
    unit: "% q/q annual rate",
    digits: 1,
    higherIsBetter: true,
    threshold: 0,
    fred: "A191RL1Q225SBEA",
    link: te("gdp-growth"),
  },
  {
    key: "gdp-investment",
    name: "Investment's part of GDP growth",
    group: "Growth",
    unit: "pp",
    digits: 2,
    higherIsBetter: true,
    threshold: 0,
    fred: "A006RY2Q224SBEA",
    link: te("gdp-growth-contribution-investment"),
  },
  {
    key: "mortgage",
    name: "30-year mortgage rate",
    group: "Housing",
    unit: "%",
    digits: 2,
    higherIsBetter: false,
    fred: "MORTGAGE30US",
    link: te("30-year-mortgage-rate"),
  },
  {
    key: "housing-starts",
    name: "Housing starts",
    group: "Housing",
    unit: "k annual rate",
    digits: 0,
    higherIsBetter: true,
    fred: "HOUST",
    event: "Housing Starts",
    eventScale: 1e-3,
    link: te("housing-starts"),
  },
  {
    key: "new-home-sales",
    name: "New home sales",
    group: "Housing",
    unit: "k annual rate",
    digits: 0,
    higherIsBetter: true,
    fred: "HSN1F",
    event: "New Home Sales",
    eventScale: 1e-3,
    link: te("new-home-sales"),
  },
  {
    key: "case-shiller",
    name: "Case-Shiller 20-city prices",
    group: "Housing",
    unit: "% y/y",
    digits: 1,
    higherIsBetter: true,
    threshold: 0,
    fred: "SPCS20RNSA",
    change: "year",
    event: "S&P/Case-Shiller Home Price YoY",
    link: te("case-shiller-home-price-index-yoy"),
  },
  {
    key: "nahb",
    name: "NAHB builder sentiment",
    group: "Housing",
    unit: "pts",
    digits: 0,
    higherIsBetter: true,
    threshold: 50,
    event: "NAHB Housing Market Index",
    link: te("nahb-housing-market-index"),
  },
  credit("delinquency", "All bank loans overdue", "DRALACBS"),
  credit("delinquency-cards", "Credit cards overdue", "DRCCLACBS"),
  credit("delinquency-consumer", "Consumer loans overdue", "DRCLACBS"),
  credit("delinquency-mortgages", "Home mortgages overdue", "DRSFRMACBS"),
  credit("delinquency-offices", "Commercial property overdue", "DRCRELEXFACBS"),
  credit("delinquency-business", "Business loans overdue", "DRBLACBS"),
  credit("chargeoffs-cards", "Credit card losses", "CORCCACBS"),
];

/** A gap in the source leaves a gap here: the year or period before must exist. */
export function changes(
  rows: MacroObservation[],
  mode: "year" | "period",
): MacroObservation[] {
  if (mode === "period") {
    const gap = (i: number) =>
      Date.parse(rows[i]?.date ?? "") - Date.parse(rows[i - 1]?.date ?? "");
    // Months differ in length, so one period is anything near the shortest gap.
    const period = 1.5 * Math.min(...rows.slice(1).map((_, i) => gap(i + 1)));
    return rows.flatMap((row, i) => {
      const before = rows[i - 1];
      return before && gap(i) <= period
        ? [{ date: row.date, value: row.value - before.value }]
        : [];
    });
  }
  const byDate = new Map(rows.map((row) => [row.date, row.value]));
  return rows.flatMap(({ date, value }) => {
    const before = byDate.get(
      `${Number(date.slice(0, 4)) - 1}${date.slice(4)}`,
    );
    return before ? [{ date, value: (value / before - 1) * 100 }] : [];
  });
}

const surveySchema = z
  .array(z.object({ date: z.string(), values: z.array(z.number().nullable()) }))
  .min(12);
const survey = () =>
  cached({
    source: "nyfed.expectations",
    key: "median",
    ttlMs: 12 * 3_600_000,
    schema: surveySchema,
    load: async () => {
      const response = await altFetch(
        "New York Fed",
        "https://www.newyorkfed.org/medialibrary/interactives/sce/sce/downloads/data/frbny-sce-data.xlsx",
        { maxBytes: 8_000_000 },
      );
      const sheet = readWorkbook(
        Buffer.from(await response.arrayBuffer()),
      ).find((item) => item.name === "Inflation expectations");
      return (sheet?.rows ?? []).flatMap((row) => {
        const month = String(row[0] ?? "").match(/^(\d{4})(\d{2})$/);
        return month
          ? [
              {
                date: `${month[1]}-${month[2]}-01`,
                values: row
                  .slice(0, 3)
                  .map((cell) => (typeof cell === "number" ? cell : null)),
              },
            ]
          : [];
      });
    },
  });

const round = (value: number) => Math.round(value * 1e4) / 1e4;
const point = z.tuple([z.string(), z.number()]);
const seriesSchema = z.object({
  key: z.string(),
  name: z.string(),
  group: z.string(),
  unit: z.string(),
  digits: z.number(),
  higherIsBetter: z.boolean().nullable(),
  threshold: z.number().nullable(),
  source: z.string(),
  url: z.string(),
  link: z.string().nullable(),
  points: z.array(point),
  /** What economists expected, by the period it was about. */
  consensus: z.array(
    z.object({
      period: z.string(),
      released: z.string(),
      forecast: z.number(),
      actual: z.number(),
    }),
  ),
});
const boardSchema = z.object({
  series: z.array(seriesSchema).min(1),
  /** First and last month of each NBER recession. */
  recessions: z.array(z.tuple([z.string(), z.string()])),
  missing: z.array(z.string()),
});
export type MacroSeriesRow = z.infer<typeof seriesSchema>;
export type MacroBoard = z.infer<typeof boardSchema>;

export function recessionSpans(rows: MacroObservation[]): [string, string][] {
  const spans: [string, string][] = [];
  let open: string | null = null;
  rows.forEach((row, i) => {
    if (row.value === 1) open ??= row.date;
    else if (open) {
      spans.push([open, rows[i - 1]?.date ?? open]);
      open = null;
    }
  });
  const last = rows.at(-1);
  if (open && last) spans.push([open, last.date]);
  return spans;
}

/** The last print of each period, so a revision or a final figure replaces the first. */
function calendarRows(rows: Reading[], entry: Entry) {
  const scale = entry.eventScale ?? 1;
  const byPeriod = new Map<string, Reading>();
  for (const row of rows)
    if (row.event === entry.event && row.period) byPeriod.set(row.period, row);
  return [...byPeriod]
    .map(([period, row]) => ({
      period,
      released: row.released,
      actual: round(row.actual * scale),
      forecast: row.forecast === null ? null : round(row.forecast * scale),
    }))
    .sort((a, b) => a.period.localeCompare(b.period));
}

async function load(
  entry: Entry,
  calendar: Reading[],
): Promise<MacroSeriesRow> {
  const events = calendarRows(calendar, entry);
  let points: MacroObservation[];
  let source = "Finviz economic calendar";
  let url = "https://finviz.com/calendar/economic";
  if (entry.fred) {
    const { observations } = await fredSeries(entry.fred);
    const moved = entry.change
      ? changes(observations, entry.change)
      : observations;
    points = moved.map((row) => ({
      date: row.date,
      value: row.value * (entry.scale ?? 1),
    }));
    source = `FRED ${entry.fred}`;
    url = `https://fred.stlouisfed.org/series/${entry.fred}`;
  } else if (entry.survey !== undefined) {
    const column = entry.survey;
    points = (await survey()).value.flatMap(({ date, values }) => {
      const value = values[column];
      return value == null ? [] : [{ date, value }];
    });
    source = "New York Fed, Survey of Consumer Expectations";
    url = "https://www.newyorkfed.org/microeconomics/sce";
  } else
    points = events.map((row) => ({ date: row.period, value: row.actual }));
  const from = entry.group === "Credit" ? "1985-01-01" : "2000-01-01";
  const kept = points.filter((row) => row.date >= from);
  if (kept.length < 2) throw new AltUnavailable(`${entry.name} has no data.`);
  return {
    key: entry.key,
    name: entry.name,
    group: entry.group,
    unit: entry.unit,
    digits: entry.digits,
    higherIsBetter: entry.higherIsBetter,
    threshold: entry.threshold ?? null,
    source,
    url,
    link: entry.link ?? null,
    points: kept.map((row) => [row.date, round(row.value)]),
    consensus: events.flatMap(({ forecast, ...row }) =>
      forecast === null ? [] : [{ ...row, forecast }],
    ),
  };
}

export async function macroBoard(): Promise<AltResult<MacroBoard>> {
  const { value, fetchedAt, stale } = await cached({
    source: "macro.board",
    key: "us",
    ttlMs: 30 * 60_000,
    versions: false,
    schema: boardSchema,
    load: async () => {
      const calendar = await readings()
        .then((result) => result.data)
        .catch((): Reading[] => []);
      const [settled, recessions] = await Promise.all([
        Promise.allSettled(catalog.map((entry) => load(entry, calendar))),
        fredSeries("USREC", "1985-01-01")
          .then((series) => recessionSpans(series.observations))
          .catch((): [string, string][] => []),
      ]);
      return {
        series: settled.flatMap((item) =>
          item.status === "fulfilled" ? [item.value] : [],
        ),
        recessions,
        missing: catalog.flatMap((entry, i) =>
          settled[i]?.status === "rejected" ? [entry.name] : [],
        ),
      };
    },
  });
  return {
    data: value,
    source: "FRED, New York Fed and the Finviz economic calendar",
    asOf: null,
    fetchedAt,
    stale,
  };
}
