import { describe, expect, test } from "bun:test";
import { type Quote, quoteSchema } from "@repo/markets/schemas";
import {
  type BrokerageHolding,
  type BrokerageOverview,
  brokerageOverviewSchema,
  type ComponentBinding,
} from "@repo/schemas";
import { applyLiveQuotes, streamedTickers } from "./live-bindings";

const T1 = "2026-12-08T10:00:00.000Z";
const T2 = "2026-12-08T11:00:00.000Z";
const T3 = "2026-12-08T09:00:00.000Z";
const STATEMENT_TS = "2026-12-05T21:00:00.000Z";

function quote(
  ticker: string,
  last: number | null,
  prevClose: number | null,
  currency: string | null,
  ts: string,
): Quote {
  return {
    ticker,
    last,
    prevClose,
    open: null,
    high: null,
    low: null,
    volume: null,
    bid: null,
    ask: null,
    ts,
    source: "yahoo",
    currency,
  };
}

function holding(
  overrides: Partial<BrokerageHolding> &
    Pick<
      BrokerageHolding,
      | "symbol"
      | "currency"
      | "fxRateToBase"
      | "quantity"
      | "markPrice"
      | "costBasis"
    >,
): BrokerageHolding {
  const value = overrides.quantity * overrides.markPrice;
  const unrealizedPnl = value - overrides.costBasis;
  return {
    conid: `c-${overrides.symbol}`,
    description: overrides.symbol,
    listingExchange: "X",
    assetCategory: "STK",
    value,
    valueBase: value * overrides.fxRateToBase,
    costBasisPrice: overrides.costBasis / overrides.quantity,
    unrealizedPnl,
    unrealizedPnlBase: unrealizedPnl * overrides.fxRateToBase,
    percentOfNav: 0,
    dayChange: null,
    pricing: "statement",
    quotedAt: null,
    ...overrides,
  };
}

// EUR line, quoted in EUR: 10 × 100 = 1000 EUR, base 1000.
const VWCE = holding({
  symbol: "VWCE",
  quoteTicker: "VWCE.DE",
  currency: "EUR",
  fxRateToBase: 1,
  quantity: 10,
  markPrice: 100,
  costBasis: 900,
  percentOfNav: (1000 / 2100) * 100,
});
// GBP line quoted in pence: 100 × 0.70 = 70 GBP, base 84.
const VOD = holding({
  symbol: "VOD",
  quoteTicker: "VOD.L",
  quoteCurrency: "GBp",
  quoteScale: 100,
  currency: "GBP",
  fxRateToBase: 1.2,
  quantity: 100,
  markPrice: 0.7,
  costBasis: 60,
  percentOfNav: (84 / 2100) * 100,
});
// USD line: 5 × 200 = 1000 USD, base 900.
const AAPL = holding({
  symbol: "AAPL",
  quoteTicker: "AAPL",
  currency: "USD",
  fxRateToBase: 0.9,
  quantity: 5,
  markPrice: 200,
  costBasis: 800,
  percentOfNav: (900 / 2100) * 100,
});

// NAV 2100 = 1000 + 84 + 900 + 116 cash.
const OVERVIEW: BrokerageOverview = {
  account: { accountId: "U1", baseCurrency: "EUR" },
  sync: {},
  asOf: "2026-12-05",
  pricedAt: null,
  totals: {
    nav: 2100,
    cash: 116,
    netDeposits: 2000,
    pnl: 100,
    cumulativeReturn: 0.05,
    dayPnl: 10,
    dayReturn: 0.005,
    income: 0,
    commissions: 0,
  },
  holdings: [VWCE, AAPL, VOD],
  cash: [{ currency: "EUR", amount: 116, settled: 116 }],
  series: [],
  activity: [],
};

const LIVE_VWCE = quote("VWCE.DE", 110, 105, "EUR", T1);
const LIVE_VOD = quote("VOD.L", 75, 72, "GBp", T2);
const LIVE_AAPL = quote("AAPL", 210, 205, "USD", T3);

const BROKERAGE: ComponentBinding = { name: "account", kind: "brokerage" };

function liveMap(...quotes: Quote[]): Map<string, Quote> {
  return new Map(quotes.map((q) => [q.ticker, q]));
}

function repriced(
  overview: BrokerageOverview,
  live: Map<string, Quote>,
): BrokerageOverview {
  const out = applyLiveQuotes([BROKERAGE], { account: overview }, live);
  const parsed = brokerageOverviewSchema.safeParse(out.account);
  if (!parsed.success) throw new Error("result is not a brokerage overview");
  return parsed.data;
}

function find(overview: BrokerageOverview, symbol: string): BrokerageHolding {
  const found = overview.holdings.find((h) => h.symbol === symbol);
  if (!found) throw new Error(`no holding ${symbol}`);
  return found;
}

describe("fixtures", () => {
  test("the overview and quotes satisfy the wire schemas", () => {
    expect(brokerageOverviewSchema.safeParse(OVERVIEW).success).toBe(true);
    for (const q of [LIVE_VWCE, LIVE_VOD, LIVE_AAPL]) {
      expect(quoteSchema.safeParse(q).success).toBe(true);
    }
  });
});

describe("streamedTickers", () => {
  test("no bindings stream nothing", () => {
    expect(streamedTickers([], {})).toEqual([]);
  });

  test("a quotes binding streams its tickers, sorted", () => {
    expect(
      streamedTickers(
        [{ name: "w", kind: "quotes", tickers: ["SPY", "QQQ"] }],
        {},
      ),
    ).toEqual(["QQQ", "SPY"]);
  });

  test("tickers shared across quotes bindings appear once", () => {
    expect(
      streamedTickers(
        [
          { name: "a", kind: "quotes", tickers: ["SPY", "QQQ"] },
          { name: "b", kind: "quotes", tickers: ["QQQ", "AAPL"] },
        ],
        {},
      ),
    ).toEqual(["AAPL", "QQQ", "SPY"]);
  });

  test("a brokerage binding not yet loaded contributes nothing", () => {
    expect(streamedTickers([BROKERAGE], {})).toEqual([]);
  });

  test("a brokerage value that is not an overview contributes nothing", () => {
    expect(streamedTickers([BROKERAGE], { account: { foo: 1 } })).toEqual([]);
  });

  test("a loaded overview contributes each holding's quote ticker, uppercased", () => {
    const overview: BrokerageOverview = {
      ...OVERVIEW,
      holdings: [{ ...VWCE, quoteTicker: "vwce.de" }, VOD],
    };
    expect(streamedTickers([BROKERAGE], { account: overview })).toEqual([
      "VOD.L",
      "VWCE.DE",
    ]);
  });

  test("holdings without a quote ticker contribute nothing", () => {
    const { quoteTicker: _drop, ...bare } = AAPL;
    const overview: BrokerageOverview = { ...OVERVIEW, holdings: [bare, VOD] };
    expect(streamedTickers([BROKERAGE], { account: overview })).toEqual([
      "VOD.L",
    ]);
  });

  test("quotes and brokerage tickers merge into one sorted, de-duplicated list", () => {
    const overview: BrokerageOverview = {
      ...OVERVIEW,
      holdings: [{ ...VWCE, quoteTicker: "vwce.de" }, AAPL],
    };
    expect(
      streamedTickers(
        [
          { name: "w", kind: "quotes", tickers: ["SPY", "AAPL"] },
          BROKERAGE,
          { name: "data", kind: "json", value: ["ZZZ"] },
        ],
        { account: overview, w: { quotes: [], stale: false } },
      ),
    ).toEqual(["AAPL", "SPY", "VWCE.DE"]);
  });
});

describe("applyLiveQuotes: general", () => {
  test("an empty live map returns the values unchanged", () => {
    const values = {
      account: OVERVIEW,
      w: { quotes: [LIVE_AAPL], stale: false },
      data: [1, 2],
    };
    const out = applyLiveQuotes(
      [
        BROKERAGE,
        { name: "w", kind: "quotes", tickers: ["AAPL"] },
        { name: "data", kind: "json", value: [1, 2] },
      ],
      values,
      new Map(),
    );
    expect(out).toEqual(values);
  });

  test("values of other binding kinds pass through untouched", () => {
    const rows = { rows: [{ id: "1" }], total: 1 };
    const out = applyLiveQuotes(
      [
        { name: "data", kind: "json", value: { a: 1 } },
        {
          name: "people",
          kind: "collection",
          query: { collection: "contacts", filter: [], limit: 50 },
        },
      ],
      { data: { a: 1 }, people: rows },
      liveMap(LIVE_AAPL),
    );
    expect(out.data).toEqual({ a: 1 });
    expect(out.people).toEqual(rows);
  });
});

describe("applyLiveQuotes: quotes bindings", () => {
  const SPY_LOADED = quote("SPY", 600, 598, "USD", STATEMENT_TS);
  const QQQ_LOADED = quote("QQQ", 520, 515, "USD", STATEMENT_TS);
  const QQQ_LIVE = quote("QQQ", 525, 515, "USD", T1);
  const DIA_LIVE = quote("DIA", 440, 438, "USD", T2);

  test("one quote per ticker in binding order, live over loaded, unknown omitted", () => {
    const out = applyLiveQuotes(
      [{ name: "w", kind: "quotes", tickers: ["SPY", "QQQ", "DIA"] }],
      { w: { quotes: [QQQ_LOADED, SPY_LOADED], stale: true } },
      liveMap(QQQ_LIVE, LIVE_AAPL),
    );
    expect(out.w).toEqual({ quotes: [SPY_LOADED, QQQ_LIVE], stale: true });
  });

  test("a ticker only the live feed knows is included", () => {
    const out = applyLiveQuotes(
      [{ name: "w", kind: "quotes", tickers: ["DIA", "SPY"] }],
      { w: { quotes: [SPY_LOADED], stale: false } },
      liveMap(DIA_LIVE),
    );
    expect(out.w).toEqual({ quotes: [DIA_LIVE, SPY_LOADED], stale: false });
  });
});

describe("applyLiveQuotes: brokerage repricing", () => {
  const ALL = liveMap(LIVE_VWCE, LIVE_VOD, LIVE_AAPL);

  test("reprices an EUR holding from its live quote", () => {
    const h = find(repriced(OVERVIEW, ALL), "VWCE");
    expect(h.markPrice).toBeCloseTo(110, 9);
    expect(h.value).toBeCloseTo(1100, 9);
    expect(h.valueBase).toBeCloseTo(1100, 9);
    expect(h.unrealizedPnl).toBeCloseTo(200, 9);
    expect(h.unrealizedPnlBase).toBeCloseTo(200, 9);
    expect(h.pricing).toBe("live");
    expect(h.quotedAt).toBe(T1);
    expect(h.dayChange ?? Number.NaN).toBeCloseTo(110 / 105 - 1, 12);
  });

  test("divides a minor-unit quote by its scale and converts at the FX rate", () => {
    const h = find(repriced(OVERVIEW, ALL), "VOD");
    expect(h.markPrice).toBeCloseTo(0.75, 12);
    expect(h.value).toBeCloseTo(75, 9);
    expect(h.valueBase).toBeCloseTo(90, 9);
    expect(h.unrealizedPnl).toBeCloseTo(15, 9);
    expect(h.unrealizedPnlBase).toBeCloseTo(18, 9);
    expect(h.pricing).toBe("live");
    expect(h.quotedAt).toBe(T2);
    expect(h.dayChange ?? Number.NaN).toBeCloseTo(75 / 72 - 1, 12);
  });

  test("converts a USD holding to base", () => {
    const h = find(repriced(OVERVIEW, ALL), "AAPL");
    expect(h.markPrice).toBeCloseTo(210, 9);
    expect(h.value).toBeCloseTo(1050, 9);
    expect(h.valueBase).toBeCloseTo(945, 9);
    expect(h.unrealizedPnl).toBeCloseTo(250, 9);
    expect(h.unrealizedPnlBase).toBeCloseTo(225, 9);
  });

  test("moves NAV by the change in base value and recomputes P&L", () => {
    const out = repriced(OVERVIEW, ALL);
    // (1100 − 1000) + (90 − 84) + (945 − 900) = 151
    expect(out.totals?.nav ?? Number.NaN).toBeCloseTo(2251, 9);
    expect(out.totals?.pnl ?? Number.NaN).toBeCloseTo(251, 9);
    expect(out.totals?.netDeposits).toBe(2000);
    expect(out.totals?.cash).toBe(116);
  });

  test("recomputes day P&L when every holding is live with a previous close", () => {
    const out = repriced(OVERVIEW, ALL);
    // 10×(110−105)×1 + 100×(0.75−0.72)×1.2 + 5×(210−205)×0.9 = 50 + 3.6 + 22.5
    const dayPnl = 76.1;
    expect(out.totals?.dayPnl ?? Number.NaN).toBeCloseTo(dayPnl, 9);
    expect(out.totals?.dayReturn ?? Number.NaN).toBeCloseTo(
      dayPnl / (2251 - dayPnl),
      12,
    );
  });

  test("sorts holdings by base value and recomputes their share of NAV", () => {
    const out = repriced(OVERVIEW, ALL);
    expect(out.holdings.map((h) => h.symbol)).toEqual(["VWCE", "AAPL", "VOD"]);
    expect(find(out, "VWCE").percentOfNav).toBeCloseTo((1100 / 2251) * 100, 9);
    expect(find(out, "AAPL").percentOfNav).toBeCloseTo((945 / 2251) * 100, 9);
    expect(find(out, "VOD").percentOfNav).toBeCloseTo((90 / 2251) * 100, 9);
  });

  test("pricedAt becomes the newest repricing quote's time", () => {
    expect(repriced(OVERVIEW, ALL).pricedAt).toBe(T2);
  });

  test("pricedAt keeps the overview's own time when that is later", () => {
    const later = "2026-12-08T12:00:00.000Z";
    expect(
      repriced({ ...OVERVIEW, pricedAt: later }, liveMap(LIVE_VWCE)).pricedAt,
    ).toBe(later);
  });

  test("a partial repricing keeps the statement day P&L", () => {
    const out = repriced(OVERVIEW, liveMap(LIVE_VWCE));
    expect(out.totals?.nav ?? Number.NaN).toBeCloseTo(2200, 9);
    expect(out.totals?.pnl ?? Number.NaN).toBeCloseTo(200, 9);
    expect(out.totals?.dayPnl).toBe(10);
    expect(out.totals?.dayReturn).toBe(0.005);
    expect(out.pricedAt).toBe(T1);
  });

  test("a partial repricing leaves the other holdings' prices alone but re-shares them", () => {
    const out = repriced(OVERVIEW, liveMap(LIVE_VWCE));
    expect(out.holdings.map((h) => h.symbol)).toEqual(["VWCE", "AAPL", "VOD"]);
    const aapl = find(out, "AAPL");
    expect(aapl.markPrice).toBe(200);
    expect(aapl.valueBase).toBe(900);
    expect(aapl.pricing).toBe("statement");
    expect(aapl.quotedAt).toBeNull();
    expect(aapl.percentOfNav).toBeCloseTo((900 / 2200) * 100, 9);
    expect(find(out, "VOD").percentOfNav).toBeCloseTo((84 / 2200) * 100, 9);
  });

  test("a live quote without a previous close keeps the statement day P&L", () => {
    const noPrev = quote("AAPL", 210, null, "USD", T3);
    const out = repriced(OVERVIEW, liveMap(LIVE_VWCE, LIVE_VOD, noPrev));
    expect(out.totals?.nav ?? Number.NaN).toBeCloseTo(2251, 9);
    expect(out.totals?.dayPnl).toBe(10);
    expect(out.totals?.dayReturn).toBe(0.005);
    expect(find(out, "AAPL").dayChange).toBeNull();
    expect(find(out, "AAPL").pricing).toBe("live");
  });

  test("a quote in another currency does not reprice the holding", () => {
    const wrongCurrency = quote("AAPL", 210, 205, "EUR", T3);
    expect(repriced(OVERVIEW, liveMap(wrongCurrency))).toEqual(OVERVIEW);
  });

  test("a pence quote does not reprice a holding expecting pence when labelled pounds", () => {
    const pounds = quote("VOD.L", 0.75, 0.72, "GBP", T2);
    expect(repriced(OVERVIEW, liveMap(pounds))).toEqual(OVERVIEW);
  });

  test("a quote without a currency does not reprice the holding", () => {
    const unlabelled = quote("AAPL", 210, 205, null, T3);
    expect(repriced(OVERVIEW, liveMap(unlabelled))).toEqual(OVERVIEW);
  });

  test("a quote without a last price does not reprice the holding", () => {
    const noLast = quote("AAPL", null, 205, "USD", T3);
    expect(repriced(OVERVIEW, liveMap(noLast))).toEqual(OVERVIEW);
  });

  test("quotes for tickers no holding uses leave the overview unchanged", () => {
    expect(
      repriced(OVERVIEW, liveMap(quote("SPY", 600, 598, "USD", T1))),
    ).toEqual(OVERVIEW);
  });

  test("an overview without totals comes back unchanged", () => {
    const noTotals: BrokerageOverview = { ...OVERVIEW, totals: null };
    expect(repriced(noTotals, ALL)).toEqual(noTotals);
  });
});
