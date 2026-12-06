import { z } from "zod";
import { cached } from "../cache";
import { altJson } from "../http";
import { type AltResult, AltUnavailable } from "../types";
import type { Auction, AuctionBoard } from "./types";

const BASE = "https://www.treasurydirect.gov/TA_WS/securities";

const record = z.record(z.string(), z.unknown());
type Row = z.infer<typeof record>;

const text = (row: Row, key: string) => {
  const value = row[key];
  return typeof value === "string" && value !== "" ? value : null;
};
const amount = (row: Row, key: string) => {
  const raw = text(row, key);
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};
const day = (row: Row, key: string) => text(row, key)?.slice(0, 10) ?? null;

export function toAuction(row: Row): Auction {
  const indirect = amount(row, "indirectBiddersCompetitiveParAwarded");
  const direct = amount(row, "directBiddersCompetitiveParAwarded");
  const dealers = amount(row, "primaryDealersCompetitiveParAwarded");
  const total = (indirect ?? 0) + (direct ?? 0) + (dealers ?? 0);
  const share = (value: number | null) =>
    value != null && total > 0 ? value / total : null;
  return {
    cusip: text(row, "cusip") ?? "",
    type: text(row, "type") ?? text(row, "securityType") ?? "",
    term: text(row, "securityTerm") ?? "",
    auctionDate:
      day(row, "auctionDate") ?? day(row, "competitiveAuctionCloseDate") ?? "",
    issueDate: day(row, "issueDate") ?? "",
    maturityDate: day(row, "maturityDate"),
    offering: amount(row, "offeringAmount"),
    highYield:
      amount(row, "highYield") ??
      amount(row, "highInvestmentRate") ??
      amount(row, "highDiscountMargin"),
    bidToCover: amount(row, "bidToCoverRatio"),
    indirect: share(indirect),
    direct: share(direct),
    dealers: share(dealers),
    reopening: text(row, "reopening") === "Yes",
  };
}

async function load(path: string) {
  const rows = await altJson<unknown>("TreasuryDirect", `${BASE}/${path}`, {
    timeoutMs: 30_000,
    maxBytes: 5_000_000,
  });
  const parsed = z.array(record).safeParse(rows);
  if (!parsed.success)
    throw new AltUnavailable("TreasuryDirect sent unexpected data.");
  return parsed.data;
}

/** Announced and completed marketable Treasury auctions from TreasuryDirect. */
export async function treasuryAuctions(): Promise<AltResult<AuctionBoard>> {
  const { value, fetchedAt, stale } = await cached({
    source: "treasury-auctions",
    key: "v2",
    ttlMs: 60 * 60_000,
    schema: z.object({ upcoming: z.array(record), results: z.array(record) }),
    load: async () => {
      const [upcoming, results] = await Promise.all([
        load("upcoming?format=json"),
        load("auctioned?format=json&days=90"),
      ]);
      if (!results.length)
        throw new AltUnavailable("TreasuryDirect returned no auctions.");
      return { upcoming, results };
    },
  });
  const upcoming = value.upcoming
    .map(toAuction)
    .sort((a, b) => a.auctionDate.localeCompare(b.auctionDate));
  const results = value.results
    .map(toAuction)
    .filter((auction) => auction.highYield != null)
    .sort((a, b) => b.auctionDate.localeCompare(a.auctionDate));
  return {
    data: { upcoming, results },
    source: "TreasuryDirect auction announcements and results",
    asOf: results[0]?.auctionDate ?? null,
    fetchedAt,
    stale,
  };
}
