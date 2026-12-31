import { z } from "zod";
import { cached, peekCached } from "./cache";
import { altText } from "./http";
import { AltBadRequest, AltUnavailable } from "./types";

const sample = z.object({
  label: z.string(),
  date: z.string(),
  value: z.number(),
  count: z.number().optional(),
});
const series = z.array(sample).min(1);
type Sample = z.infer<typeof sample>;
const cells = (html: string) =>
  Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), (row) =>
    Array.from(
      (row[1] ?? "").matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi),
      (m) =>
        (m[1] ?? "")
          .replace(/<[^>]*>/g, "")
          .replaceAll("&amp;", "&")
          .replace(/\s+/g, " ")
          .trim(),
    ),
  );
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
function month(name: string, year: string) {
  const index = months.indexOf(name.slice(0, 3));
  if (index < 0) throw new Error("Unknown month");
  return (
    (year.length === 2 ? `20${year}` : year) +
    "-" +
    String(index + 1).padStart(2, "0")
  );
}
export function atlanta(html: string): Sample[] {
  const read = (name: string) =>
    JSON.parse(html.split(`var ${name} = `)[1]?.split(";")[0] ?? "[]");
  const dates = z.array(z.string()).parse(read("forecastDates"));
  const quarters = z.array(z.string()).parse(read("forecastQuarters"));
  const values = z.array(z.number().nullable()).parse(read("gdpForecast"));
  return dates
    .flatMap((raw, i) => {
      const [m = "", d = "", y = ""] = raw.split("/");
      const [end = "", , year] = quarters[i]?.split("/") ?? [];
      const value = values[i];
      if (!year || !y || value == null) return [];
      return [
        {
          date: `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`,
          label: `${year}:Q${Math.ceil(Number(end) / 3)}`,
          value,
        },
      ];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function releases(html: string, label: string): Sample[] {
  const rows = cells(html).map((r) => (r[0] === "" ? r.slice(1) : r));
  const result: Sample[] = [];
  function pair(name: string, date: string, last: string, prior: string) {
    const previous = new Date(`${date}-01T00:00:00Z`);
    previous.setUTCMonth(previous.getUTCMonth() - 1);
    for (const [period, raw] of [
      [previous.toISOString().slice(0, 7), prior],
      [date, last],
    ] as const) {
      if (/^-?\d+(\.\d+)?$/.test(raw))
        result.push({ label: name, date: period, value: Number(raw) });
    }
  }
  for (const [name = "", last = "", prior = "", , period] of rows) {
    if (
      !/^ISM (Manufacturing|Services) (New Orders|Employment|Prices)$/.test(
        name,
      ) ||
      !period
    )
      continue;
    const [mon = "", year = ""] = period.split(" ");
    pair(name, month(mon, year), last, prior);
  }
  const date = html.match(
    /"temporalCoverage":\s*"\d{4}-\d\d-\d\d\/(\d{4}-\d\d)/,
  )?.[1];
  const index = rows.findIndex((r) => r[0] === "Actual" && r[1] === "Previous");
  const summary = rows[index + 1];
  if (date && index >= 0 && summary)
    pair(label, date, summary[0] ?? "", summary[1] ?? "");
  else {
    const m = html.match(
      /id="metaDesc"[^>]+?(?:increased|decreased) to ([\d.]+) points in (\w+) from ([\d.]+) points in \w+ of (\d{4})/,
    );
    if (m?.[1] && m[2] && m[3] && m[4])
      pair(label, month(m[2], m[4]), m[1], m[3]);
  }
  return result;
}

export function margin(html: string): Sample[] {
  return cells(html)
    .flatMap(([period, debt = "", cash = "", margin = ""]) => {
      const m = period?.match(/^(\w{3})-(\d{2})$/);
      if (
        !m?.[1] ||
        !m[2] ||
        ![debt, cash, margin].every((v) => /^[\d,]+$/.test(v))
      )
        return [];
      const [debit = 0, a = 0, b = 0] = [debt, cash, margin].map((v) =>
        Number(v.replaceAll(",", "")),
      );
      const date = month(m[1], m[2]);
      return [
        { label: "Debit balances", date, value: debit / 1000 },
        ...(a + b > 0
          ? [{ label: "Debt / free credits", date, value: debit / (a + b) }]
          : []),
      ];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function rentals(text: string): Sample[] {
  const { offers } = z
    .object({
      offers: z.array(
        z.object({
          gpu_name: z.string(),
          num_gpus: z.number().positive(),
          dph_total: z.number().positive(),
        }),
      ),
    })
    .parse(JSON.parse(text));
  const date = new Date().toISOString().slice(0, 10);
  return [...new Set(offers.map((o) => o.gpu_name))].sort().map((label) => {
    const prices = offers
      .filter((o) => o.gpu_name === label)
      .map((o) => o.dph_total / o.num_gpus)
      .sort((a, b) => a - b);
    const count = prices.length;
    return {
      date,
      label,
      count,
      value:
        ((prices[Math.floor(count / 2)] ?? NaN) +
          (prices[Math.floor((count - 1) / 2)] ?? NaN)) /
        2,
    };
  });
}

// The public weekly rankings are a sample. Avoid implying a platform-wide total.
export function tokens(html: string): Sample[] {
  const data = html.replaceAll('\\"', '"');
  const end = data.indexOf('"queryKey":["rankings","models",{"view":"week"}]');
  if (end < 0) return [];
  const start = data.lastIndexOf('"data":[', end);
  const stop = data.indexOf('],"dataUpdateCount"', start);
  if (start < 0 || stop < 0 || stop > end) return [];
  const rows = z
    .array(
      z.object({
        date: z.string(),
        model_permaslug: z.string(),
        variant_permaslug: z.string().min(1).nullish(),
        total_prompt_tokens: z.number(),
        total_completion_tokens: z.number(),
      }),
    )
    .parse(JSON.parse(data.slice(start + 7, stop + 1)));
  return rows
    .map((r) => ({
      label: r.variant_permaslug ?? r.model_permaslug,
      date: r.date.slice(0, 10),
      value: (r.total_prompt_tokens + r.total_completion_tokens) / 1e12,
    }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 5);
}

/** Daily on-demand index, including today's provisional mark. Distinct from Vast offers. */
export function gpuHistory(text: string): Sample[] {
  const result = z
    .object({
      stale: z.boolean(),
      indexes: z.array(
        z.object({
          gpu_name: z.string(),
          daily: z.array(
            z.object({
              date: z.iso.date(),
              close: z.number().positive().nullable(),
              clouds: z.number().int().nonnegative(),
            }),
          ),
        }),
      ),
    })
    .parse(JSON.parse(text));
  if (result.stale)
    throw new AltUnavailable("United Compute marked its index stale.");
  return result.indexes.flatMap((index) =>
    index.daily.flatMap((day) =>
      day.close === null
        ? []
        : [
            {
              label: index.gpu_name,
              date: day.date,
              value: day.close,
              count: day.clouds,
            },
          ],
    ),
  );
}

/** OpenRouter labels each bucket by its Monday. Only count a week once all seven UTC days have elapsed. */
export function tokenHistory(text: string, now = Date.now()): Sample[] {
  const week = z.object({
    x: z.iso.date(),
    ys: z.record(z.string(), z.number().nonnegative()),
  });
  const { data } = z
    .object({ data: z.object({ data: z.array(week) }) })
    .parse(JSON.parse(text));
  return data.data.flatMap(({ x, ys }) => {
    if (Date.parse(x) + 7 * 86400000 > now || !Object.hasOwn(ys, "Others"))
      return [];
    return [
      {
        label: "All models",
        date: x,
        value: Object.values(ys).reduce((a, b) => a + b, 0) / 1e12,
      },
    ];
  });
}

const gpuQuery = {
  limit: 100,
  gpu_name: { in: ["H100 SXM", "H100 PCIE", "A100 SXM4", "H200", "B200"] },
  verified: { eq: true },
  rentable: { eq: true },
  rented: { eq: false },
};
const te = (slug: string, label: string): Feed => [
  "Trading Economics",
  `https://tradingeconomics.com/united-states/${slug}`,
  (html) => releases(html, label),
];
type Feed = [string, string, (text: string) => Sample[]];
const feeds = new Map<string, Feed>([
  [
    "gpuindex",
    [
      "United Compute",
      "https://unitedcompute.ai/api/v1/index?history=daily",
      gpuHistory,
    ],
  ],
  [
    "tokenhistory",
    [
      "OpenRouter",
      "https://openrouter.ai/api/frontend/v1/public/stats/rankings/model-rankings-chart",
      tokenHistory,
    ],
  ],
  [
    "gdpnow",
    [
      "Atlanta Fed",
      "https://www.atlantafed.org/research-and-data/data/gdpnow",
      atlanta,
    ],
  ],
  ["manufacturing", te("business-confidence", "ISM Manufacturing PMI")],
  ["services", te("non-manufacturing-pmi", "ISM Services PMI")],
  ["adp", te("adp-employment-change", "ADP employment")],
  ["expectations", te("inflation-expectations-3y", "Inflation expectations")],
  ["nahb", te("nahb-housing-market-index", "NAHB housing index")],
  [
    "margin",
    [
      "FINRA",
      "https://www.finra.org/rules-guidance/key-topics/margin-accounts/margin-statistics",
      margin,
    ],
  ],
  [
    "gpu",
    [
      "Vast.ai",
      "https://cloud.vast.ai/api/v0/bundles/?q=" +
        encodeURIComponent(JSON.stringify(gpuQuery)),
      rentals,
    ],
  ],
  ["tokens", ["OpenRouter", "https://openrouter.ai/rankings", tokens]],
]);
// CME quotes each contract as 100 minus the month's average effective rate.
export function fedContract(monthsAhead: number, now = new Date()) {
  const date = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthsAhead, 1),
  );
  const month = date.toISOString().slice(0, 7);
  const symbol = `ZQ${"FGHJKMNQUVXZ"[date.getUTCMonth()]}${month.slice(2, 4)}.CBT`;
  return { month, symbol };
}
export function impliedRates(
  text: string,
  contract: ReturnType<typeof fedContract>,
): Sample[] {
  const chart = z.object({
    meta: z.object({ symbol: z.literal(contract.symbol) }),
    timestamp: z.array(z.number().int()),
    indicators: z.object({
      quote: z.array(z.object({ close: z.array(z.number().nullable()) })),
    }),
  });
  const result = chart.parse(JSON.parse(text).chart?.result?.[0]);
  const closes = result.indicators.quote[0]?.close;
  const dates = new Map<string, Sample>();
  const chicago = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Chicago",
  });
  result.timestamp.forEach((time, i) => {
    const close = closes?.[i];
    if (close == null || close <= 0) return;
    const date = chicago.format(time * 1000);
    dates.set(date, {
      date,
      label: contract.month,
      value: Number((100 - close).toFixed(3)),
    });
  });
  return [...dates.values()].sort((a, b) => a.date.localeCompare(b.date));
}
export async function indicators(params: URLSearchParams) {
  const key = params.get("feed") ?? "";
  const contract = /^fedfunds[136]$/.test(key)
    ? fedContract(Number(key.at(-1)))
    : null;
  const feed: Feed | undefined = contract
    ? [
        `Yahoo Finance · CBOT ${contract.symbol}`,
        `https://query1.finance.yahoo.com/v8/finance/chart/${contract.symbol}?interval=1d&range=6mo`,
        (text) => impliedRates(text, contract),
      ]
    : feeds.get(key);
  if (!feed) throw new AltBadRequest("Unknown indicator.");
  const [source, url, parse] = feed;
  const spec = {
    source: `market-indicators-${key}`,
    key: contract?.symbol ?? (key === "gdpnow" ? "gdpnow-all" : key),
    schema: series,
  };
  const { value, fetchedAt, stale } = await cached({
    ...spec,
    ttlMs: contract || key === "gpu" || key === "gpuindex" ? 3600000 : 14400000,
    load: async () => {
      const fresh = parse(await altText(source, url, { maxBytes: 6000000 }));
      if (!fresh.length)
        throw new AltUnavailable(`${source} did not publish observations.`);
      if (contract || key === "margin" || key === "gdpnow") return fresh;
      const history = (await peekCached(spec.source, key, series)) ?? [];
      const merged = new Map(
        [
          ...history.filter(
            (r) =>
              r.date !== fresh[0]?.date || (key !== "tokens" && key !== "gpu"),
          ),
          ...fresh,
        ].map((r) => [r.date + r.label, r]),
      );
      return [...merged.values()]
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-1800);
    },
  });
  return {
    source,
    asOf: value.at(-1)?.date ?? null,
    data: value,
    stale,
    fetchedAt,
  };
}

const table = z.object({
  headers: z.array(z.string()).min(3),
  rows: z.array(z.array(z.string())).min(1),
});
export function sectorTable(html: string) {
  const all = cells(html.replace("</thead>", "</tr></thead>"));
  const headers = all.find((r) => r[1] === "Name" && r.length >= 3) ?? [];
  const rows = all.filter(
    (r) => r.length === headers.length && /^\d+$/.test(r[0] ?? ""),
  );
  return table.parse({ headers, rows });
}
export async function sectorGroups(params: URLSearchParams) {
  const key = params.get("view") ?? "110";
  if (!["110", "120", "140", "160"].includes(key))
    throw new AltBadRequest("Unknown group view.");
  const { value, fetchedAt, stale } = await cached({
    source: "finviz-groups",
    key,
    ttlMs: 900000,
    schema: table,
    load: async () =>
      sectorTable(
        await altText(
          "Finviz",
          `https://finviz.com/groups?g=sector&v=${key}&o=name&st=d1`,
        ),
      ),
  });
  return { source: "Finviz", asOf: null, data: value, fetchedAt, stale };
}
