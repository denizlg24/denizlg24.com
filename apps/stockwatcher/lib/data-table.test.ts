import { describe, expect, test } from "bun:test";
import {
  applyFormulas,
  type Cell,
  type ColumnFormat,
  cellCurrency,
  cellText,
  cellTone,
  changeTable,
  columnTitle,
  type DataTable,
  formatCell,
  maxTableColumns,
  maxTableRows,
  parseFormula,
  shownColumns,
  sortRows,
  type TableChange,
  type TableColumn,
  type TableRow,
  tableCsv,
  tableSources,
} from "./data-table";

const column = (
  key: string,
  extra: Partial<Omit<TableColumn, "key">> = {},
): TableColumn => ({ key, label: key, format: "number", ...extra });

const row = (
  key: string,
  cells: Record<string, Cell>,
  extra: Partial<Omit<TableRow, "key" | "cells">> = {},
): TableRow => ({ key, symbol: key, cells, ...extra });

const table = (extra: Partial<DataTable> = {}): DataTable => ({
  id: "t1",
  version: 3,
  title: "Holdings",
  columns: [
    column("price", { format: "money" }),
    column("shares"),
    column("sector", { format: "text" }),
  ],
  rows: [
    row("AAPL", { price: 200, shares: 10, sector: "Technology" }),
    row("KO", { price: 60, shares: 5, sector: "Staples" }),
    row("XOM", { price: 110, shares: null, sector: "Energy" }),
  ],
  sort: null,
  notes: [],
  asOf: "2026-12-26T10:00:00.000Z",
  ...extra,
});

const columnKeys = (value: DataTable) => value.columns.map((item) => item.key);
const rowKeys = (value: DataTable) => value.rows.map((item) => item.key);

function rowOf(value: DataTable, key: string): TableRow {
  const found = value.rows.filter((item) => item.key === key);
  const [only] = found;
  if (!only || found.length !== 1)
    throw new Error(`expected one row ${key}, found ${found.length}`);
  return only;
}

const cellOf = (value: DataTable, rowKey: string, columnKey: string) =>
  rowOf(value, rowKey).cells[columnKey] ?? null;

function numbered(count: number, make: (index: number) => TableColumn) {
  return Array.from({ length: count }, (_, index) => make(index));
}

describe("changeTable", () => {
  test("raises the version by one and keeps the id", () => {
    const next = changeTable(table(), { title: "Renamed" });
    expect(next.version).toBe(4);
    expect(next.id).toBe("t1");
    expect(next.title).toBe("Renamed");
  });

  test("an empty change alters nothing but the version", () => {
    expect(changeTable(table(), {})).toEqual({ ...table(), version: 4 });
  });

  test("sets asOf when given", () => {
    const asOf = "2026-12-27T08:00:00.000Z";
    expect(changeTable(table(), { asOf }).asOf).toBe(asOf);
  });

  test("never mutates the table or the change", () => {
    const before = table({
      sort: { by: "sector", direction: "asc" },
      notes: [{ row: "KO", text: "old" }],
    });
    const change: TableChange = {
      columns: [column("beta"), column("value", { formula: "price * shares" })],
      values: { AAPL: { beta: 1.2, price: 210 } },
      addRows: [
        row("MSFT", { price: 400, shares: 1 }),
        row("KO", { shares: 6 }),
      ],
      removeColumns: ["sector"],
      removeRows: ["XOM"],
      order: ["value"],
      notes: [{ row: "KO", text: "new" }],
    };
    const tableCopy = structuredClone(before);
    const changeCopy = structuredClone(change);
    changeTable(before, change);
    expect(before).toEqual(tableCopy);
    expect(change).toEqual(changeCopy);
  });

  describe("columns", () => {
    test("new columns go last and existing ones keep their order and cells", () => {
      const next = changeTable(table(), {
        columns: [column("beta"), column("pe", { format: "multiple" })],
        values: { AAPL: { beta: 1.2 }, KO: { pe: 24 } },
      });
      expect(columnKeys(next)).toEqual([
        "price",
        "shares",
        "sector",
        "beta",
        "pe",
      ]);
      expect(rowOf(next, "AAPL").cells).toMatchObject({
        price: 200,
        shares: 10,
        sector: "Technology",
        beta: 1.2,
      });
      expect(cellOf(next, "KO", "pe")).toBe(24);
      expect(cellOf(next, "KO", "price")).toBe(60);
    });

    test("a column whose key exists is replaced where it stands", () => {
      const replacement = column("shares", { label: "Units", decimals: 0 });
      const next = changeTable(table(), { columns: [replacement] });
      expect(columnKeys(next)).toEqual(["price", "shares", "sector"]);
      expect(next.columns[1]).toEqual(replacement);
      expect(cellOf(next, "AAPL", "price")).toBe(200);
      expect(cellOf(next, "AAPL", "sector")).toBe("Technology");
    });

    test("adding columns one at a time never loses an earlier one", () => {
      let current = table();
      const added = Array.from({ length: 30 }, (_, index) => `m${index}`);
      for (const [index, key] of added.entries()) {
        current = changeTable(current, {
          columns: [column(key)],
          values: { AAPL: { [key]: index }, KO: { [key]: -index - 1 } },
        });
      }
      expect(current.version).toBe(33);
      expect(columnKeys(current)).toEqual([
        "price",
        "shares",
        "sector",
        ...added,
      ]);
      for (const [index, key] of added.entries()) {
        expect(cellOf(current, "AAPL", key)).toBe(index);
        expect(cellOf(current, "KO", key)).toBe(-index - 1);
      }
      expect(cellOf(current, "XOM", "sector")).toBe("Energy");
    });

    test("allows exactly the maximum number of columns", () => {
      expect(maxTableColumns).toBe(40);
      const next = changeTable(table(), {
        columns: numbered(37, (index) => column(`c${index}`)),
      });
      expect(next.columns).toHaveLength(40);
    });

    test("refuses one column more than the maximum", () => {
      expect(() =>
        changeTable(table(), {
          columns: numbered(38, (index) => column(`c${index}`)),
        }),
      ).toThrow();
    });

    test("a full table can swap one column for another", () => {
      const full = table({
        columns: numbered(40, (index) => column(`c${index}`)),
        rows: [],
      });
      const next = changeTable(full, {
        columns: [column("fresh")],
        removeColumns: ["c0"],
      });
      expect(next.columns).toHaveLength(40);
      expect(columnKeys(next)).toContain("fresh");
    });
  });

  describe("values", () => {
    test("merge into the cells they name and leave the rest", () => {
      const next = changeTable(table(), {
        values: { AAPL: { price: 210 }, XOM: { shares: 0 } },
      });
      expect(rowOf(next, "AAPL").cells).toEqual({
        price: 210,
        shares: 10,
        sector: "Technology",
      });
      expect(cellOf(next, "XOM", "shares")).toBe(0);
      expect(rowOf(next, "KO")).toEqual(rowOf(table(), "KO"));
    });

    test("a null value clears a cell", () => {
      const next = changeTable(table(), { values: { AAPL: { price: null } } });
      expect(rowOf(next, "AAPL").cells.price).toBeNull();
    });

    test("for unknown columns are not kept", () => {
      const next = changeTable(table(), {
        values: { AAPL: { ghost: 1, price: 205 } },
      });
      expect(rowOf(next, "AAPL").cells).not.toHaveProperty("ghost");
      expect(cellOf(next, "AAPL", "price")).toBe(205);
    });

    test("reach a row added in the same change", () => {
      const next = changeTable(table(), {
        addRows: [row("MSFT", { price: 400 })],
        values: { MSFT: { shares: 2 } },
      });
      expect(rowOf(next, "MSFT").cells).toMatchObject({
        price: 400,
        shares: 2,
      });
    });
  });

  describe("rows", () => {
    test("added rows go last", () => {
      const next = changeTable(table(), {
        addRows: [row("MSFT", { price: 400 }), row("ASML", { price: 900 })],
      });
      expect(rowKeys(next)).toEqual(["AAPL", "KO", "XOM", "MSFT", "ASML"]);
      expect(cellOf(next, "MSFT", "price")).toBe(400);
    });

    test("adding a row that exists merges its cells instead of duplicating it", () => {
      const next = changeTable(table(), {
        addRows: [row("KO", { shares: 7 })],
      });
      expect(rowKeys(next)).toEqual(["AAPL", "KO", "XOM"]);
      expect(rowOf(next, "KO").cells).toEqual({
        price: 60,
        shares: 7,
        sector: "Staples",
      });
    });

    test("allows exactly the maximum number of rows and refuses one more", () => {
      expect(maxTableRows).toBe(200);
      const extra = Array.from({ length: 198 }, (_, index) =>
        row(`R${index}`, { price: index }),
      );
      expect(
        changeTable(table(), { addRows: extra.slice(0, 197) }).rows,
      ).toHaveLength(200);
      expect(() => changeTable(table(), { addRows: extra })).toThrow();
    });
  });

  describe("removal", () => {
    const annotated = () =>
      table({
        sort: { by: "shares", direction: "desc" },
        notes: [
          { text: "whole table" },
          { row: "KO", text: "row" },
          { column: "shares", text: "column" },
          { row: "AAPL", column: "shares", text: "cell in the column" },
          { row: "KO", column: "price", text: "cell in the row" },
          { row: "AAPL", column: "price", text: "elsewhere" },
        ],
      });

    test("a removed column takes its cells, notes and sort with it", () => {
      const next = changeTable(annotated(), { removeColumns: ["shares"] });
      expect(columnKeys(next)).toEqual(["price", "sector"]);
      for (const item of next.rows)
        expect(item.cells).not.toHaveProperty("shares");
      expect(next.sort).toBeNull();
      expect(next.notes.map((note) => note.text)).toEqual([
        "whole table",
        "row",
        "cell in the row",
        "elsewhere",
      ]);
      expect(rowKeys(next)).toEqual(["AAPL", "KO", "XOM"]);
      expect(cellOf(next, "AAPL", "price")).toBe(200);
    });

    test("removing another column keeps the sort", () => {
      const next = changeTable(annotated(), { removeColumns: ["sector"] });
      expect(next.sort).toEqual({ by: "shares", direction: "desc" });
    });

    test("a removed row takes only itself and its notes", () => {
      const next = changeTable(annotated(), { removeRows: ["KO"] });
      expect(rowKeys(next)).toEqual(["AAPL", "XOM"]);
      expect(next.notes.map((note) => note.text)).toEqual([
        "whole table",
        "column",
        "cell in the column",
        "elsewhere",
      ]);
      expect(next.sort).toEqual({ by: "shares", direction: "desc" });
      expect(next.columns).toEqual(table().columns);
    });

    test("naming an absent column throws", () => {
      expect(() =>
        changeTable(table(), { removeColumns: ["ghost"] }),
      ).toThrow();
      expect(() =>
        changeTable(table(), { removeColumns: ["price", "ghost"] }),
      ).toThrow();
    });

    test("naming an absent row throws", () => {
      expect(() => changeTable(table(), { removeRows: ["GHOST"] })).toThrow();
    });
  });

  describe("order", () => {
    test("listed columns come first and the others follow as they were", () => {
      const next = changeTable(table(), { order: ["sector"] });
      expect(columnKeys(next)).toEqual(["sector", "price", "shares"]);
    });

    test("a full list reorders everything", () => {
      const next = changeTable(table(), {
        order: ["shares", "sector", "price"],
      });
      expect(columnKeys(next)).toEqual(["shares", "sector", "price"]);
    });

    test("can lead with a column added in the same change", () => {
      const next = changeTable(table(), {
        columns: [column("beta"), column("pe")],
        order: ["pe"],
      });
      expect(columnKeys(next)).toEqual([
        "pe",
        "price",
        "shares",
        "sector",
        "beta",
      ]);
    });
  });

  describe("sort", () => {
    const sorted = () =>
      table({ sort: { by: "price", direction: "desc" as const } });

    test("stays when the change does not mention it", () => {
      expect(changeTable(sorted(), { title: "x" }).sort).toEqual({
        by: "price",
        direction: "desc",
      });
    });

    test("is cleared by null", () => {
      expect(changeTable(sorted(), { sort: null }).sort).toBeNull();
    });

    test("is replaced when given", () => {
      expect(
        changeTable(sorted(), { sort: { by: "sector", direction: "asc" } })
          .sort,
      ).toEqual({ by: "sector", direction: "asc" });
    });

    test("accepts a column added in the same change", () => {
      expect(
        changeTable(table(), {
          columns: [column("beta")],
          sort: { by: "beta", direction: "asc" },
        }).sort,
      ).toEqual({ by: "beta", direction: "asc" });
    });

    test("always allows the row label", () => {
      expect(
        changeTable(table(), { sort: { by: "row", direction: "asc" } }).sort,
      ).toEqual({ by: "row", direction: "asc" });
    });

    test("by an unknown column throws", () => {
      expect(() =>
        changeTable(table(), { sort: { by: "ghost", direction: "asc" } }),
      ).toThrow();
    });
  });

  test("a note replaces only the one on the same row and column", () => {
    const next = changeTable(
      table({
        notes: [
          { row: "KO", column: "price", text: "stale" },
          { row: "KO", text: "whole row" },
          { column: "price", text: "whole column" },
          { row: "AAPL", column: "price", text: "other row" },
        ],
      }),
      {
        notes: [
          { row: "KO", column: "price", text: "fresh" },
          { row: "XOM", column: "price", text: "added" },
        ],
      },
    );
    const texts = next.notes.map((note) => note.text).sort();
    expect(texts).toEqual([
      "added",
      "fresh",
      "other row",
      "whole column",
      "whole row",
    ]);
    expect(next.notes).toContainEqual({
      row: "KO",
      column: "price",
      text: "fresh",
    });
  });

  describe("formula columns", () => {
    const valued = () =>
      changeTable(table(), {
        columns: [
          column("value", { format: "money", formula: "price * shares" }),
        ],
      });

    test("are calculated when added", () => {
      const next = valued();
      expect(cellOf(next, "AAPL", "value")).toBe(2000);
      expect(cellOf(next, "KO", "value")).toBe(300);
      expect(cellOf(next, "XOM", "value")).toBeNull();
    });

    test("follow a changed input", () => {
      const next = changeTable(valued(), {
        values: { AAPL: { price: 210 }, XOM: { shares: 3 } },
      });
      expect(cellOf(next, "AAPL", "value")).toBe(2100);
      expect(cellOf(next, "XOM", "value")).toBe(330);
    });

    test("go back to empty when an input is cleared", () => {
      const next = changeTable(valued(), { values: { AAPL: { price: null } } });
      expect(cellOf(next, "AAPL", "value")).toBeNull();
    });

    test("are calculated for added rows", () => {
      const next = changeTable(valued(), {
        addRows: [row("MSFT", { price: 400, shares: 2 })],
      });
      expect(cellOf(next, "MSFT", "value")).toBe(800);
    });

    test("may use an earlier formula column", () => {
      const next = changeTable(valued(), {
        columns: [column("half", { formula: "value / 2" })],
      });
      expect(cellOf(next, "AAPL", "half")).toBe(1000);
      const repriced = changeTable(next, { values: { AAPL: { price: 220 } } });
      expect(cellOf(repriced, "AAPL", "half")).toBe(1100);
    });

    test("cannot be overwritten by a value", () => {
      const next = changeTable(valued(), { values: { AAPL: { value: 1 } } });
      expect(cellOf(next, "AAPL", "value")).toBe(2000);
    });

    test("naming a column that does not exist throw", () => {
      expect(() =>
        changeTable(table(), {
          columns: [column("bad", { formula: "price * ghost" })],
        }),
      ).toThrow();
    });

    test("block removing a column they use", () => {
      expect(() =>
        changeTable(valued(), { removeColumns: ["shares"] }),
      ).toThrow();
    });

    test("can be removed together with the column they use", () => {
      const next = changeTable(valued(), {
        removeColumns: ["shares", "value"],
      });
      expect(columnKeys(next)).toEqual(["price", "sector"]);
    });

    test("naming themselves throw", () => {
      expect(() =>
        changeTable(table(), {
          columns: [column("loop", { formula: "loop + 1" })],
        }),
      ).toThrow();
    });

    test("malformed throw", () => {
      expect(() =>
        changeTable(table(), {
          columns: [column("bad", { formula: "price *" })],
        }),
      ).toThrow();
    });
  });

  test("a mixed change applies all of its parts", () => {
    const next = changeTable(
      table({ sort: { by: "sector", direction: "asc" } }),
      {
        title: "Book",
        columns: [
          column("cost", { format: "money" }),
          column("gain", {
            format: "signedPercent",
            formula: "(price - cost) / cost * 100",
          }),
        ],
        addRows: [row("MSFT", { price: 400, shares: 1, cost: 320 })],
        values: { AAPL: { cost: 160 }, KO: { cost: 80 } },
        removeColumns: ["sector"],
        removeRows: ["XOM"],
        order: ["gain"],
        sort: { by: "gain", direction: "desc" },
        notes: [{ row: "KO", column: "gain", text: "Below cost" }],
      },
    );
    expect(columnKeys(next)).toEqual(["gain", "price", "shares", "cost"]);
    expect(new Set(rowKeys(next))).toEqual(new Set(["AAPL", "KO", "MSFT"]));
    expect(cellOf(next, "AAPL", "gain")).toBe(25);
    expect(cellOf(next, "KO", "gain")).toBe(-25);
    expect(cellOf(next, "MSFT", "gain")).toBe(25);
    expect(next.sort).toEqual({ by: "gain", direction: "desc" });
    expect(next.notes).toEqual([
      { row: "KO", column: "gain", text: "Below cost" },
    ]);
  });
});

describe("applyFormulas", () => {
  test("a text operand gives an empty cell, never zero", () => {
    const next = applyFormulas(
      table({
        columns: [
          column("price"),
          column("sector", { format: "text" }),
          column("sum", { formula: "price + sector" }),
        ],
      }),
    );
    expect(rowOf(next, "AAPL").cells.sum).toBeNull();
  });

  test("a numeral stored as text is still text", () => {
    const next = applyFormulas(
      table({
        columns: [column("a"), column("b", { formula: "a * 2" })],
        rows: [row("X", { a: "5" })],
      }),
    );
    expect(rowOf(next, "X").cells.b).toBeNull();
  });
});

describe("parseFormula", () => {
  const values: Record<string, number | null> = {
    a: 12,
    b: 3,
    c: 2,
    zero: 0,
    none: null,
  };
  const run = (formula: string) =>
    parseFormula(formula).evaluate((name) => values[name] ?? null);

  test.each<[string, number]>([
    ["a + b", 15],
    ["a - b", 9],
    ["a * b", 36],
    ["a / b", 4],
    ["a + b * c", 18],
    ["(a + b) * c", 30],
    ["a - b - c", 7],
    ["a / b / c", 2],
    ["a / b * c", 8],
    ["a - b + c", 11],
    ["-a", -12],
    ["-a + b", -9],
    ["a * -b", -36],
    ["a - -b", 15],
    ["-(a - b)", -9],
    ["((a))", 12],
    ["1.5 * c", 3],
    ["0.25", 0.25],
    ["a*b+c", 38],
    ["zero * a", 0],
    ["zero / a", 0],
  ])("%s is %d", (formula, expected) => {
    expect(run(formula)).toBe(expected);
  });

  test.each([
    "none",
    "none + a",
    "a + none",
    "none * zero",
    "zero * none",
    "-none",
    "a / none",
    "a / zero",
    "zero / zero",
    "a / (b - b)",
    "1 + a / zero",
  ])("%s has no answer", (formula) => {
    expect(run(formula)).toBeNull();
  });

  test.each([
    "a +",
    "(a",
    "a)",
    "a b",
    "a $ b",
    "",
    "   ",
    "* a",
    "()",
    "a + * b",
    "2 3",
  ])("refuses %p", (formula) => {
    expect(() => parseFormula(formula)).toThrow();
  });

  test("lists the columns it reads", () => {
    const { names } = parseFormula("(price - cost_1) / cost_1 * 100");
    expect(new Set(names)).toEqual(new Set(["price", "cost_1"]));
    expect(parseFormula("1 + 2").names).toEqual([]);
  });
});

describe("sortRows", () => {
  const keysBy = (
    values: Record<string, Cell | undefined>,
    direction: "asc" | "desc",
  ) => {
    const rows = Object.entries(values).map(([key, value]) =>
      row(key, value === undefined ? {} : { x: value }),
    );
    return sortRows(rows, { by: "x", direction }).map((item) => item.key);
  };

  test("sorts numbers by size", () => {
    const values = { a: 10, b: 9, c: -5, d: 100, e: 0 };
    expect(keysBy(values, "asc")).toEqual(["c", "e", "b", "a", "d"]);
    expect(keysBy(values, "desc")).toEqual(["d", "a", "b", "e", "c"]);
  });

  test("sorts text alphabetically", () => {
    const values = { a: "Utilities", b: "Energy", c: "Staples" };
    expect(keysBy(values, "asc")).toEqual(["b", "c", "a"]);
    expect(keysBy(values, "desc")).toEqual(["a", "c", "b"]);
  });

  test("keeps missing numbers last in both directions", () => {
    const values = { a: null, b: 2, c: undefined, d: -1 };
    const ascending = keysBy(values, "asc");
    const descending = keysBy(values, "desc");
    expect(ascending.slice(0, 2)).toEqual(["d", "b"]);
    expect(new Set(ascending.slice(2))).toEqual(new Set(["a", "c"]));
    expect(descending.slice(0, 2)).toEqual(["b", "d"]);
    expect(new Set(descending.slice(2))).toEqual(new Set(["a", "c"]));
  });

  test("keeps missing text last in both directions", () => {
    const values = { a: null, b: "Energy", c: "Staples" };
    expect(keysBy(values, "asc")).toEqual(["b", "c", "a"]);
    expect(keysBy(values, "desc")).toEqual(["c", "b", "a"]);
  });

  test("keeps the order without a sort", () => {
    const { rows } = table();
    expect(sortRows(rows, null)).toEqual(rows);
  });

  test("does not mutate the rows", () => {
    const { rows } = table();
    const copy = structuredClone(rows);
    sortRows(rows, { by: "price", direction: "asc" });
    expect(rows).toEqual(copy);
  });

  test("handles no rows", () => {
    expect(sortRows([], { by: "x", direction: "asc" })).toEqual([]);
  });
});

describe("formatCell", () => {
  test.each<[ColumnFormat, number, string]>([
    ["percent", 12.34, "12.3%"],
    ["signedPercent", 12.34, "+12.3%"],
    ["signedPercent", -3, "\u22123.0%"],
    ["signedPercent", 0, "0.0%"],
    ["points", 1.5, "+1.5"],
    ["multiple", 12.34, "12.3×"],
    ["money", 1234.5, "1,234.50"],
    ["money", 0, "0.00"],
    ["compactMoney", 1_234_000_000, "1.2B"],
  ])("%s %d reads %s", (format, value, expected) => {
    expect(formatCell(value, column("x", { format }))).toBe(expected);
  });

  test.each<[ColumnFormat, number, number, string]>([
    ["percent", 12.34, 2, "12.34%"],
    ["signedPercent", 12.34, 0, "+12%"],
    ["multiple", 12.34, 2, "12.34×"],
    ["money", 1234.6, 0, "1,235"],
    ["compactMoney", 1_234_000_000, 2, "1.23B"],
  ])("%s %d with %d decimals reads %s", (format, value, decimals, expected) => {
    expect(formatCell(value, column("x", { format, decimals }))).toBe(expected);
  });

  test.each<ColumnFormat>(["text", "money", "signedPercent", "date"])(
    "a missing %s is a dash",
    (format) => {
      const target = column("x", { format });
      expect(formatCell(null, target)).toBe("—");
      expect(formatCell(undefined, target)).toBe("—");
      expect(formatCell("", target)).toBe("—");
    },
  );

  test("text is unchanged", () => {
    expect(
      formatCell("Consumer staples", column("x", { format: "text" })),
    ).toBe("Consumer staples");
    expect(formatCell("n/m", column("x", { format: "percent" }))).toBe("n/m");
  });
});

describe("cellTone", () => {
  test.each<ColumnFormat>(["signedPercent", "points", "signedMoney"])(
    "%s follows the sign",
    (format) => {
      const target = column("x", { format });
      expect(cellTone(0.5, target)).toBe("positive");
      expect(cellTone(-0.5, target)).toBe("negative");
      expect(cellTone(0, target)).toBeUndefined();
      expect(cellTone(null, target)).toBeUndefined();
      expect(cellTone(undefined, target)).toBeUndefined();
    },
  );

  test.each<ColumnFormat>([
    "text",
    "number",
    "percent",
    "multiple",
    "money",
    "compactMoney",
    "compact",
    "date",
  ])("%s has no tone", (format) => {
    const target = column("x", { format });
    expect(cellTone(5, target)).toBeUndefined();
    expect(cellTone(-5, target)).toBeUndefined();
  });
});

describe("currency", () => {
  const columns = [
    column("price", { label: "Price", format: "money" }),
    column("pnl", { label: "P&L", format: "signedMoney" }),
    column("cap", { label: "Cap", format: "compactMoney" }),
    column("capUsd", {
      label: "Cap",
      format: "compactMoney",
      currency: "USD",
    }),
    column("weight", { label: "Weight", format: "percent" }),
    column("shares", { label: "Shares" }),
  ];
  const cells = {
    price: 12,
    pnl: 5,
    cap: 2_000_000_000,
    capUsd: 3_000_000_000,
    weight: 10,
    shares: 4,
  };
  const inCurrencies = (...currencies: (string | undefined)[]) =>
    table({
      columns,
      rows: currencies.map((currency, index) =>
        row(`R${index}`, cells, { currency }),
      ),
    });
  const currencies = (value: DataTable) =>
    shownColumns(value).map((item) => item.currency);

  test("a shared one goes on the money columns without their own", () => {
    expect(currencies(inCurrencies("EUR", "EUR"))).toEqual([
      "EUR",
      "EUR",
      "EUR",
      "USD",
      undefined,
      undefined,
    ]);
  });

  test("rows without one do not stop the others from sharing", () => {
    expect(currencies(inCurrencies("EUR", undefined, "EUR"))[0]).toBe("EUR");
  });

  test("names the shared one in the title and not in the cells", () => {
    const shared = inCurrencies("USD", "USD");
    const [price] = shownColumns(shared);
    const [first] = shared.rows;
    if (!price || !first) throw new Error("fixture");
    expect(columnTitle(price)).toBe("Price (USD)");
    expect(cellText(first, price)).toBe("12.00");
  });

  test("mixed ones leave the columns alone and prefix the cells", () => {
    const mixed = inCurrencies("EUR", "USD");
    expect(shownColumns(mixed)).toEqual(columns);
    const [price] = shownColumns(mixed);
    const [euro, dollar] = mixed.rows;
    if (!price || !euro || !dollar) throw new Error("fixture");
    expect(cellCurrency(euro, price)).toBe("EUR");
    expect(cellText(euro, price)).toBe("EUR 12.00");
    expect(cellText(dollar, price)).toBe("USD 12.00");
  });

  test("a column with its own never gets the row's", () => {
    const own = column("x", { format: "money", currency: "USD" });
    expect(cellText(row("SAP", { x: 12 }, { currency: "EUR" }), own)).toBe(
      "12.00",
    );
  });

  test("figures that are not money are never prefixed", () => {
    expect(
      cellText(
        row("SAP", { x: 12.34 }, { currency: "EUR" }),
        column("x", { format: "percent" }),
      ),
    ).toBe("12.3%");
  });

  test("no row with one leaves the columns alone", () => {
    expect(shownColumns(inCurrencies(undefined, undefined))).toEqual(columns);
  });

  test("columns are not mutated", () => {
    const shared = inCurrencies("USD");
    const copy = structuredClone(shared);
    shownColumns(shared);
    expect(shared).toEqual(copy);
  });
});

test("a points column says so in its title", () => {
  expect(
    columnTitle(column("x", { label: "Margin change", format: "points" })),
  ).toBe("Margin change (pts)");
});

test("a plain column's title is its label", () => {
  expect(columnTitle(column("x", { label: "Weight", format: "percent" }))).toBe(
    "Weight",
  );
});

// RFC 4180: records end in CRLF, a quoted field doubles its quotes.
function parseCsv(csv: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < csv.length; index++) {
    const char = csv[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (csv[index + 1] === '"') {
        field += '"';
        index++;
      } else quoted = false;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === '"') throw new Error("stray quote");
    else if (char === ",") {
      record.push(field);
      field = "";
    } else if (char === "\r" && csv[index + 1] === "\n") {
      records.push([...record, field]);
      record = [];
      field = "";
      index++;
    } else if (char === "\r" || char === "\n") throw new Error("bare newline");
    else field += char;
  }
  if (quoted) throw new Error("unclosed quote");
  if (field !== "" || record.length > 0) records.push([...record, field]);
  return records;
}

describe("tableCsv", () => {
  const readCsv = (value: DataTable) => {
    const [header = [], ...records] = parseCsv(tableCsv(value));
    const columnOf = (label: string) => {
      const index = header.findIndex((name) => name.startsWith(label));
      if (index < 0) throw new Error(`no ${label} in ${header.join("|")}`);
      return records.map((record) => record[index]);
    };
    return { header, records, columnOf };
  };

  test("has a header, then one record per row, all equally wide", () => {
    const { header, records } = readCsv(table());
    expect(records).toHaveLength(3);
    for (const record of records) expect(record).toHaveLength(header.length);
    expect(records.map((record) => record.includes("AAPL"))).toEqual([
      true,
      false,
      false,
    ]);
  });

  test("ends lines in CRLF", () => {
    const csv = tableCsv(table());
    expect(csv).toContain("\r\n");
    expect(csv.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
  });

  test("writes raw numbers and leaves missing values empty", () => {
    const { columnOf } = readCsv(
      table({
        columns: [
          column("price", { format: "money" }),
          column("move", { format: "signedPercent" }),
          column("cap", { format: "compactMoney" }),
        ],
        rows: [
          row("A", { price: 1234.56789, move: -3.456789, cap: 1_234_567_890 }),
          row("B", { price: null, cap: 0 }),
        ],
      }),
    );
    expect(columnOf("price")).toEqual(["1234.56789", ""]);
    expect(columnOf("move")).toEqual(["-3.456789", ""]);
    expect(columnOf("cap")).toEqual(["1234567890", "0"]);
  });

  test("quotes commas, quotes and newlines", () => {
    const value = table({
      columns: [column("note", { format: "text" })],
      rows: [
        row("A", { note: "one, two" }),
        row("B", { note: 'the "big" one' }),
        row("C", { note: "first\nsecond" }),
      ],
    });
    const csv = tableCsv(value);
    expect(csv).toContain('"one, two"');
    expect(csv).toContain('"the ""big"" one"');
    expect(csv).toContain('"first\nsecond"');
    expect(readCsv(value).columnOf("note")).toEqual([
      "one, two",
      'the "big" one',
      "first\nsecond",
    ]);
  });

  test("is sorted like the table", () => {
    const { columnOf } = readCsv(
      table({ sort: { by: "price", direction: "asc" } }),
    );
    expect(columnOf("price")).toEqual(["60", "110", "200"]);
  });

  test("has a Name column only when a row has a name", () => {
    expect(readCsv(table()).header).not.toContain("Name");
    const named = readCsv(
      table({
        rows: [row("AAPL", {}, { name: "Apple Inc." }), row("KO", {})],
      }),
    );
    expect(named.header).toContain("Name");
    expect(named.columnOf("Name")).toEqual(["Apple Inc.", ""]);
  });

  test("has a Currency column only when a row has one", () => {
    expect(readCsv(table()).header).not.toContain("Currency");
    const priced = readCsv(
      table({
        rows: [row("AAPL", {}, { currency: "USD" }), row("KO", {})],
      }),
    );
    expect(priced.header).toContain("Currency");
    expect(priced.columnOf("Currency")).toEqual(["USD", ""]);
  });

  test("disarms text a spreadsheet would run and leaves negative numbers", () => {
    const { columnOf } = readCsv(
      table({
        columns: [column("note", { format: "text" }), column("move")],
        rows: [
          row("A", { note: "=1+1", move: -3.5 }, { name: "=cmd()" }),
          row("B", { note: "+x", move: 1 }),
          row("C", { note: "-x", move: 0 }),
          row("D", { note: "@SUM(A1)", move: 2 }),
          row("E", { note: "a=b", move: 3 }),
        ],
      }),
    );
    expect(columnOf("note")).toEqual([
      "'=1+1",
      "'+x",
      "'-x",
      "'@SUM(A1)",
      "a=b",
    ]);
    expect(columnOf("Name")[0]).toBe("'=cmd()");
    expect(columnOf("move")).toEqual(["-3.5", "1", "0", "2", "3"]);
  });

  test("disarms a column label", () => {
    const { header } = readCsv(
      table({ columns: [column("x", { label: "=HYPERLINK(1)" })], rows: [] }),
    );
    expect(header).toContain("'=HYPERLINK(1)");
  });
});

test("tableSources lists each source once in column order", () => {
  expect(
    tableSources(
      table({
        columns: [
          column("a", { source: "Yahoo Finance" }),
          column("b"),
          column("c", { source: "SEC filings" }),
          column("d", { source: "Yahoo Finance" }),
          column("e", { source: "FINRA" }),
        ],
      }),
    ),
  ).toEqual(["Yahoo Finance", "SEC filings", "FINRA"]);
  expect(tableSources(table())).toEqual([]);
});
