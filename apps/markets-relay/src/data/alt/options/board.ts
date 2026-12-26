import { errorMessage, sleep } from "../../../archive/util";
import { readDocument } from "../../store";
import { singleFlight } from "../background";
import { mapLimit } from "../congress/pool";
import { altText } from "../http";
import { readThrough } from "../passthrough";
import { type AltResult, AltUnavailable } from "../types";
import { allOptionDays, type OptionDay, optionDays } from "./day";
import { liquidSymbols } from "./liquid";
import {
  type IvBoard,
  type IvBoardRow,
  ivSeriesSchema,
  type OptionHistory,
} from "./types";

const HOURS_12 = 12 * 3_600_000;
const YEAR_MS = 366 * 86_400_000;
const MIN_RANK = 20;

type Series = { date: string; iv: number }[];
const isoDaysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/** Horizons AlphaQuery publishes, calendar days. */
export const alphaTenors = [10, 20, 30, 60, 90, 120, 150, 180] as const;
type AlphaTenor = (typeof alphaTenors)[number];
type AlphaField = "iv-mean" | "iv-mean-skew";

/** The 30-day mean keeps the key it has always had. */
const alphaKey = (symbol: string, tenor: AlphaTenor, field: AlphaField) =>
  tenor === 30 && field === "iv-mean" ? symbol : `${symbol}|${tenor}|${field}`;

export async function alphaSeries(
  symbol: string,
  tenor: AlphaTenor,
  field: AlphaField = "iv-mean",
): Promise<Series> {
  if (symbol.startsWith("^")) return [];
  const result = await readThrough({
    source: "alphaquery-iv",
    key: alphaKey(symbol, tenor, field),
    ttlMs: HOURS_12,
    schema: ivSeriesSchema,
    versions: false,
    load: async () => {
      const text = await altText(
        "AlphaQuery",
        `https://www.alphaquery.com/data/option-statistic-chart?${new URLSearchParams(
          {
            ticker: symbol.replace("-", "."),
            perType: `${tenor}-Day`,
            identifier: field,
          },
        )}`,
        { timeoutMs: 15_000, maxBytes: 2_000_000 },
      );
      const rows: { x: string; value: number | null }[] = JSON.parse(text);
      return rows.flatMap(({ x, value }) =>
        value != null && (field === "iv-mean-skew" || value > 0)
          ? [{ date: x.slice(0, 10), iv: value }]
          : [],
      );
    },
  });
  return result.value;
}

/**
 * Volatility by horizon through time. The archive's own sessions and
 * AlphaQuery's are measured differently, so one source supplies the whole
 * series, whichever covers more days, rather than a splice with a step in it.
 */
export async function optionHistory(
  symbol: string,
  days: number,
): Promise<AltResult<OptionHistory>> {
  const since = isoDaysAgo(days);
  const soft = (run: Promise<Series>) =>
    run.catch((error) => {
      console.warn("[markets-relay] AlphaQuery tenor failed", {
        symbol,
        error: errorMessage(error).slice(0, 160),
      });
      return [];
    });
  const [own, series, skew30, skew90] = await Promise.all([
    optionDays(symbol, since),
    mapLimit([...alphaTenors], 3, async (tenor) => ({
      tenor,
      points: await soft(alphaSeries(symbol, tenor)),
    })),
    soft(alphaSeries(symbol, 30, "iv-mean-skew")),
    soft(alphaSeries(symbol, 90, "iv-mean-skew")),
  ]);
  const byDate = new Map<string, Record<string, number | null>>();
  for (const { tenor, points } of series)
    for (const point of points)
      if (point.date >= since)
        byDate.set(point.date, {
          ...byDate.get(point.date),
          [String(tenor)]: point.iv,
        });
  const external = [...byDate]
    .map(([date, iv]) => ({ date, iv }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const useOwn = own.length >= external.length;
  const term = useOwn ? own.map(({ date, iv }) => ({ date, iv })) : external;
  if (!term.length)
    throw new AltUnavailable(
      `No volatility history for ${symbol} yet. It is recorded from now on.`,
      404,
      false,
    );
  const at90 = new Map(skew90.map((point) => [point.date, point.iv]));
  return {
    data: {
      symbol,
      source: useOwn ? "archive" : "alphaquery",
      term,
      skew: skew30
        .filter((point) => point.date >= since)
        .map((point) => ({
          date: point.date,
          skew30: point.iv,
          skew90: at90.get(point.date) ?? null,
        })),
      sessions: own,
    },
    source: useOwn
      ? "relay archive of Yahoo Finance chains"
      : "AlphaQuery volatility by horizon",
    asOf: term.at(-1)?.date ?? null,
    fetchedAt: Date.now(),
    stale: false,
  };
}

const storedAlpha = async (symbol: string): Promise<Series> => {
  const stored = await readDocument("alphaquery-iv", symbol);
  const parsed = ivSeriesSchema.safeParse(stored?.value);
  return parsed.success ? parsed.data : [];
};

/** The latest value less the one `back` observations earlier, both from one source. */
const move = (series: Series, back: number) => {
  const now = series.at(-1);
  const then = series.at(-1 - back);
  return now && then ? now.iv - then.iv : null;
};

export function boardRow(
  symbol: string,
  days: OptionDay[],
  external: Series,
): IvBoardRow | null {
  const last = days.at(-1);
  const iv30 = last?.iv["30"];
  if (!last || iv30 == null) return null;
  const own: Series = days.flatMap((day) => {
    const iv = day.iv["30"];
    return iv == null ? [] : [{ date: day.date, iv }];
  });
  // Rank and moves stay inside one series: the two are measured differently.
  const long = own.length >= external.length ? own : external;
  const change = (back: number) => move(own, back) ?? move(external, back);
  const values = long.map((point) => point.iv);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const current = long.at(-1)?.iv ?? iv30;
  const earlier = values.slice(0, -1);
  const ranked = values.length >= MIN_RANK;
  const iv90 = last.iv["90"] ?? null;
  return {
    symbol,
    date: last.date,
    spot: last.spot,
    iv30,
    change1d: change(1),
    change5d: change(5),
    change21d: change(21),
    rank: ranked && high > low ? ((current - low) / (high - low)) * 100 : null,
    percentile: ranked
      ? (earlier.filter((value) => value < current).length / earlier.length) *
        100
      : null,
    observations: values.length,
    rv30: last.rv30,
    premiumOverRealised: last.rv30 == null ? null : iv30 - last.rv30,
    slope: iv90 == null ? null : iv90 - iv30,
    skew30: last.skew["30"] ?? null,
    putCallVolume: last.callVolume ? last.putVolume / last.callVolume : null,
    putCallOpenInterest: last.callOpenInterest
      ? last.putOpenInterest / last.callOpenInterest
      : null,
    callPremium: last.callPremium,
    putPremium: last.putPremium,
    gamma: last.gamma,
  };
}

let board: { at: number; value: AltResult<IvBoard> } | null = null;
const BOARD_TTL_MS = 5 * 60_000;

export async function ivBoard(): Promise<AltResult<IvBoard>> {
  if (board && Date.now() - board.at < BOARD_TTL_MS) return board.value;
  const all = await allOptionDays(
    new Date(Date.now() - YEAR_MS).toISOString().slice(0, 10),
  );
  const newest = [...all.values()].reduce((latest, days) => {
    const date = days.at(-1)?.date ?? "";
    return date > latest ? date : latest;
  }, "");
  const cutoff = newest
    ? new Date(Date.parse(newest) - 6 * 86_400_000).toISOString().slice(0, 10)
    : "";
  const rows = (
    await mapLimit([...all], 8, async ([symbol, days]) =>
      (days.at(-1)?.date ?? "") >= cutoff
        ? boardRow(symbol, days, await storedAlpha(symbol))
        : null,
    )
  ).filter((row): row is IvBoardRow => row !== null);
  if (!rows.length)
    throw new AltUnavailable(
      "The volatility board fills after the next US close.",
      503,
    );
  const value: AltResult<IvBoard> = {
    data: { rows },
    source: "relay archive of Yahoo Finance chains; AlphaQuery history",
    asOf: newest,
    fetchedAt: Date.now(),
    stale: false,
  };
  board = { at: Date.now(), value };
  return value;
}

const SEEDS_PER_RUN = 25;
const SEED_GAP_MS = 1500;

/** Gives every archived name three months of 30-day history, a few per run. */
export const seedIvHistory = () =>
  singleFlight("options-seed", async () => {
    let asked = 0;
    for (const symbol of liquidSymbols) {
      if (asked >= SEEDS_PER_RUN) return;
      if (symbol.startsWith("^") || (await storedAlpha(symbol)).length)
        continue;
      asked++;
      await alphaSeries(symbol, 30).catch(() => undefined);
      await sleep(SEED_GAP_MS);
    }
  });
