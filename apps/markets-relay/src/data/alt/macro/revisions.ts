import { z } from "zod";
import { yahooAuthedJson } from "../../yahoo/http";
import { startInBackground } from "../background";
import { cached, peekCached } from "../cache";
import { type AltResult, AltUnavailable } from "../types";
import { universeSnapshot } from "../universe/build";

const COMPANIES = 100;
const HOUR = 3_600_000;

const raw = z
  .object({ raw: z.number().optional() })
  .nullish()
  .transform((value) => value?.raw ?? null);
const trendBody = z.object({
  quoteSummary: z.object({
    result: z
      .array(
        z.object({
          earningsTrend: z.object({
            trend: z.array(
              z.object({
                period: z.string(),
                epsTrend: z.object({
                  current: raw,
                  "30daysAgo": raw,
                  "90daysAgo": raw,
                }),
                epsRevisions: z.object({
                  upLast30days: raw,
                  downLast30days: raw,
                }),
              }),
            ),
          }),
        }),
      )
      .min(1),
  }),
});

const nullable = z.number().nullable();
const company = z.object({
  symbol: z.string(),
  name: z.string(),
  sector: z.string(),
  marketCap: z.number(),
  /** Analysts who raised and cut next year's earnings in the last 30 days. */
  up: z.number(),
  down: z.number(),
  /** Change in next year's consensus earnings per share, percent. */
  change30: nullable,
  change90: nullable,
});
export type Revision = z.infer<typeof company>;

const percent = (now: number | null, then: number | null) =>
  now !== null && then !== null && then > 0 ? (now / then - 1) * 100 : null;

/** Next fiscal year's row of Yahoo's earnings trend. */
export function revisionOf(body: unknown) {
  const next = trendBody
    .parse(body)
    .quoteSummary.result[0]?.earningsTrend.trend.find(
      (row) => row.period === "+1y",
    );
  if (!next || next.epsTrend.current === null) return null;
  const { epsTrend, epsRevisions } = next;
  return {
    up: epsRevisions.upLast30days ?? 0,
    down: epsRevisions.downLast30days ?? 0,
    change30: percent(epsTrend.current, epsTrend["30daysAgo"]),
    change90: percent(epsTrend.current, epsTrend["90daysAgo"]),
  };
}

/** Raises minus cuts over all changes: 1 when every change is a raise. */
export function breadth(rows: { up: number; down: number }[]) {
  const up = rows.reduce((sum, row) => sum + row.up, 0);
  const down = rows.reduce((sum, row) => sum + row.down, 0);
  return up + down ? (up - down) / (up + down) : null;
}

const revisionsSchema = z.object({
  companies: z.array(company).min(COMPANIES / 2),
  /** One reading a day since the relay started keeping them. */
  history: z.array(z.object({ date: z.string(), breadth: nullable })),
});
export type Revisions = z.infer<typeof revisionsSchema>;

const spec = { source: "yahoo.revisions", key: "us-large" };

const refresh = () =>
  cached({
    ...spec,
    ttlMs: 20 * HOUR,
    versions: false,
    schema: revisionsSchema,
    load: async () => {
      const largest = (await universeSnapshot()).data.rows
        .flatMap((row) =>
          row.marketCap && row.sector
            ? [{ ...row, marketCap: row.marketCap, sector: row.sector }]
            : [],
        )
        .sort((a, b) => b.marketCap - a.marketCap);
      const seen = new Set<string>();
      const companies: Revision[] = [];
      for (const row of largest) {
        if (companies.length >= COMPANIES || seen.size >= COMPANIES * 1.3)
          break;
        // Two share classes of one company would count its analysts twice.
        const issuer = row.name
          .split(/[\s,]+/, 2)
          .join(" ")
          .toLowerCase();
        if (seen.has(issuer)) continue;
        seen.add(issuer);
        const revision = await yahooAuthedJson(
          `/v10/finance/quoteSummary/${encodeURIComponent(row.symbol.replaceAll(/[./]/g, "-"))}`,
          { modules: "earningsTrend" },
        )
          .then(revisionOf)
          .catch(() => null);
        if (revision)
          companies.push({
            symbol: row.symbol,
            name: row.name,
            sector: row.sector,
            marketCap: row.marketCap,
            ...revision,
          });
        await Bun.sleep(150);
      }
      const today = new Date().toISOString().slice(0, 10);
      const held = await peekCached(spec.source, spec.key, revisionsSchema);
      return {
        companies,
        history: [
          ...(held?.history ?? []).filter((row) => row.date !== today),
          { date: today, breadth: breadth(companies) },
        ],
      };
    },
  });

export const warmRevisions = refresh;

export async function earningsRevisions(): Promise<AltResult<Revisions>> {
  if (!(await peekCached(spec.source, spec.key, revisionsSchema))) {
    startInBackground("earnings-revisions", refresh);
    throw new AltUnavailable(
      "Earnings revisions are being collected. Try again in a minute.",
      503,
    );
  }
  const { value, fetchedAt, stale } = await refresh();
  return {
    data: value,
    source: "Analyst estimates from Yahoo Finance",
    asOf: value.history.at(-1)?.date ?? null,
    fetchedAt,
    stale,
  };
}
