import "server-only";
import { tool } from "ai";
import { z } from "zod";
import type { IvBoard, OptionHistory } from "@/lib/alt/market/finviz-types";
import { DEFAULT_RATE } from "@/lib/greeks";
import {
  buildStrategy,
  type Leg,
  legFrom,
  type StrategyKey,
  strategies,
  summarise,
} from "@/lib/option-strategy";
import { optionsChain, optionsSurface } from "@/lib/options";
import { impliedDistribution, probabilityBelow } from "@/lib/options-analytics";
import {
  contractHistory,
  contractPattern,
  expiryHistory,
} from "@/lib/options-history";
import { relayDataset } from "@/lib/relay-datasets";
import { attempt, round, ticker } from "./shared";

const percent = (value: number | null | undefined) =>
  round(value == null ? null : value * 100, 2);

/** At most `limit` items, evenly spaced, always keeping the last. */
const sample = <T>(items: readonly T[], limit: number) => {
  const step = Math.max(1, Math.ceil(items.length / limit));
  return items.filter((_, index) => (items.length - 1 - index) % step === 0);
};

const strategyKeys = strategies.map((item) => item.key) as [
  StrategyKey,
  ...StrategyKey[],
];
const legInput = z.object({
  kind: z.enum(["call", "put", "stock"]),
  quantity: z
    .number()
    .int()
    .min(-100)
    .max(100)
    .refine((value) => value !== 0, "quantity cannot be zero")
    .describe("Contracts, negative when sold; for stock, lots of 100 shares"),
  strike: z.number().positive().optional(),
  expiry: z.iso.date().optional().describe("Defaults to the strategy's expiry"),
});

const boardSorts = [
  "iv30",
  "change1d",
  "change5d",
  "change21d",
  "percentile",
  "premiumOverRealised",
  "slope",
  "skew30",
  "putCallVolume",
  "gamma",
] as const;

export function optionsAnalysisTools() {
  return {
    analyzeOptionStrategy: tool({
      description:
        "Prices an option position on live listed contracts: cost or credit, most it can make and lose, breakevens, chance of any profit, net greeks. Name a strategy (strikes are chosen by delta) or pass your own legs. maxProfit or maxLoss null means unlimited. The chance is lognormal at the expiry's at-the-money volatility, before commissions: an estimate, not a forecast. Money is for the whole position in the underlying's currency.",
      inputSchema: z.object({
        symbol: ticker,
        strategy: z.enum(strategyKeys).optional(),
        legs: z.array(legInput).min(1).max(8).optional(),
        expiry: z.iso
          .date()
          .optional()
          .describe(
            "Listed expiry on or after this date; default the monthly nearest 30 days",
          ),
      }),
      execute: ({ symbol, strategy, legs: wanted, expiry }) =>
        attempt(async () => {
          if (!strategy === !wanted)
            throw new Error("Give either a strategy or legs.");
          const overview = await optionsChain(symbol, []);
          const listed = overview.expiries.map((item) => item.expiry);
          const onOrAfter = (date: string) => {
            const found = listed.find((item) => item >= date);
            if (!found) throw new Error(`No expiry is listed after ${date}.`);
            return found;
          };
          const front = expiry
            ? onOrAfter(expiry)
            : overview.chains[0]?.stats.expiry;
          if (!front) throw new Error("No option chain is available.");
          const days = (date: string) =>
            overview.expiries.find((item) => item.expiry === date)
              ?.daysToExpiry ?? 0;
          const back = overview.expiries.find(
            (item) => item.daysToExpiry >= days(front) + 21,
          )?.expiry;
          const needed = [
            ...new Set([
              front,
              ...(strategy === "calendar" && back ? [back] : []),
              ...(wanted ?? []).flatMap((leg) =>
                leg.expiry ? [onOrAfter(leg.expiry)] : [],
              ),
            ]),
          ];
          const data = await optionsChain(symbol, needed);
          const chainOf = (date: string | undefined) =>
            data.chains.find((item) => item.stats.expiry === date);
          const legs: Leg[] | null = strategy
            ? buildStrategy(
                strategy,
                data.spot,
                chainOf(front)?.contracts ?? [],
                chainOf(back)?.contracts ?? [],
              )
            : (wanted ?? []).map((leg): Leg => {
                if (leg.kind === "stock")
                  return {
                    kind: "stock",
                    quantity: leg.quantity,
                    price: data.spot,
                  };
                const { strike } = leg;
                if (strike == null)
                  throw new Error("An option leg needs a strike.");
                const date = leg.expiry ? onOrAfter(leg.expiry) : front;
                const contracts = (chainOf(date)?.contracts ?? []).filter(
                  (item) => item.side === leg.kind,
                );
                const contract = contracts.find(
                  (item) => item.strike === strike,
                );
                const made = contract && legFrom(contract, leg.quantity);
                if (made) return made;
                const near = contracts
                  .toSorted(
                    (a, b) =>
                      Math.abs(a.strike - strike) - Math.abs(b.strike - strike),
                  )
                  .slice(0, 4)
                  .map((item) => item.strike);
                throw new Error(
                  `No priced ${strike} ${leg.kind} for ${date}. Near: ${near.join(", ")}.`,
                );
              });
          if (!legs)
            throw new Error(
              "This chain has no priced contracts for that strategy.",
            );
          const stats = chainOf(front)?.stats;
          const result = summarise(
            legs,
            {
              spot: data.spot,
              at: Date.parse(data.spotTime),
              rate: stats?.rate ?? DEFAULT_RATE,
              dividendYield: data.dividendYield ?? 0,
            },
            stats?.atmIv,
          );
          return {
            symbol: data.symbol,
            spot: round(data.spot, 4),
            currency: data.currency,
            legs: legs.map((leg) =>
              leg.kind === "stock"
                ? {
                    kind: "stock",
                    shares: leg.quantity * 100,
                    price: round(leg.price, 4),
                  }
                : {
                    ...leg,
                    price: round(leg.price, 4),
                    iv: undefined,
                    ivPercent: percent(leg.iv),
                  },
            ),
            cost: round(result.cost, 2),
            valuedAtExpiry: result.horizon,
            maxProfit: round(result.maxProfit, 2),
            maxLoss: round(result.maxLoss, 2),
            unlimitedProfit: result.maxProfit === null,
            unlimitedLoss: result.maxLoss === null,
            breakevens: result.breakevens.map((price) => round(price, 2)),
            chanceOfProfitPercent: percent(result.probabilityOfProfit),
            deltaShares: round(result.greeks.delta, 1),
            gamma: round(result.greeks.gamma, 3),
            thetaPerDay: round(result.greeks.theta, 2),
            vegaPerPoint: round(result.greeks.vega, 2),
            quoted: data.quoted,
            session: data.session,
            note: "Legs are priced at the midpoint, or the last trade without a two-sided quote. American exercise before expiry is ignored.",
            source: "Yahoo Finance options",
            asOf: data.fetchedAt,
          };
        }, "The strategy could not be priced."),
    }),
    getVolatilityHistory: tool({
      description:
        "How implied volatility changed over time. With symbol alone: at-the-money IV at each horizon (10 to 180 days) with skew. With expiry: one listed expiry over the past year, as its date came nearer. With contract (OCC symbol such as AAPL270115C00350000): that contract's daily price, IV and delta. IV is in percent, skew in volatility points with lower strikes less higher ones. State the first date and number of sessions with any high, low or change.",
      inputSchema: z.object({
        symbol: ticker,
        expiry: z.iso.date().optional(),
        contract: z.string().regex(contractPattern).optional(),
        points: z.number().int().min(5).max(120).default(50),
      }),
      execute: ({ symbol, expiry, contract, points }) =>
        attempt(async () => {
          if (contract) {
            const result = await contractHistory(symbol, contract);
            return {
              symbol,
              contract,
              sessions: result.points.length,
              from: result.points[0]?.date ?? null,
              history: sample(result.points, points).map((point) => ({
                date: point.date,
                price: round(point.price, 4),
                spot: round(point.spot, 4),
                ivPercent: percent(point.iv),
                delta: round(point.delta, 3),
                volume: point.volume,
              })),
              source: "Yahoo Finance daily trades; IV solved by Black-Scholes",
            };
          }
          if (expiry) {
            const result = await expiryHistory(symbol, expiry);
            return {
              symbol,
              expiry,
              sessions: result.points.length,
              from: result.points[0]?.date ?? null,
              history: sample(result.points, points).map((point) => ({
                date: point.date,
                spot: round(point.spot, 4),
                atmIvPercent: percent(point.iv),
                skewPoints: percent(point.skew),
              })),
              source: "Yahoo Finance daily trades; IV solved by Black-Scholes",
            };
          }
          const result = await relayDataset<OptionHistory>("options.history", {
            symbol,
            days: 365,
          });
          const skew = new Map(
            result.data.skew.map((item) => [item.date, item]),
          );
          return {
            symbol,
            sessions: result.data.term.length,
            from: result.data.term[0]?.date ?? null,
            history: sample(result.data.term, points).map((item) => ({
              date: item.date,
              ivPercentByDays: Object.fromEntries(
                Object.entries(item.iv).map(([days, iv]) => [
                  days,
                  percent(iv),
                ]),
              ),
              skew30Points: percent(skew.get(item.date)?.skew30),
              skew90Points: percent(skew.get(item.date)?.skew90),
            })),
            source: result.source,
            asOf: result.asOf,
            stale: result.stale,
          };
        }, "Volatility history is unavailable."),
    }),
    getOptionsPositioning: tool({
      description:
        "Where open interest sits for one underlying: estimated dealer gamma, vanna and charm, the price where net gamma changes sign, the strikes above and below spot with the most gamma, max pain, gamma by expiry, largest open-interest changes since the last archived session, and the price range and odds options imply for one expiry. Dealer figures assume dealers are long calls and short puts: always call them estimates. The implied odds are risk-neutral, not a forecast. Open interest never says who bought or sold.",
      inputSchema: z.object({
        symbol: ticker,
        expiry: z.iso
          .date()
          .optional()
          .describe("Listed expiry for the implied odds; default near 30 days"),
        price: z
          .number()
          .positive()
          .optional()
          .describe("Also return the implied chance of ending below this"),
      }),
      execute: ({ symbol, expiry, price }) =>
        attempt(async () => {
          const surface = await optionsSurface(symbol);
          const { positioning } = surface;
          const term = expiry
            ? surface.terms.find((item) => item.expiry >= expiry)
            : surface.terms.toSorted(
                (a, b) =>
                  Math.abs(a.daysToExpiry - 30) - Math.abs(b.daysToExpiry - 30),
              )[0];
          const smile = surface.smiles.find(
            (item) => item.expiry === term?.expiry,
          );
          const odds =
            term && smile
              ? impliedDistribution(smile.points, term.expiry, {
                  spot: surface.spot,
                  at: Date.parse(surface.spotTime),
                  rate: term.rate,
                  dividendYield: surface.dividendYield ?? 0,
                })
              : [];
          const quantile = (share: number) =>
            round(odds.find((point) => point.below >= share)?.price, 2);
          return {
            symbol: surface.symbol,
            spot: round(surface.spot, 4),
            currency: surface.currency,
            estimatedDealerExposure: {
              gammaPerOnePercent: round(positioning.gamma, 0),
              vannaPerVolPoint: round(positioning.vanna, 0),
              charmPerDay: round(positioning.charm, 0),
              gammaFlip: round(positioning.flip, 2),
              callWall: positioning.callWall,
              putWall: positioning.putWall,
              byExpiry: positioning.byExpiry.slice(0, 12).map((item) => ({
                expiry: item.expiry,
                gamma: round(item.gamma, 0),
              })),
            },
            maxPain: surface.maxPain,
            impliedOdds:
              term && odds.length
                ? {
                    expiry: term.expiry,
                    middle80Percent: [quantile(0.1), quantile(0.9)],
                    median: quantile(0.5),
                    chanceBelowSpotPercent: percent(
                      probabilityBelow(odds, surface.spot),
                    ),
                    ...(price
                      ? {
                          price,
                          chanceBelowPricePercent: percent(
                            probabilityBelow(odds, price),
                          ),
                        }
                      : {}),
                  }
                : null,
            openInterestComparedWith: surface.comparedWith,
            openInterestChanges: surface.openInterestChanges
              .slice(0, 15)
              .map((item) => ({
                contract: item.contract,
                openInterest: item.openInterest,
                change: item.openInterestChange,
                volume: item.volume,
              })),
            source: "Yahoo Finance options",
            asOf: surface.fetchedAt,
          };
        }, "Options positioning is unavailable."),
    }),
    getVolatilityBoard: tool({
      description:
        "Implied volatility across every ticker with liquid options: 30-day IV, its change over 1, 5 and 21 sessions, percentile (with the number of readings behind it), realised volatility, IV less realised, 90-day less 30-day slope, 25-delta skew, put/call volume and estimated dealer gamma. Use it to find where volatility moved, or is high or low against its own history. State observations with any percentile.",
      inputSchema: z.object({
        sortBy: z.enum(boardSorts).default("change5d"),
        direction: z.enum(["asc", "desc"]).default("desc"),
        symbols: z.array(ticker).max(50).optional(),
        minIvPercent: z.number().min(0).max(500).optional(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      execute: ({ sortBy, direction, symbols, minIvPercent = 0, limit }) =>
        attempt(async () => {
          const result = await relayDataset<IvBoard>("options.board", {});
          const wanted = symbols && new Set(symbols);
          const factor = direction === "asc" ? 1 : -1;
          const rows = result.data.rows
            .flatMap((row) => {
              const value = row[sortBy];
              return value != null &&
                (!wanted || wanted.has(row.symbol)) &&
                row.iv30 * 100 >= minIvPercent
                ? [{ row, value }]
                : [];
            })
            .sort((a, b) => (a.value - b.value) * factor);
          return {
            covered: result.data.rows.length,
            matched: rows.length,
            rows: rows.slice(0, limit).map(({ row }) => ({
              symbol: row.symbol,
              session: row.date,
              spot: round(row.spot, 2),
              iv30Percent: percent(row.iv30),
              change1dPoints: percent(row.change1d),
              change5dPoints: percent(row.change5d),
              change21dPoints: percent(row.change21d),
              percentile: round(row.percentile, 0),
              observations: row.observations,
              realised30Percent: percent(row.rv30),
              ivLessRealisedPoints: percent(row.premiumOverRealised),
              slopePoints: percent(row.slope),
              skew25Points: percent(row.skew30),
              putCallVolume: round(row.putCallVolume, 2),
              estimatedDealerGamma: round(row.gamma, 0),
            })),
            source: result.source,
            asOf: result.asOf,
            stale: result.stale,
          };
        }, "The volatility board is unavailable."),
    }),
  };
}
