"use client";

import { ArrowDown, ArrowUp, Download, Maximize2 } from "lucide-react";
import {
  createContext,
  type ReactNode,
  use,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  cellCurrency,
  cellTone,
  columnTitle,
  type DataTable,
  formatCell,
  isNumeric,
  numberedNotes,
  shownColumns,
  sortRows,
  type TableSort,
  tableCsv,
  tableSources,
} from "@/lib/data-table";
import { saveText } from "@/lib/export";
import { stamp } from "./format";

/** Newest version of each table in the open conversation, by id. */
export const LatestTables = createContext<ReadonlyMap<string, number>>(
  new Map(),
);

type SymbolLink = (symbol: string) => ReactNode;

function Grid({
  table,
  sort,
  onSort,
  symbol,
}: {
  table: DataTable;
  sort: TableSort | null;
  onSort: (sort: TableSort) => void;
  symbol: SymbolLink;
}) {
  const rows = useMemo(() => sortRows(table.rows, sort), [table.rows, sort]);
  const columns = useMemo(() => shownColumns(table), [table]);
  const { marks } = useMemo(() => numberedNotes(table), [table]);
  const mark = (row: string, column: string) => {
    const found = marks.get(`${row}|${column}`);
    return found ? <sup className="table-mark">{found.join(",")}</sup> : null;
  };
  const head = (
    key: string,
    label: string,
    numeric: boolean,
    hint?: string,
  ) => {
    const active = sort?.by === key;
    return (
      <th
        key={key}
        scope="col"
        className={numeric ? "num" : undefined}
        title={hint}
        aria-sort={
          active
            ? sort.direction === "asc"
              ? "ascending"
              : "descending"
            : undefined
        }
      >
        <button
          type="button"
          className="sort-head"
          data-active={active || undefined}
          onClick={() =>
            onSort({
              by: key,
              direction: active
                ? sort.direction === "asc"
                  ? "desc"
                  : "asc"
                : numeric
                  ? "desc"
                  : "asc",
            })
          }
        >
          {label}
          {active && sort.direction === "asc" ? (
            <ArrowUp aria-hidden />
          ) : (
            <ArrowDown aria-hidden />
          )}
        </button>
        {mark("", key === "row" ? "" : key)}
      </th>
    );
  };
  return (
    <table className="data-table chat-table table-grid">
      <thead>
        <tr>
          {head(
            "row",
            table.rows.every((row) => row.symbol) ? "Symbol" : "Row",
            false,
          )}
          {columns.map((column) =>
            head(
              column.key,
              columnTitle(column),
              isNumeric(column.format),
              [column.note, column.source && `Source: ${column.source}`]
                .filter(Boolean)
                .join("\n") || undefined,
            ),
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <th scope="row" title={row.name}>
              {row.symbol ? symbol(row.symbol) : row.key}
              {mark(row.key, "")}
              {row.name ? <span className="table-name">{row.name}</span> : null}
            </th>
            {columns.map((column) => {
              const value = row.cells[column.key];
              const currency = cellCurrency(row, column);
              const text = formatCell(value, column);
              return (
                <td
                  key={column.key}
                  className={
                    [
                      isNumeric(column.format) ? "num" : "",
                      cellTone(value, column) ?? "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  title={
                    typeof value === "string" && value.length > 28
                      ? value
                      : undefined
                  }
                >
                  {currency ? (
                    <span className="chat-ccy">{currency} </span>
                  ) : null}
                  {text}
                  {mark(row.key, column.key)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Foot({ table, open }: { table: DataTable; open?: boolean }) {
  const sources = tableSources(table);
  const { texts } = numberedNotes(table);
  const about = table.columns.filter((column) => column.note);
  const count = texts.length + about.length;
  return (
    <details className="table-foot" open={open}>
      <summary>
        As of {stamp(table.asOf)}
        {count ? ` · ${count} note${count === 1 ? "" : "s"}` : ""} · Sources
      </summary>
      {count ? (
        <ol className="table-notes">
          {texts.map((text, index) => (
            <li key={text}>
              <sup>{index + 1}</sup> {text}
            </li>
          ))}
          {about.map((column) => (
            <li key={column.key}>
              {column.label}: {column.note}
            </li>
          ))}
        </ol>
      ) : null}
      {sources.length ? <p>{sources.join("; ")}</p> : null}
    </details>
  );
}

export function TableView({
  table,
  symbol,
}: {
  table: DataTable;
  symbol: SymbolLink;
}) {
  const latest = use(LatestTables).get(table.id) ?? table.version;
  const outdated = table.version < latest;
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState(false);
  const [sort, setSort] = useState(table.sort);
  const dialogRef = useRef<HTMLDivElement>(null);
  const size = `${table.rows.length} × ${table.columns.length}`;
  if (outdated && !shown)
    return (
      <div className="chat-tool table-older">
        <span>
          {table.title} · {size}, updated below
        </span>
        <Button variant="ghost" size="xs" onClick={() => setShown(true)}>
          Show this version
        </Button>
      </div>
    );
  const download = () =>
    saveText(
      tableCsv({ ...table, sort }),
      `${table.title.replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 60)}.csv`,
      "text/csv;charset=utf-8",
    );
  const grid = (
    <Grid
      table={table}
      sort={sort}
      onSort={setSort}
      symbol={(value) => symbol(value)}
    />
  );
  return (
    <div className="chat-tool table-view">
      <div className="chat-tool-head">
        <span className="kicker" title={table.title}>
          {table.title}
        </span>
        <span className="table-actions">
          <span className="chat-tool-meta">{size}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Download as CSV"
            title="Download as CSV"
            onClick={download}
          >
            <Download />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Expand table"
            title="Expand table"
            onClick={() => setOpen(true)}
          >
            <Maximize2 />
          </Button>
        </span>
      </div>
      <section className="table-scroll" aria-label={table.title}>
        {grid}
      </section>
      <Foot table={table} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          ref={dialogRef}
          className="table-dialog"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            dialogRef.current?.focus();
          }}
        >
          <DialogHeader className="table-dialog-head">
            <DialogTitle>{table.title}</DialogTitle>
            <Button variant="outline" size="xs" onClick={download}>
              <Download /> CSV
            </Button>
          </DialogHeader>
          <section className="table-scroll" aria-label={table.title}>
            <Grid
              table={table}
              sort={sort}
              onSort={setSort}
              symbol={(value) => (
                <span onClickCapture={() => setOpen(false)}>
                  {symbol(value)}
                </span>
              )}
            />
          </section>
          <Foot table={table} open />
        </DialogContent>
      </Dialog>
    </div>
  );
}
