import { z } from "zod";
import { cached, peekCached } from "../cache";
import { altFetch, altJson } from "../http";
import { type Cell, readWorkbook } from "../market/xlsx";
import { type AltResult, AltUnavailable } from "../types";

const HOUR = 3_600_000;
const DAY = 86_400_000;

const gpuSchema = z
  .array(
    z.object({
      name: z.string(),
      points: z.array(
        z.object({
          date: z.string(),
          /** USD for one GPU for one hour. */
          price: z.number(),
          low: z.number().nullable(),
          high: z.number().nullable(),
          clouds: z.number(),
        }),
      ),
    }),
  )
  .min(1);
export type GpuPrices = z.infer<typeof gpuSchema>;

const indexBody = z.object({
  stale: z.boolean(),
  indexes: z.array(
    z.object({
      gpu_name: z.string(),
      daily: z.array(
        z.object({
          date: z.string(),
          close: z.number().positive().nullable(),
          high: z.number().nullish(),
          low: z.number().nullish(),
          clouds: z.number(),
        }),
      ),
    }),
  ),
});

export function parseGpuIndex(body: unknown): GpuPrices {
  const index = indexBody.parse(body);
  if (index.stale)
    throw new AltUnavailable("United Compute marked its index stale.");
  return index.indexes.map(({ gpu_name, daily }) => ({
    name: gpu_name,
    points: daily.flatMap((day) =>
      day.close === null
        ? []
        : [
            {
              date: day.date,
              price: day.close,
              low: day.low ?? null,
              high: day.high ?? null,
              clouds: day.clouds,
            },
          ],
    ),
  }));
}

/** The publisher serves about six weeks, so older days are kept from earlier reads. */
export function mergeGpuPrices(held: GpuPrices, fresh: GpuPrices): GpuPrices {
  const names = new Set([...fresh, ...held].map((item) => item.name));
  return [...names].map((name) => {
    const days = new Map(
      [...held, ...fresh]
        .filter((item) => item.name === name)
        .flatMap((item) => item.points)
        .map((row) => [row.date, row]),
    );
    return {
      name,
      points: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    };
  });
}

/** Without the cards the publisher stopped quoting, whose history stays stored. */
export function quoted(prices: GpuPrices): GpuPrices {
  const last = (item: GpuPrices[number]) => item.points.at(-1)?.date ?? "";
  const newest = prices.map(last).sort().at(-1) ?? "";
  return prices.filter(
    (item) => Date.parse(newest) - Date.parse(last(item)) <= 7 * 86_400_000,
  );
}

export async function gpuPrices(): Promise<AltResult<GpuPrices>> {
  const spec = { source: "ai.gpu", key: "daily" };
  const { value, fetchedAt, stale } = await cached({
    ...spec,
    ttlMs: HOUR,
    versions: false,
    schema: gpuSchema,
    load: async () =>
      mergeGpuPrices(
        (await peekCached(spec.source, spec.key, gpuSchema)) ?? [],
        parseGpuIndex(
          await altJson(
            "United Compute",
            "https://unitedcompute.ai/api/v1/index?history=daily",
          ),
        ),
      ),
  });
  const data = quoted(value);
  return {
    data,
    source: "United Compute GPU Price Index, CC BY 4.0",
    asOf: data[0]?.points.at(-1)?.date ?? null,
    fetchedAt,
    stale,
  };
}

const weekSchema = z.object({
  /** The Monday it starts. */
  week: z.string(),
  /** Trillions of tokens, prompt and completion. */
  total: z.number(),
  /** Models outside that week's nine largest. */
  other: z.number(),
  models: z.array(
    z.object({ model: z.string(), lab: z.string(), tokens: z.number() }),
  ),
});
export type TokenWeek = z.infer<typeof weekSchema>;
const rankingBody = z.object({
  data: z.object({
    data: z.array(
      z.object({ x: z.string(), ys: z.record(z.string(), z.number()) }),
    ),
  }),
});

/** Finished weeks only; versions of a model released under several dates are added up. */
export function parseTokenWeeks(body: unknown, now = Date.now()): TokenWeek[] {
  return rankingBody
    .parse(body)
    .data.data.filter(({ x }) => Date.parse(x) + 7 * DAY <= now)
    .map(({ x, ys }) => {
      const models = new Map<string, number>();
      let other = 0;
      for (const [slug, tokens] of Object.entries(ys)) {
        if (!slug.includes("/")) {
          other += tokens / 1e12;
          continue;
        }
        const model = slug.replace(/:\w+$/, "").replace(/-20\d{6}$/, "");
        models.set(model, (models.get(model) ?? 0) + tokens / 1e12);
      }
      const ranked = [...models]
        .map(([model, tokens]) => ({
          model,
          lab: model.split("/")[0] ?? model,
          tokens,
        }))
        .sort((a, b) => b.tokens - a.tokens);
      return {
        week: x,
        total: ranked.reduce((sum, row) => sum + row.tokens, other),
        other,
        models: ranked,
      };
    })
    .sort((a, b) => a.week.localeCompare(b.week));
}

export async function tokenUsage(): Promise<AltResult<TokenWeek[]>> {
  const spec = { source: "ai.tokens", key: "weekly" };
  const schema = z.array(weekSchema).min(1);
  const { value, fetchedAt, stale } = await cached({
    ...spec,
    ttlMs: 6 * HOUR,
    versions: false,
    schema,
    load: async () => {
      const fresh = parseTokenWeeks(
        await altJson(
          "OpenRouter",
          "https://openrouter.ai/api/frontend/v1/public/stats/rankings/model-rankings-chart",
        ),
      );
      const held = (await peekCached(spec.source, spec.key, schema)) ?? [];
      const weeks = new Map([...held, ...fresh].map((row) => [row.week, row]));
      return [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week));
    },
  });
  return {
    data: value,
    source: "OpenRouter weekly rankings",
    asOf: value.at(-1)?.week ?? null,
    fetchedAt,
    stale,
  };
}

const spenders = [
  ["Amazon", "0001018724", "PaymentsToAcquireProductiveAssets"],
  ["Microsoft", "0000789019", "PaymentsToAcquirePropertyPlantAndEquipment"],
  ["Alphabet", "0001652044", "PaymentsToAcquirePropertyPlantAndEquipment"],
  ["Meta", "0001326801", "PaymentsToAcquirePropertyPlantAndEquipment"],
  ["Oracle", "0001341439", "PaymentsToAcquirePropertyPlantAndEquipment"],
] as const;

const conceptBody = z.object({
  units: z.object({
    USD: z.array(
      z.object({
        start: z.string(),
        end: z.string(),
        val: z.number(),
        filed: z.string(),
      }),
    ),
  }),
});
export type SpendRow = z.infer<typeof conceptBody>["units"]["USD"][number];

/** The calendar quarter a fiscal quarter mostly falls in. */
const quarterOf = (end: string) => {
  const middle = new Date(Date.parse(end) - 45 * DAY);
  return `${middle.getUTCFullYear()}Q${Math.floor(middle.getUTCMonth() / 3) + 1}`;
};

/**
 * Single quarters from cash-flow figures that add up over the fiscal year: each
 * is its running total less the one a quarter before. A quarter filed on its
 * own is used as it is.
 */
export function quarterlySpend(rows: SpendRow[]) {
  const latest = new Map<string, SpendRow>();
  for (const row of [...rows].sort((a, b) => a.filed.localeCompare(b.filed)))
    latest.set(`${row.start}/${row.end}`, row);
  const days = (row: SpendRow) =>
    (Date.parse(row.end) - Date.parse(row.start)) / DAY;
  const unique = [...latest.values()].sort((a, b) =>
    a.end.localeCompare(b.end),
  );
  const quarters = new Map<string, number>();
  for (const row of unique) {
    const quarter = quarterOf(row.end);
    if (days(row) < 100) {
      quarters.set(quarter, row.val);
      continue;
    }
    if (days(row) > 380 || quarters.has(quarter)) continue;
    const before = unique.find(
      (item) =>
        item.start === row.start &&
        Math.abs(Date.parse(row.end) - Date.parse(item.end) - 91 * DAY) <
          10 * DAY,
    );
    if (before) quarters.set(quarter, row.val - before.val);
  }
  return [...quarters]
    .map(([quarter, value]) => ({ quarter, value }))
    .sort((a, b) => a.quarter.localeCompare(b.quarter));
}

const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** Census: "Oct-26p" rows, USD millions at an annual rate. */
export function dataCentreRows(rows: Cell[][]) {
  const header = rows.findIndex((row) =>
    row.some((cell) => typeof cell === "string" && /^data center/i.test(cell)),
  );
  const column = (rows[header] ?? []).findIndex(
    (cell) => typeof cell === "string" && /^data center/i.test(cell),
  );
  if (column < 0) return [];
  return rows
    .flatMap((row) => {
      const month = String(row[0] ?? "").match(/^(\w{3})-(\d{2})/);
      const index = months.indexOf(month?.[1] ?? "");
      const value = row[column];
      return month && index >= 0 && typeof value === "number"
        ? [
            {
              month: `20${month[2]}-${String(index + 1).padStart(2, "0")}`,
              value: value / 1000,
            },
          ]
        : [];
    })
    .sort((a, b) => a.month.localeCompare(b.month));
}

const revenueBody = z.object({
  data: z.array(
    z.object({
      revenue: z.number(),
      revenue_month: z.number(),
      revenue_year: z.number(),
    }),
  ),
});
const monthly = z.array(z.object({ month: z.string(), value: z.number() }));
const buildoutSchema = z.object({
  /** Capital spending by company and calendar quarter, USD billions. */
  spending: z
    .array(
      z.object({
        company: z.string(),
        quarters: z.array(z.object({ quarter: z.string(), value: z.number() })),
      }),
    )
    .min(1),
  /** Private data centre construction, USD billions at an annual rate. */
  dataCentres: monthly,
  /** TSMC's monthly revenue, TWD billions. */
  chips: monthly,
});
export type Buildout = z.infer<typeof buildoutSchema>;

export async function aiBuildout(): Promise<AltResult<Buildout>> {
  const spec = { source: "ai.buildout", key: "us" };
  const { value, fetchedAt, stale } = await cached({
    ...spec,
    ttlMs: 12 * HOUR,
    versions: false,
    schema: buildoutSchema,
    load: async () => {
      const held = await peekCached(spec.source, spec.key, buildoutSchema);
      const [spending, dataCentres, chips] = await Promise.all([
        Promise.all(
          spenders.map(async ([company, cik, tag]) => {
            const quarters = await altJson(
              "SEC EDGAR",
              `https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/us-gaap/${tag}.json`,
            )
              .then((body) =>
                quarterlySpend(conceptBody.parse(body).units.USD)
                  .filter((row) => row.quarter >= "2018Q1")
                  .map((row) => ({ ...row, value: row.value / 1e9 })),
              )
              .catch(
                () =>
                  held?.spending.find((row) => row.company === company)
                    ?.quarters ?? [],
              );
            return { company, quarters };
          }),
        ),
        altFetch(
          "Census Bureau",
          "https://www.census.gov/construction/c30/xlsx/privsatime.xlsx",
          { maxBytes: 4_000_000 },
        )
          .then(async (response) =>
            dataCentreRows(
              readWorkbook(Buffer.from(await response.arrayBuffer()))[0]
                ?.rows ?? [],
            ),
          )
          .catch(() => held?.dataCentres ?? []),
        altJson(
          "FinMind",
          "https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockMonthRevenue&data_id=2330&start_date=2018-01-01",
        )
          .then((body) =>
            revenueBody.parse(body).data.map((row) => ({
              month: `${row.revenue_year}-${String(row.revenue_month).padStart(2, "0")}`,
              value: row.revenue / 1e9,
            })),
          )
          .catch(() => held?.chips ?? []),
      ]);
      return {
        spending: spending.filter((row) => row.quarters.length),
        dataCentres,
        chips,
      };
    },
  });
  return {
    data: value,
    source: "SEC filings, Census Bureau and TSMC via FinMind",
    asOf: null,
    fetchedAt,
    stale,
  };
}
