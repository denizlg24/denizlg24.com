import "server-only";
import { tool } from "ai";
import { z } from "zod";
import { shortSorts } from "@/lib/alt/market/short-types";
import { cotMarketList } from "@/lib/alt/rates/types";
import {
  cotBoard,
  cotHistory,
  failsTop,
  shortTicker,
  shortTop,
  treasuryAuctions,
} from "@/lib/alt/remote";
import type { AltResult } from "@/lib/alt/types";
import { contracts, futuresProducts, rollYield } from "@/lib/futures";
import { quotes } from "@/lib/market";
import { attempt, round, ticker } from "../shared";

const provenance = (
  result: Pick<AltResult<unknown>, "source" | "asOf" | "stale">,
) => ({ source: result.source, asOf: result.asOf, stale: result.stale });

const cotCodes = [
  ...cotMarketList.commodities.map((m) => `${m.code} ${m.name}`),
  ...cotMarketList.treasuries.map((m) => `${m.code} ${m.name}`),
].join(", ");

export function shortTools() {
  return {
    getShortInterest: tool({
      description:
        "Short-side picture for one US-listed stock: FINRA consolidated short interest history (twice-monthly settlement dates, published about eight business days later) with shares short, change, average daily volume and days to cover; short interest as % of float (Yahoo float); IBKR's current borrow fee, rebate and lendable shares plus our daily borrow-fee history; the implied yearly and daily cost shorts pay to borrow (short interest × price × fee); FINRA Reg SHO daily short volume share; SEC fails-to-deliver (fails under $10k omitted); and whether it is on Nasdaq's Reg SHO threshold list. Daily short volume is not short interest: most of it is market-maker hedging.",
      inputSchema: z.object({ symbol: ticker }),
      execute: ({ symbol }) =>
        attempt(async () => {
          const result = await shortTicker(symbol);
          const d = result.data;
          return {
            ...provenance(result),
            symbol: d.symbol,
            name: d.name,
            market: d.market,
            latest: d.latest,
            percentOfFloat: round(d.percentOfFloat, 4),
            floatShares: d.floatShares,
            price: d.price,
            shortValueUsd: round(d.shortValue, 0),
            interestHistory: d.interest.slice(-12).map((p) => ({
              date: p.settlementDate,
              shortInterest: p.shortInterest,
              daysToCover: p.daysToCover,
            })),
            borrow: d.borrow && {
              feeRatePct: d.borrow.feeRate,
              rebateRatePct: d.borrow.rebateRate,
              lendableShares: d.borrow.availableMore
                ? `>${d.borrow.available}`
                : d.borrow.available,
              asOf: d.borrowAsOf,
            },
            borrowCostUsd: d.borrowCost && {
              annual: round(d.borrowCost.annual, 0),
              daily: round(d.borrowCost.daily, 0),
            },
            borrowHistory: d.borrowHistory.slice(-30).map((p) => ({
              date: p.date,
              feeRatePct: p.feeRate,
              lendable: p.available,
            })),
            dailyShortVolume: d.shortVolume?.latest && {
              date: d.shortVolume.latest.date,
              shortShare: round(d.shortVolume.latest.dpi, 3),
              baseline: round(d.shortVolume.baselineDpi, 3),
            },
            fails: d.fails.slice(-10),
            onThresholdList: d.threshold,
            missing: d.missing,
          };
        }, "Short interest is unavailable."),
    }),
    getMostShorted: tool({
      description:
        "US exchange-listed stocks ranked from FINRA's latest short interest settlement, joined with IBKR's current borrow fee and lendable shares. sort: daysToCover, shortInterest (shares), rising or falling (% change since the previous settlement, both dates above 1M shares), borrowFee (hard to borrow). minVolume filters by average daily volume.",
      inputSchema: z.object({
        sort: z.enum(shortSorts).default("daysToCover"),
        limit: z.number().int().min(1).max(30).default(15),
        minVolume: z.number().int().min(0).default(500_000),
      }),
      execute: ({ sort, limit, minVolume }) =>
        attempt(async () => {
          const result = await shortTop(sort, limit, minVolume);
          return {
            ...provenance(result),
            settlementDate: result.data.settlementDate,
            borrowAsOf: result.data.borrowAsOf,
            rows: result.data.rows.map((row) => ({
              symbol: row.symbol,
              name: row.name,
              shortInterest: row.shortInterest,
              changePct: row.changePercent,
              daysToCover: row.daysToCover,
              borrowFeePct: row.feeRate,
            })),
          };
        }, "Short interest rankings are unavailable."),
    }),
    getFailsToDeliver: tool({
      description:
        "Largest fails-to-deliver by value from the SEC's latest half-month file (about two weeks behind): symbol, last fail date, shares, price, value. For one stock's fails use getShortInterest.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(30).default(15),
      }),
      execute: ({ limit }) =>
        attempt(async () => {
          const result = await failsTop(limit);
          return {
            ...provenance(result),
            file: result.data.file,
            rows: result.data.rows.map((row) => ({
              ...row,
              value: round(row.value, 0),
            })),
          };
        }, "Fails-to-deliver data is unavailable."),
    }),
  };
}

export function ratesTools() {
  return {
    getFuturesPositioning: tool({
      description: `CFTC Commitments of Traders, weekly (Tuesday positions, released Friday). group commodities: disaggregated report, headline managed money, also producers/merchants, swap dealers, other reportables. group treasuries: Traders in Financial Futures, headline leveraged funds, also asset managers and dealers. Without code: every market's latest net, week change, net as % of open interest and a 0-100 index of the headline net within its 3-year range. With code: that market's weekly net history (up to weeks points). Codes: ${cotCodes}.`,
      inputSchema: z.object({
        group: z.enum(["commodities", "treasuries"]).default("commodities"),
        code: z
          .string()
          .regex(/^[0-9A-Z]{6}$/)
          .optional(),
        weeks: z.number().int().min(4).max(156).default(26),
      }),
      execute: ({ group, code, weeks }) =>
        attempt(async () => {
          if (code) {
            const result = await cotHistory(group, code);
            return {
              ...provenance(result),
              market: result.data.name,
              traders: result.data.traders,
              points: result.data.points.slice(-weeks).map((p) => ({
                date: p.date,
                openInterest: p.openInterest,
                net: p.net,
              })),
            };
          }
          const result = await cotBoard(group);
          return {
            ...provenance(result),
            headline: result.data.headline,
            reportDate: result.data.reportDate,
            markets: result.data.markets.map((m) => ({
              code: m.code,
              name: m.name,
              symbol: m.symbol,
              net: m.latest.net,
              openInterest: m.latest.openInterest,
              weekChange: m.weekChange,
              netShareOfOi: round(m.netShare, 3),
              index3y: round(m.index, 0),
            })),
          };
        }, "CFTC positioning is unavailable."),
    }),
    getFuturesCurve: tool({
      description: `Futures term structure: the next listed contract months' last prices for one commodity, with front-to-each spread and annualised roll yield (positive = backwardation). Roots: ${futuresProducts.map((p) => `${p.root} ${p.name}`).join(", ")}.`,
      inputSchema: z.object({
        root: z.enum(
          futuresProducts.map((p) => p.root) as [string, ...string[]],
        ),
        contracts: z.number().int().min(2).max(18).default(12),
      }),
      execute: ({ root, contracts: count }) =>
        attempt(async () => {
          const product = futuresProducts.find((p) => p.root === root);
          if (!product) throw new Error("Unknown futures root.");
          const chain = contracts(product, count + 2);
          const found = new Map(
            (await quotes(chain.map((c) => c.symbol))).map((q) => [
              q.symbol,
              q,
            ]),
          );
          const points = chain
            .flatMap((c) => {
              const q = found.get(c.symbol);
              return q ? [{ ...c, price: q.price, time: q.time }] : [];
            })
            .slice(0, count);
          const front = points[0];
          if (!front) throw new Error("No contract months are quoted.");
          return {
            source: "Yahoo Finance contract months, exchange-delayed",
            product: product.name,
            unit: product.unit,
            curve: points.map((p, i) => ({
              contract: p.symbol,
              month: p.month,
              price: round(p.price, 4),
              vsFrontPct: round((p.price / front.price - 1) * 100, 2),
              rollToNextAnnualPct: points[i + 1]
                ? round((rollYield(p, points[i + 1]) ?? 0) * 100, 2)
                : null,
            })),
          };
        }, "The futures curve is unavailable."),
    }),
    getTreasuryAuctions: tool({
      description:
        "U.S. Treasury auctions from TreasuryDirect: announced (date, security, CUSIP, offering, issue and maturity dates) and results from the last 90 days (high yield, bid-to-cover, indirect/direct/primary-dealer shares of the competitive award). includeBills false keeps notes, bonds, TIPS and FRNs.",
      inputSchema: z.object({
        includeBills: z.boolean().default(false),
        limit: z.number().int().min(1).max(40).default(15),
      }),
      execute: ({ includeBills, limit }) =>
        attempt(async () => {
          const result = await treasuryAuctions();
          const keep = (a: { type: string }) =>
            includeBills || a.type !== "Bill";
          const shape = (a: (typeof result.data.results)[number]) => ({
            date: a.auctionDate,
            security: `${a.term} ${a.type}${a.reopening ? " (reopening)" : ""}`,
            cusip: a.cusip,
            offering: a.offering,
            highYield: a.highYield,
            bidToCover: a.bidToCover,
            indirect: round(a.indirect, 3),
            direct: round(a.direct, 3),
            dealers: round(a.dealers, 3),
          });
          return {
            ...provenance(result),
            upcoming: result.data.upcoming
              .filter(keep)
              .slice(0, limit)
              .map((a) => ({
                date: a.auctionDate,
                security: `${a.term} ${a.type}${a.reopening ? " (reopening)" : ""}`,
                offering: a.offering,
                issueDate: a.issueDate,
              })),
            results: result.data.results
              .filter(keep)
              .slice(0, limit)
              .map(shape),
          };
        }, "Treasury auctions are unavailable."),
    }),
  };
}
