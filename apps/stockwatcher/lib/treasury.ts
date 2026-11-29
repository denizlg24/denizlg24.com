import "server-only";
import { z } from "zod";
import { relayDataset } from "./relay-datasets";

export const curveTenors = [
  "1M",
  "2M",
  "3M",
  "4M",
  "6M",
  "1Y",
  "2Y",
  "3Y",
  "5Y",
  "7Y",
  "10Y",
  "20Y",
  "30Y",
] as const;

export type CurveTenor = (typeof curveTenors)[number];
export type CurvePoint = {
  date: string;
  yields: Partial<Record<CurveTenor, number>>;
};

export const comparisonOffsets = {
  "1w": { days: 7 },
  "1m": { months: 1 },
  "3m": { months: 3 },
  "6m": { months: 6 },
  "1y": { years: 1 },
  "2y": { years: 2 },
} as const;

export type ComparisonKey = keyof typeof comparisonOffsets;

const curves = z.array(
  z.object({
    label: z.string(),
    requested: z.string().nullable(),
    date: z.string(),
    yields: z.partialRecord(z.enum(curveTenors), z.number()),
  }),
);

export async function yieldCurve(compare: ComparisonKey[], on?: string) {
  const result = await relayDataset(
    "treasury.par",
    { compare: compare.join(","), on },
    curves,
  );
  return result.data;
}

const history = z.object({
  rows: z.array(
    z.object({
      date: z.string(),
      yields: z.partialRecord(z.enum(curveTenors), z.number()),
    }),
  ),
});

/** Every daily par curve from `years` calendar years back to today, oldest first. */
export async function curveHistory(years: number): Promise<CurvePoint[]> {
  const result = await relayDataset("treasury.curve", { years }, history);
  return result.data.rows;
}
