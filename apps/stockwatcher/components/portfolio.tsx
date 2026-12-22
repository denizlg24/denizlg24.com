"use client";

import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import Papa from "papaparse";
import { Fragment, useEffect, useMemo, useState } from "react";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { type DashboardState, dashboardSchema } from "@/lib/assistant-types";
import { driftNote } from "@/lib/drift-signal";
import {
  baseValuation,
  fxSymbols,
  resolveFxRates,
  unitFactor,
} from "@/lib/fx-rates";
import {
  type Quote,
  type Trade,
  tradeSides,
  type Workspace,
  workspaceSchema,
} from "@/lib/models";
import {
  activeToday,
  bookDay,
  exposureOf,
  type Position,
  type PositionSide,
  positionSide,
  positionsFor,
  quotedSymbols,
  recentCutoff,
  valuePosition,
} from "@/lib/portfolio";
import type { Holding } from "@/lib/portfolio-analytics";
import { type HoldingProfile, scaleProfile } from "@/lib/portfolio-analytics";
import type { TradeTicket } from "@/lib/terminal";
import { amount, number, percent, today, tone } from "@/lib/utils";
import { ExposureLegs, type LegFigures } from "./book/legs";
import { BookOverview, useProfiles } from "./book/overview";
import { PositionTags, RangeBar } from "./book/position-tags";
import { type OrderTicket, Rebalance } from "./book/rebalance";
import { ShortBook } from "./book/short-book";
import { BrokerBookNote, BrokerConnect } from "./broker-link";
import { Field, FormDialog, RemoveDialog, type Save, value } from "./forms";
import { useQuotes } from "./market-widgets";
import {
  api,
  Empty,
  Failure,
  PanelHeading,
  quoteTime,
  SectionFoot,
  SortHead,
  SymbolLink,
  signed,
  Tick,
  useSort,
} from "./shared";

const tradeSchema = workspaceSchema.shape.trades.element;
export type PortfolioTab = NonNullable<DashboardState["portfolioTab"]>;
const isPortfolioTab = (value: string): value is PortfolioTab =>
  dashboardSchema.shape.portfolioTab.unwrap().safeParse(value).success;
const columns = [
  "date",
  "symbol",
  "side",
  "quantity",
  "price",
  "currency",
  "fees",
];
const sideLabels: Record<Trade["side"], string> = {
  buy: "Buy",
  sell: "Sell",
  short: "Short",
  cover: "Cover",
};
const netAmount = ({ side, quantity, price, fees }: Trade) =>
  side === "buy" || side === "cover"
    ? -(quantity * price + fees)
    : quantity * price - fees;

type PositionRow = Position &
  ReturnType<typeof valuePosition> & {
    name?: string;
    average: number;
    dayPercent: number | null;
    unrealizedPercent: number | null;
    weight: number | null;
  };

const positionSort = {
  symbol: (row: PositionRow) => row.symbol,
  quantity: (row: PositionRow) => row.quantity,
  average: (row: PositionRow) => row.average,
  price: (row: PositionRow) => row.price,
  dayPercent: (row: PositionRow) => row.dayPercent,
  marketValue: (row: PositionRow) => row.marketValue,
  weight: (row: PositionRow) => row.weight,
  dayChange: (row: PositionRow) => row.dayChange,
  unrealized: (row: PositionRow) => row.unrealized,
  unrealizedPercent: (row: PositionRow) => row.unrealizedPercent,
};

function Weight({ value }: { value: number | null }) {
  if (value == null) return <span className="muted">—</span>;
  return (
    <span className="weight">
      {number(value)}%
      <span className="weight-bar" aria-hidden>
        <i style={{ inlineSize: `${Math.min(100, Math.abs(value))}%` }} />
      </span>
    </span>
  );
}

function parseTrade(
  fields: Record<string, string>,
  bookId: string,
  id = crypto.randomUUID(),
): Trade {
  const result = tradeSchema.safeParse({
    id,
    bookId,
    date: fields.date,
    symbol: fields.symbol,
    side: fields.side?.toLowerCase(),
    quantity: Number(fields.quantity),
    price: Number(fields.price),
    currency:
      fields.currency === "GBp" ? "GBp" : fields.currency?.toUpperCase(),
    fees: Number(fields.fees || "0"),
  });
  if (!result.success)
    throw new Error(
      `Check ${result.error.issues[0]?.path.join(" ")} for ${fields.symbol || "this transaction"}.`,
    );
  return result.data;
}

/** A profile in the position's unit, or nothing when the units differ. */
function inPositionUnit(
  profile: HoldingProfile | undefined,
  quoted: string | undefined,
  traded: string,
): HoldingProfile | undefined {
  const factor = unitFactor(quoted, traded);
  return profile && factor != null ? scaleProfile(profile, factor) : undefined;
}

function downloadCsv(filename: string, text: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/csv;charset=utf-8" }),
  );
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function Portfolio({
  workspace,
  save,
  select,
  refresh,
  reload,
  tab,
  setTab,
  ticket,
  clearTicket,
}: {
  tab?: PortfolioTab;
  setTab: (tab: PortfolioTab) => void;
  ticket?: TradeTicket | null;
  clearTicket?: () => void;
  workspace: Workspace;
  save: Save;
  select: (ticker: string) => void;
  refresh: boolean;
  reload: () => Promise<unknown>;
}) {
  const [selected, setSelected] = useState("");
  const book =
    workspace.books.find(
      (item) =>
        item.id === selected || `ibkr:${item.broker?.account}` === selected,
    ) ?? workspace.books[0];
  const synced = Boolean(book?.broker);
  const [dialog, setDialog] = useState<
    | "trade"
    | "import"
    | "book"
    | "rename"
    | "remove-book"
    | "remove-trade"
    | null
  >(null);
  const [trade, setTrade] = useState<Trade>();
  const [draft, setDraft] = useState<Partial<Trade> & { note?: string }>();
  const trades = useMemo(
    () => workspace.trades.filter((item) => item.bookId === book?.id),
    [workspace.trades, book?.id],
  );
  const positions = useMemo(() => positionsFor(trades), [trades]);
  const open = positions.filter((item) => item.quantity !== 0);
  const quoted = useMemo(
    () => quotedSymbols(positions, recentCutoff()).slice(0, 120),
    [positions],
  );
  const { data, error, mutate } = useQuotes(quoted, refresh);
  const quoteBySymbol = new Map(
    data?.quotes.map((item) => [item.symbol, item]),
  );
  const tradingDay = bookDay(
    positions.map((item) => quoteBySymbol.get(item.symbol)),
  );
  const totals = [...new Set(positions.map((item) => item.currency))].map(
    (currency) => {
      const active = positions
        .filter(
          (item) =>
            item.currency === currency &&
            activeToday(item, quoteBySymbol.get(item.symbol), tradingDay),
        )
        .map((item) => ({
          ...item,
          ...valuePosition(item, quoteBySymbol.get(item.symbol), tradingDay),
        }));
      const match = active.filter((item) => item.quantity !== 0);
      const priced = match.filter((item) => item.marketValue != null);
      const value = priced.reduce(
        (sum, item) => sum + (item.marketValue ?? 0),
        0,
      );
      const moved = active.filter((item) => item.dayChange != null);
      const sum = (read: (item: (typeof moved)[number]) => number | null) =>
        moved.reduce((total, item) => total + (read(item) ?? 0), 0);
      const day = sum((item) => item.dayChange);
      const dayBase = sum((item) => item.dayBase);
      const pricedCost = priced.reduce(
        (sum, item) => sum + Math.abs(item.cost),
        0,
      );
      const unrealized = priced.reduce(
        (sum, item) => sum + (item.unrealized ?? 0),
        0,
      );
      const leg = (side: PositionSide): LegFigures => {
        const own = active.filter((item) => positionSide(item) === side);
        const total = (read: (item: (typeof own)[number]) => number | null) =>
          own.reduce((sum, item) => sum + (read(item) ?? 0), 0);
        const gain = total((item) => item.unrealized);
        const cost = total((item) =>
          item.marketValue == null ? 0 : Math.abs(item.cost),
        );
        const change = total((item) => item.dayChange);
        const base = total((item) => item.dayBase);
        return {
          dayChange: change,
          dayPercent: base ? (change / base) * 100 : null,
          unrealized: gain,
          unrealizedPercent: cost ? (gain / cost) * 100 : null,
        };
      };
      return {
        currency,
        value,
        exposure: exposureOf(priced.map((item) => item.marketValue ?? 0)),
        hasShort: match.some((item) => item.quantity < 0),
        long: leg("long"),
        short: leg("short"),
        pricedCost,
        cost: match.reduce((sum, item) => sum + Math.abs(item.cost), 0),
        missing: match.length - priced.length,
        count: match.length,
        day,
        dayBase,
        previousValue: sum((item) => item.previousValue),
        grossPreviousValue: sum((item) => item.grossPreviousValue),
        netFlow: sum((item) => item.netFlow),
        dayPercent: dayBase ? (day / dayBase) * 100 : null,
        unrealized,
        unrealizedPercent:
          priced.length && pricedCost ? (unrealized / pricedCost) * 100 : null,
        realized: positions
          .filter((item) => item.currency === currency)
          .reduce((sum, item) => sum + item.realized, 0),
      };
    },
  );
  const totalByCurrency = new Map(
    totals.map((total) => [total.currency, total]),
  );
  const baseCurrency = workspace.settings.baseCurrency;
  const fxNeeded = totals.length > 1 || totals[0]?.currency !== baseCurrency;
  const { data: fxData } = useQuotes(
    fxNeeded
      ? fxSymbols(
          totals.map((item) => item.currency),
          baseCurrency,
        )
      : [],
    refresh,
  );
  const nav =
    fxNeeded && fxData
      ? (() => {
          const rates = resolveFxRates(
            fxData.quotes,
            totals.map((item) => item.currency),
            baseCurrency,
          );
          const valuation = baseValuation(
            totals.map((item) => ({
              currency: item.currency,
              positions: item.count,
              unpriced: item.missing,
              marketValue: item.value,
              cost: item.pricedCost,
              unrealized: item.unrealized,
              dayChange: item.day,
              previousValue: item.previousValue,
              grossPreviousValue: item.grossPreviousValue,
              netFlow: item.netFlow,
              dayBase: item.dayBase,
            })),
            rates,
            baseCurrency,
          );
          const stamps = [...rates.values()]
            .map((fx) => fx.time)
            .filter((time) => time > 0);
          return {
            ...valuation.block,
            exposure: exposureOf(
              totals.flatMap((item) => {
                const rate = rates.get(item.currency)?.rate ?? 0;
                return [item.exposure.long * rate, -item.exposure.short * rate];
              }),
            ),
            hasShort: totals.some((item) => item.hasShort),
            asOf: stamps.length ? Math.min(...stamps) : null,
          };
        })()
      : null;
  const rows: PositionRow[] = open.map((item) => {
    const quote = quoteBySymbol.get(item.symbol);
    const valued = valuePosition(item, quote, tradingDay);
    const total = totalByCurrency.get(item.currency);
    return {
      ...item,
      ...valued,
      name: valued.price != null ? quote?.name : undefined,
      average: item.cost / item.quantity,
      unrealizedPercent:
        valued.unrealized != null && item.cost
          ? (valued.unrealized / Math.abs(item.cost)) * 100
          : null,
      weight:
        total?.exposure.gross && !total.missing && valued.marketValue != null
          ? (valued.marketValue / total.exposure.gross) * 100
          : null,
    };
  });
  const { profiles } = useProfiles(open.map((item) => item.symbol));
  const unpricedSymbols = data
    ? rows.filter((row) => row.marketValue == null).map((row) => row.symbol)
    : [];
  const { sorted, sort, toggle } = useSort(rows, positionSort, {
    key: "weight",
    dir: "desc",
  });
  const quotedAt = data?.quotes.reduce(
    (latest, item) => Math.max(latest, item.time),
    0,
  );
  const close = () => {
    setDialog(null);
    setTrade(undefined);
    setDraft(undefined);
  };
  const manual = book?.broker
    ? workspace.books.find((item) => !item.broker)
    : book;
  useEffect(() => {
    if (!ticket) return;
    clearTicket?.();
    if (!manual) {
      setDialog("book");
      return;
    }
    if (manual.id !== book?.id) setSelected(manual.id);
    const fill = (price?: number, currency?: string, note?: string) => {
      setTrade(undefined);
      setDraft({
        side: ticket.side,
        symbol: ticket.symbol ?? undefined,
        quantity: ticket.quantity ?? undefined,
        price: ticket.price ?? price,
        currency,
        note,
      });
      setDialog("trade");
    };
    if (!ticket.symbol) return fill();
    void api<{ quotes: Quote[] }>(
      `/api/market?symbols=${encodeURIComponent(ticket.symbol)}`,
    )
      .then(({ quotes }) => {
        const quote = quotes[0];
        fill(
          quote?.price,
          quote?.currency,
          quote && !ticket.price
            ? `Last ${quote.price} ${quote.currency} · ${quoteTime(quote.time)}`
            : undefined,
        );
      })
      .catch(() => fill());
  }, [ticket, clearTicket, manual, book?.id]);
  const unitFactors = new Map(
    rows.map((row) => [
      row.symbol,
      unitFactor(quoteBySymbol.get(row.symbol)?.currency, row.currency) ?? 1,
    ]),
  );
  const mainCurrency = [...totals].sort(
    (a, b) => b.exposure.gross - a.exposure.gross,
  )[0]?.currency;
  const holdings: Holding[] = rows.flatMap((row) =>
    row.currency === mainCurrency &&
    row.marketValue != null &&
    row.price != null
      ? [
          {
            symbol: row.symbol,
            quantity: row.quantity,
            price: row.price,
            marketValue: row.marketValue,
            dayChange: row.dayChange,
          },
        ]
      : [],
  );
  const otherCurrencies = totals.filter(
    (item) => item.currency !== mainCurrency && item.count,
  );
  const saveTargets = (targets: Record<string, number>) =>
    save((next) => ({
      ...next,
      books: next.books.map((item) =>
        item.id === book?.id ? { ...item, targets } : item,
      ),
    }));
  const driftSignal = book
    ? workspace.signals.find((item) => item.note === driftNote(book.id))
    : undefined;
  const saveDrift = async (threshold: number | null) => {
    if (!book) return;
    await api("/api/portfolio/drift", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookId: book.id, threshold }),
    });
    await reload();
  };
  const recordOrders = async (orders: OrderTicket[]) => {
    if (!book || !mainCurrency) return;
    const date = today();
    await save((next) => ({
      ...next,
      trades: [
        ...next.trades,
        ...orders.map((order) => ({
          id: crypto.randomUUID(),
          bookId: book.id,
          symbol: order.symbol,
          side: order.side,
          quantity: order.quantity,
          price: order.price,
          fees: 0,
          currency: mainCurrency,
          date,
        })),
      ],
    }));
  };
  const exportTrades = () =>
    downloadCsv(
      "stockwatcher-transactions.csv",
      Papa.unparse(trades, { columns, escapeFormulae: true }),
    );
  return (
    <>
      <div className="view-grid">
        <section className="panel collection-panel">
          <PanelHeading title="Portfolios">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="New portfolio"
              onClick={() => setDialog("book")}
            >
              <Plus />
            </Button>
          </PanelHeading>
          <div className="collection-list">
            {workspace.books.map((item) => (
              <button
                key={item.id}
                className={book?.id === item.id ? "active" : ""}
                onClick={() => setSelected(item.id)}
              >
                <span>{item.name}</span>
                <span>
                  {
                    workspace.trades.filter((row) => row.bookId === item.id)
                      .length
                  }
                </span>
              </button>
            ))}
          </div>
          {!workspace.books.length ? (
            <Empty title="No portfolios">
              Create a portfolio to track transactions, or connect your broker.
            </Empty>
          ) : null}
          <BrokerConnect
            reload={reload}
            onSynced={(accounts) => {
              if (accounts[0]) setSelected(`ibkr:${accounts[0]}`);
            }}
          />
        </section>
        <section className="panel detail-panel">
          <PanelHeading
            title={book?.name ?? "Portfolio"}
            subtitle={
              book
                ? synced
                  ? `${open.length} open ${open.length === 1 ? "position" : "positions"} · Interactive Brokers · as of ${book.broker?.asOf}`
                  : `${open.length} open ${open.length === 1 ? "position" : "positions"} · ${trades.length} ${trades.length === 1 ? "transaction" : "transactions"} · average cost basis`
                : undefined
            }
          >
            {book ? (
              <div className="row-actions">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Rename portfolio"
                  onClick={() => setDialog("rename")}
                >
                  <Pencil />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Delete portfolio"
                  onClick={() => setDialog("remove-book")}
                >
                  <Trash2 />
                </Button>
                {synced ? null : (
                  <Button size="sm" onClick={() => setDialog("trade")}>
                    <Plus /> Record trade
                  </Button>
                )}
              </div>
            ) : null}
          </PanelHeading>
          {nav ? (
            <div className="book-summary">
              <div className="stat-row">
                <div className="figure figure-lg">
                  <span className="figure-label">
                    Net value · {nav.currency}
                    {nav.excludedNoFxRate.length || unpricedSymbols.length
                      ? " · partial"
                      : ""}
                  </span>
                  <strong className="figure-value">
                    {amount(nav.marketValue)}
                  </strong>
                  <span className="figure-sub">
                    {nav.asOf != null
                      ? `FX as of ${quoteTime(nav.asOf)}`
                      : "Single currency"}
                    {nav.excludedNoFxRate.length
                      ? ` · excludes ${nav.excludedNoFxRate
                          .map((item) => `${item.positions} ${item.currency}`)
                          .join(", ")} (no FX rate)`
                      : ""}
                    {unpricedSymbols.length
                      ? ` · unpriced: ${unpricedSymbols.join(", ")}`
                      : ""}
                  </span>
                </div>
                <div className="figure">
                  <span className="figure-label">Day P/L</span>
                  <strong className={`figure-value ${tone(nav.dayChange)}`}>
                    {signed(nav.dayChange)}
                  </strong>
                  <span className={`figure-sub ${tone(nav.dayChangePercent)}`}>
                    {percent(nav.dayChangePercent)}
                  </span>
                </div>
                <div className="figure">
                  <span className="figure-label">Unrealized P/L</span>
                  <strong className={`figure-value ${tone(nav.unrealized)}`}>
                    {signed(nav.unrealized)}
                  </strong>
                  <span className="figure-sub">At current FX</span>
                </div>
              </div>
              {nav.hasShort ? (
                <ExposureLegs currency={nav.currency} exposure={nav.exposure} />
              ) : null}
            </div>
          ) : null}
          {totals.length ? (
            <div className="book-summary">
              {totals.map((item) => {
                const unpriced = item.count > 0 && item.missing === item.count;
                return (
                  <Fragment key={item.currency}>
                    <div className="stat-row">
                      <div className="figure figure-lg">
                        <span className="figure-label">
                          {item.hasShort ? "Net value" : "Market value"} ·{" "}
                          {item.currency}
                          {item.missing && !unpriced ? " · partial" : ""}
                        </span>
                        <strong className="figure-value">
                          {unpriced ? "—" : amount(item.value)}
                        </strong>
                        <span className="figure-sub">
                          {item.count
                            ? `${item.count} ${item.count === 1 ? "position" : "positions"} · cost ${amount(item.cost)}`
                            : "No open positions"}
                        </span>
                      </div>
                      <div className="figure">
                        <span className="figure-label">Day P/L</span>
                        <strong className={`figure-value ${tone(item.day)}`}>
                          {unpriced || !item.count ? "—" : signed(item.day)}
                        </strong>
                        <span className={`figure-sub ${tone(item.dayPercent)}`}>
                          {percent(item.dayPercent)}
                        </span>
                      </div>
                      <div className="figure">
                        <span className="figure-label">Unrealized P/L</span>
                        <strong
                          className={`figure-value ${tone(item.unrealized)}`}
                        >
                          {unpriced || !item.count
                            ? "—"
                            : signed(item.unrealized)}
                        </strong>
                        <span
                          className={`figure-sub ${tone(item.unrealizedPercent)}`}
                        >
                          {percent(item.unrealizedPercent)}
                          {item.unrealizedPercent != null ? " on cost" : ""}
                        </span>
                      </div>
                      <div className="figure">
                        <span className="figure-label">Realized P/L</span>
                        <strong
                          className={`figure-value ${tone(item.realized)}`}
                        >
                          {signed(item.realized)}
                        </strong>
                        <span className="figure-sub">
                          Closed lots, net of fees
                        </span>
                      </div>
                    </div>
                    {item.hasShort ? (
                      <ExposureLegs
                        currency={item.currency}
                        exposure={item.exposure}
                        long={item.long}
                        short={item.short}
                      />
                    ) : null}
                  </Fragment>
                );
              })}
            </div>
          ) : null}
          {book?.broker ? <BrokerBookNote broker={book.broker} /> : null}
          <Failure error={error} retry={mutate} />
          {!book ? (
            <Empty title="No portfolio yet">
              <p>
                Record buys and sells to track positions at live prices, with
                day and unrealized P/L per currency.
              </p>
              <Button
                size="sm"
                variant="outline"
                className="empty-action"
                onClick={() => setDialog("book")}
              >
                <Plus /> Create a portfolio
              </Button>
            </Empty>
          ) : null}
          {book ? (
            <Tabs
              value={
                tab &&
                (holdings.length || tab === "positions" || tab === "ledger")
                  ? tab
                  : "positions"
              }
              onValueChange={(next) => {
                if (isPortfolioTab(next)) setTab(next);
              }}
              className="detail-tabs"
            >
              <div className="tabs-bar">
                <TabsList variant="line">
                  <TabsTrigger value="overview" disabled={!holdings.length}>
                    Overview
                  </TabsTrigger>
                  <TabsTrigger value="positions">Positions</TabsTrigger>
                  <TabsTrigger value="rebalance" disabled={!holdings.length}>
                    Rebalance
                  </TabsTrigger>
                  <TabsTrigger value="ledger">
                    {synced ? "Lots" : "Transactions"}
                  </TabsTrigger>
                </TabsList>
                <div className="row-actions">
                  {synced ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDialog("import")}
                    >
                      <ArrowUpFromLine /> Import CSV
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={exportTrades}
                    disabled={!trades.length}
                  >
                    <ArrowDownToLine /> Export
                  </Button>
                </div>
              </div>
              <TabsContent value="positions">
                {sorted.length ? (
                  <Table className="positions-table">
                    <TableHeader>
                      <TableRow>
                        <SortHead
                          label="Symbol"
                          column="symbol"
                          sort={sort}
                          toggle={toggle}
                        />
                        <SortHead
                          label="Shares"
                          column="quantity"
                          sort={sort}
                          toggle={toggle}
                          numeric
                        />
                        <SortHead
                          label="Avg cost"
                          column="average"
                          sort={sort}
                          toggle={toggle}
                          numeric
                        />
                        <SortHead
                          label="Last"
                          column="price"
                          sort={sort}
                          toggle={toggle}
                          numeric
                        />
                        <SortHead
                          label="Day %"
                          column="dayPercent"
                          sort={sort}
                          toggle={toggle}
                          numeric
                        />
                        <SortHead
                          label="Market value"
                          column="marketValue"
                          sort={sort}
                          toggle={toggle}
                          numeric
                        />
                        <SortHead
                          label="Weight"
                          column="weight"
                          sort={sort}
                          toggle={toggle}
                          numeric
                        />
                        <SortHead
                          label="Day P/L"
                          column="dayChange"
                          sort={sort}
                          toggle={toggle}
                          numeric
                        />
                        <SortHead
                          label="Unrealized P/L"
                          column="unrealized"
                          sort={sort}
                          toggle={toggle}
                          numeric
                        />
                        <SortHead
                          label="Return"
                          column="unrealizedPercent"
                          sort={sort}
                          toggle={toggle}
                          numeric
                        />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sorted.map((item) => (
                        <TableRow key={`${item.symbol}/${item.currency}`}>
                          <TableCell>
                            <span className="sym-cell">
                              <SymbolLink
                                symbol={item.symbol}
                                select={select}
                                label={item.name}
                              />
                              <small>{item.currency}</small>
                              {item.quantity < 0 ? (
                                <span className="side side-short">Short</span>
                              ) : null}
                            </span>
                            <PositionTags profile={profiles.get(item.symbol)} />
                          </TableCell>
                          <TableCell className="text-right">
                            {number(item.quantity)}
                          </TableCell>
                          <TableCell className="text-right muted">
                            {amount(item.average)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Tick value={item.price} />
                            <RangeBar
                              price={item.price}
                              profile={inPositionUnit(
                                profiles.get(item.symbol),
                                quoteBySymbol.get(item.symbol)?.currency,
                                item.currency,
                              )}
                            />
                          </TableCell>
                          <TableCell
                            className={`text-right ${tone(item.dayPercent)}`}
                          >
                            {percent(item.dayPercent)}
                          </TableCell>
                          <TableCell className="text-right strong-cell">
                            {amount(item.marketValue)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Weight value={item.weight} />
                          </TableCell>
                          <TableCell
                            className={`text-right ${tone(item.dayChange)}`}
                          >
                            {signed(item.dayChange)}
                          </TableCell>
                          <TableCell
                            className={`text-right ${tone(item.unrealized)}`}
                          >
                            {signed(item.unrealized)}
                          </TableCell>
                          <TableCell
                            className={`text-right ${tone(item.unrealizedPercent)}`}
                          >
                            {percent(item.unrealizedPercent)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <Empty title="No open positions">
                    Record a buy or short, or import your transaction history.
                  </Empty>
                )}
                {rows.some((item) => item.marketValue == null) ? (
                  <p className="muted detail-note">
                    Values require a current quote in the trade currency. Totals
                    exclude positions with missing or mismatched quotes.
                  </p>
                ) : null}
                <ShortBook holdings={rows} select={select} />
                {sorted.length ? (
                  <SectionFoot>
                    <span>
                      {data?.source ?? "Market data"}
                      {quotedAt ? ` · as of ${quoteTime(quotedAt)}` : ""}
                    </span>
                    <span>
                      Weights within each currency
                      {totals.some((item) => item.hasShort)
                        ? ", on gross exposure"
                        : ""}{" "}
                      · totals never mix currencies
                    </span>
                  </SectionFoot>
                ) : null}
              </TabsContent>
              {holdings.length && mainCurrency ? (
                <>
                  <TabsContent value="overview">
                    {otherCurrencies.length ? (
                      <p className="book-none">
                        Analytics cover the {mainCurrency} positions;{" "}
                        {otherCurrencies
                          .map((item) => `${item.count} ${item.currency}`)
                          .join(", ")}{" "}
                        are left out.
                      </p>
                    ) : null}
                    <BookOverview
                      units={unitFactors}
                      bookId={book.id}
                      holdings={holdings}
                      currency={mainCurrency}
                      select={select}
                    />
                  </TabsContent>
                  <TabsContent value="rebalance">
                    <Rebalance
                      key={book.id}
                      holdings={holdings}
                      currency={mainCurrency}
                      saved={book.targets ?? {}}
                      brokerCash={
                        book.broker?.cash.find(
                          (item) => item.currency === mainCurrency,
                        )?.amount ?? null
                      }
                      saveTargets={saveTargets}
                      drift={
                        driftSignal
                          ? {
                              threshold:
                                typeof driftSignal.data.driftBand === "number"
                                  ? driftSignal.data.driftBand
                                  : 5,
                              enabled: driftSignal.enabled,
                              lastMessage: driftSignal.lastMessage,
                            }
                          : null
                      }
                      saveDrift={saveDrift}
                      record={synced ? undefined : recordOrders}
                      select={select}
                    />
                  </TabsContent>
                </>
              ) : null}
              <TabsContent value="ledger">
                {trades.length ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Symbol</TableHead>
                        <TableHead>Side</TableHead>
                        <TableHead className="text-right">Shares</TableHead>
                        <TableHead className="text-right">Price</TableHead>
                        <TableHead className="text-right">Fees</TableHead>
                        <TableHead className="text-right">Net amount</TableHead>
                        <TableHead>Ccy</TableHead>
                        <TableHead>
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {trades
                        .toSorted((a, b) => b.date.localeCompare(a.date))
                        .map((item) => (
                          <TableRow key={item.id}>
                            <TableCell className="muted">{item.date}</TableCell>
                            <TableCell className="sym">{item.symbol}</TableCell>
                            <TableCell>
                              <span className={`side side-${item.side}`}>
                                {sideLabels[item.side]}
                              </span>
                            </TableCell>
                            <TableCell className="text-right">
                              {number(item.quantity)}
                            </TableCell>
                            <TableCell className="text-right">
                              <Tick value={item.price} />
                            </TableCell>
                            <TableCell className="text-right muted">
                              {amount(item.fees)}
                            </TableCell>
                            <TableCell className="text-right">
                              {signed(netAmount(item))}
                            </TableCell>
                            <TableCell className="muted">
                              {item.currency}
                            </TableCell>
                            <TableCell className="text-right">
                              {synced ? null : (
                                <div className="row-actions row-actions-end">
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Edit ${item.symbol} transaction`}
                                    onClick={() => {
                                      setTrade(item);
                                      setDialog("trade");
                                    }}
                                  >
                                    <Pencil />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Delete ${item.symbol} transaction`}
                                    onClick={() => {
                                      setTrade(item);
                                      setDialog("remove-trade");
                                    }}
                                  >
                                    <Trash2 />
                                  </Button>
                                </div>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                    </TableBody>
                  </Table>
                ) : (
                  <Empty title="No transactions">
                    The ledger records buys, sells, shorts, covers and fees.
                  </Empty>
                )}
              </TabsContent>
            </Tabs>
          ) : null}
        </section>
      </div>
      {book && !synced && dialog === "trade" ? (
        <FormDialog
          title={trade ? "Edit transaction" : "Record a trade"}
          description={
            draft?.note
              ? `${book.name} · ${draft.note}`
              : `Update the transaction ledger for ${book.name}.`
          }
          close={close}
          label={trade ? "Save changes" : "Record trade"}
          submit={async (fields) => {
            const row = parseTrade(
              Object.fromEntries(
                columns.map((key) => [key, value(fields, key)]),
              ),
              book.id,
              trade?.id,
            );
            await save((current) => ({
              ...current,
              trades: trade
                ? current.trades.map((item) =>
                    item.id === row.id ? row : item,
                  )
                : [...current.trades, row],
            }));
          }}
        >
          <div className="fields-grid">
            <Field label="Ticker">
              <Input
                name="symbol"
                required
                maxLength={20}
                placeholder="AAPL"
                defaultValue={trade?.symbol ?? draft?.symbol}
              />
            </Field>
            <Field label="Side">
              <select
                name="side"
                defaultValue={trade?.side ?? draft?.side ?? "buy"}
              >
                {tradeSides.map((side) => (
                  <option key={side} value={side}>
                    {sideLabels[side]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Trade date">
              <Input
                name="date"
                type="date"
                required
                defaultValue={trade?.date ?? today()}
              />
            </Field>
            <Field label="Shares">
              <Input
                name="quantity"
                type="number"
                min=".00000001"
                step="any"
                required
                defaultValue={trade?.quantity ?? draft?.quantity}
              />
            </Field>
            <Field label="Price per share">
              <Input
                name="price"
                type="number"
                min=".00000001"
                step="any"
                required
                defaultValue={trade?.price ?? draft?.price}
              />
            </Field>
            <Field label="Quote currency">
              <Input
                name="currency"
                required
                minLength={3}
                maxLength={3}
                defaultValue={trade?.currency ?? draft?.currency ?? "USD"}
              />
            </Field>
            <Field label="Fees">
              <Input
                name="fees"
                type="number"
                min="0"
                step="any"
                defaultValue={trade?.fees ?? 0}
              />
            </Field>
          </div>
        </FormDialog>
      ) : null}
      {book && !synced && dialog === "import" ? (
        <FormDialog
          title="Import transactions"
          description={`Add transactions to ${book.name} from a CSV. Required columns are date (YYYY-MM-DD), symbol, side (buy, sell, short or cover), quantity, price, and currency. Fees are optional.`}
          close={close}
          label="Import trades"
          submit={async (fields) => {
            const file = fields.get("file");
            if (!(file instanceof File) || !file.size || file.size > 1_000_000)
              throw new Error("Choose a CSV under 1 MB.");
            const parsed = Papa.parse<Record<string, string>>(
              await file.text(),
              {
                header: true,
                skipEmptyLines: "greedy",
                transformHeader: (header) => header.trim().toLowerCase(),
                transform: (cell) => cell.trim(),
              },
            );
            if (
              parsed.errors.length ||
              !parsed.data.length ||
              parsed.data.length > 5000
            )
              throw new Error(
                "The CSV must contain 1 to 5,000 valid data rows.",
              );
            const imported = parsed.data.map((entry, index) => {
              try {
                return parseTrade(entry, book.id);
              } catch (cause) {
                throw new Error(
                  `Row ${index + 2}. ${(cause as Error).message}`,
                );
              }
            });
            await save((current) => ({
              ...current,
              trades: [...current.trades, ...imported],
            }));
          }}
        >
          <Field label="Transaction CSV">
            <Input name="file" type="file" accept=".csv,text/csv" required />
          </Field>
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              downloadCsv(
                "stockwatcher-template.csv",
                `${columns.join(",")}\n${today()},AAPL,buy,2,150.00,USD,1.00\n`,
              )
            }
          >
            Download CSV template
          </Button>
        </FormDialog>
      ) : null}
      {dialog === "book" || (dialog === "rename" && book) ? (
        <FormDialog
          title={dialog === "rename" ? "Rename portfolio" : "New portfolio"}
          description="Name this portfolio so you can recognize it in the ledger."
          close={close}
          label={dialog === "rename" ? "Rename" : "Create portfolio"}
          submit={async (fields) => {
            const name = value(fields, "name");
            const id =
              dialog === "rename" && book ? book.id : crypto.randomUUID();
            await save((current) => ({
              ...current,
              books:
                dialog === "rename"
                  ? current.books.map((item) =>
                      item.id === id ? { ...item, name } : item,
                    )
                  : [...current.books, { id, name }],
            }));
            setSelected(id);
          }}
        >
          <Field label="Portfolio name">
            <Input
              name="name"
              defaultValue={dialog === "rename" ? book?.name : undefined}
              required
              maxLength={120}
            />
          </Field>
        </FormDialog>
      ) : null}
      {dialog === "remove-book" && book ? (
        <FormDialog
          title={`Delete ${book.name}?`}
          description={
            synced
              ? "This removes the synced portfolio. It returns on the next sync unless you disconnect Interactive Brokers."
              : `This removes the portfolio and its ${trades.length} transactions.`
          }
          close={close}
          label="Delete portfolio"
          danger
          submit={() =>
            save((current) => ({
              ...current,
              books: current.books.filter((item) => item.id !== book.id),
              trades: current.trades.filter((item) => item.bookId !== book.id),
            }))
          }
        />
      ) : null}
      {dialog === "remove-trade" && trade ? (
        <RemoveDialog
          item={`the ${trade.symbol} transaction`}
          close={close}
          remove={() =>
            save((current) => ({
              ...current,
              trades: current.trades.filter((item) => item.id !== trade.id),
            }))
          }
        />
      ) : null}
    </>
  );
}
