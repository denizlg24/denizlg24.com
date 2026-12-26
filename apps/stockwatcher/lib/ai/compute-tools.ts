import "server-only";
import { tool } from "ai";
import { z } from "zod";
import type { Identity } from "@/lib/db";
import type { Bar } from "@/lib/indicators";
import { computeJobTimeoutMs, jobsEnabled, runJob } from "@/lib/jobs/client";
import {
  type HistoryInterval,
  history,
  historyIntervals,
  members,
  quotes,
  series,
} from "@/lib/market";
import type { ChartPoint, Quote } from "@/lib/models";
import { type Range, rangeKeys, universeKeys } from "@/lib/universes";
import { cacheGet, cacheSet, remember } from "../redis";
import { extraShape, loadExtra } from "./compute-extra";
import { withPortfolio } from "./compute-portfolio";
import { marketSource } from "./data";
import { runSandbox, sandboxLimits } from "./sandbox";
import { attempt, isoTime, ticker } from "./shared";

const MAX_SYMBOLS = 600;
const MAX_BARS = 400_000;
const CONCURRENCY = 20;
const FETCH_BUDGET_MS = 150_000;
const MAX_MISSING_LISTED = 50;
const BAR_TTL_MS = 300_000;
const INTRADAY_TTL_MS = 60_000;
const QUOTE_TTL_MS = 30_000;

type BarRequest =
  | { kind: "range"; range: Range }
  | { kind: "history"; years: number; interval: HistoryInterval };

const significant = (value: number) => Number(value.toPrecision(8));

const toBars = (points: ChartPoint[]): Bar[] =>
  points.map((point) => ({
    time: point.time,
    open: significant(point.open),
    high: significant(point.high),
    low: significant(point.low),
    close: significant(point.close),
    volume: point.volume,
  }));

const barsSchema = z.array(
  z.object({
    time: z.number(),
    open: z.number(),
    high: z.number(),
    low: z.number(),
    close: z.number(),
    volume: z.number().nullable(),
  }),
);
const quoteSchema = z.custom<Quote>(
  (value) =>
    typeof value === "object" &&
    value !== null &&
    "symbol" in value &&
    "price" in value,
);

const barKey = (symbol: string, request: BarRequest) =>
  request.kind === "range"
    ? `${symbol}|r|${request.range}`
    : `${symbol}|h|${request.years}|${request.interval}`;

const barTtl = (request: BarRequest) =>
  request.kind === "range" && (request.range === "1D" || request.range === "5D")
    ? INTRADAY_TTL_MS
    : BAR_TTL_MS;

async function fetchBars(symbol: string, request: BarRequest) {
  return remember({
    key: `bars:v1:${barKey(symbol, request)}`,
    ttlMs: barTtl(request),
    schema: barsSchema,
    load: async () => {
      const points =
        request.kind === "range"
          ? (await series(symbol, request.range)).points
          : (await history(symbol, request.years, request.interval)).points;
      if (points.length === 0) throw new Error("No data");
      return toBars(points);
    },
  });
}

async function forEachLimited(
  items: string[],
  until: number,
  work: (item: string) => Promise<void>,
) {
  const skipped: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      if (Date.now() > until) skipped.push(item);
      else await work(item);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return skipped;
}

export const dataRequest = z.object({
  symbols: z
    .array(ticker)
    .max(MAX_SYMBOLS)
    .optional()
    .describe("Explicit tickers (Yahoo style, e.g. AAPL, ASML.AS, ^GSPC)"),
  universe: z
    .enum(universeKeys)
    .optional()
    .describe(
      'A built-in group fetched in full, e.g. "S&P 500" (~500 constituents). Merged with symbols.',
    ),
  range: z
    .enum(rangeKeys)
    .optional()
    .describe(
      "Bar window: 1D (5m bars), 5D (30m), 1M/3M/6M/YTD/1Y (daily), 5Y (weekly). Default 1Y when symbols or a universe is given and nothing else is asked for.",
    ),
  history: z
    .object({
      years: z.number().min(0.1).max(30),
      interval: z.enum(historyIntervals).default("1d"),
    })
    .optional()
    .describe(
      "Long split/dividend-adjusted history instead of range (total-return bars). Use for multi-year work. Do not combine with range.",
    ),
  quotes: z
    .boolean()
    .default(false)
    .describe("Also fetch live quotes into data.quotes"),
  ...extraShape,
});

type DataRequest = z.infer<typeof dataRequest>;

async function loadData(
  request: DataRequest,
  progress?: (note: string) => void,
) {
  const symbols = [
    ...new Set([
      ...(request.symbols ?? []),
      ...(request.universe
        ? members(request.universe).map((item) => item.symbol)
        : []),
    ]),
  ];
  if (symbols.length > MAX_SYMBOLS)
    throw new Error(
      `${symbols.length} symbols requested; the limit is ${MAX_SYMBOLS}.`,
    );
  if (request.range && request.history)
    throw new Error("Pass either data.range or data.history, not both.");
  const barRequest: BarRequest | null =
    symbols.length === 0 ||
    ((request.fundamentals || request.metrics || request.quotes) &&
      !request.range &&
      !request.history)
      ? null
      : request.history
        ? { kind: "history", ...request.history }
        : { kind: "range", range: request.range ?? "1Y" };

  const until = Date.now() + FETCH_BUDGET_MS;
  const extraLoad = loadExtra(symbols, request, { until, progress });
  // Awaited after the prices: a failure in between must not go unhandled.
  extraLoad.catch(() => undefined);
  const bars: Record<string, Bar[]> = {};
  const quoteMap: Record<string, Quote> = {};
  const missing = new Set<string>();

  if (barRequest) {
    let done = 0;
    const skipped = await forEachLimited(symbols, until, async (symbol) => {
      progress?.(`Loaded prices of ${done++} of ${symbols.length} symbols`);
      try {
        bars[symbol] = await fetchBars(symbol, barRequest);
      } catch {
        missing.add(symbol);
      }
    });
    for (const symbol of skipped) missing.add(symbol);
    const total = Object.values(bars).reduce(
      (sum, list) => sum + list.length,
      0,
    );
    if (total > MAX_BARS)
      throw new Error(
        `${total.toLocaleString("en-US")} bars exceed the ${MAX_BARS.toLocaleString("en-US")} limit. Use fewer symbols, a shorter range, or interval "1wk".`,
      );
  }

  if (request.quotes && symbols.length > 0) {
    const stale: string[] = [];
    const cachedQuotes = await Promise.all(
      symbols.map((symbol) => cacheGet(`quote:v1:${symbol}`, quoteSchema)),
    );
    symbols.forEach((symbol, index) => {
      const hit = cachedQuotes[index];
      if (hit) quoteMap[symbol] = hit;
      else stale.push(symbol);
    });
    if (stale.length > 0)
      for (const quote of await quotes(stale)) {
        await cacheSet(`quote:v1:${quote.symbol}`, quote, QUOTE_TTL_MS);
        quoteMap[quote.symbol] = quote;
      }
    for (const symbol of symbols)
      if (!quoteMap[symbol] && !(barRequest && bars[symbol]))
        missing.add(symbol);
  }

  const extra = await extraLoad;
  const latest = Math.max(
    0,
    ...Object.values(bars).map((list) => list[list.length - 1].time),
    ...Object.values(quoteMap).map((quote) => quote.time),
  );
  return {
    symbols: symbols.length,
    missing: [...missing],
    missingFundamentals: extra.missingFundamentals,
    missingMacro: extra.missingMacro,
    payload: {
      bars,
      quotes: quoteMap,
      missing: [...missing],
      fundamentals: extra.fundamentals,
      missingFundamentals: extra.missingFundamentals,
      metrics: extra.metrics,
      macro: extra.macro,
      missingMacro: extra.missingMacro,
      fearGreed: extra.fearGreed,
      portfolio: request.portfolioData ?? null,
      asOf: isoTime(latest) ?? new Date().toISOString(),
    },
  };
}

const description = `Run JavaScript in an isolated sandbox over live market data to calculate anything the other tools do not give directly: custom formulas, indicators, screens, breadth or statistics across a universe, backtests, correlations, any algorithm. The server fetches the data you declare first, then runs your code; there is no network, filesystem or require inside the code.

Input: description (one line, shown to the user), data (what to fetch), code (a function BODY: it receives the frozen objects data and ta, and must return a JSON-serialisable value; synchronous; no await).
data: { symbols?: string[], universe?: "S&P 500" | ..., range?: 1D|5D|1M|3M|6M|YTD|1Y|2Y|5Y|10Y|MAX, history?: { years, interval: 1d|1wk|1mo }, quotes?: boolean, portfolio?: boolean, metrics?: boolean, fundamentals?: { concepts: string[], frequency?: "annual"|"quarterly"|"all", since?: year }, macro?: { series: string[], from?: "YYYY-MM-DD" }, fearGreed?: boolean }. Up to ${MAX_SYMBOLS} symbols and ${MAX_BARS / 1000}k bars in total. Give no data at all for a pure formula. Bars are loaded by default, but skipped when only quotes, metrics or fundamentals are asked for without range or history. Range 1Y daily bars are enough for 50 and 200-day averages; use history for longer lookbacks (adjusted for splits and dividends).
In code: data.bars[symbol] = [{ time (unix seconds), open, high, low, close, volume|null }] oldest first; data.quotes[symbol] = { symbol, name, currency, price, previous, change, percent, open, high, low, yearHigh, yearLow, volume, cap, time }; data.missing = symbols that failed to load (exclude them from denominators and say how many); data.asOf.
Fundamentals (SEC XBRL, US SEC registrants only; needs symbols or a universe): data.fundamentals[symbol][concept] = [{ end, start?, value, fy, fp, form, unit, period }] oldest first, one entry per fiscal period (restatements: the latest filing wins), unit USD, USD/shares or shares. period: "FY" annual flow (~12 months), "Q" single-quarter flow (~3 months), "YTD" cumulative 6/9-month flow, "instant" balance-sheet or point-in-time value (fp FY or Q1..Q3). Q4 is not reported on its own: derive it as FY minus the 9-month YTD, and TTM as latest FY + current YTD - prior-year YTD. frequency "annual" keeps FY and fiscal-year-end instants; "quarterly" keeps Q and all instants; "all" (default) keeps everything. Up to 12 concepts per request; concept is an alias (case-insensitive: revenue, costOfRevenue, grossProfit, operatingIncome, netIncome, eps, epsBasic, dilutedShares, basicShares, sharesOutstanding, operatingCashFlow, capex, depreciation, shareBasedCompensation, rnd, sga, interestExpense, incomeTax, dividendsPaid, buybacks, cash, assets, currentAssets, liabilities, currentLiabilities, equity, longTermDebt, inventory, receivables; each merges the tags companies switch between over time) or any raw XBRL tag such as PaymentsToAcquirePropertyPlantAndEquipment. The result is keyed by the concept string you passed. A concept a company never reported is []. data.missingFundamentals = symbols with no SEC filings or that did not load in time (non-US listings, indices, ETFs; retry if many are listed). Total cap 400k data points: for a universe pick few concepts, frequency "annual" and since.
Metrics (metrics: true): data.metrics[symbol] = ready-made fundamentals over the trailing twelve months from SEC filings, about 3,000 US stocks above $300M; all of them when no symbols or universe are given. Always prefer this to fundamentals for screens and comparisons: it is instant. Percent: revenueGrowth, revenueGrowthQuarter (year over year), revenueCagr3y, epsGrowth, grossMargin, operatingMargin, operatingMarginChange (points), netMargin, fcfMargin, returnOnEquity, returnOnAssets, returnOnCapital, researchToRevenue, stockCompToRevenue, shareCountChange. Times: debtToEquity, currentRatio, interestCoverage. Money in currency: revenue, netIncome, fcf, netDebt, shareholderReturns. Also asOf (period end) and basis (TTM or FY). null means the company does not report that line (banks and insurers have no operating income): never treat it as zero, and say how many were left out.
Macro (any FRED series id): data.macro[ID] = [{ date: "YYYY-MM-DD", value }] oldest first, missing values dropped; data.missingMacro = ids that failed. Up to 20 series; use from to shorten daily series.
Portfolio (portfolio: true): data.portfolio = [{ id, name, broker (true when synced from a broker), targets ({ SYMBOL: percent of the book }, the saved model weights, may be empty), positions: [{ symbol, currency, quantity, cost (total, in currency), realized }] (long), shorts: the same shape with negative quantity and cost }], open positions only, with data.quotes filled for every held symbol. Weights are only meaningful within one currency. A drift signal: value each position at data.quotes[symbol].price, compare quantity × price / book value × 100 with targets[symbol].
Fear & Greed (fearGreed: true): data.fearGreed = { score, band (extremeFear|fear|neutral|greed|extremeGreed), rating, updatedAt, stale, previous: { close, week, month, year }, indicators: [{ key (momentum|strength|breadth|putCall|junkBond|volatility|safeHaven), score, raw }], history: [{ date, score }] (last 400 trading days, oldest first) }, or null when CNN could not be reached. A signal on it: return { trigger: data.fearGreed.score < 25, value: data.fearGreed.score }.
ta (series are arrays of number|null aligned to the input; "bars" means data.bars[symbol]):
- ta.sma(values, n) ema wilder(=rma) stdev(values, n) -> series; ta.highest(values, n) lowest -> series
- ta.rsi(closes, n=14) -> series; ta.macd(closes, fast=12, slow=26, signal=9) -> { line, signal, histogram }; ta.bollinger(closes, n=20, width=2) -> { mid, upper, lower }
- ta.stochastic(bars, n=14, smoothK=3, d=3) -> { k, d }; ta.williams(bars, n) cci(bars, n=20) mfi(bars, n) obv(bars) vwap(bars) psar(bars, step, max) trueRange(bars) atr(bars, n=14) -> series; ta.adx(bars, n=14); ta.ichimoku(bars) -> { conversion, base, spanA, spanB }; ta.heikinAshi(bars) -> bars
- ta.returns(closes) -> simple returns (length-1); ta.drawdowns(closes) -> % from peak; ta.rollingVolatility(bars, window) -> [{ time, value }] annualised; ta.regression(bars, benchmarkBars, step=1) -> { beta, alpha, r2, correlation, ... } | null; ta.rollingBeta(bars, benchmarkBars, window) -> [{ time, beta, correlation }]; ta.correlationMatrix([{ symbol, bars }]) ; ta.backtest(bars, { kind: smaCross|rsi|breakout|momentum|hold, fast, slow, lower, upper, shorts, costBps }) -> { equity, trades, stats }
- stats on plain arrays: ta.sum mean median percentile(values, p0to100) std zscore(values) pctChange(values, n=1) last(values)
Use ta.last(series) for the latest value. Slice or aggregate before returning: a result over ${sandboxLimits.outputChars / 1000} KB is rejected, and the run is limited to ${sandboxLimits.deadlineMs / 1000} s and ${sandboxLimits.memoryBytes / 1024 / 1024} MB.
Charts: return series for createChart's inline form, e.g. { series: [{ name: "% above 50-day SMA", points: [{ x: "2026-03-02", y: 61.2 }] }] } with ISO date x (new Date(bar.time * 1000).toISOString().slice(0, 10)), finite or null y, at most 6 series and 400 points each (downsample first), then call createChart with kind line/area, x: { type: "time" }, those series, source "Yahoo Finance" and asOf.
If the result is { error }, read the message and line number, fix the code, and retry.`;

export const computeExecutionSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    json: z.string(),
    asOf: z.string(),
    symbols: z.number(),
    priced: z.array(z.string()),
    missing: z.array(z.string()),
    missingFundamentals: z.array(z.string()),
    missingMacro: z.array(z.string()),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type ComputeExecution = z.infer<typeof computeExecutionSchema>;

export type ComputeRun =
  | {
      ok: true;
      result: z.infer<ReturnType<typeof z.json>>;
      asOf: string;
      symbols: number;
      missing: string[];
    }
  | { ok: false; error: string };

function failure(error: unknown): { ok: false; error: string } {
  if (error instanceof z.ZodError)
    return {
      ok: false,
      error: error.issues
        .slice(0, 3)
        .map((issue) =>
          [issue.path.join("."), issue.message].filter(Boolean).join(": "),
        )
        .join("; "),
    };
  return {
    ok: false,
    error:
      error instanceof Error && error.message.length < 300
        ? error.message
        : "The computation failed.",
  };
}

let sandboxRunner: typeof runSandbox = runSandbox;
/** The worker runs scripts on a thread, so a heavy one cannot stall its queue. */
export function setSandboxRunner(runner: typeof runSandbox) {
  sandboxRunner = runner;
}

/** Loads the declared data and runs the script in this process. */
export async function executeCompute(
  request: unknown,
  code: string,
  progress?: (note: string) => void,
): Promise<ComputeExecution> {
  try {
    const loaded = await loadData(dataRequest.parse(request ?? {}), progress);
    progress?.("Running the calculation");
    const outcome = await sandboxRunner(code, JSON.stringify(loaded.payload));
    if (!outcome.ok) return outcome;
    return {
      ok: true,
      json: outcome.json,
      asOf: loaded.payload.asOf,
      symbols: loaded.symbols,
      priced: [
        ...Object.keys(loaded.payload.bars),
        ...Object.keys(loaded.payload.quotes),
      ],
      missing: loaded.missing,
      missingFundamentals: loaded.missingFundamentals,
      missingMacro: loaded.missingMacro,
    };
  } catch (error) {
    return failure(error);
  }
}

const computeRequestJson = (request: unknown) =>
  z.json().parse(JSON.parse(JSON.stringify(request ?? {})));

/** On the worker when one runs (queued per user), otherwise in this process. */
async function dispatchCompute(
  request: unknown,
  code: string,
  userId: string | undefined,
): Promise<ComputeExecution> {
  if (!userId || !jobsEnabled()) return executeCompute(request, code);
  try {
    return await runJob(
      "compute",
      { request: computeRequestJson(request), code },
      {
        userId,
        timeoutMs: computeJobTimeoutMs,
        result: computeExecutionSchema,
      },
    );
  } catch (error) {
    return failure(error);
  }
}

/** Fetches the declared data and runs the script once; failures come back as `{ ok: false }`. */
export async function runCompute(
  request: unknown,
  code: string,
  userId?: string,
): Promise<ComputeRun> {
  let resolved: unknown;
  try {
    resolved = await withPortfolio(request, userId);
  } catch (error) {
    return failure(error);
  }
  const outcome = await dispatchCompute(resolved, code, userId);
  if (!outcome.ok) return outcome;
  try {
    return {
      ok: true,
      result: z.json().parse(JSON.parse(outcome.json)),
      asOf: outcome.asOf,
      symbols: outcome.symbols,
      missing: outcome.missing,
    };
  } catch (error) {
    return failure(error);
  }
}

export function computeTools({ user }: { user: Identity }) {
  return {
    compute: tool({
      description,
      inputSchema: z.object({
        description: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe("One line: what is being computed"),
        data: dataRequest.optional(),
        code: z.string().min(1).max(20_000),
      }),
      execute: ({ description, data, code }) =>
        attempt(async () => {
          const started = Date.now();
          const request = dataRequest.parse(data ?? {});
          const outcome = await dispatchCompute(request, code, user.id);
          if (!outcome.ok) return { error: outcome.error };
          const usesBars = request.quotes || outcome.priced.length > 0;
          const sources = [
            ...(usesBars ||
            (!request.fundamentals &&
              !request.metrics &&
              !request.macro &&
              !request.fearGreed)
              ? [marketSource(outcome.priced)]
              : []),
            ...(request.fundamentals || request.metrics
              ? ["SEC EDGAR XBRL"]
              : []),
            ...(request.macro ? ["FRED"] : []),
            ...(request.fearGreed ? ["CNN Fear & Greed"] : []),
          ];
          return {
            description,
            result: z.json().parse(JSON.parse(outcome.json)),
            asOf: outcome.asOf,
            source: sources.join("; "),
            symbols: outcome.symbols,
            missing: outcome.missing.slice(0, MAX_MISSING_LISTED),
            missingCount: outcome.missing.length,
            missingFundamentals: outcome.missingFundamentals.slice(
              0,
              MAX_MISSING_LISTED,
            ),
            missingMacro: outcome.missingMacro,
            ms: Date.now() - started,
          };
        }, "The computation failed."),
    }),
  };
}
