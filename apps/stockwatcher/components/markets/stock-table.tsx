"use client";

import { type MouseEvent, useMemo, useRef, useState } from "react";
import { SortHead } from "@/components/shared";
import type { StockRow } from "@/lib/universe";
import { cn } from "@/lib/utils";
import {
  type ColumnSet,
  columnSets,
  nextSort,
  type StockColumn,
  type StockSort,
  sortStocks,
} from "./columns";

const ROW = 30;
const STEP = 10;
/** Rows kept mounted: a full-height table on a tall screen plus a step either side. */
const MOUNTED = 60;
const LEAD_WIDTH = 96;

const onControl = (event: MouseEvent) =>
  event.target instanceof Element &&
  event.target.closest("button, input, a") !== null;

/** Sortable stock rows; only the visible slice is in the page, so thousands stay fast. */
export function StockTable({
  rows,
  columns: set,
  sort,
  onSort,
  select,
  selected,
  onSelected,
  label,
  pinned,
}: {
  rows: StockRow[];
  columns: ColumnSet;
  sort: StockSort;
  onSort: (sort: StockSort) => void;
  select: (symbol: string) => void;
  selected: ReadonlySet<string>;
  onSelected: (selected: Set<string>) => void;
  label: string;
  /** A ticker shown first whatever the sort, such as an exact search match. */
  pinned?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(0);
  const columns: StockColumn[] = columnSets[set];
  const sorted = useMemo(() => {
    const list = sortStocks(rows, sort);
    const at = pinned ? list.findIndex((row) => row.symbol === pinned) : -1;
    return at > 0 ? [list[at], ...list.toSpliced(at, 1)] : list;
  }, [rows, sort, pinned]);
  const start = Math.max(
    0,
    Math.min(first, Math.ceil((sorted.length - MOUNTED) / STEP) * STEP),
  );
  const shown = sorted.slice(start, start + MOUNTED);
  const after = sorted.length - start - shown.length;
  const all = rows.length > 0 && rows.every((row) => selected.has(row.symbol));
  const width =
    LEAD_WIDTH + columns.reduce((sum, column) => sum + column.width, 0);

  const toggleSort = (key: string) => {
    onSort(nextSort(sort, key));
    wrap.current?.scrollTo({ top: 0 });
  };
  const toggleRow = (symbol: string) => {
    const next = new Set(selected);
    if (!next.delete(symbol)) next.add(symbol);
    onSelected(next);
  };
  return (
    <div
      ref={wrap}
      className="stock-table-wrap"
      onScroll={(event) => {
        const row = Math.floor(event.currentTarget.scrollTop / ROW);
        setFirst(Math.max(0, Math.floor(row / STEP) * STEP - STEP));
      }}
    >
      <table
        className="data-table stock-table"
        aria-label={label}
        aria-rowcount={sorted.length + 1}
        style={{ minWidth: width }}
      >
        <colgroup>
          <col style={{ width: LEAD_WIDTH }} />
          {columns.map((column) => (
            <col key={column.key} style={{ width: column.width }} />
          ))}
        </colgroup>
        <thead>
          <tr aria-rowindex={1}>
            <th
              className="stock-lead"
              scope="col"
              aria-sort={
                sort.key === "symbol"
                  ? sort.dir === "asc"
                    ? "ascending"
                    : "descending"
                  : undefined
              }
            >
              <input
                type="checkbox"
                aria-label={all ? "Clear selection" : "Select every row"}
                checked={all}
                ref={(node) => {
                  if (node) node.indeterminate = !all && selected.size > 0;
                }}
                onChange={() =>
                  onSelected(
                    all ? new Set() : new Set(rows.map((row) => row.symbol)),
                  )
                }
              />
              <button
                type="button"
                className="sort-head"
                data-active={sort.key === "symbol" || undefined}
                onClick={() => toggleSort("symbol")}
              >
                Ticker
              </button>
            </th>
            {columns.map((column) => (
              <SortHead
                key={column.key}
                label={column.label}
                column={column.key}
                sort={sort}
                toggle={toggleSort}
                numeric={column.numeric}
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {start > 0 ? (
            <tr aria-hidden className="stock-spacer">
              <td
                colSpan={columns.length + 1}
                style={{ height: start * ROW }}
              />
            </tr>
          ) : null}
          {shown.map((row, index) => (
            <tr
              key={row.symbol}
              aria-rowindex={start + index + 2}
              data-selected={selected.has(row.symbol) || undefined}
              onClick={(event) => {
                if (!onControl(event)) select(row.symbol);
              }}
            >
              <th scope="row" className="stock-lead">
                <input
                  type="checkbox"
                  aria-label={`Select ${row.symbol}`}
                  checked={selected.has(row.symbol)}
                  onChange={() => toggleRow(row.symbol)}
                />
                <button
                  type="button"
                  className="sym-link"
                  title={row.name}
                  onClick={() => select(row.symbol)}
                >
                  {row.symbol}
                </button>
              </th>
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={cn(
                    column.numeric ? "num" : "stock-text",
                    column.tint && "stock-heat",
                    column.tint?.(row),
                  )}
                >
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
          {after > 0 ? (
            <tr aria-hidden className="stock-spacer">
              <td
                colSpan={columns.length + 1}
                style={{ height: after * ROW }}
              />
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
