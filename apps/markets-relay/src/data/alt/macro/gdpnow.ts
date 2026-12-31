import { z } from "zod";
import { cached } from "../cache";
import { altText } from "../http";
import { type AltResult, AltUnavailable } from "../types";

const DETAILED_QUARTERS = 6;

/** Percentage points each part adds to growth. */
const parts = z.object({
  consumption: z.number(),
  investment: z.number(),
  housing: z.number(),
  inventories: z.number(),
  trade: z.number(),
  government: z.number(),
});
const nowcastSchema = z.object({
  quarters: z
    .array(
      z.object({
        /** 2026Q4 */
        quarter: z.string(),
        points: z.array(
          z.object({
            date: z.string(),
            value: z.number(),
            release: z.string().optional(),
            parts: parts.optional(),
          }),
        ),
        /** The BEA's first estimate, once published. */
        actual: z.object({ date: z.string(), value: z.number() }).nullable(),
      }),
    )
    .min(1),
});
export type Nowcast = z.infer<typeof nowcastSchema>;

const isoDate = (us: string) => {
  const [month = "", day = "", year = ""] = us.split("/");
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
};
const decode = (text: string) =>
  text
    .replaceAll("&amp;", "&")
    .replace(/<[^>]*>/g, "")
    .trim();

/** The page plots from parallel arrays, one entry per published forecast. */
export function parseNowcast(html: string): Nowcast {
  const read = <S extends z.ZodType>(name: string, item: S) =>
    z
      .array(item)
      .parse(
        JSON.parse(
          html.match(new RegExp(`var ${name} = (\\[[\\s\\S]*?\\]);`))?.[1] ??
            "null",
        ),
      ) as z.infer<S>[];
  const value = z.number().nullable();
  const dates = read("forecastDates", z.string());
  const ends = read("forecastQuarters", z.string());
  const forecasts = read("gdpForecast", value);
  const releases = read("dataReleases", z.string().nullable());
  const columns = {
    consumption: read("pce", value),
    investment: read("bfi", value),
    housing: read("resid", value),
    inventories: read("invent", value),
    trade: read("net_exp", value),
    government: read("govt", value),
  };
  const quarters = new Map<string, Nowcast["quarters"][number]>();
  dates.forEach((raw, i) => {
    const forecast = forecasts[i];
    const end = isoDate(ends[i] ?? "");
    if (forecast == null || end.length !== 10) return;
    const quarter = `${end.slice(0, 4)}Q${Math.ceil(Number(end.slice(5, 7)) / 3)}`;
    const entry = quarters.get(quarter) ?? {
      quarter,
      points: [],
      actual: null,
    };
    quarters.set(quarter, entry);
    const date = isoDate(raw);
    const release = decode(releases[i] ?? "");
    if (/^First BEA/i.test(release)) {
      entry.actual = { date, value: forecast };
      return;
    }
    const split = parts.safeParse(
      Object.fromEntries(
        Object.entries(columns).map(([name, column]) => [name, column[i]]),
      ),
    );
    entry.points.push({
      date,
      value: forecast,
      release: release || undefined,
      parts: split.data,
    });
  });
  const sorted = [...quarters.values()]
    .filter((entry) => entry.points.length)
    .sort((a, b) => a.quarter.localeCompare(b.quarter));
  for (const [i, entry] of sorted.entries()) {
    entry.points.sort((a, b) => a.date.localeCompare(b.date));
    if (i < sorted.length - DETAILED_QUARTERS)
      entry.points = entry.points.map(({ date, value }) => ({ date, value }));
  }
  return { quarters: sorted };
}

export async function gdpNowcast(): Promise<AltResult<Nowcast>> {
  const { value, fetchedAt, stale } = await cached({
    source: "gdp.nowcast",
    key: "us",
    ttlMs: 2 * 3_600_000,
    versions: false,
    schema: nowcastSchema,
    load: async () => {
      const nowcast = parseNowcast(
        await altText(
          "Atlanta Fed",
          "https://www.atlantafed.org/research-and-data/data/gdpnow",
          { maxBytes: 8_000_000 },
        ),
      );
      if (!nowcast.quarters.length)
        throw new AltUnavailable("The Atlanta Fed published no forecasts.");
      return nowcast;
    },
  });
  return {
    data: value,
    source: "Federal Reserve Bank of Atlanta, GDPNow",
    asOf: value.quarters.at(-1)?.points.at(-1)?.date ?? null,
    fetchedAt,
    stale,
  };
}
