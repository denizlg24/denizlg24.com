import { z } from "zod";

export const relsLookbacks = ["6M", "1Y", "3Y"] as const;
export type RelsLookback = (typeof relsLookbacks)[number];
export const relsLookbackYears: Record<RelsLookback, number> = {
  "6M": 0.5,
  "1Y": 1,
  "3Y": 3,
};

export const peerSources = ["yahoo", "sector", "supply", "custom"] as const;
export type PeerSource = (typeof peerSources)[number];

export const maxCustomPeers = 12;

export const relsPeerSchema = z.object({
  ticker: z.string(),
  name: z.string().nullable(),
  sources: z.array(z.enum(peerSources)),
  /** Supply-chain roles relative to the viewed company (customer, supplier, …). */
  roles: z.array(z.string()),
  industry: z.string().nullable(),
  /** Pearson correlation of daily returns. */
  correlation: z.number().nullable(),
  /** Beta of the viewed ticker regressed on this peer. */
  beta: z.number().nullable(),
  /** Total return over the lookback, as a fraction. */
  periodReturn: z.number().nullable(),
  marketCap: z.number().nullable(),
  observations: z.number(),
});
export type RelsPeer = z.infer<typeof relsPeerSchema>;

const relsHolderSchema = z.object({
  holder: z.string(),
  percentHeld: z.number().nullable(),
  value: z.number().nullable(),
  change: z.number().nullable(),
});

export const relsFundSchema = z.object({
  name: z.string(),
  symbol: z.string().nullable(),
  /** Fraction of the company held by the fund (Yahoo) or of the fund's assets (N-PORT). */
  weight: z.number().nullable(),
  weightOf: z.enum(["company", "fund"]),
  source: z.enum(["yahoo", "nport", "sector"]),
  asOf: z.string().nullable(),
});
export type RelsFund = z.infer<typeof relsFundSchema>;

const relsOfficerSchema = z.object({
  name: z.string(),
  title: z.string().nullable(),
});

export const relsPeersPartSchema = z.object({
  peers: z.array(relsPeerSchema),
});

export const relationshipsSchema = z.object({
  ticker: z.string(),
  name: z.string(),
  sector: z.string().nullable(),
  industry: z.string().nullable(),
  lookback: z.enum(relsLookbacks),
  self: z.object({
    periodReturn: z.number().nullable(),
    marketCap: z.number().nullable(),
    observations: z.number(),
  }),
  peers: z.array(relsPeerSchema),
  holders: z.array(relsHolderSchema),
  funds: z.array(relsFundSchema),
  officers: z.array(relsOfficerSchema),
  indices: z.array(z.string()),
  /** Candidate count each source contributed before the cap. */
  sourceCounts: z.record(z.enum(peerSources), z.number()),
});
export type Relationships = z.infer<typeof relationshipsSchema>;

export function parseCustomPeers(raw: string | null, self: string): string[] {
  if (!raw) return [];
  return [
    ...new Set(
      raw
        .split(",")
        .map((item) => item.trim().toUpperCase())
        .filter(
          (item) =>
            item && item !== self && /^[A-Z0-9^][A-Z0-9.^=-]{0,19}$/.test(item),
        ),
    ),
  ]
    .sort()
    .slice(0, maxCustomPeers);
}
