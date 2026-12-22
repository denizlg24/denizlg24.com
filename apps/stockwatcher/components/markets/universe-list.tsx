"use client";

import { Search } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { Segment } from "@/components/alt/market";
import { Empty } from "@/components/shared";
import type { DashboardState } from "@/lib/assistant-types";
import { downloadCsv } from "@/lib/export";
import type { Workspace } from "@/lib/models";
import { type StockRow, searchStocks } from "@/lib/universe";
import {
  byMarketCap,
  type ColumnSet,
  columnSetOptions,
  type StockSort,
  sortStocks,
  stockCsv,
} from "./columns";
import { SelectionActions } from "./selection-actions";
import { StockTable } from "./stock-table";
import { remembered, type SaveWorkspace } from "./use-universe";

export type StockListProps = {
  select: (symbol: string) => void;
  open: (state: DashboardState) => void;
  watchlists: Workspace["watchlists"];
  save: SaveWorkspace;
  notify: (text: string, error?: boolean) => void;
};

/** A searchable stock table with column sets, selection and export. */
export function StockList({
  rows,
  view,
  onView,
  file,
  label,
  ...props
}: StockListProps & {
  rows: StockRow[];
  view: ListState;
  onView: (view: ListState) => void;
  file: string;
  label: string;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const query = useDeferredValue(view.query);
  const found = useMemo(() => searchStocks(rows, query), [rows, query]);
  // Rows a filter has since removed are not acted on.
  const chosen = useMemo(
    () =>
      selected.size
        ? rows
            .filter((row) => selected.has(row.symbol))
            .map((row) => row.symbol)
        : [],
    [rows, selected],
  );
  return (
    <div className="term-stack">
      <div className="mkt-tools">
        <label className="mkt-search">
          <Search aria-hidden />
          <input
            type="search"
            className="studio-select"
            aria-label="Search ticker or company"
            placeholder="Ticker or company"
            autoComplete="off"
            spellCheck={false}
            value={view.query}
            onChange={(event) => onView({ ...view, query: event.target.value })}
          />
        </label>
        <Segment
          label="Columns"
          value={view.columns}
          options={columnSetOptions}
          onChange={(columns) => onView({ ...view, columns })}
        />
        <span className="mkt-tools-end">
          {query.trim() ? (
            <span className="muted">
              {found.length} found for “{query.trim()}”
            </span>
          ) : null}
          <button
            type="button"
            className="chip"
            disabled={!found.length}
            onClick={() =>
              downloadCsv(stockCsv(sortStocks(found, view.sort)), file)
            }
          >
            Export CSV
          </button>
        </span>
      </div>
      {found.length ? (
        <StockTable
          key={query}
          rows={found}
          columns={view.columns}
          sort={view.sort}
          onSort={(sort) => onView({ ...view, sort })}
          select={props.select}
          selected={selected}
          onSelected={setSelected}
          label={label}
          pinned={query.trim().toUpperCase()}
        />
      ) : (
        <Empty title={query.trim() ? "No stock matches" : "No stocks left"}>
          {query.trim()
            ? "Search covers this universe only. Loosen its filters to look further."
            : "Loosen or remove a filter."}
        </Empty>
      )}
      {chosen.length ? (
        <SelectionActions
          symbols={chosen}
          clear={() => setSelected(new Set())}
          {...props}
        />
      ) : null}
    </div>
  );
}

export type ListState = { query: string; columns: ColumnSet; sort: StockSort };
export const useListState = remembered<ListState>({
  query: "",
  columns: "overview",
  sort: byMarketCap,
});
export const useMemberState = remembered<ListState>({
  query: "",
  columns: "performance",
  sort: byMarketCap,
});
export const useScreenState = remembered<ListState>({
  query: "",
  columns: "overview",
  sort: byMarketCap,
});
