import "server-only";
import { z } from "zod";
import type { AltResult } from "./alt/types";
import { type MetricsSnapshot, metricsSnapshotSchema } from "./fundamentals";
import { remember } from "./redis";
import { relayDataset } from "./relay-datasets";

const resultSchema = z.object({
  data: metricsSnapshotSchema,
  source: z.string(),
  asOf: z.string().nullable(),
  fetchedAt: z.number(),
  stale: z.boolean(),
});

/** Every stock's ratios. Throws `AltUnavailable` (503) while the relay is still reading filings. */
export const fundamentalMetrics = (): Promise<AltResult<MetricsSnapshot>> =>
  remember({
    key: "fundamental-metrics:v1",
    ttlMs: 30 * 60_000,
    schema: resultSchema,
    load: () => relayDataset("fundamentals.metrics", {}, metricsSnapshotSchema),
  });
