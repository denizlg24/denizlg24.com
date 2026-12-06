import "server-only";
import { z } from "zod";
import { relayDataset } from "./relay-datasets";

export type MacroObservation = { date: string; value: number };

export type MacroSeries = {
  id: string;
  title: string | null;
  frequency: string | null;
  units: string | null;
  observations: MacroObservation[];
  source: "FRED API" | "FRED";
};

const SERIES_ID = /^[A-Za-z0-9_.-]{1,40}$/;

const macroSeries = z.object({
  id: z.string(),
  title: z.string().nullable(),
  frequency: z.string().nullable(),
  units: z.string().nullable(),
  observations: z.array(z.object({ date: z.string(), value: z.number() })),
  source: z.enum(["FRED API", "FRED"]),
});

export async function fredSeries(
  rawId: string,
  from?: string,
  withTitle = false,
): Promise<MacroSeries> {
  const id = rawId.trim().toUpperCase();
  if (!SERIES_ID.test(id))
    throw new Error(`"${rawId}" is not a FRED series id.`);
  const result = await relayDataset(
    "fred.full",
    { id, from, title: withTitle ? 1 : undefined },
    macroSeries,
  );
  return result.data;
}
