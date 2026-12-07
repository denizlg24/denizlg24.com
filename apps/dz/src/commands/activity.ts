import type { ActivityEntry } from "@repo/schemas/platform";
import { cell, type Table } from "../output";

export function activityTable(entries: ActivityEntry[]): Table {
  return {
    columns: ["TS", "CALLER", "ACTION", "RESOURCE", "ETAG", "OPERATION"],
    rows: entries.map((entry) => [
      entry.ts,
      entry.caller,
      entry.action,
      cell(entry.resourceId),
      `${cell(entry.beforeEtag)} -> ${cell(entry.afterEtag)}`,
      cell(entry.operationId),
    ]),
  };
}
