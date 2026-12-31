import type { AltResult } from "../types";
import { type Reading, readings } from "./calendar";

const DAY = 86_400_000;
const HALF_LIFE_DAYS = 30;
const WINDOW_DAYS = 90;
const MIN_HISTORY = 8;
const CAP = 3;

const skipped =
  /Auction|Stock|Purchases|Rig|Speech|Balance Sheet|GDPNow|4-week/i;
const prices =
  /CPI|PCE Price|PPI|Inflation|Prices|Price Index|Hourly Earnings|Labour Costs|Employment Cost|Import Price|Export Price/i;

export type Surprise = {
  event: string;
  released: string;
  kind: "growth" | "inflation";
  actual: number;
  forecast: number;
  /** In this release's usual miss sizes; positive is stronger or hotter. */
  score: number;
  weight: number;
};
export type SurprisePoint = {
  date: string;
  growth: number | null;
  inflation: number | null;
};
export type Surprises = { index: SurprisePoint[]; recent: Surprise[] };

/** The usual size of a miss. The largest tenth is left out: 2020 and typing errors would drown the rest. */
function usualMiss(misses: number[]) {
  const sizes = misses.map(Math.abs).sort((a, b) => a - b);
  const kept = sizes.slice(0, Math.max(1, Math.floor(sizes.length * 0.9)));
  return Math.sqrt(
    kept.reduce((sum, value) => sum + value * value, 0) / kept.length,
  );
}

const variant = /\b(MoM|YoY|QoQ|Adv|Prel|Final|Flash|2nd Est|3rd Est)\b/g;
const releaseKey = (row: Reading) =>
  `${row.released} ${row.event.replace(variant, "").replaceAll(/\s+/g, " ").trim()}`;

/** Each miss against the spread of that release's earlier misses, so no point uses later data. */
export function scoreSurprises(rows: Reading[]): Surprise[] {
  const past = new Map<string, number[]>();
  const scored: Surprise[] = [];
  const keys: string[] = [];
  for (const row of rows) {
    if (row.forecast === null || skipped.test(row.event)) continue;
    const kind = prices.test(row.event) ? "inflation" : "growth";
    if (kind === "growth" && row.higherIsBetter === null) continue;
    const miss = row.actual - row.forecast;
    const misses = past.get(row.event) ?? [];
    past.set(row.event, misses);
    const spread = misses.length >= MIN_HISTORY ? usualMiss(misses) : 0;
    if (spread > 0) {
      const sign = kind === "growth" && !row.higherIsBetter ? -1 : 1;
      keys.push(releaseKey(row));
      scored.push({
        event: row.event,
        released: row.released,
        kind,
        actual: row.actual,
        forecast: row.forecast,
        score: Math.max(-CAP, Math.min(CAP, (sign * miss) / spread)) || 0,
        weight: row.importance,
      });
    }
    misses.push(miss);
  }
  // Monthly and yearly versions of one release share its weight.
  const versions = new Map<string, number>();
  for (const key of keys) versions.set(key, (versions.get(key) ?? 0) + 1);
  return scored.map((row, i) => ({
    ...row,
    weight: row.weight / (versions.get(keys[i] ?? "") ?? 1),
  }));
}

/** The average score of the last 90 days, times 100; a release's pull halves every 30 days. */
export function surpriseIndex(scored: Surprise[], until: string) {
  const first = scored[0];
  if (!first) return [];
  const points: SurprisePoint[] = [];
  const end = Date.parse(until);
  let start = 0;
  for (
    let at = Date.parse(first.released) + WINDOW_DAYS * DAY;
    at <= end;
    at += DAY
  ) {
    const weekday = new Date(at).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    while (
      start < scored.length &&
      Date.parse(scored[start]?.released ?? "") <= at - WINDOW_DAYS * DAY
    )
      start++;
    const sums = { growth: [0, 0], inflation: [0, 0] } satisfies Record<
      Surprise["kind"],
      [number, number]
    >;
    for (let i = start; i < scored.length; i++) {
      const item = scored[i];
      if (!item) break;
      const age = (at - Date.parse(item.released)) / DAY;
      if (age < 0) break;
      const weight = item.weight * 0.5 ** (age / HALF_LIFE_DAYS);
      const sum = sums[item.kind];
      sum[0] = (sum[0] ?? 0) + weight * item.score;
      sum[1] = (sum[1] ?? 0) + weight;
    }
    const average = ([total = 0, weight = 0]: number[]) =>
      weight ? Math.round((total / weight) * 1000) / 10 : null;
    points.push({
      date: new Date(at).toISOString().slice(0, 10),
      growth: average(sums.growth),
      inflation: average(sums.inflation),
    });
  }
  return points;
}

export async function surprises(): Promise<AltResult<Surprises>> {
  const result = await readings();
  const scored = scoreSurprises(result.data);
  return {
    ...result,
    source: `${result.source}, scored by the relay`,
    data: {
      index: surpriseIndex(scored, new Date().toISOString().slice(0, 10)),
      recent: scored.slice(-60).reverse(),
    },
  };
}
