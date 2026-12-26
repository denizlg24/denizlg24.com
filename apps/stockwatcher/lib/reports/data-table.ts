import {
  cellText,
  columnTitle,
  type DataTable,
  isNumeric,
  isSigned,
  shownColumns,
  sortRows,
  tableSources,
} from "@/lib/data-table";
import type { Table } from "./types";

const quoted = (asOf: string) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(asOf)
    ? `${asOf.slice(0, 10)} ${asOf.slice(11, 16)} UTC`
    : asOf;

/** A chat table frozen into a report, with every column it has. */
export function documentTable(table: DataTable): Table {
  const columns = shownColumns(table);
  const named = table.rows.some((row) => row.name);
  const labels = new Map(table.columns.map((item) => [item.key, item.label]));
  const places = new Map<string, string[]>();
  for (const note of table.notes) {
    const place = [note.row, note.column && labels.get(note.column)]
      .filter(Boolean)
      .join(" ");
    places.set(note.text, [
      ...(places.get(note.text) ?? []),
      ...(place ? [place] : []),
    ]);
  }
  const notes = [...places].map(([text, at]) =>
    at.length ? `${at.join(", ")}: ${text}` : text,
  );
  return {
    columns: [
      "Symbol",
      ...(named ? ["Name"] : []),
      ...columns.map(columnTitle),
    ],
    align: [
      "left",
      ...(named ? ["left" as const] : []),
      ...columns.map((column) =>
        isNumeric(column.format) ? ("right" as const) : ("left" as const),
      ),
    ],
    tones: [
      false,
      ...(named ? [false] : []),
      ...columns.map((column) => isSigned(column.format)),
    ],
    rows: sortRows(table.rows, table.sort).map((row) => [
      row.key,
      ...(named ? [row.name ?? null] : []),
      ...columns.map((column) =>
        row.cells[column.key] == null ? null : cellText(row, column),
      ),
    ]),
    caption: [
      `Sources: ${tableSources(table).join("; ") || "not stated"}. Quotes as of ${quoted(table.asOf)}.`,
      ...notes,
    ]
      .join(" ")
      .slice(0, 2_000),
  };
}
