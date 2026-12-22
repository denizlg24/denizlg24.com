import { z } from "zod";

export const betaIntervals = ["1d", "1wk", "15d", "30d", "60d"] as const;
export type BetaInterval = (typeof betaIntervals)[number];
export const betaIntervalLabels: Record<BetaInterval, string> = {
  "1d": "Daily",
  "1wk": "Weekly",
  "15d": "15 days",
  "30d": "30 days",
  "60d": "60 days",
};
/** Trading days each return spans. */
export const betaIntervalDays: Record<BetaInterval, number> = {
  "1d": 1,
  "1wk": 5,
  "15d": 15,
  "30d": 30,
  "60d": 60,
};
export const betaDisplays = [
  "rolling",
  "scatter",
  "table",
  "residual",
] as const;
export type BetaDisplay = (typeof betaDisplays)[number];

const symbol = z.string().regex(/^[A-Z0-9^][A-Z0-9.^=-]{0,19}$/);
export const betaConfigSchema = z.object({
  benchmarks: z.array(symbol).min(1).max(4).default(["^GSPC"]),
  interval: z.enum(betaIntervals).default("1d"),
  years: z.number().int().min(1).max(20).default(2),
  /** Rolling windows, in observations of `interval`. */
  windows: z
    .array(z.number().int().min(10).max(500))
    .min(1)
    .max(4)
    .default([60]),
  displays: z
    .array(z.enum(betaDisplays))
    .min(1)
    .max(4)
    .default(["rolling", "scatter", "table"]),
  band: z.boolean().default(true),
  adjusted: z.boolean().default(false),
});
export type BetaConfig = z.infer<typeof betaConfigSchema>;
export const defaultBetaConfig: BetaConfig = betaConfigSchema.parse({});
