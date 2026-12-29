"use client";

import { useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import useSWR from "swr";
import { Provenance, Segment } from "@/components/alt/market";
import { ScopeNote, useScope } from "@/components/markets/universe-scope";
import {
  api,
  Empty,
  Failure,
  Loading,
  SortHead,
  useSort,
} from "@/components/shared";
import type { AltResult } from "@/lib/alt/types";
import { downloadCsv } from "@/lib/export";
import {
  bandOf,
  bySide,
  judgeBands,
  type MarketTradeSymbol,
  type MarketTrades,
  netCalls,
  netDirection,
  netPuts,
  type OptionTrade,
  type OptionTrades,
  runningFlow,
  type TradeBands,
  type TradeContract,
} from "@/lib/option-trades";
import { amount, compact, tone } from "@/lib/utils";
import { Choice } from "./chain";
import {
  axisTick,
  CALL,
  CopySymbol,
  count,
  expiryLabel,
  Legend,
  money,
  PUT,
  SideTag,
  Stat,
  Tip,
} from "./parts";

const REFRESH_MS = 5_000;
const TABLE_ROWS = 300;
const CONTRACT_ROWS = 10_000;
const DOTS = 1_500;
const BOUGHT = "var(--gain)";
const SOLD = "var(--loss)";
const NEITHER = "var(--muted-foreground)";
const NEAR_BOUGHT = "var(--flow-near-ask)";
const NEAR_SOLD = "var(--flow-near-bid)";

const clockFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "America/New_York",
});
const secondFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "America/New_York",
});
const at = (time: number | string) => clockFormat.format(new Date(time));
const atSecond = (time: string) => secondFormat.format(new Date(time));
const signed = (value: number) =>
  `${value > 0 ? "+" : value < 0 ? "−" : ""}${compact(Math.abs(value))}`;
const Signed = ({ value }: { value: number }) => (
  <span className={tone(value)}>{signed(value)}</span>
);

const sides = [
  ["all", "All"],
  ["call", "Calls"],
  ["put", "Puts"],
] as const;
const aggressors = [
  ["all", "Any side"],
  ["buy", "Bought"],
  ["sell", "Sold"],
] as const;
const kinds = [
  ["all", "Any order"],
  ["sweep", "Sweeps"],
  ["block", "Blocks"],
  ["single", "Single leg"],
  ["multi", "Multi-leg"],
] as const;
const premiums = [
  ["0", "Any premium"],
  ["10000", "$10k or more"],
  ["50000", "$50k or more"],
  ["100000", "$100k or more"],
  ["500000", "$500k or more"],
  ["1000000", "$1M or more"],
] as const;
const expiries = [
  ["all", "Any expiry"],
  ["today", "Same day"],
  ["week", "Within 7 days"],
  ["month", "8 to 45 days"],
  ["half", "46 to 180 days"],
  ["long", "Over 180 days"],
] as const;
const sorts = [
  ["time", "Latest"],
  ["premium", "Largest"],
] as const;
type Key<T extends readonly (readonly [string, string])[]> = T[number][0];
const days: Record<Key<typeof expiries>, Record<string, string>> = {
  all: {},
  today: { maxDays: "0" },
  week: { maxDays: "7" },
  month: { minDays: "8", maxDays: "45" },
  half: { minDays: "46", maxDays: "180" },
  long: { minDays: "181" },
};

type Filters = {
  side: Key<typeof sides>;
  aggressor: Key<typeof aggressors>;
  kind: Key<typeof kinds>;
  premium: Key<typeof premiums>;
  expiry: Key<typeof expiries>;
  sort: Key<typeof sorts>;
};

const filterParams = (filters: Filters) => ({
  side: filters.side,
  aggressor: filters.aggressor,
  kind: filters.kind,
  minPremium: filters.premium,
  sort: filters.sort,
  ...days[filters.expiry],
});

function useTrades<T>(
  params: Record<string, string>,
  settled: (data: T) => boolean,
) {
  return useSWR<AltResult<T>>(
    `/api/options/trades?${new URLSearchParams(params)}`,
    api,
    {
      refreshInterval: (latest) =>
        latest && settled(latest.data) ? 0 : REFRESH_MS,
      revalidateOnFocus: false,
      errorRetryInterval: 15_000,
      errorRetryCount: 4,
      keepPreviousData: true,
    },
  );
}

function FilterBar({
  filters,
  set,
  contract = false,
}: {
  filters: Filters;
  set: (next: Partial<Filters>) => void;
  /** One contract has a single side and expiry. */
  contract?: boolean;
}) {
  return (
    <>
      <Segment
        label="Order"
        value={filters.sort}
        onChange={(sort) => set({ sort })}
        options={sorts}
      />
      {contract ? null : (
        <Segment
          label="Calls or puts"
          value={filters.side}
          onChange={(side) => set({ side })}
          options={sides}
        />
      )}
      <Choice
        label="Bought or sold"
        value={filters.aggressor}
        options={aggressors}
        onChange={(aggressor) => set({ aggressor })}
      />
      <Choice
        label="Kind of order"
        value={filters.kind}
        options={kinds}
        onChange={(kind) => set({ kind })}
      />
      <Choice
        label="Premium"
        value={filters.premium}
        options={premiums}
        onChange={(premium) => set({ premium })}
      />
      {contract ? null : (
        <Choice
          label="Expiry"
          value={filters.expiry}
          options={expiries}
          onChange={(expiry) => set({ expiry })}
        />
      )}
    </>
  );
}

const tradedTags = {
  ask: ["Bought", "positive"],
  nearAsk: ["Nearer ask", "flow-near-ask"],
  middle: ["Middle", "muted"],
  nearBid: ["Nearer bid", "flow-near-bid"],
  bid: ["Sold", "negative"],
  unknown: ["Unknown", "muted"],
  spreads: ["In a spread", "muted"],
} as const;

function TradedTag({ trade }: { trade: OptionTrade }) {
  const [name, className] = tradedTags[bandOf(trade)];
  return <span className={className}>{name}</span>;
}

function kindOf(trade: OptionTrade) {
  const names = [
    trade.sweep ? "Sweep" : null,
    trade.block ? "Block" : null,
    trade.multiLeg ? "Multi-leg" : null,
  ].filter((name) => name !== null);
  const spread =
    trade.fills > 1
      ? `${trade.fills} fills${trade.exchanges > 1 ? `, ${trade.exchanges} exchanges` : ""}`
      : null;
  return { names, spread };
}

function TradeTable({
  trades,
  select,
  contract = false,
}: {
  trades: (OptionTrade & { symbol?: string })[];
  select?: (symbol: string) => void;
  contract?: boolean;
}) {
  return (
    <div className="term-table-wrap opt-list">
      <table className="data-table term-table">
        <thead>
          <tr>
            <th>Time (NY)</th>
            {select ? <th>Ticker</th> : null}
            {contract ? null : (
              <>
                <th>Side</th>
                <th>Expiry</th>
                <th className="num">Strike</th>
              </>
            )}
            <th>Traded</th>
            <th className="num">Size</th>
            <th className="num">Price</th>
            <th className="num">Bid / ask</th>
            <th className="num">Premium</th>
            <th>Order</th>
            {contract ? null : (
              <th>
                <span className="sr-only">Contract symbol</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {trades.map((trade) => {
            const { names, spread } = kindOf(trade);
            const { symbol } = trade;
            return (
              <tr key={trade.id}>
                <td>{atSecond(trade.time)}</td>
                {select && symbol ? (
                  <td>
                    <button
                      type="button"
                      className="security-link"
                      title="Open this security"
                      onClick={() => select(symbol)}
                    >
                      {symbol}
                    </button>
                  </td>
                ) : null}
                {contract ? null : (
                  <>
                    <td>
                      <SideTag side={trade.side} />
                    </td>
                    <td>{expiryLabel(trade.expiry)}</td>
                    <td className="num">{amount(trade.strike)}</td>
                  </>
                )}
                <td>
                  <TradedTag trade={trade} />
                </td>
                <td className="num">{count(trade.size)}</td>
                <td className="num">{amount(trade.price)}</td>
                <td
                  className="num"
                  title={
                    trade.averaged
                      ? "Average quote over the five seconds around it"
                      : undefined
                  }
                >
                  {trade.ask > 0
                    ? `${trade.averaged ? "≈ " : ""}${amount(trade.bid)} / ${amount(trade.ask)}`
                    : "—"}
                </td>
                <td className="num">
                  <b>{compact(trade.premium)}</b>
                </td>
                <td>
                  {names.join(", ")}
                  {spread ? (
                    <small className="muted">
                      {names.length ? " " : ""}
                      {spread}
                    </small>
                  ) : null}
                </td>
                {contract ? null : (
                  <td>
                    <CopySymbol contract={trade.contract} compact />
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const contractAccessors = {
  side: (item: TradeContract) => item.side,
  expiry: (item: TradeContract) => item.expiry,
  strike: (item: TradeContract) => item.strike,
  volume: (item: TradeContract) => item.volume,
  premium: (item: TradeContract) => item.premium,
  buyVolume: (item: TradeContract) => item.buyVolume,
  sellVolume: (item: TradeContract) => item.sellVolume,
  net: (item: TradeContract) => item.buyVolume - item.sellVolume,
  sweeps: (item: TradeContract) => item.sweeps,
  last: (item: TradeContract) => item.last,
};

function ContractTable({ rows }: { rows: TradeContract[] }) {
  const { sorted, sort, toggle } = useSort(rows, contractAccessors, {
    key: "premium",
    dir: "desc",
  });
  const head = { sort, toggle };
  return (
    <div className="term-table-wrap opt-list">
      <table className="data-table term-table">
        <thead>
          <tr>
            <SortHead label="Side" column="side" {...head} />
            <SortHead label="Expiry" column="expiry" {...head} />
            <SortHead label="Strike" column="strike" {...head} numeric />
            <SortHead label="Premium" column="premium" {...head} numeric />
            <SortHead label="Volume" column="volume" {...head} numeric />
            <SortHead label="Bought" column="buyVolume" {...head} numeric />
            <SortHead label="Sold" column="sellVolume" {...head} numeric />
            <SortHead label="Net" column="net" {...head} numeric />
            <SortHead label="Sweeps" column="sweeps" {...head} numeric />
            <SortHead label="Last" column="last" {...head} numeric />
            <th>
              <span className="sr-only">Contract symbol</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((item) => (
            <tr key={item.contract}>
              <td>
                <SideTag side={item.side} />
              </td>
              <td>{expiryLabel(item.expiry)}</td>
              <td className="num">{amount(item.strike)}</td>
              <td className="num">
                <b>{compact(item.premium)}</b>
              </td>
              <td className="num">{count(item.volume)}</td>
              <td className="num">{count(item.buyVolume)}</td>
              <td className="num">{count(item.sellVolume)}</td>
              <td className="num">
                <Signed value={item.buyVolume - item.sellVolume} />
              </td>
              <td className="num">{count(item.sweeps)}</td>
              <td className="num">{amount(item.last)}</td>
              <td>
                <CopySymbol contract={item.contract} compact />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const timeAxis = {
  dataKey: "time",
  type: "number",
  domain: ["dataMin", "dataMax"],
  tick: axisTick,
  tickFormatter: at,
  minTickGap: 48,
  axisLine: false,
  tickLine: false,
} as const;
const valueAxis = {
  orientation: "right",
  width: 56,
  tick: axisTick,
  axisLine: false,
  tickLine: false,
} as const;

function FlowChart({
  data,
  side,
}: {
  data: OptionTrades;
  side?: "call" | "put";
}) {
  const points = runningFlow(data.minutes);
  if (points.length < 2) return null;
  const lines = [
    { key: "calls", name: "Net call premium", color: CALL, side: "call" },
    { key: "puts", name: "Net put premium", color: PUT, side: "put" },
  ].filter((line) => !side || line.side === side);
  return (
    <div>
      <div className="quant-chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={points}
            margin={{ top: 8, right: 0, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis {...timeAxis} />
            <YAxis {...valueAxis} tickFormatter={signed} />
            <ReferenceLine y={0} stroke="var(--strong-border)" />
            <Tooltip
              isAnimationActive={false}
              cursor={{ stroke: "var(--strong-border)" }}
              content={({ active, label }) => {
                const point = points.find((item) => item.time === label);
                if (!active || !point) return null;
                return (
                  <Tip
                    title={`${at(point.time)} New York`}
                    rows={lines.map((line) => ({
                      name: line.name,
                      value: signed(
                        line.key === "calls" ? point.calls : point.puts,
                      ),
                      color: line.color,
                    }))}
                  />
                );
              }}
            />
            {lines.map((line) => (
              <Line
                key={line.key}
                dataKey={line.key}
                stroke={line.color}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <Legend items={lines} />
    </div>
  );
}

/** Every listed trade of one contract, by when and at what price. */
function TradeDots({
  trades: all,
  minutes,
}: {
  trades: OptionTrade[];
  minutes: OptionTrades["minutes"];
}) {
  if (all.length < 2) return null;
  const trades =
    all.length > DOTS
      ? all.toSorted((a, b) => b.premium - a.premium).slice(0, DOTS)
      : all;
  const groups = [
    { name: "Bought", color: BOUGHT, bands: ["ask"] },
    { name: "Nearer ask", color: NEAR_BOUGHT, bands: ["nearAsk"] },
    {
      name: "Middle, in a spread or unknown",
      color: NEITHER,
      bands: ["middle", "spreads", "unknown"],
    },
    { name: "Nearer bid", color: NEAR_SOLD, bands: ["nearBid"] },
    { name: "Sold", color: SOLD, bands: ["bid"] },
  ].map(({ bands, ...group }) => ({
    ...group,
    data: trades
      .filter((trade) => bands.includes(bandOf(trade)))
      .map((trade) => ({
        id: trade.id,
        time: Date.parse(trade.time),
        price: trade.price,
        size: trade.size,
        premium: trade.premium,
      })),
  }));
  const first = minutes[0];
  const last = minutes.at(-1);
  const everyDot = groups.flatMap((group) => group.data);
  return (
    <div>
      <div className="quant-chart quant-chart-tall">
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              {...timeAxis}
              domain={
                first && last
                  ? [Date.parse(first.time), Date.parse(last.time) + 60_000]
                  : timeAxis.domain
              }
            />
            <YAxis
              {...valueAxis}
              dataKey="price"
              type="number"
              domain={["auto", "auto"]}
              tickFormatter={(value: number) => amount(value)}
            />
            <ZAxis dataKey="size" range={[14, 320]} />
            <Tooltip
              isAnimationActive={false}
              cursor={false}
              content={({ active, payload }) => {
                const id: unknown = payload?.[0]?.payload?.id;
                const dot = everyDot.find((item) => item.id === id);
                if (!active || !dot) return null;
                return (
                  <Tip
                    title={`${atSecond(new Date(dot.time).toISOString())} New York`}
                    rows={[
                      { name: "Price", value: amount(dot.price) },
                      { name: "Contracts", value: count(dot.size) },
                      { name: "Premium", value: compact(dot.premium) },
                    ]}
                  />
                );
              }}
            />
            {groups.map((group) => (
              <Scatter
                key={group.name}
                name={group.name}
                data={group.data}
                fill={group.color}
                fillOpacity={0.6}
                stroke="var(--background)"
                isAnimationActive={false}
              />
            ))}
          </ScatterChart>
        </ResponsiveContainer>
      </div>
      <Legend items={groups} />
      {all.length > DOTS ? (
        <p className="term-source">
          The {count(DOTS)} largest of {count(all.length)} trades.
        </p>
      ) : null}
    </div>
  );
}

const parts = [
  { key: "ask", name: "At ask", color: BOUGHT },
  { key: "between", name: "Between or unknown", color: NEITHER },
  { key: "bid", name: "At bid", color: SOLD },
] as const;

const bandParts = [
  { key: "ask", name: "At ask", color: BOUGHT },
  { key: "nearAsk", name: "Nearer ask", color: NEAR_BOUGHT },
  { key: "middle", name: "Middle", color: "var(--strong-border)" },
  { key: "nearBid", name: "Nearer bid", color: NEAR_SOLD },
  { key: "bid", name: "At bid", color: SOLD },
] as const;

/** Premium from the ask to the bid, and beside it what is on no side. */
function BandBar({ bands }: { bands: TradeBands }) {
  const { judged, net, leaning, exactShare } = judgeBands(bands);
  const apart = [
    { name: "Spreads", value: bands.spreads },
    { name: "Unknown", value: bands.unknown },
  ].filter((item) => item.value > 0);
  if (judged <= 0 && !apart.length) return null;
  return (
    <div className="flow-side">
      {judged > 0 ? (
        <>
          <div className="flow-side-bar" aria-hidden>
            {bandParts.map(({ key, color }) =>
              bands[key] > 0 ? (
                <i
                  key={key}
                  style={{ flexGrow: bands[key], background: color }}
                />
              ) : null,
            )}
          </div>
          <ul>
            {bandParts.map(({ key, name, color }) => (
              <li key={key}>
                <i aria-hidden style={{ background: color }} />
                {name} <b>{money(bands[key], "USD")}</b>{" "}
                <small className="muted">
                  {((bands[key] / judged) * 100).toFixed(0)}%
                </small>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <ul className="flow-side-sums">
        {judged > 0 ? (
          <>
            <li title="At ask less at bid">
              Net{" "}
              <b>
                <Signed value={net} />
              </b>
            </li>
            <li title="The same, with what traded nearer each side added">
              Net with leaning{" "}
              <b>
                <Signed value={leaning} />
              </b>
            </li>
            <li title="Share of the bar judged by the quote each trade met, not by an average">
              Exact quotes <b>{((exactShare ?? 0) * 100).toFixed(0)}%</b>
            </li>
          </>
        ) : null}
        {apart.map((item) => (
          <li key={item.name} className="flow-side-apart">
            {item.name} <b>{money(item.value, "USD")}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

const SideSplit = ({ data }: { data: OptionTrades }) =>
  data.bands ? <BandBar bands={data.bands} /> : <SideBar data={data} />;

/** How a contract's premium splits between the ask and the bid. */
function SideBar({ data }: { data: OptionTrades }) {
  const split = bySide(data.flow);
  const total = split.ask + split.between + split.bid;
  if (total <= 0) return null;
  return (
    <div className="flow-side">
      <div className="flow-side-bar" aria-hidden>
        {parts.map(({ key, color }) => (
          <i key={key} style={{ flexGrow: split[key], background: color }} />
        ))}
      </div>
      <ul>
        {parts.map(({ key, name, color }) => (
          <li key={key}>
            <i aria-hidden style={{ background: color }} />
            {name} <b>{money(split[key], "USD")}</b>{" "}
            <small className="muted">
              {((split[key] / total) * 100).toFixed(0)}%
            </small>
          </li>
        ))}
        <li>
          Net{" "}
          <b>
            <Signed value={split.ask - split.bid} />
          </b>
        </li>
      </ul>
    </div>
  );
}

const loading = (data: OptionTrades) =>
  data.progress < 0.995 && !data.complete
    ? data.source === "ibkr" && data.coveredFrom
      ? `Loading earlier trades: from ${at(data.coveredFrom)} New York so far.`
      : `Loading the session: ${Math.floor(data.progress * 100)}%.`
    : null;

/** The contract window's summary of who crossed the spread this session. */
export function FlowStrip({
  symbol,
  contract,
  open,
}: {
  symbol: string;
  contract: { contract: string };
  open: () => void;
}) {
  const { data: result, error } = useTrades<OptionTrades>(
    { symbol, contract: contract.contract, limit: "1" },
    (data) => data.complete,
  );
  const data = result?.data;
  const message = data
    ? (data.notice ??
      loading(data) ??
      (data.trades ? null : "No trades this session."))
    : error instanceof Error
      ? error.message
      : "Loading this session's trades.";
  return (
    <div className="flow-strip">
      {data?.trades ? <SideSplit data={data} /> : null}
      {message ? (
        <p className="opt-note" role="status">
          {message}
        </p>
      ) : null}
      {data?.trades ? (
        <button type="button" className="chip" onClick={open}>
          {count(data.trades)} trades, {expiryLabel(data.session)}
        </button>
      ) : null}
    </div>
  );
}

function TradeStats({
  data,
  contract,
}: {
  data: OptionTrades;
  contract: boolean;
}) {
  const { flow } = data;
  const share = (part: number) =>
    data.premium > 0
      ? `${((part / data.premium) * 100).toFixed(0)}%`
      : undefined;
  const isCall = data.callVolume >= data.putVolume;
  return (
    <dl className="quant-stats opt-stats">
      <Stat label="Premium" value={money(data.premium, "USD")} />
      <Stat label="Contracts" value={count(data.volume)} />
      <Stat label="Trades" value={count(data.trades)} />
      {contract ? (
        <>
          <Stat
            label="Bought"
            value={compact(isCall ? flow.callBuy : flow.putBuy)}
            hint="Premium traded at or above the ask"
          />
          <Stat
            label="Sold"
            value={compact(isCall ? flow.callSell : flow.putSell)}
            hint="Premium traded at or below the bid"
          />
        </>
      ) : (
        <>
          <Stat
            label="Net call premium"
            value={signed(netCalls(flow))}
            hint="Calls bought at the ask less calls sold at the bid"
          />
          <Stat
            label="Net put premium"
            value={signed(netPuts(flow))}
            hint="Puts bought at the ask less puts sold at the bid"
          />
          <Stat
            label="Bullish less bearish"
            value={<Signed value={netDirection(flow)} />}
            hint="Calls bought and puts sold, less calls sold and puts bought"
          />
          <Stat
            label="Put/call volume"
            value={
              data.callVolume
                ? (data.putVolume / data.callVolume).toFixed(2)
                : "—"
            }
          />
        </>
      )}
      <Stat
        label="Sweeps"
        value={compact(data.sweepPremium)}
        sub={share(data.sweepPremium)}
      />
      <Stat
        label="Blocks"
        value={compact(data.blockPremium)}
        sub={share(data.blockPremium)}
        hint="Single prints of at least 100 contracts and $100k"
      />
      <Stat
        label="Multi-leg"
        value={compact(flow.multiLeg)}
        sub={share(flow.multiLeg)}
        hint="Spreads and stock-tied orders, left out of the net figures"
      />
    </dl>
  );
}

const emptyFilters: Filters = {
  side: "all",
  aggressor: "all",
  kind: "all",
  premium: "0",
  expiry: "all",
  sort: "time",
};

/** One session's trades of a ticker, or of one contract. */
export function TradesView({
  symbol,
  contract,
}: {
  symbol: string;
  contract?: { contract: string; side: "call" | "put" };
}) {
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [view, setView] = useState<"trades" | "contracts">("trades");
  const [date, setDate] = useState("");
  const state = useTrades<OptionTrades>(
    {
      symbol,
      ...(contract ? { contract: contract.contract } : {}),
      ...(date ? { date } : {}),
      ...filterParams(filters),
      limit: contract ? String(CONTRACT_ROWS) : String(TABLE_ROWS),
    },
    (data) => data.complete,
  );
  const result = state.data;
  const data = result?.data;
  const byContract = view === "contracts" && !contract;
  return (
    <div className="term-stack opt">
      <div className="term-toolbar">
        <div className="opt-filters">
          {contract ? null : (
            <Segment
              label="View"
              value={view}
              onChange={setView}
              options={[
                ["trades", "Trades"],
                ["contracts", "By contract"],
              ]}
            />
          )}
          {byContract ? null : (
            <FilterBar
              filters={filters}
              set={(next) => setFilters({ ...filters, ...next })}
              contract={contract !== undefined}
            />
          )}
          <input
            type="date"
            className="studio-select"
            aria-label="Session"
            value={date || data?.session || ""}
            onChange={(event) => setDate(event.target.value)}
          />
          {date ? (
            <button type="button" className="chip" onClick={() => setDate("")}>
              Latest session
            </button>
          ) : null}
        </div>
        <button
          type="button"
          className="chip"
          disabled={!data?.orders.length}
          onClick={() =>
            data &&
            downloadCsv(
              byContract ? data.contracts : data.orders,
              `${contract?.contract ?? symbol}-option-trades-${data.session}`,
            )
          }
        >
          Export CSV
        </button>
      </div>
      {state.error ? (
        <Failure error={state.error} retry={() => void state.mutate()} />
      ) : null}
      {!data || !result ? (
        state.error ? null : (
          <Loading message="Loading the session's trades" />
        )
      ) : (
        <>
          {(data.notice ?? loading(data)) ? (
            <p className="opt-note" role="status">
              {data.notice} {loading(data)}
            </p>
          ) : null}
          {data.trades ? (
            <>
              {contract ? <SideSplit data={data} /> : null}
              <TradeStats data={data} contract={contract !== undefined} />
              {contract ? (
                <TradeDots trades={data.orders} minutes={data.minutes} />
              ) : null}
              <FlowChart data={data} side={contract?.side} />
              {byContract ? (
                <ContractTable rows={data.contracts} />
              ) : data.orders.length ? (
                <TradeTable
                  trades={data.orders.slice(0, TABLE_ROWS)}
                  contract={contract !== undefined}
                />
              ) : (
                <Empty title="No trades match these filters" />
              )}
            </>
          ) : data.progress < 0.995 ? null : (
            <Empty
              title={
                contract
                  ? "This contract has not traded in this session"
                  : "No option trades in this session"
              }
            />
          )}
          <p className="term-source">
            {byContract
              ? `The ${data.contracts.length} contracts with the most premium. `
              : `${count(Math.min(data.orders.length, TABLE_ROWS))} of ${count(data.matched)} orders listed. `}
            {data.listedFrom
              ? `Older orders under ${money(data.listedFrom, "USD")} count in the totals but are not listed. `
              : ""}
            Bought means it traded at or above the ask, sold at or below the
            bid. It does not say whether a position was opened or closed.
            {data.source === "ibkr"
              ? " New trades arrive about every 20 seconds, timed to the second. ≈ is an average quote; the largest trades are checked again against exact ones. Spreads are priced as a whole, so they are left out of the net."
              : ""}
          </p>
          <Provenance result={result} />
        </>
      )}
    </div>
  );
}

const symbolAccessors = {
  symbol: (item: MarketTradeSymbol) => item.symbol,
  premium: (item: MarketTradeSymbol) => item.premium,
  calls: (item: MarketTradeSymbol) => netCalls(item.flow),
  puts: (item: MarketTradeSymbol) => netPuts(item.flow),
  direction: (item: MarketTradeSymbol) => netDirection(item.flow),
  sweeps: (item: MarketTradeSymbol) => item.sweepPremium,
  blocks: (item: MarketTradeSymbol) => item.blockPremium,
  volume: (item: MarketTradeSymbol) => item.volume,
};

function SymbolTable({
  rows,
  select,
}: {
  rows: MarketTradeSymbol[];
  select: (symbol: string) => void;
}) {
  const { sorted, sort, toggle } = useSort(rows, symbolAccessors, {
    key: "premium",
    dir: "desc",
  });
  const head = { sort, toggle };
  return (
    <div className="term-table-wrap opt-list">
      <table className="data-table term-table">
        <thead>
          <tr>
            <SortHead label="Ticker" column="symbol" {...head} />
            <SortHead label="Premium" column="premium" {...head} numeric />
            <SortHead label="Net calls" column="calls" {...head} numeric />
            <SortHead label="Net puts" column="puts" {...head} numeric />
            <SortHead
              label="Bullish less bearish"
              column="direction"
              {...head}
              numeric
            />
            <SortHead label="Sweeps" column="sweeps" {...head} numeric />
            <SortHead label="Blocks" column="blocks" {...head} numeric />
            <SortHead label="Contracts" column="volume" {...head} numeric />
          </tr>
        </thead>
        <tbody>
          {sorted.map((item) => (
            <tr key={item.symbol}>
              <td>
                <button
                  type="button"
                  className="security-link"
                  title="Open this security"
                  onClick={() => select(item.symbol)}
                >
                  {item.symbol}
                </button>
              </td>
              <td className="num">
                <b>{compact(item.premium)}</b>
              </td>
              <td className="num">{signed(netCalls(item.flow))}</td>
              <td className="num">{signed(netPuts(item.flow))}</td>
              <td className="num">
                <Signed value={netDirection(item.flow)} />
              </td>
              <td className="num">{compact(item.sweepPremium)}</td>
              <td className="num">{compact(item.blockPremium)}</td>
              <td className="num">{count(item.volume)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The largest single trades across the names the relay follows. */
export function MarketTradesView({
  search,
  select,
}: {
  search: string;
  select: (symbol: string) => void;
}) {
  const scope = useScope();
  const [filters, setFilters] = useState<Filters>({
    ...emptyFilters,
    premium: "100000",
  });
  const [view, setView] = useState<"trades" | "tickers">("trades");
  const state = useTrades<MarketTrades>(
    { ...filterParams(filters), limit: "1000" },
    () => false,
  );
  const result = state.data;
  const data = result?.data;
  const wanted = (item: { symbol: string }) => item.symbol.startsWith(search);
  const all = { orders: data?.orders ?? [], symbols: data?.symbols ?? [] };
  const orders = scope.pick(all.orders, (item) => item.symbol).filter(wanted);
  const symbols = scope.pick(all.symbols, (item) => item.symbol).filter(wanted);
  const rows = view === "trades" ? orders : symbols;
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <div className="opt-filters">
          <Segment
            label="Trades shown"
            value={view}
            onChange={setView}
            options={[
              ["trades", "Single trades"],
              ["tickers", "Net by ticker"],
            ]}
          />
          {view === "trades" ? (
            <FilterBar
              filters={filters}
              set={(next) => setFilters({ ...filters, ...next })}
            />
          ) : null}
        </div>
        <button
          type="button"
          className="chip"
          disabled={!rows.length}
          onClick={() =>
            view === "trades"
              ? downloadCsv(orders, "option-trades")
              : downloadCsv(
                  symbols.map(({ flow, ...item }) => ({ ...item, ...flow })),
                  "option-trades-by-ticker",
                )
          }
        >
          Export CSV
        </button>
      </div>
      {state.error ? (
        <Failure error={state.error} retry={() => void state.mutate()} />
      ) : null}
      {!data || !result ? (
        state.error ? null : (
          <Loading message="Loading trades" />
        )
      ) : (
        <>
          {!rows.length ? (
            <Empty title="Nothing matches these filters" />
          ) : view === "trades" ? (
            <TradeTable trades={orders.slice(0, TABLE_ROWS)} select={select} />
          ) : (
            <SymbolTable rows={symbols} select={select} />
          )}
          {search ? null : (
            <ScopeNote
              shown={rows.length}
              total={all[view === "trades" ? "orders" : "symbols"].length}
              noun={view === "trades" ? "trades" : "tickers"}
            />
          )}
          <p className="term-source">
            {count(data.covered)} of {count(data.watched)} followed tickers
            loaded. Net figures count calls and puts bought at the ask less
            those sold at the bid, and leave out multi-leg orders.
          </p>
          <Provenance result={result} />
        </>
      )}
    </div>
  );
}
