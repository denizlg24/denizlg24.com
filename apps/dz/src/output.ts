import { UsageError } from "./errors";

export const OUTPUT_FORMATS = ["table", "json", "yaml", "tsv"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

export function isOutputFormat(value: string): value is OutputFormat {
  return (OUTPUT_FORMATS as readonly string[]).includes(value);
}

export interface Table {
  columns: string[];
  rows: string[][];
}

/** `data` is the JSON contract; `table` and `text` are the human renderings of it. */
export interface Rendered {
  data: unknown;
  table?: Table;
  text?: string;
}

export function parseOutputFormat(value: string | undefined): OutputFormat {
  if (value === undefined) return "table";
  if (isOutputFormat(value)) return value;
  throw new UsageError(
    `Unknown output format "${value}" (${OUTPUT_FORMATS.join("|")})`,
  );
}

function renderTable(table: Table): string {
  if (table.rows.length === 0) return "-";
  const widths = table.columns.map((column, index) =>
    Math.max(
      column.length,
      ...table.rows.map((row) => (row[index] ?? "").length),
    ),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  return [line(table.columns), ...table.rows.map(line)].join("\n");
}

export function stringify(rendered: Rendered, format: OutputFormat): string {
  switch (format) {
    case "json":
      return JSON.stringify(rendered.data, null, 2);
    case "yaml":
      return Bun.YAML.stringify(rendered.data, null, 2);
    case "tsv":
      return rendered.table
        ? [rendered.table.columns, ...rendered.table.rows]
            .map((row) => row.join("\t"))
            .join("\n")
        : JSON.stringify(rendered.data);
    case "table":
      if (rendered.table) return renderTable(rendered.table);
      if (rendered.text !== undefined) return rendered.text;
      return Bun.YAML.stringify(rendered.data, null, 2).trimEnd();
  }
}

export function emit(rendered: Rendered, format: OutputFormat): void {
  console.log(stringify(rendered, format));
}

export function shortType(type: string): string {
  return type.includes("/") ? type.slice(type.indexOf("/") + 1) : type;
}

export function cell(value: unknown): string {
  if (value === null || value === undefined) return "-";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/** Every page is already merged, so the cursor a list prints is always null. */
export function listEnvelope<T>(value: T[]): { value: T[]; nextCursor: null } {
  return { value, nextCursor: null };
}
