import "server-only";
import { randomUUID } from "node:crypto";
import { tool } from "ai";
import { z } from "zod";
import {
  type Cell,
  cellSchema,
  cellText,
  changeTable,
  columnFormats,
  columnTitle,
  type DataTable,
  maxTableColumns,
  maxTableRows,
  shownColumns,
  sortRows,
  type TableColumn,
  type TableRow,
  tableNoteSchema,
  tableSortSchema,
  tableSources,
} from "@/lib/data-table";
import type { Identity } from "@/lib/db";
import { mapLimit } from "@/lib/pool";
import { dataRequest, runCompute } from "./compute-tools";
import { attempt, type ToolError, ticker } from "./shared";
import {
  loadFields,
  type TableField,
  tableFieldKeys,
  tableFields,
} from "./table-fields";
import { runScreen, screenShape } from "./universe-tools";

/** Rows the model reads back; the user always sees all of them. */
const MODEL_ROWS = 100;

const rowKey = z.string().trim().min(1).max(80);
const columnInput = z
  .object({
    field: z
      .enum(tableFieldKeys)
      .optional()
      .describe("Filled by the server for every row"),
    formula: z
      .string()
      .max(200)
      .optional()
      .describe(
        "Arithmetic (+ - * / parentheses) over the keys of this table's numeric columns, e.g. stockCompToRevenue / 100 * revenue. Percent columns hold 12.5 for 12.5%",
      ),
    compute: z
      .object({
        data: dataRequest.optional(),
        code: z.string().min(1).max(20_000),
      })
      .optional()
      .describe(
        "A compute script (same data and code rules as the compute tool) returning { [row key]: number | string | null }. With no symbols or universe in data it gets the table's symbols",
      ),
    values: z
      .record(rowKey, cellSchema)
      .optional()
      .describe(
        "Row key → value, only for figures no field, formula or script can give, such as something read on the web. Plain numbers, not formatted text",
      ),
    key: z
      .string()
      .regex(/^[A-Za-z_]\w{0,59}$/)
      .optional()
      .describe("Defaults to the field name, or one made from the label"),
    label: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe("Short header. Required unless field is given"),
    format: z
      .enum(columnFormats)
      .optional()
      .describe(
        "percent 12.5%, signedPercent +12.5% in green or red, points for percentage-point changes, multiple 12.5×, money, signedMoney, compactMoney 1.2B, compact, number, date, text",
      ),
    decimals: z.number().int().min(0).max(6).optional(),
    currency: z
      .string()
      .max(8)
      .optional()
      .describe("For a money column in one currency, e.g. USD"),
    source: z.string().max(300).optional().describe("Required with values"),
    note: z
      .string()
      .max(400)
      .optional()
      .describe("What a reader must know about the whole column"),
  })
  .describe("Give exactly one of field, formula, compute or values");
type ColumnInput = z.infer<typeof columnInput>;

const customRow = z.object({
  key: rowKey,
  name: z.string().trim().max(200).optional(),
});
const columnsSchema = z.array(columnInput).max(maxTableColumns);

const keyFrom = (label: string) => {
  const words = label
    .normalize("NFD")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(" ");
  const joined = words
    .map((word, index) =>
      index
        ? word.charAt(0).toUpperCase() + word.slice(1)
        : word.charAt(0).toLowerCase() + word.slice(1),
    )
    .join("")
    .slice(0, 50);
  return /^[A-Za-z]/.test(joined) ? joined : `c${joined || "olumn"}`;
};

function columnFor(input: ColumnInput): TableColumn {
  const ways = [input.field, input.formula, input.compute, input.values].filter(
    (way) => way !== undefined,
  );
  const name = input.label ?? input.key ?? input.field ?? "A column";
  if (ways.length !== 1)
    throw new Error(
      `${name}: give exactly one of field, formula, compute or values.`,
    );
  if (input.values && !input.source)
    throw new Error(`${name}: say where the values come from in source.`);
  const known = input.field ? tableFields[input.field] : undefined;
  const label = input.label ?? known?.label;
  if (!label) throw new Error("A column without a field needs a label.");
  const base: Partial<TableColumn> = known
    ? {
        source: known.source,
        ...("decimals" in known ? { decimals: known.decimals } : {}),
        ...("currency" in known ? { currency: known.currency } : {}),
        field: input.field,
      }
    : {};
  const text = Object.values(input.values ?? {}).some(
    (value) => typeof value === "string",
  );
  const source = input.source ?? (input.formula ? "Calculated" : base.source);
  return {
    ...base,
    key: input.key ?? input.field ?? keyFrom(label),
    label,
    format: input.format ?? known?.format ?? (text ? "text" : "number"),
    ...(source ? { source } : {}),
    ...(input.decimals === undefined ? {} : { decimals: input.decimals }),
    ...(input.currency ? { currency: input.currency } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...(input.formula ? { formula: input.formula } : {}),
  };
}

type Values = Record<string, Record<string, Cell>>;
type Filled = {
  columns: TableColumn[];
  values: Values;
  rows: TableRow[];
  warnings: string[];
  asOf?: string;
};

/** Runs whatever each new column needs for the given rows. Any failure stops the change: a half-filled table would look finished. */
async function fill(
  user: Identity,
  rows: TableRow[],
  inputs: ColumnInput[],
): Promise<Filled> {
  const columns = inputs.map(columnFor);
  const seen = new Set<string>();
  for (const { key } of columns) {
    if (seen.has(key)) throw new Error(`Two columns are called ${key}.`);
    seen.add(key);
  }
  const values: Values = {};
  const warnings: string[] = [];
  const put = (row: string, column: string, value: Cell) => {
    values[row] ??= {};
    values[row][column] = value;
  };
  const keys = new Map(rows.map((row) => [row.key.toUpperCase(), row.key]));
  const place = (column: TableColumn, given: Record<string, Cell>) => {
    const strange: string[] = [];
    for (const [name, value] of Object.entries(given)) {
      const row = keys.get(name.trim().toUpperCase());
      if (row) put(row, column.key, value);
      else strange.push(name);
    }
    if (strange.length)
      warnings.push(
        `${column.label}: no row for ${strange.slice(0, 10).join(", ")}.`,
      );
  };
  const symbols = rows.flatMap((row) => row.symbol ?? []);
  const fields = inputs.flatMap((input, index) =>
    input.field ? [{ field: input.field, key: columns[index].key }] : [],
  );
  const loading = loadFields(symbols, [
    ...new Set(fields.map((item) => item.field)),
  ]);
  // Awaited after the scripts: a failure in between must not go unhandled.
  loading.catch(() => undefined);
  await mapLimit(inputs, 2, async (input, index) => {
    const column = columns[index];
    if (input.values) place(column, input.values);
    if (!input.compute) return;
    const data = input.compute.data;
    const run = await runCompute(
      {
        ...data,
        ...(data?.symbols?.length || data?.universe ? {} : { symbols }),
      },
      input.compute.code,
      user.id,
    );
    if (!run.ok) throw new Error(`${column.label}: ${run.error}`);
    const result = z.record(z.string(), cellSchema).safeParse(run.result);
    if (!result.success)
      throw new Error(
        `${column.label}: the script must return an object of row key → number, string or null.`,
      );
    if (!column.source)
      column.source = "Calculated from market data and filings";
    place(column, result.data);
  });
  const loaded = await loading;
  const byKey = new Map(loaded.rows.map((row) => [row.key, row]));
  for (const row of rows)
    for (const { field, key } of fields)
      put(row.key, key, byKey.get(row.symbol ?? "")?.cells[field] ?? null);
  return {
    columns,
    values,
    rows: rows.map((row) => {
      const found = row.symbol ? byKey.get(row.symbol) : undefined;
      return {
        ...row,
        ...(row.name || !found?.name ? {} : { name: found.name }),
        ...(row.currency || !found?.currency
          ? {}
          : { currency: found.currency }),
      };
    }),
    warnings: [...warnings, ...loaded.warnings],
    ...(symbols.length ? { asOf: loaded.asOf } : {}),
  };
}

const symbolRows = (symbols: string[]): TableRow[] =>
  [...new Set(symbols)].map((symbol) => ({ key: symbol, symbol, cells: {} }));
const customRows = (rows: z.infer<typeof customRow>[]): TableRow[] =>
  rows.map((row) => ({ ...row, cells: {} }));

export type TableResult = {
  table: DataTable;
  /** Column keys this call added or refilled. */
  changed: string[];
  warnings: string[];
  screen?: {
    universe: string;
    criteria: string[];
    candidates: number;
    matched: number;
    unreported: Record<string, number>;
  };
};

/** One line a table, for the state block: what exists survives trimmed history. */
export const describeTable = (table: DataTable) =>
  `- ${table.id} "${table.title}" (version ${table.version}): ${table.rows.length} rows (${table.rows.map((row) => row.key).join(", ")}); columns ${table.columns.map((column) => `${column.key} [${column.label}]`).join(", ") || "none"}`;

function tableText(
  table: DataTable,
  options: { columns?: string[]; rows?: string[] } = {},
) {
  const wanted = options.columns && new Set(options.columns);
  const chosen = options.rows && new Set(options.rows);
  const columns = shownColumns(table).filter(
    (column) => !wanted || wanted.has(column.key),
  );
  const all = sortRows(table.rows, table.sort).filter(
    (row) => !chosen || chosen.has(row.key),
  );
  const rows = all.slice(0, MODEL_ROWS);
  return [
    ["row", ...columns.map(columnTitle)].join("\t"),
    ...rows.map((row) =>
      [row.key, ...columns.map((column) => cellText(row, column))].join("\t"),
    ),
    ...(rows.length < all.length
      ? [`${all.length - rows.length} more rows are shown to the user only.`]
      : []),
  ].join("\n");
}

function gaps(table: DataTable, keys: string[]) {
  return table.columns.flatMap((column) => {
    if (!keys.includes(column.key)) return [];
    const empty = table.rows.filter((row) => row.cells[column.key] == null);
    return empty.length
      ? [
          `${column.label}: no figure for ${empty.length} of ${table.rows.length} (${empty
            .slice(0, 12)
            .map((row) => row.key)
            .join(", ")}${empty.length > 12 ? "…" : ""})`,
        ]
      : [];
  });
}

function modelText({ table, changed, warnings, screen }: TableResult) {
  const missing = gaps(table, changed);
  return [
    `The user sees table ${table.id} "${table.title}" (version ${table.version}) in full: ${table.rows.length} rows, ${table.columns.length} columns (${table.columns.map((column) => column.key).join(", ")}). Do not repeat it in your reply.`,
    ...(screen
      ? [
          `Screen: ${screen.matched} of ${screen.candidates} in ${screen.universe} matched (${screen.criteria.join("; ") || "no criteria"}).${Object.entries(
            screen.unreported,
          )
            .map(([key, count]) => ` ${count} do not report ${key}.`)
            .join("")}`,
        ]
      : []),
    ...(changed.length ? [tableText(table, { columns: changed })] : []),
    ...(missing.length ? [`Empty cells — ${missing.join("; ")}.`] : []),
    ...warnings,
    `Quotes as of ${table.asOf}. Sources: ${tableSources(table).join("; ")}.`,
  ].join("\n");
}
const modelOutput = (output: TableResult | ToolError) => ({
  type: "text" as const,
  value:
    "error" in output ? `Table failed: ${output.error}` : modelText(output),
});

export type TableStore = {
  get: (id: string) => DataTable;
  save: (table: DataTable) => void;
  /** Changes to one table run one after another, so parallel calls never lose a column. */
  queue: <T>(id: string, work: () => Promise<T>) => Promise<T>;
};

export function tableStore(tables: readonly DataTable[] = []): TableStore {
  const known = new Map(tables.map((table) => [table.id, table]));
  const tails = new Map<string, Promise<unknown>>();
  return {
    get: (id) => {
      const table = known.get(id);
      if (table) return table;
      throw new Error(
        known.size
          ? `No table ${id} in this conversation. Tables: ${[...known.values()].map((item) => `${item.id} "${item.title}"`).join(", ")}.`
          : "There is no table in this conversation yet. Use createTable.",
      );
    },
    save: (table) => {
      known.set(table.id, table);
    },
    queue: (id, work) => {
      const run = (tails.get(id) ?? Promise.resolve()).then(work);
      tails.set(
        id,
        run.catch(() => undefined),
      );
      return run;
    },
  };
}

const fieldList = tableFieldKeys
  .map((key) => `${key} (${tableFields[key].label})`)
  .join(", ");

export function tableTools({
  user,
  tables,
}: {
  user: Identity;
  tables: TableStore;
}) {
  return {
    createTable: tool({
      description: `Show the user an interactive table (sortable, scrolls sideways, expands to full screen, exports to CSV) that later messages can extend. Use it for any comparison of three or more securities, any screen result and any list the user may want to add to. Rows are symbols, the result of a screen, or custom rows such as periods or countries. The server fills the columns, up to ${maxTableColumns}, so never fetch figures first just to put them in a table, and never write a markdown table of securities. Percent figures are in percent, not fractions. Fields: ${fieldList}.`,
      inputSchema: z.object({
        title: z.string().trim().min(1).max(200),
        rows: z
          .object({
            symbols: z.array(ticker).max(maxTableRows).optional(),
            screen: z
              .object({
                ...screenShape,
                limit: z.number().int().min(1).max(maxTableRows).default(50),
              })
              .optional()
              .describe("Same criteria as screenUniverse"),
            custom: z.array(customRow).max(maxTableRows).optional(),
          })
          .describe("Give one or more; they are joined"),
        columns: columnsSchema.min(1),
        sort: tableSortSchema
          .optional()
          .describe(
            "by: a column key, or row. Default: the order of the rows given",
          ),
        notes: z
          .array(tableNoteSchema)
          .max(20)
          .optional()
          .describe(
            "Footnotes on a cell, row or column that would mislead without one",
          ),
      }),
      execute: ({ title, rows: from, columns, sort, notes }) =>
        attempt(async (): Promise<TableResult> => {
          const warnings: string[] = [];
          let screen: TableResult["screen"];
          const symbols = [...(from.symbols ?? [])];
          if (from.screen) {
            const { limit, ...input } = from.screen;
            const {
              rows,
              provenance: _,
              withoutSortValue,
              ...result
            } = await runScreen(user.id, input);
            symbols.push(...rows.slice(0, limit).map((row) => row.symbol));
            screen = result;
            if (rows.length > limit)
              warnings.push(
                `Showing the first ${limit} of ${rows.length} matches; raise limit for more.`,
              );
            if (withoutSortValue)
              warnings.push(
                `${withoutSortValue} matches lack the figure the screen is sorted by and are left out.`,
              );
          }
          const rows = [
            ...symbolRows(symbols),
            ...customRows(from.custom ?? []),
          ];
          if (!rows.length)
            throw new Error(
              screen
                ? `Nothing matched the screen (${screen.candidates} candidates).`
                : "The table needs rows: symbols, a screen or custom rows.",
            );
          const filled = await fill(user, rows, columns);
          const table = changeTable(
            {
              id: `tbl_${randomUUID().slice(0, 8)}`,
              version: 0,
              title,
              columns: [],
              rows: [],
              sort: null,
              notes: [],
              asOf: filled.asOf ?? new Date().toISOString(),
            },
            {
              columns: filled.columns,
              addRows: filled.rows,
              values: filled.values,
              sort,
              notes,
            },
          );
          tables.save(table);
          return {
            table,
            changed: table.columns.map((column) => column.key),
            warnings: [...warnings, ...filled.warnings],
            ...(screen ? { screen } : {}),
          };
        }, "The table could not be built."),
      toModelOutput: ({ output }) => modelOutput(output),
    }),
    updateTable: tool({
      description:
        "Change a table already shown in this conversation, by id. addColumns adds columns, or refills one whose key exists; every other column stays exactly as it is, so never list the existing ones again and never remove one to make room. Also adds or removes rows, reorders, sorts, renames and footnotes. removeColumns only when the user asked for it. All changes go in one call. Fields are the same as createTable's.",
      inputSchema: z.object({
        id: z.string().min(1).max(40),
        addColumns: columnsSchema.optional(),
        removeColumns: z.array(z.string()).max(maxTableColumns).optional(),
        addSymbols: z.array(ticker).max(maxTableRows).optional(),
        addRows: z.array(customRow).max(maxTableRows).optional(),
        removeRows: z.array(z.string()).max(maxTableRows).optional(),
        order: z
          .array(z.string())
          .max(maxTableColumns)
          .optional()
          .describe("Column keys to put first; the rest follow as they were"),
        sort: tableSortSchema.nullish(),
        title: z.string().trim().min(1).max(200).optional(),
        notes: z.array(tableNoteSchema).max(20).optional(),
      }),
      execute: ({ id, addColumns = [], addSymbols, addRows, ...change }) =>
        attempt(
          () =>
            tables.queue(id, async (): Promise<TableResult> => {
              const before = tables.get(id);
              const removed = new Set(change.removeRows);
              const kept = before.rows.filter((row) => !removed.has(row.key));
              const present = new Set(kept.map((row) => row.key));
              const fresh = [
                ...symbolRows(addSymbols ?? []),
                ...customRows(addRows ?? []),
              ].filter((row) => !present.has(row.key));
              const added = await fill(user, [...kept, ...fresh], addColumns);
              const replaced = new Set(added.columns.map((item) => item.key));
              // New rows also need the columns the table already had.
              const old = before.columns.filter(
                (column) =>
                  !replaced.has(column.key) &&
                  !change.removeColumns?.includes(column.key),
              );
              const backfill = fresh.length
                ? await fill(
                    user,
                    fresh,
                    old.flatMap((column): ColumnInput[] => {
                      const field = tableFieldKeys.find(
                        (item): item is TableField => item === column.field,
                      );
                      return field ? [{ field, key: column.key }] : [];
                    }),
                  )
                : null;
              const values: Values = { ...added.values };
              for (const [row, cells] of Object.entries(backfill?.values ?? {}))
                values[row] = { ...cells, ...values[row] };
              const manual = fresh.length
                ? old.filter((column) => !column.field && !column.formula)
                : [];
              const table = changeTable(before, {
                ...change,
                columns: added.columns,
                addRows: added.rows.filter((row) => !present.has(row.key)),
                values,
                asOf: added.asOf,
              });
              tables.save(table);
              return {
                table,
                changed: fresh.length
                  ? table.columns.map((column) => column.key)
                  : added.columns.map((column) => column.key),
                warnings: [
                  ...new Set([
                    ...added.warnings,
                    ...(backfill?.warnings ?? []),
                    ...(manual.length
                      ? [
                          `New rows have no ${manual.map((column) => column.label).join(", ")}: add those columns again to fill them.`,
                        ]
                      : []),
                  ]),
                ],
              };
            }),
          "The table could not be changed.",
        ),
      toModelOutput: ({ output }) => modelOutput(output),
    }),
    readTable: tool({
      description:
        "Read the figures of a table in this conversation again, for a follow-up question about it. Name the columns and rows needed. The user sees nothing new.",
      inputSchema: z.object({
        id: z.string().min(1).max(40),
        columns: z.array(z.string()).max(maxTableColumns).optional(),
        rows: z.array(z.string()).max(maxTableRows).optional(),
      }),
      execute: ({ id, columns, rows }) =>
        attempt(async () => {
          const table = tables.get(id);
          return {
            title: table.title,
            asOf: table.asOf,
            text: tableText(table, { columns, rows }),
            notes: table.notes,
          };
        }, "The table could not be read."),
    }),
  };
}
