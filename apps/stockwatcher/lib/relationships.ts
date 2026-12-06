import "server-only";
import { z } from "zod";
import constituents from "@/data/sp500.json";
import { etfHoldingsSchema } from "./alt/sec/schemas";
import { type AltResult, AltUnavailable } from "./alt/types";
import { regression } from "./analytics";
import { history } from "./market";
import type { ChartPoint } from "./models";
import { mapLimit } from "./pool";
import { remember } from "./redis";
import {
  type PeerSource,
  type Relationships,
  type RelsFund,
  type RelsLookback,
  type RelsPeer,
  relationshipsSchema,
  relsLookbackYears,
  relsPeersPartSchema,
} from "./relationship-types";
import { relay } from "./relay-data";
import { relayDocument } from "./relay-datasets";
import { yahooSector } from "./sectors";
import type { InstrumentProfile } from "./security-types";
import { cachedSupplyLinks } from "./supply-chain";
import { universes } from "./universes";

const MAX_CANDIDATES = 30;
const SECTOR_LIMIT = 15;
const SUPPLY_LIMIT = 10;
const TTL_MS = 30 * 60_000;

/** Large ETFs whose latest N-PORT may already sit in the alt cache; never fetched here. */
const trackedEtfs = [
  "SPY",
  "IVV",
  "VOO",
  "VTI",
  "QQQ",
  "DIA",
  "IWM",
  "RSP",
  "VUG",
  "VTV",
  "SCHD",
  "VGT",
  "SMH",
  "SOXX",
  "ARKK",
  "XLK",
  "XLF",
  "XLV",
  "XLE",
  "XLI",
  "XLY",
  "XLP",
  "XLU",
  "XLB",
  "XLRE",
  "XLC",
];

const sectorSpdr: Record<string, [string, string]> = {
  "Information Technology": ["XLK", "Technology Select Sector SPDR"],
  Financials: ["XLF", "Financial Select Sector SPDR"],
  "Health Care": ["XLV", "Health Care Select Sector SPDR"],
  Energy: ["XLE", "Energy Select Sector SPDR"],
  Industrials: ["XLI", "Industrial Select Sector SPDR"],
  "Consumer Discretionary": [
    "XLY",
    "Consumer Discretionary Select Sector SPDR",
  ],
  "Consumer Staples": ["XLP", "Consumer Staples Select Sector SPDR"],
  Utilities: ["XLU", "Utilities Select Sector SPDR"],
  Materials: ["XLB", "Materials Select Sector SPDR"],
  "Real Estate": ["XLRE", "Real Estate Select Sector SPDR"],
  "Communication Services": [
    "XLC",
    "Communication Services Select Sector SPDR",
  ],
};

const sp500 = new Map(constituents.map((item) => [item.symbol, item]));

async function settle<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

function instruments() {
  const memo = new Map<string, Promise<InstrumentProfile | null>>();
  return (symbol: string) => {
    let found = memo.get(symbol);
    if (!found) {
      found = settle(relay.instrument(symbol));
      memo.set(symbol, found);
    }
    return found;
  };
}
type InstrumentLookup = ReturnType<typeof instruments>;

const periodReturn = (points: ChartPoint[]) =>
  points.length > 1
    ? points[points.length - 1].close / points[0].close - 1
    : null;

async function closes(symbol: string, lookback: RelsLookback) {
  const data = await settle(history(symbol, relsLookbackYears[lookback], "1d"));
  return data?.points ?? [];
}

async function sectorCandidates(
  ticker: string,
  sector: string | null,
  industry: string | null,
  lookup: InstrumentLookup,
): Promise<string[]> {
  const gics = sp500.get(ticker)?.sector;
  const pool = constituents.filter(
    (item) =>
      item.symbol !== ticker &&
      (gics
        ? item.sector === gics
        : sector != null && yahooSector(item.sector) === sector),
  );
  if (!pool.length) return [];
  const profiled = await mapLimit(pool, 8, async (item) => ({
    symbol: item.symbol,
    profile: await lookup(item.symbol),
  }));
  const byCap = (a: (typeof profiled)[number], b: (typeof profiled)[number]) =>
    (b.profile?.profile.marketCap ?? 0) - (a.profile?.profile.marketCap ?? 0);
  const sameIndustry = industry
    ? profiled.filter((item) => item.profile?.profile.industry === industry)
    : [];
  const chosen =
    sameIndustry.length >= 3
      ? sameIndustry.toSorted(byCap).slice(0, SECTOR_LIMIT)
      : profiled.toSorted(byCap).slice(0, 8);
  return chosen.map((item) => item.symbol);
}

async function supplyCandidates(ticker: string) {
  const links = await settle(cachedSupplyLinks(ticker));
  const roles = new Map<string, Set<string>>();
  for (const link of links ?? []) {
    if (!link.ticker || link.role === "mention") continue;
    const symbol = link.ticker.toUpperCase();
    if (symbol === ticker) continue;
    const set = roles.get(symbol) ?? new Set<string>();
    set.add(link.role);
    roles.set(symbol, set);
  }
  return new Map([...roles].slice(0, SUPPLY_LIMIT));
}

async function measure(
  symbol: string,
  self: ChartPoint[],
  lookback: RelsLookback,
  lookup: InstrumentLookup,
): Promise<Omit<RelsPeer, "sources" | "roles">> {
  const [points, profile] = await Promise.all([
    closes(symbol, lookback),
    lookup(symbol),
  ]);
  const fit = points.length && self.length ? regression(self, points) : null;
  return {
    ticker: symbol,
    name: profile?.symbol.name ?? null,
    industry: profile?.profile.industry ?? null,
    correlation: fit?.correlation ?? null,
    beta: fit?.beta ?? null,
    periodReturn: periodReturn(points),
    marketCap: profile?.profile.marketCap ?? null,
    observations: fit?.observations ?? 0,
  };
}

async function measureAll(
  candidates: Map<string, { sources: Set<PeerSource>; roles: Set<string> }>,
  self: ChartPoint[],
  lookback: RelsLookback,
  lookup: InstrumentLookup,
): Promise<RelsPeer[]> {
  const entries = [...candidates];
  return mapLimit(entries, 6, async ([symbol, meta]) => ({
    ...(await measure(symbol, self, lookback, lookup)),
    sources: [...meta.sources],
    roles: [...meta.roles],
  }));
}

async function etfOwnership(ticker: string): Promise<RelsFund[]> {
  const reports = await Promise.all(
    trackedEtfs.map((symbol) =>
      relayDocument("sec-nport", symbol, etfHoldingsSchema),
    ),
  );
  const found: RelsFund[] = [];
  for (const report of reports) {
    const line = report?.holdings.find(
      (holding) => holding.ticker?.toUpperCase() === ticker,
    );
    if (!report || !line) continue;
    found.push({
      name:
        report.series && report.series !== "N/A" ? report.series : report.fund,
      symbol: report.symbol,
      weight:
        line.percentOfNetAssets == null ? null : line.percentOfNetAssets / 100,
      weightOf: "fund",
      source: "nport",
      asOf: report.reportDate || null,
    });
  }
  const spdr = sectorSpdr[sp500.get(ticker)?.sector ?? ""];
  if (spdr && !found.some((fund) => fund.symbol === spdr[0]))
    found.push({
      name: spdr[1],
      symbol: spdr[0],
      weight: null,
      weightOf: "fund",
      source: "sector",
      asOf: null,
    });
  return found;
}

function memberships(ticker: string) {
  const groups = Object.entries(universes)
    .filter(([, members]) => (members as readonly string[]).includes(ticker))
    .map(([name]) => name);
  return sp500.has(ticker) ? ["S&P 500", ...groups] : groups;
}

async function base(
  ticker: string,
  lookback: RelsLookback,
): Promise<Relationships> {
  const lookup = instruments();
  const [peers, holders, people, instrument, self] = await Promise.all([
    settle(relay.peers(ticker)),
    settle(relay.holders(ticker)),
    settle(relay.people(ticker)),
    lookup(ticker),
    closes(ticker, lookback),
  ]);
  if (!peers && !holders && !people && !instrument && !self.length)
    throw new AltUnavailable(
      `Relationship data for ${ticker} is unavailable.`,
      502,
      false,
    );
  const sector = peers?.sector ?? instrument?.profile.sector ?? null;
  const industry = peers?.industry ?? instrument?.profile.industry ?? null;
  const [sectorPeers, supply, etfs] = await Promise.all([
    sectorCandidates(ticker, sector, industry, lookup),
    supplyCandidates(ticker),
    etfOwnership(ticker),
  ]);

  const candidates = new Map<
    string,
    { sources: Set<PeerSource>; roles: Set<string> }
  >();
  const add = (
    symbol: string,
    source: PeerSource,
    roles: Iterable<string> = [],
  ) => {
    if (symbol === ticker) return;
    const entry = candidates.get(symbol) ?? {
      sources: new Set(),
      roles: new Set(),
    };
    entry.sources.add(source);
    for (const role of roles) entry.roles.add(role);
    candidates.set(symbol, entry);
  };
  for (const peer of peers?.peers ?? [])
    add(peer.ticker.toUpperCase(), "yahoo");
  for (const [symbol, roles] of supply) add(symbol, "supply", roles);
  for (const symbol of sectorPeers) add(symbol, "sector");
  const capped = new Map([...candidates].slice(0, MAX_CANDIDATES));

  const sourceCounts: Record<PeerSource, number> = {
    yahoo: peers?.peers.length ?? 0,
    sector: sectorPeers.length,
    supply: supply.size,
    custom: 0,
  };
  return {
    ticker,
    name: instrument?.symbol.name ?? ticker,
    sector,
    industry,
    lookback,
    self: {
      periodReturn: periodReturn(self),
      marketCap: instrument?.profile.marketCap ?? null,
      observations: self.length,
    },
    peers: await measureAll(capped, self, lookback, lookup),
    holders: (holders?.institutions ?? []).slice(0, 10).map((holder) => ({
      holder: holder.holder,
      percentHeld: holder.percentHeld,
      value: holder.value,
      change: holder.change,
    })),
    funds: [
      ...(holders?.funds ?? []).slice(0, 8).map(
        (fund): RelsFund => ({
          name: fund.holder.replace(/^[A-Z0-9 ,.&]+-\s*(?=\S)/, ""),
          symbol: null,
          weight: fund.percentHeld,
          weightOf: "company",
          source: "yahoo",
          asOf: fund.reportedAt,
        }),
      ),
      ...etfs,
    ],
    officers: (people?.officers ?? []).slice(0, 8).map((officer) => ({
      name: officer.name,
      title: officer.title,
    })),
    indices: memberships(ticker),
    sourceCounts,
  };
}

/**
 * Peers with return correlation, beta and period return over the lookback,
 * plus holders, fund ownership, officers and memberships. The shared part is
 * cached per (ticker, lookback); hand-added peers per (ticker, lookback, set).
 */
export async function relationships(
  ticker: string,
  lookback: RelsLookback,
  custom: string[],
): Promise<AltResult<Relationships>> {
  const shared = await remember({
    key: `rels:v2:${ticker}:${lookback}`,
    ttlMs: TTL_MS,
    schema: z.object({ value: relationshipsSchema, fetchedAt: z.number() }),
    load: async () => ({
      value: await base(ticker, lookback),
      fetchedAt: Date.now(),
    }),
  });
  const known = new Set(shared.value.peers.map((peer) => peer.ticker));
  const extra = custom.filter((symbol) => !known.has(symbol));
  const added = extra.length
    ? await remember({
        key: `rels-custom:v2:${ticker}:${lookback}:${extra.join(",")}`,
        ttlMs: TTL_MS,
        schema: z.object({ value: relsPeersPartSchema, fetchedAt: z.number() }),
        load: async () => {
          const self = await closes(ticker, lookback);
          return {
            fetchedAt: Date.now(),
            value: {
              peers: await measureAll(
                new Map(
                  extra.map((symbol) => [
                    symbol,
                    {
                      sources: new Set<PeerSource>(["custom"]),
                      roles: new Set<string>(),
                    },
                  ]),
                ),
                self,
                lookback,
                instruments(),
              ),
            },
          };
        },
      })
    : null;
  const tagged = shared.value.peers.map((peer) =>
    custom.includes(peer.ticker) && !peer.sources.includes("custom")
      ? { ...peer, sources: [...peer.sources, "custom" as const] }
      : peer,
  );
  return {
    data: {
      ...shared.value,
      peers: [...tagged, ...(added?.value.peers ?? [])],
      sourceCounts: { ...shared.value.sourceCounts, custom: custom.length },
    },
    source:
      "Yahoo Finance prices, peers, holders and officers · S&P 500 sector constituents · cached SPLC links · SEC N-PORT",
    asOf: null,
    fetchedAt: Math.min(
      shared.fetchedAt,
      added?.fetchedAt ?? Number.POSITIVE_INFINITY,
    ),
    stale: false,
  };
}
