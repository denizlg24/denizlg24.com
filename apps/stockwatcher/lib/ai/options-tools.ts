import "server-only";
import { tool } from "ai";
import { z } from "zod";
import type { IvHistory, OptionFlow } from "@/lib/alt/market/finviz-types";
import { rollingVolatility } from "@/lib/analytics";
import {
  constantMaturityIv,
  flowIv,
  isUnusual,
  ivRank,
  MIN_RANK_OBSERVATIONS,
} from "@/lib/greeks";
import { history } from "@/lib/market";
import {
  type OptionsReport,
  optionsReport,
  optionsSurface,
} from "@/lib/options";
import type { ExpiryStats, OptionContract } from "@/lib/options-types";
import { relay } from "@/lib/relay-data";
import { relayDataset } from "@/lib/relay-datasets";
import { attempt, round, ticker } from "./shared";

const percent = (value: number | null) =>
  round(value == null ? null : value * 100, 2);

const leg = (contract?: OptionContract) =>
  contract
    ? {
        bid: round(contract.bid, 4),
        ask: round(contract.ask, 4),
        last: round(contract.last, 4),
        iv: percent(contract.iv),
        ivSource: contract.ivSource,
        delta: round(contract.greeks?.delta, 3),
        gamma: round(contract.greeks?.gamma, 5),
        thetaPerDay: round(contract.greeks?.theta, 4),
        vegaPerPoint: round(contract.greeks?.vega, 4),
        rhoPerPoint: round(contract.greeks?.rho, 4),
        volume: contract.volume,
        openInterest: contract.openInterest,
      }
    : null;

const flowRow = (item: OptionContract) => ({
  contract: item.contract,
  side: item.side,
  strike: item.strike,
  expiry: item.expiry,
  volume: item.volume,
  openInterest: item.openInterest,
  volumeOverOpenInterest: round(item.ratio, 2),
  volumeAboveOpenInterest: isUnusual(item),
  premium: round(item.premium, 0),
  last: round(item.last, 4),
  ivPercent: percent(item.iv),
});

const FLOW_NOTE =
  "Premium is volume × last price × 100. Yahoo gives volume, not trade direction, so it does not show whether contracts were bought or sold.";

const termRow = (item: ExpiryStats) => ({
  expiry: item.expiry,
  daysToExpiry: item.daysToExpiry,
  atmIvPercent: percent(item.atmIv),
  riskReversal25Points: percent(item.riskReversal25),
  expectedMovePercent: round(item.impliedMovePercent, 2),
});

/** At most `limit` items, evenly spaced, always keeping the last. */
const sample = <T>(items: T[], limit: number) => {
  const step = Math.ceil(items.length / limit);
  return step <= 1
    ? items
    : items.filter((_, index) => (items.length - 1 - index) % step === 0);
};

const summary = ({ strikes, ...item }: OptionsReport["analyses"][number]) => ({
  expiry: item.expiry,
  daysToExpiry: item.daysToExpiry,
  atmIvPercent: percent(item.atmIv),
  put10OtmIvPercent: percent(item.put10Iv),
  call10OtmIvPercent: percent(item.call10Iv),
  put25DeltaIvPercent: percent(item.put25DeltaIv),
  call25DeltaIvPercent: percent(item.call25DeltaIv),
  riskReversal25Points: percent(item.riskReversal25),
  putCallRatioVolume: round(item.putCallVolume, 3),
  putCallRatioOpenInterest: round(item.putCallOpenInterest, 3),
  callVolume: item.callVolume,
  putVolume: item.putVolume,
  callOpenInterest: item.callOpenInterest,
  putOpenInterest: item.putOpenInterest,
  maxPain: item.maxPain,
  straddle: item.straddle
    ? { strike: item.straddle.strike, mid: round(item.straddle.mid, 4) }
    : null,
  impliedMovePercent: round(item.impliedMovePercent, 2),
  strikeTable: strikes.map((row) => ({
    strike: row.strike,
    call: leg(row.call),
    put: leg(row.put),
  })),
});

export function optionsTools() {
  return {
    getOptions: tool({
      description:
        "Listed options analytics for one underlying (Yahoo Finance, US-listed options mainly), computed server-side: the expiry list; per expiry ATM IV, 10%-OTM and 25-delta put/call IV (skew), put/call ratio by volume and open interest, max pain, ATM straddle and implied move %; the move implied into the next earnings date when known; a strike table (bid/ask/last/IV/greeks/volume/OI) for the first returned expiry; and, with flows, the contracts with the largest premium across every expiry. Greeks are Black-Scholes per share (Treasury curve rate, dividend yield when known, European approximation): theta per calendar day, vega per volatility point, rho per rate point. ivSource says where each IV came from: yahoo, mid, last (the session's last trade, when there is no live quote) or parity (the out-of-the-money contract at that strike). quoted=false means the market is closed and prices are last trades. IV and moves are in percent. Delayed data; illiquid strikes have wide spreads.",
      inputSchema: z.object({
        symbol: ticker,
        expiry: z.iso
          .date()
          .optional()
          .describe(
            "YYYY-MM-DD; start at the first listed expiry on or after this date",
          ),
        expiries: z
          .number()
          .int()
          .min(1)
          .max(6)
          .optional()
          .describe(
            "How many consecutive expiries to analyze (default 3, or 1 when expiry is set)",
          ),
        windowPercent: z
          .number()
          .min(1)
          .max(50)
          .optional()
          .describe("Strike table half-width as % of spot (default 10)"),
        strikes: z
          .number()
          .int()
          .min(0)
          .max(25)
          .optional()
          .describe("Strikes in the table, nearest to spot first (default 15)"),
        flows: z
          .boolean()
          .optional()
          .describe(
            "Also return the 10 largest contracts by premium across every expiry",
          ),
      }),
      execute: ({ symbol, expiry, expiries, windowPercent, strikes, flows }) =>
        attempt(async () => {
          const [earnings, surface] = await Promise.all([
            relay
              .earnings(symbol)
              .then((data) => data.next?.date ?? null)
              .catch(() => null),
            flows ? optionsSurface(symbol).catch(() => null) : null,
          ]);
          const report = await optionsReport({
            symbol,
            expiry,
            count: expiries ?? (expiry ? 1 : 3),
            windowPercent: windowPercent ?? 10,
            tableRows: strikes ?? 15,
            earningsDate: earnings,
          });
          return {
            symbol: report.symbol,
            spot: round(report.spot, 4),
            currency: report.currency,
            expiries: report.expiries.slice(0, 40),
            analyses: report.analyses.map(summary),
            nextEarningsDate: report.nextEarningsDate,
            earningsImpliedMove: report.earnings && {
              ...report.earnings,
              straddleMovePercent: round(
                report.earnings.straddleMovePercent,
                2,
              ),
              eventMovePercent: round(report.earnings.eventMovePercent, 2),
            },
            quoted: report.quoted,
            session: report.session,
            ...(flows
              ? {
                  largestFlows: surface
                    ? surface.flows
                        .toSorted((a, b) => (b.premium ?? 0) - (a.premium ?? 0))
                        .slice(0, 10)
                        .map(flowRow)
                    : null,
                  flowNote: FLOW_NOTE,
                }
              : {}),
            assumptions: `Black-Scholes, European exercise; rate ${percent(report.analyses[0]?.rate ?? null)}% (${report.rateSource}${report.rateDate ? `, ${report.rateDate}` : ""}); dividend yield ${report.dividendYield == null ? "unknown, taken as zero" : `${percent(report.dividendYield)}%`}. Max pain uses open interest across the whole chain.`,
            source: "Yahoo Finance options",
            asOf: report.asOf,
          };
        }, "Options data is unavailable."),
    }),
    getImpliedVolatility: tool({
      description:
        "Implied volatility of one underlying over time and across expiries: 30-day IV history (at most 60 points), IV rank and percentile with the size and dates of the sample they use, 20- and 30-day realised volatility, the ATM term structure and 25-delta skew per expiry. Everything in percent. The IV history can be as short as about three months: always state the sample length with a rank or percentile.",
      inputSchema: z.object({
        symbol: ticker,
        days: z
          .number()
          .int()
          .min(20)
          .max(365)
          .optional()
          .describe("Calendar days of IV history to return (default 180)"),
      }),
      execute: ({ symbol, days = 180 }) =>
        attempt(async () => {
          const [surface, iv, prices] = await Promise.all([
            optionsSurface(symbol),
            relayDataset<IvHistory>("options.iv", { symbol, days: 365 }).catch(
              () => null,
            ),
            history(symbol, 1, "1d").catch(() => null),
          ]);
          const points = iv?.data.points ?? [];
          const rank = ivRank(points);
          const closes = prices?.points ?? [];
          const realised = (window: number) =>
            round(rollingVolatility(closes, window).at(-1)?.value, 2);
          const from = new Date(Date.now() - days * 86_400_000)
            .toISOString()
            .slice(0, 10);
          return {
            symbol,
            spot: round(surface.spot, 4),
            iv30Percent: percent(points.at(-1)?.iv ?? surface.iv30),
            iv30FromChainPercent: percent(
              constantMaturityIv(
                surface.terms.map((term) => ({
                  days: term.daysToExpiry,
                  iv: term.atmIv,
                })),
              ),
            ),
            realised20Percent: realised(20),
            realised30Percent: realised(30),
            rank: rank && {
              ivRank: round(rank.rank, 1),
              ivPercentile: round(rank.percentile, 1),
              lowPercent: percent(rank.low),
              highPercent: percent(rank.high),
              observations: rank.observations,
              from: rank.from,
              to: rank.to,
            },
            rankNote: rank
              ? null
              : `Rank and percentile need ${MIN_RANK_OBSERVATIONS} daily readings; ${points.length} are available.`,
            history: sample(
              points.filter((point) => point.date >= from),
              60,
            ).map((point) => ({
              date: point.date,
              ivPercent: percent(point.iv),
            })),
            termStructure: sample(surface.terms, 24).map(termRow),
            quoted: surface.quoted,
            session: surface.session,
            source: iv
              ? `Yahoo Finance options; IV history from ${iv.source}`
              : "Yahoo Finance options; IV history unavailable",
            stale: iv?.stale ?? false,
            asOf: surface.fetchedAt,
          };
        }, "Implied volatility is unavailable."),
    }),
    getOptionsFlow: tool({
      description:
        "Largest option volume: across the market (contracts plus call and put premium per ticker), or for one symbol across all its expiries. Filter by side, premium, days to expiry and volume above open interest. Yahoo gives volume, not trade direction: never describe a flow as buying or selling.",
      inputSchema: z.object({
        symbol: ticker.optional(),
        side: z.enum(["all", "call", "put"]).optional(),
        minPremium: z
          .number()
          .min(0)
          .optional()
          .describe("USD; volume × last price × 100"),
        maxDaysToExpiry: z.number().int().min(0).max(1200).optional(),
        volumeAboveOpenInterest: z.boolean().optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(40)
          .optional()
          .describe("Contracts to return (default 25)"),
      }),
      execute: ({
        symbol,
        side = "all",
        minPremium = 0,
        maxDaysToExpiry,
        volumeAboveOpenInterest,
        limit = 25,
      }) =>
        attempt(async () => {
          if (symbol) {
            const surface = await optionsSurface(symbol);
            const days = new Map(
              surface.terms.map((term) => [term.expiry, term.daysToExpiry]),
            );
            const total = (pick: (term: ExpiryStats) => number) =>
              round(
                surface.terms.reduce((sum, term) => sum + pick(term), 0),
                0,
              );
            return {
              scope: symbol,
              contracts: surface.flows
                .filter(
                  (item) =>
                    (side === "all" || item.side === side) &&
                    (item.premium ?? 0) >= minPremium &&
                    (maxDaysToExpiry == null ||
                      (days.get(item.expiry) ?? 0) <= maxDaysToExpiry) &&
                    (!volumeAboveOpenInterest || isUnusual(item)),
                )
                .sort((a, b) => (b.premium ?? 0) - (a.premium ?? 0))
                .slice(0, limit)
                .map((item) => ({ symbol, ...flowRow(item) })),
              tickers: [
                {
                  symbol,
                  callPremium: total((term) => term.callPremium),
                  putPremium: total((term) => term.putPremium),
                  callVolume: total((term) => term.callVolume),
                  putVolume: total((term) => term.putVolume),
                },
              ],
              currency: surface.currency,
              note: FLOW_NOTE,
              source: "Yahoo Finance options",
              asOf: surface.session,
              stale: false,
            };
          }
          const result = await relayDataset<OptionFlow>("options.flow", {
            limit: 500,
            minPremium,
            side,
          });
          return {
            scope: `${result.data.scanned} tickers scanned`,
            contracts: result.data.contracts
              .filter(
                (item) =>
                  (maxDaysToExpiry == null ||
                    item.daysToExpiry <= maxDaysToExpiry) &&
                  (!volumeAboveOpenInterest || isUnusual(item)),
              )
              .slice(0, limit)
              .map((item) => ({
                symbol: item.symbol,
                contract: item.contract,
                side: item.side,
                strike: item.strike,
                expiry: item.expiry,
                volume: item.volume,
                openInterest: item.openInterest,
                volumeOverOpenInterest: round(item.ratio, 2),
                volumeAboveOpenInterest: isUnusual(item),
                premium: round(item.premium, 0),
                last: round(item.last, 4),
                ivPercent: percent(flowIv(item)),
              })),
            tickers: result.data.symbols
              .toSorted(
                (a, b) =>
                  b.callPremium + b.putPremium - a.callPremium - a.putPremium,
              )
              .slice(0, 20)
              .map((item) => ({
                symbol: item.symbol,
                callPremium: round(item.callPremium, 0),
                putPremium: round(item.putPremium, 0),
                callVolume: item.callVolume,
                putVolume: item.putVolume,
              })),
            currency: "USD",
            note: FLOW_NOTE,
            source: result.source,
            asOf: result.asOf,
            stale: result.stale,
          };
        }, "Options flow is unavailable."),
    }),
  };
}
