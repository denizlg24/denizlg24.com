export type Sample = {
  date: string;
  label: string;
  value: number;
  count?: number;
};
export type SectorTable = { headers: string[]; rows: string[][] };
export type Point = { date: string; value: number };
export function transform(rows: Point[], mode?: "annual" | "monthly") {
  if (!mode) return rows;
  const values = new Map(rows.map((r) => [r.date, r.value]));
  return rows.flatMap(({ date, value }) => {
    const d = new Date(date);
    d.setUTCMonth(d.getUTCMonth() - (mode === "annual" ? 12 : 1));
    const prior = values.get(d.toISOString().slice(0, 10));
    if (prior === undefined || (mode === "annual" && !prior)) return [];
    return [
      {
        date,
        value: mode === "annual" ? 100 * (value / prior - 1) : value - prior,
      },
    ];
  });
}

export const links = {
  fedWatch: "https://www.cmegroup.com/markets/interest-rates/cme-fedwatch-tool",
  gdpNow: "https://www.atlantafed.org/research-and-data/data/gdpnow",
  groups: "https://finviz.com/groups",
  sector: (view: string) =>
    `https://finviz.com/groups?g=sector&v=${view}&o=name&st=d1`,
  surprise:
    "https://en.macromicro.me/collections/34/us-stock-relative/55674/us-citi-surprise-index-earnings-revision",
  delinquency:
    "https://en.macromicro.me/collections/34/us-stock-relative/168/us-delinquency-rate",
  margin:
    "https://en.macromicro.me/collections/34/us-stock-relative/89294/sp500-finra",
  ai: "https://en.macromicro.me/industry-intelligence-hub/artificial-intelligence?sort=1&tag=376&chartPremiss=0,1&page=1",
};
const releases = [
  "business-confidence",
  "ism-manufacturing-new-orders",
  "ism-manufacturing-employment",
  "ism-manufacturing-prices",
  "non-manufacturing-pmi",
  "ism-non-manufacturing-new-orders",
  "ism-non-manufacturing-employment",
  "ism-non-manufacturing-prices",
  "core-inflation-rate",
  "core-pce-price-index-annual-change",
  "inflation-expectations-3y",
  "non-farm-payrolls",
  "unemployment-rate",
  "average-hourly-earnings-yoy",
  "adp-employment-change",
  "gdp-growth",
  "gdp-growth-contribution-investment",
  "30-year-mortgage-rate",
  "housing-starts",
  "new-home-sales",
  "case-shiller-home-price-index-yoy",
  "nahb-housing-market-index",
];
export type Metric = {
  name: string;
  unit: string;
  series?: string;
  feed?: string;
  mode?: "annual" | "monthly";
  url?: string;
};
const survey = (group: "Manufacturing" | "Services") =>
  ["PMI", "New Orders", "Employment", "Prices"].map((item) => ({
    name: `ISM ${group} ${item}`,
    unit: "pts",
    feed: group.toLowerCase(),
  }));
const indicators: Metric[] = [
  ...survey("Manufacturing"),
  ...survey("Services"),
  { name: "Core CPI YoY", series: "CPILFESL", unit: "%", mode: "annual" },
  { name: "Core PCE YoY", series: "PCEPILFE", unit: "%", mode: "annual" },
  { name: "Inflation expectations", feed: "expectations", unit: "% · 3Y" },
  {
    name: "Nonfarm payroll change",
    series: "PAYEMS",
    unit: "k",
    mode: "monthly",
  },
  { name: "Unemployment", series: "UNRATE", unit: "%" },
  {
    name: "Hourly earnings YoY",
    series: "CES0500000003",
    unit: "%",
    mode: "annual",
  },
  { name: "ADP employment", feed: "adp", unit: "k" },
  { name: "Real GDP growth, annualized", series: "A191RL1Q225SBEA", unit: "%" },
  { name: "Investment contribution", series: "A006RY2Q224SBEA", unit: "pp" },
  { name: "30-year mortgage", series: "MORTGAGE30US", unit: "%" },
  { name: "Housing starts", series: "HOUST", unit: "k SAAR" },
  { name: "New home sales", series: "HSN1F", unit: "k SAAR" },
  {
    name: "Case-Shiller 20-city YoY",
    series: "SPCS20RNSA",
    unit: "%",
    mode: "annual",
  },
  { name: "NAHB housing index", feed: "nahb", unit: "pts" },
];
export const macro = indicators.map((m, i) => ({
  ...m,
  url: `https://tradingeconomics.com/united-states/${releases[i]}`,
}));
export const markets: Metric[] = [
  {
    name: "Loan delinquency · all banks",
    unit: "%",
    series: "DRALACBS",
    url: links.delinquency,
  },
  {
    name: "Credit card delinquency",
    unit: "%",
    series: "DRCCLACBS",
    url: links.delinquency,
  },
  { name: "S&P 500", unit: "pts", series: "SP500", url: links.margin },
  { name: "Debit balances", unit: "$bn", feed: "margin", url: links.margin },
  { name: "Debt / free credits", unit: "×", feed: "margin", url: links.margin },
];

// Compare equal calendar periods, never substitute a nearby sample for a gap.
export function infrastructureWindow(
  points: Sample[],
  days: number,
  interval: number,
) {
  const last = points.at(-1);
  if (!last) return null;
  const ago = (n: number) =>
    new Date(Date.parse(last.date) - n * 86400000).toISOString().slice(0, 10);
  const previous = points.find((p) => p.date === ago(interval));
  const delta = previous ? last.value - previous.value : null;
  const start = days ? ago(days) : points[0].date;
  const visible = points.filter((p) => p.date >= start);
  const first = visible.find((p) => p.date === start);
  const values = visible.map((p) => p.value);
  return {
    last,
    previous,
    delta,
    change:
      previous?.value && delta !== null ? (100 * delta) / previous.value : null,
    periodChange: first?.value
      ? (100 * (last.value - first.value)) / first.value
      : null,
    visible,
    low: Math.min(...values),
    high: Math.max(...values),
  };
}
