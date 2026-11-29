import "server-only";
import { z } from "zod";
import { remember } from "./redis";
import { relayDataset } from "./relay-datasets";

export const factorKeys = ["mkt", "smb", "hml", "rmw", "cma", "mom"] as const;
export type FactorKey = (typeof factorKeys)[number];
export type FactorRow = Record<FactorKey | "rf", number>;
export type FactorData = {
  rows: Map<number, FactorRow>;
  days: number[];
  first: number;
  last: number;
};

const factorRows = z.object({
  rows: z.array(
    z.object({
      day: z.number(),
      mkt: z.number(),
      smb: z.number(),
      hml: z.number(),
      rmw: z.number(),
      cma: z.number(),
      mom: z.number(),
      rf: z.number(),
    }),
  ),
});

const TTL_MS = 24 * 3_600_000;

export async function famaFrench(): Promise<FactorData> {
  const data = await remember({
    key: "french:factors",
    ttlMs: TTL_MS,
    schema: factorRows,
    load: async () =>
      (await relayDataset("french.factors", {}, factorRows)).data,
  });
  const rows = new Map<number, FactorRow>();
  for (const { day, ...row } of data.rows) rows.set(day, row);
  const days = [...rows.keys()].sort((a, b) => a - b);
  const first = days[0];
  const last = days.at(-1);
  if (first === undefined || last === undefined)
    throw new Error("The factor data could not be read.");
  return { rows, days, first, last };
}
