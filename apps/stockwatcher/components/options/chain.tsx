"use client";

import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Segment } from "@/components/alt/market";
import { Empty, SortHead, useSort } from "@/components/shared";
import { downloadCsv } from "@/lib/export";
import { isUnusual, moneyness, type OptionSide } from "@/lib/greeks";
import type {
  ExpiryChain,
  OptionContract,
  OptionsChainResponse,
} from "@/lib/options-types";
import { amount, compact, tone } from "@/lib/utils";
import {
  CopySymbol,
  contractCsv,
  count,
  expiryLabel,
  fixed,
  HeaderSource,
  money,
  ratioLabel,
  SideTag,
  sourceNotes,
  stamp,
  vol,
} from "./parts";

type ColumnKey =
  | "contract"
  | "last"
  | "change"
  | "bid"
  | "ask"
  | "mid"
  | "volume"
  | "openInterest"
  | "ratio"
  | "premium"
  | "openInterestChange"
  | "iv"
  | "ivChange"
  | "delta"
  | "gamma"
  | "theta"
  | "vega"
  | "rho"
  | "vanna"
  | "lastTrade";

type Column = {
  key: ColumnKey;
  label: string;
  hint: string;
  value: (item: OptionContract) => number | string | null | undefined;
  cell: (item: OptionContract) => ReactNode;
};

const greek = (
  key: "delta" | "gamma" | "theta" | "vega" | "rho" | "vanna",
  label: string,
  hint: string,
  digits: number,
): Column => ({
  key,
  label,
  hint,
  value: (item) => item.greeks?.[key],
  cell: (item) => fixed(item.greeks?.[key], digits),
});

const columns: Column[] = [
  {
    key: "contract",
    label: "Contract",
    hint: "OCC contract symbol, click to copy",
    value: (item) => item.contract,
    cell: (item) => <CopySymbol contract={item.contract} />,
  },
  {
    key: "last",
    label: "Last",
    hint: "Last trade",
    value: (item) => item.last,
    cell: (item) => (
      <span title={`Traded ${stamp(item.lastTrade)}`}>{amount(item.last)}</span>
    ),
  },
  {
    key: "change",
    label: "Chg",
    hint: "Change on the day; blank when it did not trade in the session",
    value: (item) => item.change,
    cell: (item) => (
      <span className={tone(item.change)}>
        {item.change == null
          ? "—"
          : `${item.change > 0 ? "+" : ""}${amount(item.change)}`}
      </span>
    ),
  },
  {
    key: "bid",
    label: "Bid",
    hint: "Best bid",
    value: (item) => item.bid,
    cell: (item) => amount(item.bid),
  },
  {
    key: "ask",
    label: "Ask",
    hint: "Best ask",
    value: (item) => item.ask,
    cell: (item) => amount(item.ask),
  },
  {
    key: "mid",
    label: "Mid",
    hint: "Midpoint of bid and ask",
    value: (item) => item.mid,
    cell: (item) => amount(item.mid),
  },
  {
    key: "volume",
    label: "Vol",
    hint: "Contracts traded in the latest session",
    value: (item) => item.volume,
    cell: (item) => count(item.volume),
  },
  {
    key: "openInterest",
    label: "OI",
    hint: "Open interest at the previous close",
    value: (item) => item.openInterest,
    cell: (item) => count(item.openInterest),
  },
  {
    key: "openInterestChange",
    label: "OI chg",
    hint: "Change in open interest since the last archived session",
    value: (item) => item.openInterestChange,
    cell: (item) =>
      item.openInterestChange == null ? (
        "—"
      ) : (
        <span className={tone(item.openInterestChange)}>
          {item.openInterestChange > 0 ? "+" : ""}
          {count(item.openInterestChange)}
        </span>
      ),
  },
  {
    key: "ratio",
    label: "V/OI",
    hint: "Volume over open interest; bold when volume is above it",
    value: (item) => item.ratio,
    cell: (item) => (
      <span className={isUnusual(item) ? "opt-hot" : undefined}>
        {ratioLabel(item.ratio)}
      </span>
    ),
  },
  {
    key: "premium",
    label: "Premium",
    hint: "Volume × last price × 100",
    value: (item) => item.premium,
    cell: (item) => compact(item.premium),
  },
  {
    key: "iv",
    label: "IV",
    hint: "Implied volatility, annualised; italic when there was no live quote",
    value: (item) => item.iv,
    cell: (item) => (
      <span
        className={
          item.ivSource === "last" || item.ivSource === "parity"
            ? "opt-derived"
            : undefined
        }
        title={
          item.ivSource
            ? sourceNotes[item.ivSource]
            : "No usable price to solve a volatility from"
        }
      >
        {vol(item.iv)}
      </span>
    ),
  },
  {
    key: "ivChange",
    label: "IV chg",
    hint: "Change in volatility points since the last archived session",
    value: (item) => item.ivChange,
    cell: (item) =>
      item.ivChange == null
        ? "—"
        : `${item.ivChange > 0 ? "+" : ""}${(item.ivChange * 100).toFixed(1)}`,
  },
  greek("delta", "Delta", "Price change per 1.00 in the underlying", 2),
  greek("gamma", "Gamma", "Delta change per 1.00 in the underlying", 4),
  greek("theta", "Theta", "Price change per calendar day", 3),
  greek("vega", "Vega", "Price change per volatility point", 3),
  greek("rho", "Rho", "Price change per interest-rate point", 3),
  greek("vanna", "Vanna", "Delta change per volatility point", 4),
  {
    key: "lastTrade",
    label: "Traded",
    hint: "Time of the last trade",
    value: (item) => item.lastTrade,
    cell: (item) => stamp(item.lastTrade),
  },
];
const byKey = new Map(columns.map((column) => [column.key, column]));
const accessors = {
  contract: (item: OptionContract) => item.contract,
  side: (item: OptionContract) => item.side,
  strike: (item: OptionContract) => item.strike,
  expiry: (item: OptionContract) => item.expiry,
  last: (item: OptionContract) => item.last,
  change: (item: OptionContract) => item.change,
  bid: (item: OptionContract) => item.bid,
  ask: (item: OptionContract) => item.ask,
  mid: (item: OptionContract) => item.mid,
  volume: (item: OptionContract) => item.volume,
  openInterest: (item: OptionContract) => item.openInterest,
  ratio: (item: OptionContract) => item.ratio,
  premium: (item: OptionContract) => item.premium,
  openInterestChange: (item: OptionContract) => item.openInterestChange,
  iv: (item: OptionContract) => item.iv,
  ivChange: (item: OptionContract) => item.ivChange,
  delta: (item: OptionContract) => item.greeks?.delta,
  gamma: (item: OptionContract) => item.greeks?.gamma,
  theta: (item: OptionContract) => item.greeks?.theta,
  vega: (item: OptionContract) => item.greeks?.vega,
  rho: (item: OptionContract) => item.greeks?.rho,
  vanna: (item: OptionContract) => item.greeks?.vanna,
  lastTrade: (item: OptionContract) => item.lastTrade,
};

const defaultColumns: ColumnKey[] = [
  "last",
  "bid",
  "ask",
  "volume",
  "openInterest",
  "openInterestChange",
  "iv",
  "ivChange",
  "delta",
];
/** Empty until the relay has archived an earlier session of this chain. */
const comparisons: ColumnKey[] = ["openInterestChange", "ivChange"];
const columnStore = "stockwatcher:option-columns:v2";

function storedColumns(): ColumnKey[] {
  if (typeof window === "undefined") return defaultColumns;
  try {
    const saved: unknown = JSON.parse(
      window.localStorage.getItem(columnStore) ?? "null",
    );
    if (!Array.isArray(saved)) return defaultColumns;
    const known = columns.flatMap((column) =>
      saved.includes(column.key) ? [column.key] : [],
    );
    return known.length ? known : defaultColumns;
  } catch {
    return defaultColumns;
  }
}

function ColumnMenu({
  value,
  onChange,
}: {
  value: ColumnKey[];
  onChange: (keys: ColumnKey[]) => void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="chip chip-menu">
          <Columns3 aria-hidden size={14} />
          <span>Columns · {value.length}</span>
          <ChevronDown aria-hidden size={12} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="menu-content opt-columns"
          align="end"
          sideOffset={4}
        >
          {columns.map((column) => (
            <DropdownMenu.CheckboxItem
              key={column.key}
              className="menu-item"
              checked={value.includes(column.key)}
              disabled={value.length === 1 && value[0] === column.key}
              title={column.hint}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) =>
                onChange(
                  columns.flatMap(({ key }) =>
                    (
                      key === column.key
                        ? checked === true
                        : value.includes(key)
                    )
                      ? [key]
                      : [],
                  ),
                )
              }
            >
              <span>{column.label}</span>
              <DropdownMenu.ItemIndicator className="menu-check">
                <Check size={13} />
              </DropdownMenu.ItemIndicator>
            </DropdownMenu.CheckboxItem>
          ))}
          <DropdownMenu.Separator className="menu-separator" />
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => onChange(defaultColumns)}
          >
            Default columns
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const windows = [
  ["10", "10 strikes"],
  ["20", "20 strikes"],
  ["40", "40 strikes"],
  ["5%", "Within 5%"],
  ["10%", "Within 10%"],
  ["25%", "Within 25%"],
  ["all", "All strikes"],
] as const;
type Window = (typeof windows)[number][0];
const moneyFilters = [
  ["all", "Any moneyness"],
  ["itm", "In the money"],
  ["atm", "At the money (within 1%)"],
  ["otm", "Out of the money"],
] as const;
type MoneyFilter = (typeof moneyFilters)[number][0];
const LIST_LIMIT = 400;

function strikesWithin(chain: ExpiryChain, spot: number, window: Window) {
  const strikes = [...new Set(chain.contracts.map((item) => item.strike))].sort(
    (a, b) => a - b,
  );
  if (window === "all") return strikes;
  const size = Number.parseInt(window, 10);
  if (window.endsWith("%"))
    return strikes.filter(
      (strike) => Math.abs(strike / spot - 1) * 100 <= size,
    );
  const split = strikes.findIndex((strike) => strike > spot);
  const middle = split < 0 ? strikes.length : split;
  return strikes.slice(Math.max(0, middle - size / 2), middle + size / 2);
}

const itm = (item: OptionContract, spot: number) =>
  moneyness(item.side, item.strike, spot, 0) === "itm";

export function ChainView({
  data,
  pending,
  open,
}: {
  data: OptionsChainResponse;
  pending: boolean;
  open: (item: OptionContract) => void;
}) {
  const [layout, setLayout] = useState<"straddle" | "list">("straddle");
  const [side, setSide] = useState<"both" | OptionSide>("both");
  const [window, setWindow] = useState<Window>("20");
  const [money, setMoney] = useState<MoneyFilter>("all");
  const [minVolume, setMinVolume] = useState("");
  const [minOpen, setMinOpen] = useState("");
  const [visible, setVisible] = useState(storedColumns);
  const { spot } = data;

  const chains = useMemo(() => {
    const volumeFloor = Number(minVolume) || 0;
    const openFloor = Number(minOpen) || 0;
    return data.chains.map((chain) => {
      const strikes = new Set(strikesWithin(chain, spot, window));
      return {
        stats: chain.stats,
        contracts: chain.contracts.filter(
          (item) =>
            strikes.has(item.strike) &&
            (side === "both" || item.side === side) &&
            (money === "all" ||
              (money === "atm"
                ? moneyness(item.side, item.strike, spot) === "atm"
                : moneyness(item.side, item.strike, spot, 0) === money)) &&
            (item.volume ?? 0) >= volumeFloor &&
            (item.openInterest ?? 0) >= openFloor,
        ),
      };
    });
  }, [data, spot, window, side, money, minVolume, minOpen]);
  const all = useMemo(
    () => chains.flatMap((chain) => chain.contracts),
    [chains],
  );
  const shown = visible.flatMap((key) =>
    !data.comparedWith && comparisons.includes(key)
      ? []
      : (byKey.get(key) ?? []),
  );
  const filtered =
    window !== "20" ||
    side !== "both" ||
    money !== "all" ||
    Boolean(minVolume || minOpen);

  return (
    <div className="term-stack" aria-busy={pending}>
      <div className="term-toolbar">
        <div className="opt-filters">
          <Segment
            label="Layout"
            value={layout}
            onChange={setLayout}
            options={[
              ["straddle", "Straddle"],
              ["list", "List"],
            ]}
          />
          <Segment
            label="Side"
            value={side}
            onChange={setSide}
            options={[
              ["both", "Both"],
              ["call", "Calls"],
              ["put", "Puts"],
            ]}
          />
          <Choice
            label="Strikes"
            value={window}
            options={windows}
            onChange={setWindow}
          />
          <Choice
            label="Moneyness"
            value={money}
            options={moneyFilters}
            onChange={setMoney}
          />
          <NumberFilter
            label="Min volume"
            value={minVolume}
            onChange={setMinVolume}
          />
          <NumberFilter label="Min OI" value={minOpen} onChange={setMinOpen} />
        </div>
        <div className="opt-filters">
          <ColumnMenu
            value={visible}
            onChange={(keys) => {
              setVisible(keys);
              try {
                localStorage.setItem(columnStore, JSON.stringify(keys));
              } catch {}
            }}
          />
          <button
            type="button"
            className="chip"
            disabled={!all.length}
            onClick={() =>
              downloadCsv(all.map(contractCsv), `${data.symbol}-options`)
            }
          >
            Export CSV
          </button>
        </div>
      </div>
      {!all.length ? (
        <Empty title="No contracts match these filters">
          {filtered ? (
            <button
              type="button"
              className="chip"
              onClick={() => {
                setWindow("20");
                setSide("both");
                setMoney("all");
                setMinVolume("");
                setMinOpen("");
              }}
            >
              Clear filters
            </button>
          ) : null}
        </Empty>
      ) : layout === "straddle" ? (
        <Straddle
          chains={chains}
          data={data}
          columns={shown}
          side={side}
          open={open}
        />
      ) : (
        <ContractList rows={all} spot={spot} columns={shown} open={open} />
      )}
      <HeaderSource header={data}>
        Greeks are Black-Scholes per share, treating contracts as European, at{" "}
        {data.chains[0]
          ? `a ${vol(data.chains[0].stats.rate, 2)} rate (${data.rateSource}${data.rateDate ? `, ${expiryLabel(data.rateDate)}` : ""})`
          : data.rateSource}{" "}
        and{" "}
        {data.dividendYield == null
          ? "no dividends (yield unknown)"
          : `a ${vol(data.dividendYield, 2)} dividend yield`}
        . Theta is per calendar day, vega per volatility point, rho per rate
        point. Shaded contracts are in the money.
      </HeaderSource>
    </div>
  );
}

export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <select
      className="studio-select"
      aria-label={label}
      value={value}
      onChange={(event) => {
        const next = options.find(([key]) => key === event.target.value);
        if (next) onChange(next[0]);
      }}
    >
      {options.map(([key, text]) => (
        <option key={key} value={key}>
          {text}
        </option>
      ))}
    </select>
  );
}

function NumberFilter({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="graph-select">
      {label}
      <input
        className="studio-select opt-number"
        inputMode="numeric"
        placeholder="0"
        maxLength={7}
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))}
      />
    </label>
  );
}

/** A cell's share of the largest value beside it, as a bar behind the number. */
const barStyle = (share: number): CSSProperties => ({
  backgroundImage: "linear-gradient(var(--opt-bar), var(--opt-bar))",
  backgroundRepeat: "no-repeat",
  backgroundPosition: "right center",
  backgroundSize: `${(share * 100).toFixed(1)}% 64%`,
});

function StrikeButton({
  item,
  open,
}: {
  item: OptionContract;
  open: (item: OptionContract) => void;
}) {
  const Icon = item.side === "call" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      className="opt-open"
      aria-label={`${amount(item.strike)} ${item.side} details`}
      title={`${amount(item.strike)} ${item.side}: price and volatility history`}
      onClick={() => open(item)}
    >
      <Icon size={12} aria-hidden />
    </button>
  );
}

function Straddle({
  chains,
  data,
  columns: shown,
  side,
  open,
}: {
  chains: ExpiryChain[];
  data: OptionsChainResponse;
  columns: Column[];
  side: "both" | OptionSide;
  open: (item: OptionContract) => void;
}) {
  const { spot } = data;
  const scroller = useRef<HTMLDivElement>(null);
  const calls = side !== "put";
  const puts = side !== "call";
  const layoutKey = `${side}:${shown.length}`;
  // With both sides on a narrow screen, start on the strikes rather than on
  // the far end of the calls.
  useEffect(() => {
    const box = scroller.current;
    if (box && layoutKey.startsWith("both"))
      box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
  }, [layoutKey]);
  const width = shown.length * (calls && puts ? 2 : 1) + 1;
  // Calls read outwards from the strike, so both sides mirror around it.
  const ordered = (which: OptionSide) =>
    which === "call" && puts ? shown.toReversed() : shown;
  const peak = (key: "volume" | "openInterest") =>
    Math.max(
      1,
      ...chains.flatMap((chain) =>
        chain.contracts.map((item) => item[key] ?? 0),
      ),
    );
  const peaks = { volume: peak("volume"), openInterest: peak("openInterest") };
  const head = (from: OptionSide) =>
    ordered(from).map((column) => (
      <th key={from + column.key} className="num" title={column.hint}>
        {column.label}
      </th>
    ));
  return (
    <div className="desk-table-wrap opt-scroll" ref={scroller}>
      <table className="data-table term-table opt-chain">
        <thead>
          <tr className="opt-sides">
            {calls ? <th colSpan={shown.length}>Calls</th> : null}
            <th className="opt-strike" aria-hidden />
            {puts ? <th colSpan={shown.length}>Puts</th> : null}
          </tr>
          <tr>
            {calls ? head("call") : null}
            <th className="opt-strike">Strike</th>
            {puts ? head("put") : null}
          </tr>
        </thead>
        {chains.map((chain) => {
          const rows = new Map<
            number,
            { call?: OptionContract; put?: OptionContract }
          >();
          for (const item of chain.contracts)
            rows.set(item.strike, {
              ...rows.get(item.strike),
              [item.side]: item,
            });
          const strikes = [...rows.keys()].sort((a, b) => a - b);
          const above = strikes.findIndex((strike) => strike > spot);
          const spotRow = (
            <tr key="spot" className="opt-spot">
              <td colSpan={width}>
                <span>
                  {data.symbol} {amount(spot)}
                </span>
              </td>
            </tr>
          );
          return (
            <tbody key={chain.stats.expiry}>
              {chains.length > 1 ? (
                <tr className="opt-expiry-row">
                  <th colSpan={width}>
                    <span>
                      {expiryLabel(chain.stats.expiry)} ·{" "}
                      {chain.stats.daysToExpiry}d · ATM IV{" "}
                      {vol(chain.stats.atmIv)}
                    </span>
                  </th>
                </tr>
              ) : null}
              {strikes.flatMap((strike, index) => {
                const row = rows.get(strike);
                const cells = (which: OptionSide) => {
                  const item = row?.[which];
                  return ordered(which).map((column) => (
                    <td
                      key={which + column.key}
                      className="num"
                      data-side={which}
                      data-itm={(item && itm(item, spot)) || undefined}
                      style={
                        item &&
                        (column.key === "volume" ||
                          column.key === "openInterest")
                          ? barStyle(
                              (item[column.key] ?? 0) / peaks[column.key],
                            )
                          : undefined
                      }
                      onClick={(event) => {
                        // The copy button inside the cell keeps its own click.
                        if (
                          item &&
                          !(
                            event.target instanceof Element &&
                            event.target.closest("button")
                          )
                        )
                          open(item);
                      }}
                    >
                      {item ? column.cell(item) : null}
                    </td>
                  ));
                };
                const line = (
                  <tr key={strike}>
                    {calls ? cells("call") : null}
                    <th className="opt-strike" scope="row">
                      {calls && row?.call ? (
                        <StrikeButton item={row.call} open={open} />
                      ) : null}
                      {amount(strike)}
                      {puts && row?.put ? (
                        <StrikeButton item={row.put} open={open} />
                      ) : null}
                    </th>
                    {puts ? cells("put") : null}
                  </tr>
                );
                return index === above ? [spotRow, line] : [line];
              })}
              {strikes.length && above < 0 ? spotRow : null}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

function ContractList({
  rows,
  spot,
  columns: shown,
  open,
}: {
  rows: OptionContract[];
  spot: number;
  columns: Column[];
  open: (item: OptionContract) => void;
}) {
  const { sorted, sort, toggle } = useSort(rows, accessors, {
    key: "volume",
    dir: "desc",
  });
  return (
    <>
      <div className="term-table-wrap opt-list">
        <table className="data-table term-table">
          <thead>
            <tr>
              <SortHead
                label="Contract"
                column="contract"
                sort={sort}
                toggle={toggle}
              />
              <SortHead
                label="Side"
                column="side"
                sort={sort}
                toggle={toggle}
              />
              <SortHead
                label="Expiry"
                column="expiry"
                sort={sort}
                toggle={toggle}
              />
              <SortHead
                label="Strike"
                column="strike"
                sort={sort}
                toggle={toggle}
                numeric
              />
              {shown
                .filter((column) => column.key !== "contract")
                .map((column) => (
                  <SortHead
                    key={column.key}
                    label={column.label}
                    column={column.key}
                    sort={sort}
                    toggle={toggle}
                    numeric
                  />
                ))}
            </tr>
          </thead>
          <tbody>
            {sorted.slice(0, LIST_LIMIT).map((item) => (
              <tr
                key={
                  item.contract || `${item.expiry}${item.side}${item.strike}`
                }
                data-itm={itm(item, spot) || undefined}
              >
                <td>
                  <CopySymbol contract={item.contract} />
                </td>
                <td>
                  <SideTag side={item.side} />
                </td>
                <td>{expiryLabel(item.expiry)}</td>
                <td className="num">
                  <button
                    type="button"
                    className="security-link"
                    onClick={() => open(item)}
                  >
                    {amount(item.strike)}
                  </button>
                </td>
                {shown
                  .filter((column) => column.key !== "contract")
                  .map((column) => (
                    <td key={column.key} className="num">
                      {column.cell(item)}
                    </td>
                  ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sorted.length > LIST_LIMIT ? (
        <p className="term-source">
          First {LIST_LIMIT} of {count(sorted.length)} contracts. Narrow the
          strikes, or export the CSV for all of them.
        </p>
      ) : null}
    </>
  );
}

export function TermTable({
  terms,
  currency,
  active,
  choose,
}: {
  terms: ExpiryChain["stats"][];
  currency: string | null;
  active?: string;
  choose?: (expiry: string) => void;
}) {
  return (
    <div className="desk-table-wrap">
      <table className="data-table term-table">
        <thead>
          <tr>
            <th>Expiry</th>
            <th className="num">Days</th>
            <th className="num">ATM IV</th>
            <th className="num">25Δ put IV</th>
            <th className="num">25Δ call IV</th>
            <th className="num">25Δ skew</th>
            <th className="num">Expected move</th>
            <th className="num">P/C volume</th>
            <th className="num">P/C OI</th>
            <th className="num">Max pain</th>
            <th className="num">Premium</th>
          </tr>
        </thead>
        <tbody>
          {terms.map((term) => (
            <tr
              key={term.expiry}
              className={term.expiry === active ? "selected" : undefined}
            >
              <td>
                {choose ? (
                  <button
                    type="button"
                    className="security-link"
                    title="Open this expiry's chain"
                    onClick={() => choose(term.expiry)}
                  >
                    {expiryLabel(term.expiry)}
                  </button>
                ) : (
                  expiryLabel(term.expiry)
                )}
              </td>
              <td className="num">{term.daysToExpiry}</td>
              <td className="num">{vol(term.atmIv)}</td>
              <td className="num">{vol(term.put25DeltaIv)}</td>
              <td className="num">{vol(term.call25DeltaIv)}</td>
              <td className="num">
                {term.riskReversal25 == null
                  ? "—"
                  : `${term.riskReversal25 > 0 ? "+" : ""}${(term.riskReversal25 * 100).toFixed(1)}`}
              </td>
              <td className="num">
                {term.impliedMovePercent == null
                  ? "—"
                  : `±${term.impliedMovePercent.toFixed(1)}%`}
              </td>
              <td className="num">{fixed(term.putCallVolume)}</td>
              <td className="num">{fixed(term.putCallOpenInterest)}</td>
              <td className="num">{amount(term.maxPain)}</td>
              <td className="num">
                {money(term.callPremium + term.putPremium, currency)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
