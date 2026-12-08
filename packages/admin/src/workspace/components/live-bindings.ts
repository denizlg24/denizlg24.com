import type { Quote, QuotesResponse } from "@repo/markets/schemas";
import type { BrokerageOverview, ComponentBinding } from "@repo/schemas";
import { priceHoldings } from "@repo/utils/brokerage-pricing";

function isOverview(value: unknown): value is BrokerageOverview {
  return (
    typeof value === "object" &&
    value !== null &&
    "holdings" in value &&
    "totals" in value
  );
}

function isQuotes(value: unknown): value is QuotesResponse {
  return typeof value === "object" && value !== null && "quotes" in value;
}

/** Tickers to stream: every `quotes` binding's, plus each loaded brokerage holding's quote line. */
export function streamedTickers(
  bindings: ComponentBinding[],
  values: Record<string, unknown>,
): string[] {
  const tickers = new Set<string>();
  for (const binding of bindings) {
    if (binding.kind === "quotes") {
      for (const ticker of binding.tickers) tickers.add(ticker);
    } else if (binding.kind === "brokerage") {
      const overview = values[binding.name];
      if (!isOverview(overview)) continue;
      for (const holding of overview.holdings) {
        if (holding.quoteTicker) tickers.add(holding.quoteTicker.toUpperCase());
      }
    }
  }
  return [...tickers].sort();
}

function repriceOverview(
  overview: BrokerageOverview,
  live: Map<string, Quote>,
): BrokerageOverview {
  if (!overview.totals) return overview;
  const quotes = overview.holdings.flatMap((holding) => {
    const quote = holding.quoteTicker
      ? live.get(holding.quoteTicker.toUpperCase())
      : undefined;
    return quote ? [quote] : [];
  });
  if (quotes.length === 0) return overview;

  const priced = priceHoldings(overview.holdings, quotes, overview.totals.nav);
  if (priced.pricedAt === null) return overview;

  const nav = overview.totals.nav + priced.navDelta;
  const dayPnl = priced.dayPnl ?? overview.totals.dayPnl;
  const dayReturn =
    priced.dayPnl === null
      ? overview.totals.dayReturn
      : nav - priced.dayPnl !== 0
        ? priced.dayPnl / (nav - priced.dayPnl)
        : null;
  const pricedAt =
    overview.pricedAt &&
    Date.parse(overview.pricedAt) > Date.parse(priced.pricedAt)
      ? overview.pricedAt
      : priced.pricedAt;

  return {
    ...overview,
    pricedAt,
    totals: {
      ...overview.totals,
      nav,
      pnl: nav - overview.totals.netDeposits,
      dayPnl,
      dayReturn,
    },
    holdings: priced.holdings,
  };
}

/**
 * Lays streamed quotes over the loaded binding values: a `quotes` binding
 * takes each ticker's streamed quote where there is one, and a `brokerage`
 * binding has its holdings, NAV and day P&L repriced from them.
 */
export function applyLiveQuotes(
  bindings: ComponentBinding[],
  values: Record<string, unknown>,
  live: Map<string, Quote>,
): Record<string, unknown> {
  if (live.size === 0) return values;
  const next = { ...values };
  for (const binding of bindings) {
    const value = values[binding.name];
    if (binding.kind === "quotes" && isQuotes(value)) {
      const loaded = new Map(
        value.quotes.map((quote) => [quote.ticker, quote]),
      );
      next[binding.name] = {
        ...value,
        quotes: binding.tickers.flatMap((ticker) => {
          const quote = live.get(ticker) ?? loaded.get(ticker);
          return quote ? [quote] : [];
        }),
      };
    } else if (binding.kind === "brokerage" && isOverview(value)) {
      next[binding.name] = repriceOverview(value, live);
    }
  }
  return next;
}
