import { z } from "zod";
import { readDocument, writeDocument } from "../../store";
import { singleFlight, startInBackground } from "../background";
import { mapLimit } from "../congress/pool";
import { coversLastClose, inSession, newYorkDate } from "../market-time";
import { type AltResult, AltUnavailable } from "../types";
import { type Chain, type Expiry, fetchChain, type RawContract } from "./chain";
import { liquidSymbols } from "./liquid";
import {
  atmIv,
  bracket,
  constantMaturityIv,
  contractIv,
  type Side,
  yearsTo,
} from "./math";
import {
  type FlowContract,
  type FlowSummary,
  flowContractSchema,
  flowSummarySchema,
  type OptionFlow,
} from "./types";

const SOURCE = "options-flow";
const NEAR_EXPIRIES = 4;
const KEPT_PER_SIDE = 600;
const SCAN_TTL_MS = 19 * 60_000;
const MIN_SCANNED = 0.7;

const snapshotSchema = z.object({
  contracts: z.array(flowContractSchema),
  symbols: z.array(flowSummarySchema),
  scanned: z.number(),
  asOf: z.string(),
  fetchedAt: z.number(),
});
type Snapshot = z.infer<typeof snapshotSchema>;

/** The nearest expiries plus the two around 30 days, which the ATM IV needs. */
async function scan(symbol: string) {
  const first = await fetchChain(symbol);
  const wanted = [
    ...new Set([
      ...first.expirations.slice(0, NEAR_EXPIRIES),
      ...bracket(first.expirations, first.asOf),
    ]),
  ];
  const sets: Expiry[] = [];
  for (const expiration of wanted) {
    const set =
      first.set?.expiration === expiration
        ? first.set
        : (await fetchChain(symbol, expiration)).set;
    if (set) sets.push(set);
  }
  return { chain: first, sets };
}

const daysBetween = (from: string, expiry: string) =>
  Math.max(0, Math.round((Date.parse(expiry) - Date.parse(from)) / 86_400_000));

export function readChain(
  symbol: string,
  chain: Chain,
  sets: Expiry[],
): { summary: FlowSummary; contracts: FlowContract[] } {
  const session = newYorkDate(new Date(chain.asOf * 1000));
  const summary: FlowSummary = {
    symbol,
    spot: chain.spot,
    callVolume: 0,
    putVolume: 0,
    callPremium: 0,
    putPremium: 0,
    atmIv: constantMaturityIv(
      sets.flatMap((set) => {
        const iv = atmIv(chain, set);
        const T = yearsTo(set.expiration, chain.asOf);
        return iv != null && T >= 5 / 365 ? [{ T, iv }] : [];
      }),
    ),
  };
  const contracts: FlowContract[] = [];
  for (const set of sets) {
    const expiry = new Date(set.expiration * 1000).toISOString().slice(0, 10);
    const daysToExpiry = daysBetween(session, expiry);
    const add = (side: Side, raw: RawContract) => {
      const { volume, strike, lastPrice, lastTradeDate, contractSymbol } = raw;
      // Yahoo keeps an untraded contract's volume from its last active day.
      if (
        !volume ||
        !strike ||
        !contractSymbol ||
        !lastTradeDate ||
        newYorkDate(new Date(lastTradeDate * 1000)) !== session
      )
        return;
      const premium = volume * (lastPrice ?? 0) * 100;
      summary[side === "call" ? "callVolume" : "putVolume"] += volume;
      summary[side === "call" ? "callPremium" : "putPremium"] += premium;
      if (!premium) return;
      const openInterest = raw.openInterest ?? 0;
      contracts.push({
        contract: contractSymbol,
        symbol,
        side,
        strike,
        expiry,
        daysToExpiry,
        spot: chain.spot,
        last: lastPrice ?? null,
        bid: raw.bid || null,
        ask: raw.ask || null,
        volume,
        openInterest,
        ratio: openInterest > 0 ? volume / openInterest : null,
        premium,
        iv: contractIv(side, raw, chain, yearsTo(set.expiration, chain.asOf)),
        lastTrade: new Date(lastTradeDate * 1000).toISOString(),
      });
    };
    for (const raw of set.calls) add("call", raw);
    for (const raw of set.puts) add("put", raw);
  }
  return { summary, contracts };
}

async function load(): Promise<Snapshot | null> {
  const stored = await readDocument(SOURCE, "snapshot");
  const parsed = snapshotSchema.safeParse(stored?.value);
  return parsed.success ? parsed.data : null;
}

async function build() {
  const results: ReturnType<typeof readChain>[] = [];
  let asOf = 0;
  await mapLimit(liquidSymbols, 3, async (symbol) => {
    try {
      const { chain, sets } = await scan(symbol);
      asOf = Math.max(asOf, chain.asOf);
      results.push(readChain(symbol, chain, sets));
    } catch (error) {
      if (!(error instanceof AltUnavailable && error.status === 404))
        console.warn("[markets-relay] flow scan failed", { symbol });
    }
  });
  if (results.length < liquidSymbols.length * MIN_SCANNED)
    throw new Error(
      `Only ${results.length} of ${liquidSymbols.length} chains answered.`,
    );
  const all = results
    .flatMap((result) => result.contracts)
    .sort((a, b) => b.premium - a.premium);
  const kept = (side: Side) =>
    all.filter((item) => item.side === side).slice(0, KEPT_PER_SIDE);
  const snapshot: Snapshot = {
    contracts: [...kept("call"), ...kept("put")].sort(
      (a, b) => b.premium - a.premium,
    ),
    symbols: results
      .map((result) => result.summary)
      .sort(
        (a, b) => b.callPremium + b.putPremium - a.callPremium - a.putPremium,
      ),
    scanned: results.length,
    asOf: new Date(asOf * 1000).toISOString(),
    fetchedAt: Date.now(),
  };
  await writeDocument(SOURCE, "snapshot", snapshot, { versions: false });
}

const due = (snapshot: Snapshot | null) =>
  !snapshot ||
  (inSession()
    ? Date.now() - snapshot.fetchedAt >= SCAN_TTL_MS
    : !coversLastClose(snapshot.fetchedAt));

async function refresh() {
  if (due(await load())) await build();
}

export const warmFlow = () => singleFlight("options-flow", refresh);

export async function optionFlow(query: {
  limit: number;
  minPremium: number;
  side: Side | "all";
}): Promise<AltResult<OptionFlow>> {
  const snapshot = await load();
  if (due(snapshot)) startInBackground("options-flow", refresh);
  if (!snapshot)
    throw new AltUnavailable(
      "The option scan is being built. Try again in a few minutes.",
      503,
    );
  const today = newYorkDate(new Date());
  return {
    data: {
      contracts: snapshot.contracts
        .filter(
          (item) =>
            item.premium >= query.minPremium &&
            (query.side === "all" || item.side === query.side),
        )
        .slice(0, query.limit)
        // Counted from today: the scan may be of an earlier session.
        .map((item) => ({
          ...item,
          daysToExpiry: daysBetween(today, item.expiry),
        })),
      symbols: snapshot.symbols,
      scanned: snapshot.scanned,
    },
    source:
      "Yahoo Finance option chains, nearest expiries of liquid names; no trade direction",
    asOf: snapshot.asOf,
    fetchedAt: snapshot.fetchedAt,
    stale: inSession()
      ? Date.now() - snapshot.fetchedAt > 3 * SCAN_TTL_MS
      : !coversLastClose(snapshot.fetchedAt),
  };
}
