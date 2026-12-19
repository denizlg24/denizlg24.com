import type { MetricCatalogEntry } from "@repo/schemas/cloud";
import { sql } from "drizzle-orm";

import type { Database } from "../db";
import { metricsSamples } from "../db/schema";
import { compareMetricGroups, describeMetricSeries } from "./metric-labels";

/**
 * The distinct series the sampler has actually written recently, so pickers
 * offer real targets instead of a hand-maintained list that drifts from the
 * collectors.
 */
export async function metricCatalog(
  db: Database,
  options: {
    sinceHours?: number;
    /** Container id to name, so the picker never shows a bare sha. */
    containerNames?: ReadonlyMap<string, string>;
    /**
     * Narrows the scan to one family of collectors. Applied in SQL rather than
     * by the caller: a forge host writes one series per core, sensor, disk and
     * interface, and describing then sorting hundreds of rows only to discard
     * them pays for the whole catalog on every poll of a page that wants a
     * tenth of it.
     */
    kindPrefix?: string;
  } = {},
): Promise<MetricCatalogEntry[]> {
  const since = new Date(
    Date.now() - (options.sinceHours ?? 48) * 60 * 60 * 1_000,
  );
  const kindFilter = options.kindPrefix
    ? sql` AND kind LIKE ${`${options.kindPrefix.replace(/[%_\\]/g, "\\$&")}%`}`
    : sql``;
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (kind, key)
      kind || ':' || key AS name,
      value,
      ts
    FROM ${metricsSamples}
    WHERE ts >= ${since.toISOString()}::timestamptz${kindFilter}
    ORDER BY kind, key, ts DESC
  `);

  const entries: MetricCatalogEntry[] = [];
  for (const row of Array.from(rows)) {
    if (typeof row !== "object" || row === null) continue;
    const name = Reflect.get(row, "name");
    if (typeof name !== "string") continue;

    const rawValue = Reflect.get(row, "value");
    const value = Number(rawValue);
    const rawTs = Reflect.get(row, "ts");
    const seenAt =
      rawTs instanceof Date
        ? rawTs
        : typeof rawTs === "string"
          ? new Date(rawTs)
          : null;

    const description = describeMetricSeries(name, {
      containerNames: options.containerNames,
    });

    entries.push({
      name,
      ...description,
      lastValue: Number.isFinite(value) ? value : null,
      lastSeenAt:
        seenAt && !Number.isNaN(seenAt.getTime()) ? seenAt.toISOString() : null,
    });
  }
  return entries.sort(
    (a, b) =>
      compareMetricGroups(a.group, b.group) || a.label.localeCompare(b.label),
  );
}
