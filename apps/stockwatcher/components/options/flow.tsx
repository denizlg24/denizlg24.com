"use client";

import { useMemo, useState } from "react";
import {
  dateLabel,
  Gate,
  Provenance,
  Segment,
  useAlt,
} from "@/components/alt/market";
import { ScopeNote, useScope } from "@/components/markets/universe-scope";
import { Empty, SortHead, useSort } from "@/components/shared";
import type {
  FlowContract,
  FlowSummary,
  OptionFlow,
} from "@/lib/alt/market/finviz-types";
import { downloadCsv } from "@/lib/export";
import { flowIv, isUnusual, type OptionSide } from "@/lib/greeks";
import type { OptionsSurface } from "@/lib/options-types";
import { amount, compact } from "@/lib/utils";
import { Choice } from "./chain";
import { VolatilityBoard } from "./iv-board";
import {
  CALL,
  CallPutBar,
  CopySymbol,
  contractCsv,
  count,
  expiryLabel,
  type FlowRow,
  fixed,
  HeaderSource,
  Legend,
  PUT,
  ratioLabel,
  SideTag,
  stamp,
  useSurface,
  vol,
} from "./parts";
import { GammaProfile, LevelsChart } from "./positioning";
import { MarketTradesView } from "./trades";
import { useTickerTrades } from "./trades-access";

function Exposure({
  symbol,
  surface,
}: {
  symbol: string;
  surface?: OptionsSurface;
}) {
  const [chart, setChart] = useState<"levels" | "gamma">("levels");
  const state = useSurface(symbol, !surface);
  const data = surface ?? state.data;
  return (
    <section className="term-block">
      <div className="indicator-links">
        <h3>{symbol} · estimated dealer gamma · long calls, short puts</h3>
        <Segment
          label="Exposure chart"
          value={chart}
          onChange={setChart}
          options={[
            ["levels", "Levels"],
            ["gamma", "Gamma profile"],
          ]}
        />
        <a
          className="indicator-link"
          href={`https://algoxflow.com/gex?t=${encodeURIComponent(symbol)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          AlgoX GEX ↗
        </a>
      </div>
      {data ? (
        chart === "levels" ? (
          <LevelsChart surface={data} />
        ) : (
          <GammaProfile surface={data} />
        )
      ) : state.error ? (
        "Levels unavailable"
      ) : (
        "Loading levels…"
      )}
      {data && !surface && <HeaderSource header={data} />}
    </section>
  );
}
type Row = FlowRow & { symbol?: string; daysToExpiry?: number };
const accessors = {
  symbol: (item: Row) => item.symbol,
  side: (item: Row) => item.side,
  expiry: (item: Row) => item.expiry,
  strike: (item: Row) => item.strike,
  last: (item: Row) => item.last,
  volume: (item: Row) => item.volume,
  openInterest: (item: Row) => item.openInterest,
  ratio: (item: Row) =>
    item.ratio ?? (item.volume > 0 ? Number.POSITIVE_INFINITY : null),
  premium: (item: Row) => item.premium,
  iv: (item: Row) => item.iv,
  lastTrade: (item: Row) => item.lastTrade,
};
const VISIBLE = 150;

function FlowTable({
  rows,
  select,
}: {
  rows: Row[];
  select?: (symbol: string) => void;
}) {
  const { sorted, sort, toggle } = useSort(rows, accessors, {
    key: "premium",
    dir: "desc",
  });
  const head = { sort, toggle };
  return (
    <>
      <div className="term-table-wrap opt-list">
        <table className="data-table term-table">
          <thead>
            <tr>
              {select ? (
                <SortHead label="Ticker" column="symbol" {...head} />
              ) : null}
              <SortHead label="Side" column="side" {...head} />
              <SortHead label="Expiry" column="expiry" {...head} />
              <SortHead label="Strike" column="strike" {...head} numeric />
              <SortHead label="Premium" column="premium" {...head} numeric />
              <SortHead label="Volume" column="volume" {...head} numeric />
              <SortHead label="OI" column="openInterest" {...head} numeric />
              <SortHead label="V/OI" column="ratio" {...head} numeric />
              <SortHead label="Last" column="last" {...head} numeric />
              <SortHead label="IV" column="iv" {...head} numeric />
              <SortHead label="Traded" column="lastTrade" {...head} numeric />
              <th>
                <span className="sr-only">Contract symbol</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.slice(0, VISIBLE).map((item) => {
              const unusual = isUnusual(item);
              return (
                <tr key={item.contract}>
                  {select && item.symbol ? (
                    <td>
                      <FlowSymbol symbol={item.symbol} select={select} />
                    </td>
                  ) : null}
                  <td>
                    <SideTag side={item.side} />
                  </td>
                  <td>
                    {expiryLabel(item.expiry)}
                    {item.daysToExpiry == null ? null : (
                      <small className="muted"> {item.daysToExpiry}d</small>
                    )}
                  </td>
                  <td className="num">{amount(item.strike)}</td>
                  <td className="num">
                    <b>{compact(item.premium)}</b>
                  </td>
                  <td className="num">{count(item.volume)}</td>
                  <td className="num">{count(item.openInterest)}</td>
                  <td className="num">
                    {unusual ? (
                      <span
                        className="opt-hot"
                        title="Volume above open interest"
                      >
                        {item.ratio == null ? "new" : ratioLabel(item.ratio)}
                      </span>
                    ) : (
                      ratioLabel(item.ratio)
                    )}
                  </td>
                  <td className="num">{amount(item.last)}</td>
                  <td className="num">{vol(item.iv)}</td>
                  <td className="num">{stamp(item.lastTrade)}</td>
                  <td>
                    <CopySymbol contract={item.contract} compact />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {sorted.length > VISIBLE ? (
        <p className="term-source">
          First {VISIBLE} of {sorted.length} in this order.
        </p>
      ) : null}
    </>
  );
}

function FlowSymbol({
  symbol,
  select,
}: {
  symbol: string;
  select: (symbol: string) => void;
}) {
  return (
    <button
      type="button"
      className="security-link"
      title="Open this security"
      onClick={() => select(symbol)}
    >
      {symbol}
    </button>
  );
}

const premiums = [
  ["0", "Any premium"],
  ["100000", "$100k or more"],
  ["500000", "$500k or more"],
  ["1000000", "$1M or more"],
  ["5000000", "$5M or more"],
  ["10000000", "$10M or more"],
] as const;
type Premium = (typeof premiums)[number][0];
const buckets = [
  ["all", "Any expiry"],
  ["week", "Within 7 days"],
  ["month", "8 to 45 days"],
  ["half", "46 to 180 days"],
  ["long", "Over 180 days"],
] as const;
type Bucket = (typeof buckets)[number][0];
const bucketOf = (days: number): Bucket =>
  days <= 7 ? "week" : days <= 45 ? "month" : days <= 180 ? "half" : "long";
const sides = [
  ["all", "All"],
  ["call", "Calls"],
  ["put", "Puts"],
] as const;
type SideFilter = "all" | OptionSide;

function UnusualToggle({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="chip"
      aria-pressed={value}
      title="At least 100 contracts traded, and more than were open before"
      onClick={() => onChange(!value)}
    >
      Volume above OI
    </button>
  );
}

export function TickerFlows({ surface }: { surface: OptionsSurface }) {
  const [side, setSide] = useState<SideFilter>("all");
  const [bucket, setBucket] = useState<Bucket>("all");
  const [unusual, setUnusual] = useState(false);
  const days = useMemo(
    () =>
      new Map(surface.terms.map((term) => [term.expiry, term.daysToExpiry])),
    [surface],
  );
  const rows = useMemo(
    () =>
      surface.flows.flatMap((item): Row[] => {
        const daysToExpiry = days.get(item.expiry) ?? 0;
        if (
          (side !== "all" && item.side !== side) ||
          (bucket !== "all" && bucketOf(daysToExpiry) !== bucket) ||
          (unusual && !isUnusual(item)) ||
          item.volume == null ||
          item.premium == null
        )
          return [];
        return [
          {
            ...item,
            volume: item.volume,
            premium: item.premium,
            daysToExpiry,
          },
        ];
      }),
    [surface, days, side, bucket, unusual],
  );
  return (
    <div className="term-stack">
      <Exposure symbol={surface.symbol} surface={surface} />
      <div className="term-toolbar">
        <div className="opt-filters">
          <Segment
            label="Side"
            value={side}
            onChange={setSide}
            options={sides}
          />
          <Choice
            label="Expiry"
            value={bucket}
            options={buckets}
            onChange={setBucket}
          />
          <UnusualToggle value={unusual} onChange={setUnusual} />
        </div>
        <button
          type="button"
          className="chip"
          disabled={!surface.flows.length}
          onClick={() =>
            downloadCsv(
              surface.flows.map(contractCsv),
              `${surface.symbol}-option-flows`,
            )
          }
        >
          Export CSV
        </button>
      </div>
      {rows.length ? (
        <FlowTable rows={rows} />
      ) : (
        <Empty title="No contracts match these filters" />
      )}
      <p className="term-source">
        The largest contracts by premium and by volume over open interest, from{" "}
        {count(surface.tradedContracts)} traded across {surface.terms.length} of{" "}
        {surface.listed} expiries. Premium is volume × last price × 100, so it
        is approximate. Volume does not say whether buyers or sellers started
        the trades.
      </p>
    </div>
  );
}

const summaryAccessors = {
  symbol: (item: FlowSummary) => item.symbol,
  spot: (item: FlowSummary) => item.spot,
  callPremium: (item: FlowSummary) => item.callPremium,
  putPremium: (item: FlowSummary) => item.putPremium,
  total: (item: FlowSummary) => item.callPremium + item.putPremium,
  putCall: (item: FlowSummary) =>
    item.callVolume ? item.putVolume / item.callVolume : null,
  volume: (item: FlowSummary) => item.callVolume + item.putVolume,
  atmIv: (item: FlowSummary) => item.atmIv,
};

function TickerTable({
  rows,
  select,
}: {
  rows: FlowSummary[];
  select: (symbol: string) => void;
}) {
  const { sorted, sort, toggle } = useSort(rows, summaryAccessors, {
    key: "total",
    dir: "desc",
  });
  const head = { sort, toggle };
  return (
    <>
      <div className="term-table-wrap opt-list">
        <table className="data-table term-table">
          <thead>
            <tr>
              <SortHead label="Ticker" column="symbol" {...head} />
              <SortHead label="Price" column="spot" {...head} numeric />
              <SortHead label="Premium" column="total" {...head} numeric />
              <SortHead label="Calls" column="callPremium" {...head} numeric />
              <SortHead label="Puts" column="putPremium" {...head} numeric />
              <th>Call and put premium</th>
              <SortHead label="Volume" column="volume" {...head} numeric />
              <SortHead label="P/C volume" column="putCall" {...head} numeric />
              <SortHead label="ATM IV" column="atmIv" {...head} numeric />
            </tr>
          </thead>
          <tbody>
            {sorted.map((item) => (
              <tr key={item.symbol}>
                <td>
                  <FlowSymbol symbol={item.symbol} select={select} />
                </td>
                <td className="num">{amount(item.spot)}</td>
                <td className="num">
                  <b>{compact(item.callPremium + item.putPremium)}</b>
                </td>
                <td className="num">{compact(item.callPremium)}</td>
                <td className="num">{compact(item.putPremium)}</td>
                <td>
                  <CallPutBar call={item.callPremium} put={item.putPremium} />
                </td>
                <td className="num">
                  {count(item.callVolume + item.putVolume)}
                </td>
                <td className="num">
                  {fixed(
                    item.callVolume ? item.putVolume / item.callVolume : null,
                  )}
                </td>
                <td className="num">{vol(item.atmIv)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Legend
        items={[
          { name: "Calls", color: CALL },
          { name: "Puts", color: PUT },
        ]}
      />
    </>
  );
}

const flowCsv = (item: FlowContract) => ({ ...item });

export function MarketFlow({ select }: { select: (symbol: string) => void }) {
  const scope = useScope();
  const tradesAllowed = useTickerTrades();
  const [view, setView] = useState<
    "contracts" | "tickers" | "volatility" | "trades"
  >("contracts");
  const [side, setSide] = useState<SideFilter>("all");
  const [premium, setPremium] = useState<Premium>("0");
  const [bucket, setBucket] = useState<Bucket>("all");
  const [search, setSearch] = useState("");
  const [unusual, setUnusual] = useState(false);
  const state = useAlt<OptionFlow>("options.flow", {
    limit: 500,
    minPremium: premium,
    side,
  });
  return (
    <div className="term-stack opt">
      <Exposure symbol="SPY" />
      <div className="term-toolbar">
        <div className="opt-filters">
          <Segment
            label="View"
            value={view}
            onChange={setView}
            options={[
              ["contracts", "Contracts"],
              ["tickers", "By ticker"],
              ["volatility", "Volatility"],
              ...(tradesAllowed ? ([["trades", "Trades"]] as const) : []),
            ]}
          />
          <input
            className="studio-select opt-search"
            type="search"
            placeholder="Ticker"
            aria-label="Filter by ticker"
            value={search}
            maxLength={12}
            onChange={(event) => setSearch(event.target.value.toUpperCase())}
          />
          {view === "contracts" ? (
            <>
              <Segment
                label="Side"
                value={side}
                onChange={setSide}
                options={sides}
              />
              <Choice
                label="Premium"
                value={premium}
                options={premiums}
                onChange={setPremium}
              />
              <Choice
                label="Expiry"
                value={bucket}
                options={buckets}
                onChange={setBucket}
              />
              <UnusualToggle value={unusual} onChange={setUnusual} />
            </>
          ) : null}
        </div>
      </div>
      {view === "trades" ? (
        <MarketTradesView search={search.trim()} select={select} />
      ) : view === "volatility" ? (
        <VolatilityBoard search={search.trim()} select={select} />
      ) : (
        <Gate state={state}>
          {(result) => {
            const wanted = search.trim();
            const scoped = scope.pick(
              result.data.contracts,
              (item) => item.symbol,
            );
            const scopedTickers = scope.pick(
              result.data.symbols,
              (item) => item.symbol,
            );
            const contracts = scoped
              .filter(
                (item) =>
                  item.symbol.startsWith(wanted) &&
                  (bucket === "all" ||
                    bucketOf(item.daysToExpiry) === bucket) &&
                  (!unusual || isUnusual(item)),
              )
              .map((item) => ({ ...item, iv: flowIv(item) }));
            const tickers = scopedTickers.filter((item) =>
              item.symbol.startsWith(wanted),
            );
            const empty =
              view === "contracts" ? !contracts.length : !tickers.length;
            return (
              <>
                {empty ? (
                  <Empty
                    title={
                      result.data.scanned
                        ? "Nothing matches these filters"
                        : "No option volume has been collected yet"
                    }
                  />
                ) : view === "contracts" ? (
                  <FlowTable rows={contracts} select={select} />
                ) : (
                  <TickerTable rows={tickers} select={select} />
                )}
                {view === "contracts" ? (
                  <ScopeNote
                    shown={scoped.length}
                    total={result.data.contracts.length}
                    noun="contracts"
                  />
                ) : (
                  <ScopeNote
                    shown={scopedTickers.length}
                    total={result.data.symbols.length}
                    noun="tickers"
                  />
                )}
                <div className="term-toolbar">
                  <Provenance
                    result={result}
                    detail={`${count(result.data.scanned)} tickers scanned · USD`}
                  />
                  <button
                    type="button"
                    className="chip"
                    disabled={empty}
                    onClick={() =>
                      view === "contracts"
                        ? downloadCsv(contracts.map(flowCsv), "options-flow")
                        : downloadCsv(tickers, "options-flow-tickers")
                    }
                  >
                    Export CSV
                  </button>
                </div>
                <p className="term-source">
                  Premium is volume × last price × 100. Yahoo reports how many
                  contracts traded, not whether buyers or sellers started the
                  trades, so heavy call volume is not proof of buying.
                  {result.asOf ? ` Session of ${dateLabel(result.asOf)}.` : ""}
                </p>
              </>
            );
          }}
        </Gate>
      )}
    </div>
  );
}
