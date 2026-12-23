import type { TraceRow } from "./traces";

const COLUMNS = [
  "id",
  "startedAt",
  "status",
  "httpStatus",
  "errorType",
  "keyName",
  "modelId",
  "endpoint",
  "source",
  "stream",
  "queueMs",
  "ttftMs",
  "durationMs",
  "promptTokens",
  "cachedTokens",
  "completionTokens",
  "cost",
  "sessionId",
  "tags",
  "toolNames",
  "inputPreview",
  "outputPreview",
] as const satisfies readonly (keyof TraceRow)[];

function cell(row: TraceRow, column: (typeof COLUMNS)[number]): string {
  if (column === "startedAt") return new Date(row.startedAt).toISOString();
  const value = row[column];
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const text = Array.isArray(value) ? value.join(" ") : String(value);
  // A spreadsheet runs a cell that opens like a formula, and callers write these.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export const csvHeader = `${COLUMNS.join(",")}\n`;

export function csvLine(row: TraceRow): string {
  return `${COLUMNS.map((column) => cell(row, column)).join(",")}\n`;
}
