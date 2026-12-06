import { z } from "zod";
import { cached } from "../cache";
import { altJson } from "../http";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";
import type {
  CotBoard,
  CotGroup,
  CotHistory,
  CotMarket,
  CotPoint,
  CotTrader,
} from "./types";

type Market = { code: string; name: string; sector: string; symbol: string };
type TraderFields = CotTrader & { long: string; short: string };

/** CFTC Commitments of Traders: Tuesday positions, released Friday afternoon. */
const groups: Record<
  CotGroup,
  {
    dataset: string;
    label: string;
    headline: string;
    traders: TraderFields[];
    markets: Market[];
  }
> = {
  commodities: {
    dataset: "72hh-3qpy",
    label: "CFTC disaggregated futures-only Commitments of Traders",
    headline: "managed",
    traders: [
      {
        key: "managed",
        label: "Managed money",
        long: "m_money_positions_long_all",
        short: "m_money_positions_short_all",
      },
      {
        key: "producers",
        label: "Producers and merchants",
        long: "prod_merc_positions_long",
        short: "prod_merc_positions_short",
      },
      {
        key: "swaps",
        label: "Swap dealers",
        long: "swap_positions_long_all",
        short: "swap__positions_short_all",
      },
      {
        key: "other",
        label: "Other reportables",
        long: "other_rept_positions_long",
        short: "other_rept_positions_short",
      },
    ],
    markets: [
      { code: "067651", name: "WTI crude", sector: "Energy", symbol: "CL=F" },
      { code: "06765T", name: "Brent crude", sector: "Energy", symbol: "BZ=F" },
      { code: "023651", name: "Natural gas", sector: "Energy", symbol: "NG=F" },
      {
        code: "111659",
        name: "RBOB gasoline",
        sector: "Energy",
        symbol: "RB=F",
      },
      { code: "022651", name: "Heating oil", sector: "Energy", symbol: "HO=F" },
      { code: "088691", name: "Gold", sector: "Metals", symbol: "GC=F" },
      { code: "084691", name: "Silver", sector: "Metals", symbol: "SI=F" },
      { code: "085692", name: "Copper", sector: "Metals", symbol: "HG=F" },
      { code: "076651", name: "Platinum", sector: "Metals", symbol: "PL=F" },
      { code: "075651", name: "Palladium", sector: "Metals", symbol: "PA=F" },
      { code: "002602", name: "Corn", sector: "Agriculture", symbol: "ZC=F" },
      { code: "001602", name: "Wheat", sector: "Agriculture", symbol: "ZW=F" },
      {
        code: "005602",
        name: "Soybeans",
        sector: "Agriculture",
        symbol: "ZS=F",
      },
      { code: "083731", name: "Coffee", sector: "Agriculture", symbol: "KC=F" },
      {
        code: "080732",
        name: "Sugar No.11",
        sector: "Agriculture",
        symbol: "SB=F",
      },
      { code: "073732", name: "Cocoa", sector: "Agriculture", symbol: "CC=F" },
      { code: "033661", name: "Cotton", sector: "Agriculture", symbol: "CT=F" },
      {
        code: "057642",
        name: "Live cattle",
        sector: "Agriculture",
        symbol: "LE=F",
      },
      {
        code: "054642",
        name: "Lean hogs",
        sector: "Agriculture",
        symbol: "HE=F",
      },
    ],
  },
  treasuries: {
    dataset: "gpe5-46if",
    label: "CFTC Traders in Financial Futures, futures only",
    headline: "leveraged",
    traders: [
      {
        key: "leveraged",
        label: "Leveraged funds",
        long: "lev_money_positions_long",
        short: "lev_money_positions_short",
      },
      {
        key: "assetManagers",
        label: "Asset managers",
        long: "asset_mgr_positions_long",
        short: "asset_mgr_positions_short",
      },
      {
        key: "dealers",
        label: "Dealers",
        long: "dealer_positions_long_all",
        short: "dealer_positions_short_all",
      },
    ],
    markets: [
      {
        code: "042601",
        name: "2-year note",
        sector: "Treasuries",
        symbol: "ZT=F",
      },
      {
        code: "044601",
        name: "5-year note",
        sector: "Treasuries",
        symbol: "ZF=F",
      },
      {
        code: "043602",
        name: "10-year note",
        sector: "Treasuries",
        symbol: "ZN=F",
      },
      {
        code: "043607",
        name: "Ultra 10-year",
        sector: "Treasuries",
        symbol: "TN=F",
      },
      { code: "020601", name: "Bond", sector: "Treasuries", symbol: "ZB=F" },
      {
        code: "020604",
        name: "Ultra bond",
        sector: "Treasuries",
        symbol: "UB=F",
      },
    ],
  },
};

const pointDoc = z.array(
  z.object({
    code: z.string(),
    date: z.string(),
    openInterest: z.number(),
    long: z.record(z.string(), z.number()),
    short: z.record(z.string(), z.number()),
  }),
);

const YEARS = 3;

async function groupHistory(group: CotGroup) {
  const config = groups[group];
  const since = new Date(Date.now() - YEARS * 365.25 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return cached({
    source: "cftc-cot",
    key: `${group}:v1`,
    ttlMs: 6 * 3_600_000,
    schema: pointDoc,
    load: async () => {
      const fields = [
        "cftc_contract_market_code",
        "report_date_as_yyyy_mm_dd",
        "open_interest_all",
        ...config.traders.flatMap((t) => [t.long, t.short]),
      ];
      const codes = config.markets.map((m) => `'${m.code}'`).join(",");
      const query = new URLSearchParams({
        $select: fields.join(","),
        $where: `cftc_contract_market_code in(${codes}) AND report_date_as_yyyy_mm_dd >= '${since}'`,
        $order: "report_date_as_yyyy_mm_dd",
        $limit: "10000",
      });
      const rows = await altJson<Record<string, string>[]>(
        "CFTC Commitments of Traders",
        `https://publicreporting.cftc.gov/resource/${config.dataset}.json?${query}`,
        { timeoutMs: 30_000 },
      );
      if (!Array.isArray(rows) || !rows.length)
        throw new AltUnavailable("CFTC returned no positions.");
      return rows.map((row) => {
        const num = (field: string) => Number(row[field] ?? 0) || 0;
        return {
          code: row.cftc_contract_market_code ?? "",
          date: (row.report_date_as_yyyy_mm_dd ?? "").slice(0, 10),
          openInterest: num("open_interest_all"),
          long: Object.fromEntries(
            config.traders.map((t) => [t.key, num(t.long)]),
          ),
          short: Object.fromEntries(
            config.traders.map((t) => [t.key, num(t.short)]),
          ),
        };
      });
    },
  });
}

const toPoint = (row: z.infer<typeof pointDoc>[number]): CotPoint => ({
  date: row.date,
  openInterest: row.openInterest,
  long: row.long,
  short: row.short,
  net: Object.fromEntries(
    Object.keys(row.long).map((key) => [
      key,
      (row.long[key] ?? 0) - (row.short[key] ?? 0),
    ]),
  ),
});

const publicTraders = (group: CotGroup): CotTrader[] =>
  groups[group].traders.map(({ key, label }) => ({ key, label }));

export function isCotGroup(value: string): value is CotGroup {
  return Object.hasOwn(groups, value);
}

export async function cotBoard(group: CotGroup): Promise<AltResult<CotBoard>> {
  const config = groups[group];
  const { value, fetchedAt, stale } = await groupHistory(group);
  const headline = config.headline;
  const markets: CotMarket[] = config.markets.flatMap((market) => {
    const points = value
      .filter((row) => row.code === market.code)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(toPoint);
    const latest = points.at(-1);
    if (!latest) return [];
    const nets = points.map((p) => p.net[headline] ?? 0);
    const low = Math.min(...nets);
    const high = Math.max(...nets);
    const now = latest.net[headline] ?? 0;
    const previous = points.at(-2)?.net[headline];
    return [
      {
        ...market,
        latest,
        weekChange: previous == null ? null : now - previous,
        index: high > low ? ((now - low) / (high - low)) * 100 : null,
        netShare: latest.openInterest ? now / latest.openInterest : null,
      },
    ];
  });
  const reportDate = markets
    .map((m) => m.latest.date)
    .sort()
    .at(-1);
  if (!reportDate) throw new AltUnavailable("CFTC returned no positions.");
  return {
    data: {
      group,
      headline,
      traders: publicTraders(group),
      reportDate,
      markets,
    },
    source: config.label,
    asOf: reportDate,
    fetchedAt,
    stale,
  };
}

export async function cotHistory(
  group: CotGroup,
  code: string,
): Promise<AltResult<CotHistory>> {
  const config = groups[group];
  const market = config.markets.find((m) => m.code === code);
  if (!market) throw new AltBadRequest("Unknown CFTC market.");
  const { value, fetchedAt, stale } = await groupHistory(group);
  const points = value
    .filter((row) => row.code === code)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(toPoint);
  return {
    data: {
      group,
      code,
      name: market.name,
      traders: publicTraders(group),
      points,
    },
    source: config.label,
    asOf: points.at(-1)?.date ?? null,
    fetchedAt,
    stale,
  };
}

export const cotMarkets = (group: CotGroup) =>
  groups[group].markets.map(({ code, name, symbol }) => ({
    code,
    name,
    symbol,
  }));
