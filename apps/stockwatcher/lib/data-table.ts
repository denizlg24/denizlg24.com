import { z } from "zod";

export const maxTableRows = 200;
export const maxTableColumns = 40;

export const columnFormats = [
  "text",
  "number",
  "percent",
  "signedPercent",
  "points",
  "multiple",
  "money",
  "signedMoney",
  "compactMoney",
  "compact",
  "date",
] as const;
export type ColumnFormat = (typeof columnFormats)[number];

export const cellSchema = z.union([
  z.string().max(400),
  z.number().finite(),
  z.null(),
]);
export type Cell = z.infer<typeof cellSchema>;

export const tableColumnSchema = z.object({
  key: z.string().min(1).max(60),
  label: z.string().min(1).max(80),
  format: z.enum(columnFormats),
  decimals: z.number().int().min(0).max(6).optional(),
  /** Three-letter code; a money column without one reads each row's own currency. */
  currency: z.string().max(8).optional(),
  source: z.string().max(300).optional(),
  note: z.string().max(400).optional(),
  /** The data field it was filled from, so that rows added later are filled too. */
  field: z.string().max(60).optional(),
  /** Recalculated on every change. */
  formula: z.string().max(200).optional(),
});
export type TableColumn = z.infer<typeof tableColumnSchema>;

export const tableRowSchema = z.object({
  key: z.string().min(1).max(80),
  symbol: z.string().max(24).optional(),
  name: z.string().max(200).optional(),
  currency: z.string().max(8).optional(),
  cells: z.record(z.string(), cellSchema),
});
export type TableRow = z.infer<typeof tableRowSchema>;

export const tableNoteSchema = z.object({
  row: z.string().max(80).optional(),
  column: z.string().max(60).optional(),
  text: z.string().min(1).max(500),
});
export type TableNote = z.infer<typeof tableNoteSchema>;

export const tableSortSchema = z.object({
  by: z.string().max(60),
  direction: z.enum(["asc", "desc"]).default("desc"),
});
export type TableSort = z.infer<typeof tableSortSchema>;

export const dataTableSchema = z.object({
  id: z.string().min(1).max(40),
  version: z.number().int().min(1),
  title: z.string().min(1).max(200),
  columns: z.array(tableColumnSchema).max(maxTableColumns),
  rows: z.array(tableRowSchema).max(maxTableRows),
  sort: tableSortSchema.nullable(),
  notes: z.array(tableNoteSchema).max(60),
  asOf: z.string().max(60),
});
export type DataTable = z.infer<typeof dataTableSchema>;

export const isNumeric = (format: ColumnFormat) =>
  format !== "text" && format !== "date";
export const isSigned = (format: ColumnFormat) =>
  format === "signedPercent" || format === "points" || format === "signedMoney";

const defaultDecimals: Record<ColumnFormat, number> = {
  text: 0,
  date: 0,
  number: 2,
  percent: 1,
  signedPercent: 1,
  points: 1,
  multiple: 1,
  money: 2,
  signedMoney: 2,
  compactMoney: 1,
  compact: 1,
};

/** Units are in the header or the row, so a cell holds only its figure. */
export function formatCell(value: Cell | undefined, column: TableColumn) {
  if (value == null || value === "") return "—";
  if (typeof value === "string") return value;
  const { format } = column;
  const digits = column.decimals ?? defaultDecimals[format];
  const compacted = format === "compactMoney" || format === "compact";
  const text = new Intl.NumberFormat("en-US", {
    minimumFractionDigits:
      column.decimals === undefined && (format === "number" || compacted)
        ? 0
        : digits,
    maximumFractionDigits: digits,
    ...(compacted ? { notation: "compact" as const } : {}),
    ...(isSigned(format) ? { signDisplay: "exceptZero" as const } : {}),
  }).format(value);
  const signed = text.replace("-", "−");
  if (format === "percent" || format === "signedPercent") return `${signed}%`;
  return format === "multiple" ? `${signed}×` : signed;
}

/** Only signed measures carry colour; a negative net debt is not a loss. */
export function cellTone(value: Cell | undefined, column: TableColumn) {
  return typeof value === "number" && value !== 0 && isSigned(column.format)
    ? value > 0
      ? "positive"
      : "negative"
    : undefined;
}

/** Missing values stay last whichever way a column is sorted. */
export function sortRows(
  rows: readonly TableRow[],
  sort: TableSort | null,
): TableRow[] {
  if (!sort) return [...rows];
  const factor = sort.direction === "asc" ? 1 : -1;
  const read = (row: TableRow): Cell =>
    sort.by === "row" ? row.key : (row.cells[sort.by] ?? null);
  return [...rows].sort((a, b) => {
    const x = read(a);
    const y = read(b);
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    if (typeof x === "number" && typeof y === "number") return (x - y) * factor;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x.localeCompare(y) * factor;
  });
}

type Token = { kind: "number" | "name" | "symbol"; text: string };

function tokens(formula: string): Token[] {
  const found: Token[] = [];
  const pattern = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|([-+*/()]))/y;
  const source = formula.trimEnd();
  while (pattern.lastIndex < source.length) {
    const at = pattern.lastIndex;
    const match = pattern.exec(source);
    if (!match) throw new Error(`Unexpected "${source.slice(at, at + 12)}".`);
    if (match[1]) found.push({ kind: "number", text: match[1] });
    else if (match[2]) found.push({ kind: "name", text: match[2] });
    else found.push({ kind: "symbol", text: match[3] });
  }
  return found;
}

type Evaluate = (read: (name: string) => number | null) => number | null;

/** Arithmetic over column keys. A missing operand or a zero divisor gives null, never zero. */
export function parseFormula(formula: string): {
  names: string[];
  evaluate: Evaluate;
} {
  const list = tokens(formula);
  const names = new Set<string>();
  let position = 0;
  const take = (...symbols: string[]) => {
    const token = list[position];
    if (token?.kind !== "symbol" || !symbols.includes(token.text)) return null;
    position++;
    return token.text;
  };
  const combine =
    (operator: string, left: Evaluate, right: Evaluate): Evaluate =>
    (read) => {
      const a = left(read);
      const b = right(read);
      if (a == null || b == null) return null;
      const value =
        operator === "+"
          ? a + b
          : operator === "-"
            ? a - b
            : operator === "*"
              ? a * b
              : a / b;
      return Number.isFinite(value) ? value : null;
    };
  const factor = (): Evaluate => {
    if (take("-")) {
      const inner = factor();
      return (read) => {
        const value = inner(read);
        return value == null ? null : -value;
      };
    }
    if (take("(")) {
      const inner = sum();
      if (!take(")")) throw new Error('Missing ")".');
      return inner;
    }
    const token = list[position++];
    if (token?.kind === "number") {
      const value = Number(token.text);
      return () => value;
    }
    if (token?.kind === "name") {
      names.add(token.text);
      return (read) => read(token.text);
    }
    throw new Error(
      token ? `Unexpected "${token.text}".` : "The formula ends too early.",
    );
  };
  const product = (): Evaluate => {
    let left = factor();
    for (let op = take("*", "/"); op; op = take("*", "/"))
      left = combine(op, left, factor());
    return left;
  };
  const sum = (): Evaluate => {
    let left = product();
    for (let op = take("+", "-"); op; op = take("+", "-"))
      left = combine(op, left, product());
    return left;
  };
  const evaluate = sum();
  if (position < list.length)
    throw new Error(`Unexpected "${list[position].text}".`);
  return { names: [...names], evaluate };
}

/** Fills every formula column in order, so one may build on an earlier one. */
export function applyFormulas(table: DataTable): DataTable {
  const formulas = table.columns.flatMap((column) =>
    column.formula
      ? [{ key: column.key, ...parseFormula(column.formula) }]
      : [],
  );
  if (!formulas.length) return table;
  const known = new Set(table.columns.map((column) => column.key));
  for (const { key, names } of formulas) {
    const unknown = names.filter((name) => !known.has(name));
    if (unknown.length)
      throw new Error(
        `The formula of ${key} uses ${unknown.join(", ")}, which the table does not have. Columns: ${[...known].join(", ")}.`,
      );
    if (names.includes(key))
      throw new Error(`The formula of ${key} refers to itself.`);
  }
  return {
    ...table,
    rows: table.rows.map((row) => {
      const cells = { ...row.cells };
      for (const { key, evaluate } of formulas)
        cells[key] = evaluate((name) => {
          const value = cells[name];
          return typeof value === "number" ? value : null;
        });
      return { ...row, cells };
    }),
  };
}

export type TableChange = {
  title?: string;
  /** Columns to add, or to replace where the key exists. Every other column stays. */
  columns?: TableColumn[];
  values?: Record<string, Record<string, Cell>>;
  addRows?: TableRow[];
  removeColumns?: string[];
  removeRows?: string[];
  /** Keys first to last; columns left out keep their order after these. */
  order?: string[];
  sort?: TableSort | null;
  notes?: TableNote[];
  asOf?: string;
};

/** The only way a table changes. Nothing leaves it unless the change names it. */
export function changeTable(table: DataTable, change: TableChange): DataTable {
  const columnKeys = new Set(table.columns.map((column) => column.key));
  const rowKeys = new Set(table.rows.map((row) => row.key));
  const absent = [
    ...(change.removeColumns ?? []).filter((key) => !columnKeys.has(key)),
    ...(change.removeRows ?? []).filter((key) => !rowKeys.has(key)),
  ];
  if (absent.length)
    throw new Error(
      `The table has no ${absent.join(", ")}. Columns: ${[...columnKeys].join(", ")}.`,
    );
  const goneColumns = new Set(change.removeColumns);
  const goneRows = new Set(change.removeRows);
  const incoming = new Map(
    (change.columns ?? []).map((column) => [column.key, column]),
  );
  let columns = [
    ...table.columns
      .filter((column) => !goneColumns.has(column.key))
      .map((column) => incoming.get(column.key) ?? column),
    ...[...incoming.values()].filter(
      (column) => !columnKeys.has(column.key) || goneColumns.has(column.key),
    ),
  ];
  if (columns.length > maxTableColumns)
    throw new Error(
      `A table holds at most ${maxTableColumns} columns; this would make ${columns.length}.`,
    );
  if (change.order?.length) {
    const rank = new Map(change.order.map((key, index) => [key, index]));
    const place = (column: TableColumn) => rank.get(column.key) ?? rank.size;
    columns = [...columns].sort((a, b) => place(a) - place(b));
  }
  const kept = new Set(columns.map((column) => column.key));
  const added = new Map((change.addRows ?? []).map((row) => [row.key, row]));
  const rows = [
    ...table.rows.filter((row) => !goneRows.has(row.key)),
    ...[...added.values()].filter(
      (row) => !rowKeys.has(row.key) || goneRows.has(row.key),
    ),
  ].map((row) => ({
    ...row,
    cells: Object.fromEntries(
      Object.entries({
        ...row.cells,
        ...added.get(row.key)?.cells,
        ...change.values?.[row.key],
      }).filter(([key]) => kept.has(key)),
    ),
  }));
  if (rows.length > maxTableRows)
    throw new Error(
      `A table holds at most ${maxTableRows} rows; this would make ${rows.length}.`,
    );
  const left = new Set(rows.map((row) => row.key));
  const sort = change.sort === undefined ? table.sort : change.sort;
  if (change.sort && change.sort.by !== "row" && !kept.has(change.sort.by))
    throw new Error(
      `Cannot sort by ${change.sort.by}. Columns: ${[...kept].join(", ")}.`,
    );
  const noteKey = (note: TableNote) => `${note.row ?? ""}|${note.column ?? ""}`;
  const replaced = new Set((change.notes ?? []).map(noteKey));
  const notes = [
    ...table.notes.filter((note) => !replaced.has(noteKey(note))),
    ...(change.notes ?? []),
  ].filter(
    (note) =>
      (!note.row || left.has(note.row)) &&
      (!note.column || kept.has(note.column)),
  );
  return applyFormulas({
    ...table,
    version: table.version + 1,
    title: change.title ?? table.title,
    columns,
    rows,
    sort: sort && (sort.by === "row" || kept.has(sort.by)) ? sort : null,
    notes: notes.slice(-60),
    asOf: change.asOf ?? table.asOf,
  });
}

const isMoney = (format: ColumnFormat) =>
  format === "money" || format === "signedMoney" || format === "compactMoney";

/** Columns as they are shown: a currency every row shares moves into the header. */
export function shownColumns(table: DataTable): TableColumn[] {
  const currencies = new Set(table.rows.flatMap((row) => row.currency ?? []));
  const [shared] = currencies;
  return currencies.size === 1
    ? table.columns.map((column) =>
        isMoney(column.format) && !column.currency
          ? { ...column, currency: shared }
          : column,
      )
    : table.columns;
}

/** The row's own currency, where the header cannot name one for the column. */
export const cellCurrency = (row: TableRow, column: TableColumn) =>
  isMoney(column.format) && !column.currency && row.cells[column.key] != null
    ? row.currency
    : undefined;

export function cellText(row: TableRow, column: TableColumn) {
  const currency = cellCurrency(row, column);
  const text = formatCell(row.cells[column.key], column);
  return currency ? `${currency} ${text}` : text;
}

/** Header text with the unit a cell leaves out. */
export function columnTitle(column: TableColumn) {
  const { label, currency } = column;
  if (column.format === "points") return `${label} (pts)`;
  return currency && !label.includes(currency)
    ? `${label} (${currency})`
    : label;
}

export const tableSources = (table: DataTable) => [
  ...new Set(
    table.columns.flatMap((column) => column.source?.split("; ") ?? []),
  ),
];

/** Notes with the same text share a number, however many cells they are on. */
export function numberedNotes(table: DataTable) {
  const texts = [...new Set(table.notes.map((note) => note.text))];
  const marks = new Map<string, number[]>();
  for (const note of table.notes) {
    const place = `${note.row ?? ""}|${note.column ?? ""}`;
    marks.set(place, [
      ...(marks.get(place) ?? []),
      texts.indexOf(note.text) + 1,
    ]);
  }
  return { texts, marks };
}

const csvField = (value: string) =>
  /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
/** Raw figures, not the rounded ones on screen. Text is kept from running as a spreadsheet formula. */
export function tableCsv(table: DataTable) {
  const text = (value: string) =>
    csvField(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
  const named = table.rows.some((row) => row.name);
  const priced = table.rows.some((row) => row.currency);
  const lead = (key: string, name: string, currency: string) => [
    text(key),
    ...(named ? [text(name)] : []),
    ...(priced ? [text(currency)] : []),
  ];
  return [
    [
      ...lead("Symbol", "Name", "Currency"),
      ...table.columns.map((column) => text(columnTitle(column))),
    ],
    ...sortRows(table.rows, table.sort).map((row) => [
      ...lead(row.key, row.name ?? "", row.currency ?? ""),
      ...table.columns.map((column) => {
        const value = row.cells[column.key];
        return typeof value === "number" ? String(value) : text(value ?? "");
      }),
    ]),
  ]
    .map((line) => line.join(","))
    .join("\r\n");
}
