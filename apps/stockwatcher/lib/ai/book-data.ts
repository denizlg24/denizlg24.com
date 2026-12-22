import "server-only";
import { sp500Sectors } from "@/lib/benchmark-sectors";
import { unitFactor } from "@/lib/fx-rates";
import { holdingProfiles } from "@/lib/holding-profiles";
import { quotes } from "@/lib/market";
import type { Workspace } from "@/lib/models";
import { exposureOf } from "@/lib/portfolio";
import {
  activeWeights,
  attribution,
  catalysts,
  concentration,
  exposures,
  type Holding,
  harmonicPE,
  holdingsAfter,
  posture,
  rebalance,
  scaleProfile,
  weighted,
} from "@/lib/portfolio-analytics";
import { portfolioSnapshot } from "./data";

const round = (value: number | null | undefined, digits = 2) =>
  value == null ? null : Number(value.toFixed(digits));

/** The book's largest currency as analysable holdings, and what is left out. */
async function bookHoldings(workspace: Workspace, bookId?: string) {
  const snapshot = await portfolioSnapshot(workspace, bookId);
  const byCurrency = new Map<string, Holding[]>();
  const units = new Map<string, number>();
  for (const position of snapshot.positions) {
    if (
      position.marketValue == null ||
      position.price == null ||
      position.quantity == null
    )
      continue;
    units.set(
      position.symbol,
      unitFactor(position.quoteCurrency, position.currency) ?? 1,
    );
    byCurrency.set(position.currency, [
      ...(byCurrency.get(position.currency) ?? []),
      {
        symbol: position.symbol,
        quantity: position.quantity,
        price: position.price,
        marketValue: position.marketValue,
        dayChange: position.dayChange,
      },
    ]);
  }
  const ranked = [...byCurrency.entries()].sort(
    (a, b) =>
      exposureOf(b[1].map((item) => item.marketValue)).gross -
      exposureOf(a[1].map((item) => item.marketValue)).gross,
  );
  const [main] = ranked;
  if (!main) throw new Error("There are no priced open positions to analyse.");
  const quoted = snapshot.positions
    .map((position) => position.quoteTime)
    .filter((time): time is string => Boolean(time))
    .sort();
  return {
    units,
    priceSource: snapshot.source,
    pricesAsOf: quoted.at(-1) ?? snapshot.asOf,
    currency: main[0],
    holdings: main[1],
    excluded: ranked
      .slice(1)
      .map(([currency, items]) => ({ currency, positions: items.length })),
  };
}

export async function portfolioAnalytics(
  workspace: Workspace,
  input: { bookId?: string; days?: number },
) {
  const { currency, holdings, excluded, priceSource, pricesAsOf, units } =
    await bookHoldings(workspace, input.bookId);
  const [raw, benchmark] = await Promise.all([
    holdingProfiles(holdings.map((item) => item.symbol)),
    sp500Sectors().catch(() => null),
  ]);
  const profiles = new Map(
    [...raw].map(([symbol, profile]) => [
      symbol,
      scaleProfile(profile, units.get(symbol) ?? 1),
    ]),
  );
  const nav = holdings.reduce((sum, item) => sum + item.marketValue, 0);
  const exposure = exposureOf(holdings.map((item) => item.marketValue));
  const { gross } = exposure;
  const shape = concentration(holdings);
  const beta = weighted(holdings, (symbol) => profiles.get(symbol)?.beta);
  const dividend = weighted(
    holdings,
    (symbol) => profiles.get(symbol)?.dividendYield,
  );
  const day = attribution(holdings);
  const trend = posture(holdings, profiles);
  const today = new Date().toISOString().slice(0, 10);
  const bucket = (key: Parameters<typeof exposures>[2]) =>
    exposures(holdings, profiles, key).map((item) => ({
      name: item.key,
      weightPercent: round(item.weight),
      netPercent: round(item.net),
      value: round(item.value),
      symbols: item.symbols,
    }));
  return {
    currency,
    marketValue: round(nav),
    grossAndNet: {
      long: round(exposure.long),
      short: round(exposure.short),
      gross: round(exposure.gross),
      net: round(exposure.net),
      note: "Weights, beta and yield are per unit of gross exposure; bucket weightPercent counts longs and shorts alike while netPercent subtracts shorts; shorts carry negative beta and income.",
    },
    shortPositions: holdings
      .filter((item) => item.quantity < 0)
      .map((item) => item.symbol),
    positions: holdings.length,
    excludedCurrencies: excluded,
    concentration: {
      largest: shape.largest && {
        symbol: shape.largest.symbol,
        weightPercent: round(shape.largest.weight),
      },
      top5Percent: round(shape.top5),
      top10Percent: round(shape.top10),
      effectivePositions: round(shape.effective, 1),
      hhi: round(shape.hhi, 0),
    },
    beta: {
      value: round(beta.value),
      coveragePercent: round(beta.coverage, 0),
    },
    forwardPE: round(harmonicPE(holdings, profiles), 1),
    dividendYieldPercent:
      dividend.value == null ? null : round(dividend.value * 100),
    estimatedAnnualIncome:
      dividend.value == null
        ? null
        : round(gross * dividend.value * (dividend.coverage / 100)),
    activeSectorWeightsVsSp500: benchmark
      ? {
          asOf: benchmark.asOf,
          sectors: activeWeights(
            exposures(holdings, profiles, "sector"),
            benchmark.weights,
          ).map((row) => ({
            sector: row.sector,
            bookPercent: round(row.book),
            sp500Percent: round(row.benchmark),
            activePoints: round(row.active),
          })),
        }
      : null,
    exposure: {
      sector: bucket("sector"),
      country: bucket("country"),
      assetClass: bucket("asset"),
      size: bucket("size"),
    },
    todayAttribution: {
      totalBps: round(day.totalBps, 1),
      positions: day.rows.map((row) => ({
        symbol: row.symbol,
        bps: round(row.bps, 1),
        dayChange: round(row.dayChange),
      })),
    },
    posture: {
      aboveSma50Percent: round(trend.above50, 0),
      aboveSma200Percent: round(trend.above200, 0),
      near52WeekHigh: trend.nearHigh,
      near52WeekLow: trend.nearLow,
      stretchedVsSma200: trend.extended.map((item) => ({
        symbol: item.symbol,
        gapPercent: round(item.gap, 1),
      })),
    },
    catalysts: catalysts(holdings, profiles, today, input.days ?? 45).map(
      (item) => ({ ...item, weight: round(item.weight) }),
    ),
    source:
      "Yahoo Finance quotes; company profiles, statistics and earnings calendars from the markets relay",
    asOf: new Date().toISOString(),
  };
}

export async function rebalancePlan(
  workspace: Workspace,
  input: {
    bookId?: string;
    targets?: Record<string, number>;
    scheme?: "equal" | "current";
    cash?: number;
    wholeShares?: boolean;
    minTradePercent?: number;
  },
) {
  const book = input.bookId
    ? workspace.books.find((item) => item.id === input.bookId)
    : workspace.books[0];
  if (input.bookId && !book) throw new Error("That portfolio does not exist.");
  const { currency, holdings, excluded, priceSource, pricesAsOf } =
    await bookHoldings(workspace, book?.id);
  const longs = holdings.filter((item) => item.quantity > 0);
  const nav = longs.reduce((sum, item) => sum + item.marketValue, 0);
  const targets =
    input.targets ??
    (input.scheme === "equal"
      ? Object.fromEntries(
          longs.map((item) => [item.symbol, 100 / longs.length]),
        )
      : input.scheme === "current"
        ? Object.fromEntries(
            longs.map((item) => [item.symbol, (item.marketValue / nav) * 100]),
          )
        : (book?.targets ?? {}));
  if (!Object.keys(targets).length)
    throw new Error(
      "No targets: pass targets, a scheme, or save target weights on the portfolio's Rebalance tab.",
    );
  const extra = Object.keys(targets).filter(
    (symbol) => !holdings.some((item) => item.symbol === symbol),
  );
  const extraQuotes = extra.length ? await quotes(extra).catch(() => []) : [];
  const prices = new Map(
    extraQuotes
      .filter((quote) => quote.currency === currency)
      .map((quote) => [quote.symbol, quote.price]),
  );
  const plan = rebalance(
    holdings,
    targets,
    prices,
    input.cash ?? 0,
    input.wholeShares ?? true,
    input.minTradePercent ?? 0.25,
  );
  const after = holdingsAfter(plan);
  const profiles = await holdingProfiles([
    ...holdings.map((item) => item.symbol),
    ...extra,
  ]);
  const betaOf = (items: Holding[]) =>
    round(weighted(items, (symbol) => profiles.get(symbol)?.beta).value);
  return {
    book: book ? { id: book.id, name: book.name } : null,
    currency,
    targetsFrom: input.targets
      ? "input"
      : input.scheme
        ? input.scheme
        : "saved targets",
    targetSumPercent: round(plan.targetSum),
    orders: plan.orders
      .filter((order) => Math.abs(order.delta) > 1e-9)
      .map((order) => ({
        symbol: order.symbol,
        side: order.delta > 0 ? "buy" : "sell",
        quantity: round(Math.abs(order.delta), 6),
        price: round(order.price, 4),
        notional: round(Math.abs(order.value)),
        currentWeightPercent: round(order.currentWeight),
        targetWeightPercent: round(order.targetWeight),
        postWeightPercent: round(order.postWeight),
      })),
    unpriced: extra.filter((symbol) => !prices.has(symbol)),
    buys: round(plan.buys),
    sells: round(plan.sells),
    turnoverPercent: round(plan.turnover),
    cashLeft: round(plan.cashLeft),
    shortPositionsLeftOut: plan.shorts,
    impact: {
      beta: { before: betaOf(longs), after: betaOf(after) },
      effectivePositions: {
        before: round(concentration(longs).effective, 1),
        after: round(concentration(after).effective, 1),
      },
      top5Percent: {
        before: round(concentration(longs).top5),
        after: round(concentration(after).top5),
      },
    },
    excludedCurrencies: excluded,
    unfunded: plan.unfunded,
    source: `${priceSource} last quotes`,
    asOf: pricesAsOf,
    note: "A plan only: nothing is traded or recorded. Prices are last quotes; unfunded means the withdrawal exceeds the book and no orders were planned.",
  };
}
