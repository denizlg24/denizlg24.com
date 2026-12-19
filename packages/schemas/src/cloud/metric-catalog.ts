import { z } from "zod";

import { cloudDateTimeSchema } from "./common";
import { metricSeriesNameSchema } from "./ops";

/**
 * Formatting only: what stops a chart rendering 4294967296 as a count.
 */
export const METRIC_UNITS = [
  "percent",
  "bytes",
  "bytes_per_second",
  "count",
  "celsius",
  "ratio",
  "seconds",
  "milliseconds",
  "megahertz",
  "rpm",
  "volts",
  "watts",
  "amps",
] as const;
export const metricUnitSchema = z.enum(METRIC_UNITS);
export type MetricUnit = z.infer<typeof metricUnitSchema>;

/**
 * Whatever the sampler has actually written recently, so pickers offer real
 * series rather than a hand-maintained list that drifts from the collectors.
 *
 * `label` and `group` are resolved server-side because that is the only place
 * a container id can be turned back into a container name.
 */
export const metricCatalogEntrySchema = z.object({
  name: metricSeriesNameSchema,
  label: z.string(),
  group: z.string(),
  unit: metricUnitSchema,
  lastValue: z.number().nullable(),
  lastSeenAt: cloudDateTimeSchema.nullable(),
});
export type MetricCatalogEntry = z.infer<typeof metricCatalogEntrySchema>;

export const metricCatalogResponseSchema = z.object({
  series: z.array(metricCatalogEntrySchema),
});
export type MetricCatalogResponse = z.infer<typeof metricCatalogResponseSchema>;
