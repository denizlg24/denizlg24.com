import "server-only";
import { z } from "zod";
import { getFearGreed, getFearGreedHistory } from "@/lib/fear-greed";
import { bandLabel } from "@/lib/fear-greed-model";
import { fredSeries, type MacroObservation } from "@/lib/fred";
import type { Metrics } from "@/lib/fundamentals";
import { fundamentalMetrics } from "@/lib/fundamentals-data";
import { type FundamentalPoint, loadFundamentals } from "@/lib/sec-facts";

const MAX_CONCEPTS = 12;
const MAX_MACRO_SERIES = 20;
const MAX_POINTS = 400_000;

export const extraShape = {
  fundamentals: z
    .object({
      concepts: z
        .array(z.string().trim().min(2).max(120))
        .min(1)
        .max(MAX_CONCEPTS)
        .describe(
          "Alias (revenue, netIncome, eps, operatingCashFlow, capex, ...) or raw XBRL tag (e.g. Revenues, LongTermDebt)",
        ),
      frequency: z.enum(["annual", "quarterly", "all"]).default("all"),
      since: z
        .number()
        .int()
        .min(1990)
        .max(2100)
        .optional()
        .describe("Drop facts that end before this calendar year"),
    })
    .optional(),
  metrics: z
    .boolean()
    .optional()
    .describe(
      "Load ready-made fundamentals (margins, growth, returns, leverage; trailing twelve months) into data.metrics",
    ),
  macro: z
    .object({
      series: z
        .array(z.string().trim().min(1).max(40))
        .min(1)
        .max(MAX_MACRO_SERIES),
      from: z.iso.date().optional(),
    })
    .optional(),
  fearGreed: z
    .boolean()
    .optional()
    .describe("Load CNN Fear & Greed into data.fearGreed"),
  portfolio: z
    .boolean()
    .optional()
    .describe(
      "Load the user's portfolios into data.portfolio, with quotes for every held symbol",
    ),
  /** Filled by the server from the signed-in user's workspace, never by the caller. */
  portfolioData: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        broker: z.boolean(),
        targets: z.record(z.string(), z.number()),
        positions: z.array(
          z.object({
            symbol: z.string(),
            currency: z.string(),
            quantity: z.number(),
            cost: z.number(),
            realized: z.number(),
          }),
        ),
      }),
    )
    .optional(),
};
const FEAR_GREED_HISTORY = 400;

type ExtraRequest = {
  fundamentals?: {
    concepts: string[];
    frequency: "annual" | "quarterly" | "all";
    since?: number;
  };
  metrics?: boolean;
  macro?: { series: string[]; from?: string };
  fearGreed?: boolean;
};

type FearGreedData = {
  score: number;
  band: string;
  rating: string;
  updatedAt: string;
  stale: boolean;
  previous: {
    close: number | null;
    week: number | null;
    month: number | null;
    year: number | null;
  };
  indicators: { key: string; score: number; raw: number | null }[];
  history: { date: string; score: number }[];
};

export type ExtraData = {
  fundamentals: Record<string, Record<string, FundamentalPoint[]>>;
  metrics: Record<string, Metrics>;
  macro: Record<string, MacroObservation[]>;
  missingFundamentals: string[];
  missingMacro: string[];
  /** Null when not requested or CNN could not be reached. */
  fearGreed: FearGreedData | null;
};

async function loadFearGreed(): Promise<FearGreedData | null> {
  try {
    const [current, history] = await Promise.all([
      getFearGreed(),
      getFearGreedHistory(),
    ]);
    return {
      score: current.score,
      band: current.band,
      rating: bandLabel(current.band),
      updatedAt: new Date(current.updatedAt).toISOString(),
      stale: current.stale,
      previous: current.previous,
      indicators: current.indicators.map((item) => ({
        key: item.key,
        score: item.score,
        raw: item.raw,
      })),
      history: history.days
        .slice(-FEAR_GREED_HISTORY)
        .map((row) => ({ date: row.day, score: row.score })),
    };
  } catch {
    return null;
  }
}

async function loadAllFundamentals(
  symbols: string[],
  request: NonNullable<ExtraRequest["fundamentals"]>,
  context: LoadContext,
) {
  const { companies, missing } = await loadFundamentals(
    symbols,
    request,
    context.until,
    (done, total) =>
      context.progress?.(`Read filings of ${done} of ${total} companies`),
  );
  const points = Object.values(companies)
    .flatMap((concepts) => Object.values(concepts))
    .reduce((sum, list) => sum + list.length, 0);
  if (points > MAX_POINTS)
    throw new Error(
      `Fundamentals exceed ${MAX_POINTS.toLocaleString("en-US")} data points. Request fewer concepts or symbols, frequency "annual", or a later since year.`,
    );
  return { result: companies, missing };
}

async function loadMetrics(symbols: string[]) {
  const { metrics } = (await fundamentalMetrics()).data;
  return symbols.length
    ? Object.fromEntries(
        symbols.flatMap((symbol) =>
          metrics[symbol] ? [[symbol, metrics[symbol]]] : [],
        ),
      )
    : metrics;
}

async function loadAllMacro(request: NonNullable<ExtraRequest["macro"]>) {
  const ids = [...new Set(request.series.map((id) => id.toUpperCase()))];
  const result: ExtraData["macro"] = {};
  const missing: string[] = [];
  await Promise.all(
    ids.map(async (id) => {
      try {
        const series = await fredSeries(id, request.from);
        if (series.observations.length === 0) missing.push(id);
        else result[id] = series.observations;
      } catch {
        missing.push(id);
      }
    }),
  );
  return { result, missing };
}

/** When loading must stop, and where to say how far it is. */
export type LoadContext = {
  until: number;
  progress?: (note: string) => void;
};

export async function loadExtra(
  symbols: string[],
  request: ExtraRequest,
  context: LoadContext,
): Promise<ExtraData> {
  if (request.fundamentals && symbols.length === 0)
    throw new Error("data.fundamentals needs data.symbols or data.universe.");
  const [fundamentals, metrics, macro, fearGreed] = await Promise.all([
    request.fundamentals
      ? loadAllFundamentals(symbols, request.fundamentals, context)
      : { result: {}, missing: [] },
    request.metrics ? loadMetrics(symbols) : {},
    request.macro ? loadAllMacro(request.macro) : { result: {}, missing: [] },
    request.fearGreed ? loadFearGreed() : null,
  ]);
  const macroPoints = Object.values(macro.result).reduce(
    (sum, list) => sum + list.length,
    0,
  );
  if (macroPoints > MAX_POINTS)
    throw new Error(
      `Macro series exceed ${MAX_POINTS.toLocaleString("en-US")} observations. Pass macro.from to shorten the window or request fewer series.`,
    );
  return {
    fundamentals: fundamentals.result,
    metrics,
    macro: macro.result,
    missingFundamentals: fundamentals.missing,
    missingMacro: macro.missing,
    fearGreed,
  };
}
