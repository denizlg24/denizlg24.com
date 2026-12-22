import "server-only";
import { tool } from "ai";
import { z } from "zod";
import type { EtfFlows } from "@/lib/alt/market/finviz-types";
import { AltUnavailable } from "@/lib/alt/types";
import {
  type BetaConfig,
  betaConfigSchema,
  betaIntervalLabels,
  betaIntervals,
  defaultBetaConfig,
  THIN_BETA_OBSERVATIONS,
} from "@/lib/beta-config";
import {
  asynchronous,
  type BetaEstimate,
  benchmarkStudy,
  rollingEstimates,
  sessionBars,
} from "@/lib/beta-study";
import { type Identity, readWorkspace } from "@/lib/db";
import { ratingGrade } from "@/lib/debt-ratings";
import {
  assetsBefore,
  dailyFlows,
  flowHeadlines,
  flowRanges,
  flowUnits,
  monthlyFlows,
  rangeStart,
} from "@/lib/fund-flows";
import { history } from "@/lib/market";
import { updateWorkspace } from "@/lib/memory";
import { mapLimit } from "@/lib/pool";
import { debtRatings, fundCredit } from "@/lib/rating-lookup";
import { relayDataset } from "@/lib/relay-datasets";
import {
  aggregateVolume,
  hasVolume,
  volumePeriods,
  volumeSummary,
} from "@/lib/volume";
import { attempt, round, ticker } from "./shared";

const MAX_PERIODS = 40;
const isoDay = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 10);
const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

const betaOptions = {
  benchmarks: z
    .array(ticker)
    .min(1)
    .max(4)
    .optional()
    .describe("Yahoo symbols, e.g. ^GSPC, ^NDX, XLE"),
  interval: z
    .enum(betaIntervals)
    .optional()
    .describe("Span of each return, in trading days for 15d/30d/60d"),
  years: z.number().int().min(1).max(20).optional(),
  windows: betaConfigSchema.shape.windows
    .unwrap()
    .optional()
    .describe("Rolling windows, counted in returns of `interval`"),
  adjusted: z
    .boolean()
    .optional()
    .describe("Chart Blume-adjusted beta (0.67 × raw + 0.33)"),
};

/** The saved study with only the passed fields replaced. */
const withPatch = (saved: BetaConfig, patch: Partial<BetaConfig>) =>
  betaConfigSchema.parse({
    ...saved,
    ...Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ),
  });

const estimate = (value: BetaEstimate | null) =>
  value && {
    beta: round(value.beta, 3),
    adjustedBeta: round(value.adjustedBeta, 3),
    range95: [round(value.low, 3), round(value.high, 3)],
    rSquared: round(value.r2, 3),
    correlation: round(value.correlation, 3),
    alphaAnnualPercent: round(value.alpha, 2),
    standardError: round(value.standardError, 4),
    residualVolatilityPercent: round(value.residualVolatility, 1),
    observations: value.observations,
    from: isoDay(value.from),
    to: isoDay(value.to),
  };

async function betaStudy(symbol: string, config: BetaConfig) {
  const benchmarks = [...new Set(config.benchmarks)].filter(
    (item) => item !== symbol,
  );
  if (!benchmarks.length)
    throw new Error("Choose a benchmark other than the security itself.");
  const [security, ...others] = await Promise.all([
    history(symbol, config.years, "1d"),
    ...benchmarks.map((item) =>
      history(item, config.years, "1d").catch(() => null),
    ),
  ]);
  if (!security.points.length)
    throw new Error(`No price history for ${symbol}.`);
  const warnings: string[] = [];
  const results = benchmarks.flatMap((benchmark, i) => {
    const points = others[i]?.points ?? [];
    if (!points.length) {
      warnings.push(`No price history for ${benchmark}.`);
      return [];
    }
    const study = benchmarkStudy(
      security.points,
      { symbol: benchmark, points },
      config,
    );
    if (study.returns.length < THIN_BETA_OBSERVATIONS)
      warnings.push(
        `Only ${study.returns.length} non-overlapping ${betaIntervalLabels[config.interval].toLowerCase()} returns against ${benchmark}: quote the range, not just the beta.`,
      );
    if (config.interval === "1d" && asynchronous(security.points, points))
      warnings.push(
        `${symbol} and ${benchmark} trade at different hours, so daily beta reads low; weekly is safer.`,
      );
    return [
      {
        benchmark,
        fullHistory: estimate(study.full),
        latestWindows: study.windows.map((item) => {
          const rolling = rollingEstimates(
            study.returns,
            item.window,
            config.adjusted,
          );
          const betas = rolling.map((point) => point.beta);
          const step = Math.max(1, Math.ceil(rolling.length / 12));
          return {
            window: item.window,
            estimate: estimate(item.estimate),
            rolling: betas.length
              ? {
                  adjusted: config.adjusted,
                  lowest: round(
                    betas.reduce((a, b) => Math.min(a, b)),
                    3,
                  ),
                  highest: round(
                    betas.reduce((a, b) => Math.max(a, b)),
                    3,
                  ),
                  samples: rolling
                    .filter((_, k) => (rolling.length - 1 - k) % step === 0)
                    .map((point) => ({
                      date: isoDay(point.time),
                      beta: round(point.beta, 3),
                    })),
                }
              : null,
          };
        }),
        benchmarkRose: {
          observations: study.upObservations,
          beta: round(study.up?.beta, 3),
        },
        benchmarkFell: {
          observations: study.downObservations,
          beta: round(study.down?.beta, 3),
        },
        byInterval: study.byInterval.map((item) => ({
          interval: item.interval,
          observations: item.observations,
          beta: round(item.estimate?.beta, 3),
          adjustedBeta: round(item.estimate?.adjustedBeta, 3),
          range95: item.estimate && [
            round(item.estimate.low, 3),
            round(item.estimate.high, 3),
          ],
        })),
      },
    ];
  });
  if (!results.length) throw new Error(warnings.join(" "));
  return {
    symbol,
    interval: config.interval,
    years: config.years,
    results,
    warnings,
    method:
      "Least squares on dividend- and split-adjusted closes over non-overlapping returns on dates both traded; no beta under 12 returns.",
    source: "Yahoo Finance history",
  };
}

async function debtRating(symbol: string) {
  const issuer = await debtRatings(symbol).catch((error: unknown) => {
    if (error instanceof AltUnavailable && !error.transient) return null;
    throw error;
  });
  const known =
    issuer &&
    (issuer.data.latest.length > 0 ||
      issuer.data.history.length > 0 ||
      issuer.data.synthetic);
  if (!known) {
    const fund = await fundCredit(symbol).catch(() => null);
    if (fund?.kind === "fund")
      return {
        symbol,
        kind: "bond fund",
        averageRating: fund.average,
        investmentGradePercent: round(fund.investmentGrade * 100, 1),
        durationYears: round(fund.duration, 2),
        source:
          "Average computed from Yahoo Finance fund holdings, not an agency rating",
      };
  }
  if (!issuer) return { symbol, rating: null, note: "No issuer rating known." };
  const { data } = issuer;
  return {
    symbol,
    kind: "issuer",
    agencies: data.latest.map((item) => ({
      agency: item.agency,
      rating: item.rating,
      grade: ratingGrade(item.rating),
      outlook: item.outlook,
      statedInFilingOf: item.date,
      form: item.form,
      url: item.url,
      quote: clip(item.quote, 240),
    })),
    history: data.history
      .toSorted((a, b) => b.date.localeCompare(a.date))
      .slice(0, 8)
      .map((item) => `${item.date} ${item.agency} ${item.rating}`),
    estimateFromInterestCoverage: data.synthetic && {
      rating: data.synthetic.rating,
      grade: ratingGrade(data.synthetic.rating),
      interestCoverage: round(data.synthetic.interestCoverage, 2),
      spreadPercent: data.synthetic.spread,
      period: data.synthetic.period,
    },
    noEstimateBecause: data.synthetic ? null : data.syntheticNote,
    debt: {
      total: round(data.debt.total, 0),
      net: round(data.debt.net, 0),
      toEbitda: round(data.debt.toEbitda, 2),
      toEquity: round(data.debt.toEquity, 2),
      currency: data.debt.currency,
    },
    source: issuer.source,
    stale: issuer.stale,
  };
}

export function researchTools({ user }: { user: Identity }) {
  return {
    getBetaStudy: tool({
      description:
        "Beta of a security against up to four benchmarks, as in the BETA function: beta, Blume-adjusted beta, 95% range, R², correlation, annualised alpha, standard error and observations over the whole history and the latest rolling windows, a sampled rolling series, up- and down-market beta, and beta by return interval (daily, weekly, 15, 30, 60 days). Fields you leave out use the user's saved beta defaults. Report warnings and the observation count.",
      inputSchema: z.object({ symbol: ticker, ...betaOptions }),
      execute: ({ symbol, ...patch }) =>
        attempt(async () => {
          const saved = (await readWorkspace(user.id)).data.settings.beta;
          return betaStudy(symbol, withPatch(saved, patch));
        }, "The beta study is unavailable."),
    }),
    setBetaDefaults: tool({
      description:
        "Save the defaults the BETA function opens with, for every security; only the fields you pass change. displays: rolling (rolling beta), scatter, table, residual (return beyond beta). band: 95% range on the rolling chart. reset: true returns to the standard study first.",
      inputSchema: z.object({
        ...betaOptions,
        displays: betaConfigSchema.shape.displays.unwrap().optional(),
        band: z.boolean().optional(),
        reset: z.boolean().optional(),
      }),
      execute: ({ reset, ...patch }) =>
        attempt(async () => {
          if (!reset && Object.values(patch).every((value) => value == null))
            throw new Error("Pass at least one setting to change.");
          const saved = await updateWorkspace(user.id, (workspace) => ({
            ...workspace,
            settings: {
              ...workspace.settings,
              beta: withPatch(
                reset ? defaultBetaConfig : workspace.settings.beta,
                patch,
              ),
            },
          }));
          const { beta } = saved.data.settings;
          return {
            workspaceChanged: true,
            summary: `Beta defaults: ${betaIntervalLabels[beta.interval].toLowerCase()} returns against ${beta.benchmarks.join(", ")}, ${beta.years}Y`,
            beta,
          };
        }, "The beta defaults could not be saved."),
    }),
    getDebtRating: tool({
      description:
        "Debt ratings of 1 to 10 issuers: S&P, Moody's and Fitch letters as last stated in the company's own SEC filings (with filing date, link and quote), a separate estimate from interest coverage, and leverage. Bond funds return the average quality of their holdings. Always give the filing date, say the agency may have changed it since, and call the estimate an estimate.",
      inputSchema: z.object({ symbols: z.array(ticker).min(1).max(10) }),
      execute: ({ symbols }) =>
        attempt(
          async () => ({
            ratings: await mapLimit(
              [...new Set(symbols)],
              4,
              async (symbol) => {
                const result = await attempt(
                  () => debtRating(symbol),
                  "Ratings are unavailable right now.",
                );
                return { symbol, ...result };
              },
            ),
          }),
          "Debt ratings are unavailable.",
        ),
    }),
    getEtfFlows: tool({
      description:
        "Money entering and leaving a US-listed ETF. source daily: net creations (change in shares × NAV), only for issuers that publish a daily share count. source monthly: gross inflow and outflow from SEC N-PORT, public about 60 days after quarter end. Returns headline net flows (1D to 1Y) and the newest periods, oldest first. Amounts in the fund's currency; null means not published.",
      inputSchema: z.object({
        symbol: ticker,
        source: z.enum(["daily", "monthly"]).optional(),
        aggregation: z
          .enum(flowUnits)
          .optional()
          .describe("day and week need daily data (default month)"),
        range: z.enum(flowRanges).optional().describe("Default 1Y"),
      }),
      execute: ({ symbol, source, aggregation = "month", range = "1Y" }) =>
        attempt(async () => {
          const result = await relayDataset<EtfFlows>("etf.flows", { symbol });
          const { data } = result;
          const hasDaily = data.daily.length > 0;
          const fine = aggregation === "day" || aggregation === "week";
          const use = source ?? (hasDaily ? "daily" : "monthly");
          if (use === "daily" && !hasDaily)
            throw new Error(
              `${symbol}'s issuer publishes no daily share count; use source monthly with month, quarter or year.`,
            );
          const last =
            use === "daily"
              ? data.daily
                  .map((row) => row.date)
                  .sort()
                  .at(-1)
              : data.monthly
                  .map((row) => row.month)
                  .sort()
                  .at(-1);
          if (!last)
            throw new Error(`No ${use} flows published for ${symbol}.`);
          const after = rangeStart(
            range,
            use === "daily" ? last : `${last}-28`,
          );
          const rows =
            use === "daily"
              ? dailyFlows(data.daily, aggregation, after).map((row) => ({
                  period: row.period,
                  net: round(row.flow, 0),
                  percentOfAssets: round(row.percentOfAssets, 3),
                  cumulative: round(row.cumulative, 0),
                  netAssets: round(row.netAssets, 0),
                }))
              : monthlyFlows(
                  data.monthly,
                  fine ? "month" : aggregation,
                  after,
                  assetsBefore(data.daily),
                ).map((row) => ({
                  period: row.period,
                  months: row.months,
                  inflow: round(row.inflow, 0),
                  outflow: round(row.outflow, 0),
                  reinvested: round(row.reinvested, 0),
                  net: round(row.net, 0),
                  percentOfAssets: round(row.percentOfAssets, 3),
                  cumulative: round(row.cumulative, 0),
                }));
          return {
            symbol,
            fund: data.fund,
            currency: data.currency,
            netAssets: round(data.netAssets, 0),
            headlines: flowHeadlines(data.daily, data.monthly).map((item) => ({
              window: item.window,
              net: round(item.net, 0),
              through: item.to,
              source: item.source,
            })),
            source: use,
            aggregation: use === "monthly" && fine ? "month" : aggregation,
            range,
            periods: rows.slice(-MAX_PERIODS),
            omittedOlderPeriods: Math.max(0, rows.length - MAX_PERIODS),
            publisher: use === "daily" ? data.dailySource : data.monthlySource,
            asOf: last,
            stale: result.stale,
          };
        }, "Fund flows are unavailable."),
    }),
    getVolumeTrends: tool({
      description:
        "Trading volume by day, week, month, quarter or year with its rate of change: percent against the period before and the same period a year earlier (a running period is compared over the same number of sessions), up- and down-day volume, plus trailing 1W, 1M, 3M and 1Y totals against the equal window before.",
      inputSchema: z.object({
        symbol: ticker,
        period: z.enum(volumePeriods).optional().describe("Default month"),
        count: z
          .number()
          .int()
          .min(1)
          .max(MAX_PERIODS)
          .optional()
          .describe("Newest periods to return (default 13)"),
      }),
      execute: ({ symbol, period = "month", count = 13 }) =>
        attempt(async () => {
          const spans = { day: 2, week: 3, month: 5, quarter: 12, year: 20 };
          const result = await history(symbol, spans[period], "1d");
          const bars = sessionBars(result.points);
          if (!hasVolume(bars))
            throw new Error(`No volume is reported for ${symbol}.`);
          return {
            symbol,
            period,
            unit: "shares or contracts",
            summary: volumeSummary(bars).map((item) => ({
              window: item.key,
              volume: item.volume,
              averagePerSession: round(item.average, 0),
              changePercent: round(item.change, 1),
              stillTrading: item.partial,
              through: item.through,
            })),
            periods: aggregateVolume(bars, period)
              .slice(-count)
              .map((row) => ({
                period: row.label,
                volume: row.volume,
                averagePerSession: round(row.average, 0),
                sessions: row.sessions,
                changePercent: round(row.change, 1),
                yearChangePercent: round(row.yearChange, 1),
                upVolume: row.up,
                downVolume: row.down,
                priceChangePercent: round(row.priceChange, 2),
                partial: row.partial,
              })),
            source: "Yahoo Finance history",
          };
        }, "Volume history is unavailable."),
    }),
  };
}
