"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type Quote,
  symbolSchema,
  type WatchPosition,
  type Workspace,
} from "@/lib/models";
import { amount, compact, marketTime, percent, tone } from "@/lib/utils";
import { pruneWatchPositions, sinceEntry } from "@/lib/watch-performance";
import { Field, FormDialog, RemoveDialog, type Save, value } from "./forms";
import { useQuotes } from "./market-widgets";
import {
  Change,
  Empty,
  Failure,
  Loading,
  PanelHeading,
  quoteTime,
  SectionFoot,
  SortHead,
  SymbolLink,
  signed,
  Tick,
  useSort,
} from "./shared";
import {
  PositionDialog,
  useWatchPrices,
  WatchSummaryTable,
} from "./watchlist-positions";

type List = Workspace["watchlists"][number];
type WatchRow = {
  ticker: string;
  quote?: Quote;
  position?: WatchPosition;
  pnl: number | null;
};

const rangePosition = (quote?: Quote) =>
  quote?.yearHigh != null &&
  quote.yearLow != null &&
  quote.yearHigh > quote.yearLow
    ? Math.min(
        100,
        Math.max(
          0,
          ((quote.price - quote.yearLow) / (quote.yearHigh - quote.yearLow)) *
            100,
        ),
      )
    : null;

const watchSort = {
  symbol: (row: WatchRow) => row.ticker,
  name: (row: WatchRow) => row.quote?.name,
  price: (row: WatchRow) => row.quote?.price,
  change: (row: WatchRow) => row.quote?.change,
  percent: (row: WatchRow) => row.quote?.percent,
  range: (row: WatchRow) => rangePosition(row.quote),
  volume: (row: WatchRow) => row.quote?.volume,
  side: (row: WatchRow) => row.position?.side,
  entry: (row: WatchRow) => row.position?.since,
  pnl: (row: WatchRow) => row.pnl,
};

function YearRange({ quote }: { quote?: Quote }) {
  const position = rangePosition(quote);
  if (position == null || !quote) return <span className="muted">—</span>;
  return (
    <span
      className="year-range"
      title={`52-week low ${amount(quote.yearLow)} · high ${amount(quote.yearHigh)}`}
    >
      <span className="sr-only">{Math.round(position)}% of 52-week range</span>
      <i aria-hidden>
        <b style={{ insetInlineStart: `${position}%` }} />
      </i>
    </span>
  );
}

export function AddSymbolDialog({
  lists,
  listId,
  initial,
  close,
  save,
}: {
  lists: List[];
  listId: string;
  initial?: string;
  close: () => void;
  save: Save;
}) {
  return (
    <FormDialog
      title="Add to watchlist"
      description="Enter a ticker or several tickers separated by commas."
      close={close}
      label="Add symbols"
      submit={async (fields) => {
        const symbols = value(fields, "symbols")
          .split(/[,\s]+/)
          .filter(Boolean)
          .map((item) => symbolSchema.parse(item));
        if (!symbols.length) throw new Error("Enter at least one ticker.");
        const id = value(fields, "list");
        await save((workspace) => ({
          ...workspace,
          watchlists: workspace.watchlists.map((list) =>
            list.id === id
              ? {
                  ...list,
                  symbols: [...new Set([...list.symbols, ...symbols])],
                }
              : list,
          ),
        }));
      }}
    >
      <Field label="Ticker symbols">
        <Input
          name="symbols"
          defaultValue={initial}
          placeholder="AAPL, ASML.AS"
          maxLength={600}
          required
        />
      </Field>
      <Field label="Watchlist">
        <select name="list" defaultValue={listId || lists[0]?.id} required>
          {lists.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </Field>
    </FormDialog>
  );
}

export function ListEditor({
  list,
  close,
  save,
  created,
}: {
  list?: List;
  close: () => void;
  save: Save;
  created?: (id: string) => void;
}) {
  return (
    <FormDialog
      title={list ? "Rename watchlist" : "New watchlist"}
      description={
        list
          ? "Update the name shown in your workspace."
          : "Group the symbols you want to follow together."
      }
      close={close}
      label={list ? "Rename" : "Create watchlist"}
      submit={async (fields) => {
        const name = value(fields, "name");
        if (!name) throw new Error("Enter a name.");
        const id = list?.id ?? crypto.randomUUID();
        await save((workspace) => ({
          ...workspace,
          watchlists: list
            ? workspace.watchlists.map((item) =>
                item.id === id ? { ...item, name } : item,
              )
            : [...workspace.watchlists, { id, name, symbols: [] }],
        }));
        created?.(id);
      }}
    >
      <Field label="Name">
        <Input
          name="name"
          defaultValue={list?.name}
          placeholder="Long-term ideas"
          maxLength={120}
          required
        />
      </Field>
    </FormDialog>
  );
}

export function Watchlists({
  lists,
  listId,
  setList,
  add,
  save,
  select,
  refresh,
}: {
  lists: List[];
  listId: string;
  setList: (id: string) => void;
  add: () => void;
  save: Save;
  select: (ticker: string) => void;
  refresh: boolean;
}) {
  const [editor, setEditor] = useState<"new" | "edit" | "delete" | null>(null);
  const [remove, setRemove] = useState("");
  const current = lists.find((list) => list.id === listId) ?? lists[0];
  const { data, error, mutate, isLoading } = useQuotes(
    current?.symbols ?? [],
    refresh,
  );
  const bySymbol = new Map(data?.quotes.map((item) => [item.symbol, item]));
  const [tracking, setTracking] = useState("");
  const rows: WatchRow[] = (current?.symbols ?? []).map((ticker) => {
    const quote = bySymbol.get(ticker);
    const position = current?.positions?.[ticker];
    return {
      ticker,
      quote,
      position,
      pnl: position ? sinceEntry(position, quote?.price) : null,
    };
  });
  const watch = useWatchPrices(current, bySymbol);
  const { sorted, sort, toggle } = useSort(rows, watchSort, {
    key: "symbol",
    dir: "asc",
  });
  return (
    <>
      <div className="view-grid">
        <section className="panel collection-panel">
          <PanelHeading title="Lists">
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => setEditor("new")}
              aria-label="New watchlist"
            >
              <Plus />
            </Button>
          </PanelHeading>
          <div className="collection-list">
            {lists.map((item) => (
              <button
                key={item.id}
                onClick={() => setList(item.id)}
                className={current?.id === item.id ? "active" : ""}
              >
                <span>{item.name}</span>
                <span>{item.symbols.length}</span>
              </button>
            ))}
          </div>
          {!lists.length ? (
            <Empty title="No watchlists">
              Create a list to start following stocks.
            </Empty>
          ) : null}
        </section>
        <section className="panel detail-panel">
          <PanelHeading
            title={current?.name ?? "Watchlist"}
            subtitle={
              current
                ? `${current.symbols.length} ${current.symbols.length === 1 ? "symbol" : "symbols"} · day moves vs prior close`
                : undefined
            }
          >
            {current ? (
              <div className="row-actions">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Rename watchlist"
                  onClick={() => setEditor("edit")}
                >
                  <Pencil />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Delete watchlist"
                  onClick={() => setEditor("delete")}
                >
                  <Trash2 />
                </Button>
                <Button size="sm" onClick={add}>
                  <Plus /> Add symbols
                </Button>
              </div>
            ) : null}
          </PanelHeading>
          <Failure error={error} retry={mutate} />
          <Failure error={watch.error} />
          {current && !isLoading ? (
            <WatchSummaryTable list={current} prices={watch.prices} />
          ) : null}
          {isLoading ? (
            <Loading />
          ) : current?.symbols.length ? (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortHead
                      label="Symbol"
                      column="symbol"
                      sort={sort}
                      toggle={toggle}
                    />
                    <SortHead
                      className="col-wide"
                      label="Company"
                      column="name"
                      sort={sort}
                      toggle={toggle}
                    />
                    <SortHead
                      label="Last"
                      column="price"
                      sort={sort}
                      toggle={toggle}
                      numeric
                    />
                    <TableHead>Ccy</TableHead>
                    <SortHead
                      className="col-wide"
                      label="Change"
                      column="change"
                      sort={sort}
                      toggle={toggle}
                      numeric
                    />
                    <SortHead
                      label="Day %"
                      column="percent"
                      sort={sort}
                      toggle={toggle}
                      numeric
                    />
                    <SortHead
                      label="Side"
                      column="side"
                      sort={sort}
                      toggle={toggle}
                    />
                    <SortHead
                      className="col-mid"
                      label="Entry"
                      column="entry"
                      sort={sort}
                      toggle={toggle}
                      numeric
                    />
                    <SortHead
                      label="P&L %"
                      column="pnl"
                      sort={sort}
                      toggle={toggle}
                      numeric
                    />
                    <SortHead
                      className="col-wide"
                      label="52w range"
                      column="range"
                      sort={sort}
                      toggle={toggle}
                      numeric
                    />
                    <SortHead
                      className="col-wide"
                      label="Volume"
                      column="volume"
                      sort={sort}
                      toggle={toggle}
                      numeric
                    />
                    <TableHead className="text-right col-wide">Time</TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sorted.map(({ ticker, quote, position, pnl }) => (
                    <TableRow key={ticker}>
                      <TableCell>
                        <SymbolLink
                          symbol={ticker}
                          select={select}
                          label={quote?.name}
                        />
                      </TableCell>
                      <TableCell className="truncate-cell col-wide">
                        {quote?.name ?? (
                          <span className="muted">Unavailable</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right strong-cell">
                        <Tick value={quote?.price} />
                      </TableCell>
                      <TableCell className="muted">
                        {quote?.currency ?? ""}
                      </TableCell>
                      <TableCell
                        className={`text-right col-wide ${tone(quote?.change)}`}
                      >
                        {signed(quote?.change)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Change value={quote?.percent} />
                      </TableCell>
                      <TableCell>
                        <Button
                          size="xs"
                          variant="ghost"
                          aria-label={`Set ${ticker} position`}
                          onClick={() => setTracking(ticker)}
                        >
                          {position ? (
                            <span
                              className={`side side-${position.side === "short" ? "short" : "buy"}`}
                            >
                              {position.side}
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </Button>
                      </TableCell>
                      <TableCell className="text-right col-mid">
                        {position ? (
                          <span title={`Entered ${position.since}`}>
                            {amount(position.price)}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </TableCell>
                      <TableCell className={`text-right ${tone(pnl)}`}>
                        {percent(pnl)}
                      </TableCell>
                      <TableCell className="text-right col-wide">
                        <YearRange quote={quote} />
                      </TableCell>
                      <TableCell className="text-right muted col-wide">
                        {compact(quote?.volume)}
                      </TableCell>
                      <TableCell
                        className="text-right muted col-wide"
                        title={quote ? marketTime(quote.time) : undefined}
                      >
                        {quoteTime(quote?.time)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={`Remove ${ticker}`}
                          onClick={() => setRemove(ticker)}
                        >
                          <Trash2 />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <SectionFoot>
                <span>
                  {data?.source ?? "Market data"} · prices in each listing’s
                  quote currency
                </span>
                {data?.missing.length ? (
                  <span>Unavailable: {data.missing.join(", ")}</span>
                ) : null}
              </SectionFoot>
            </>
          ) : (
            <Empty title={current ? "No symbols yet" : "No watchlist yet"}>
              {current ? (
                "Add tickers to get their latest prices and day moves."
              ) : (
                <>
                  <p>
                    Group the names you follow to see live quotes, day moves and
                    headlines side by side.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="empty-action"
                    onClick={() => setEditor("new")}
                  >
                    <Plus /> Create a watchlist
                  </Button>
                </>
              )}
            </Empty>
          )}
        </section>
      </div>
      {editor === "new" || (editor === "edit" && current) ? (
        <ListEditor
          list={editor === "edit" ? current : undefined}
          close={() => setEditor(null)}
          save={save}
          created={setList}
        />
      ) : null}
      {editor === "delete" && current ? (
        <RemoveDialog
          item={current.name}
          close={() => setEditor(null)}
          remove={() =>
            save((workspace) => ({
              ...workspace,
              watchlists: workspace.watchlists.filter(
                (item) => item.id !== current.id,
              ),
            }))
          }
        />
      ) : null}
      {tracking && current ? (
        <PositionDialog
          list={current}
          symbol={tracking}
          quote={bySymbol.get(tracking)}
          close={() => setTracking("")}
          save={save}
        />
      ) : null}
      {remove && current ? (
        <RemoveDialog
          item={remove}
          close={() => setRemove("")}
          remove={() =>
            save((workspace) => ({
              ...workspace,
              watchlists: workspace.watchlists.map((item) =>
                item.id === current.id
                  ? pruneWatchPositions({
                      ...item,
                      symbols: item.symbols.filter(
                        (ticker) => ticker !== remove,
                      ),
                    })
                  : item,
              ),
            }))
          }
        />
      ) : null}
    </>
  );
}
