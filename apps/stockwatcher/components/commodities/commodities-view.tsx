"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  dateLabel,
  Gate,
  Provenance,
  Segment,
  useAlt,
} from "@/components/alt/market";
import { useQuotes } from "@/components/market-widgets";
import {
  type BoardGroup,
  commodityBoard,
  QuoteBoard,
} from "@/components/security/boards";
import { useHistory } from "@/components/security/quant";
import { Empty, Failure, Loading } from "@/components/shared";
import type { CotBoard, CotHistory } from "@/lib/alt/rates/types";
import { contracts, futuresProducts, rollYield } from "@/lib/futures";
import { amount, compact, tone } from "@/lib/utils";

const tabs = [
  ["BOARD", "Board"],
  ["CURVE", "Futures curves"],
  ["COT", "Positioning"],
  ["RATIO", "Spreads and ratios"],
] as const;
type Tab = (typeof tabs)[number][0];
const isTab = (value: string | undefined): value is Tab =>
  tabs.some(([key]) => key === value);

const axisTick = { fill: "var(--muted-foreground)", fontSize: 11 };
const tooltipStyle = {
  background: "var(--card)",
  border: "1px solid var(--strong-border)",
  fontSize: 12,
};
const monthYear = (seconds: number) =>
  new Intl.DateTimeFormat("en-GB", { month: "short", year: "2-digit" }).format(
    seconds * 1000,
  );
const pct = (value: number | null | undefined, digits = 1) =>
  value == null
    ? "—"
    : `${value > 0 ? "+" : ""}${(value * 100).toFixed(digits)}%`;

const fundsBoard: BoardGroup[] = [
  {
    title: "Funds",
    items: [
      ["DBC", "Invesco DB Commodity Index", "USD"],
      ["GSG", "iShares S&P GSCI Commodity", "USD"],
      ["GLD", "SPDR Gold Shares", "USD"],
      ["SLV", "iShares Silver Trust", "USD"],
      ["USO", "United States Oil Fund", "USD"],
      ["UNG", "United States Natural Gas Fund", "USD"],
      ["CPER", "United States Copper Index", "USD"],
      ["DBA", "Invesco DB Agriculture", "USD"],
      ["URA", "Global X Uranium", "USD"],
    ],
  },
  {
    title: "Producers",
    items: [
      ["XLE", "Energy Select Sector SPDR", "USD"],
      ["XOP", "S&P Oil & Gas Exploration", "USD"],
      ["GDX", "VanEck Gold Miners", "USD"],
      ["COPX", "Global X Copper Miners", "USD"],
      ["MOO", "VanEck Agribusiness", "USD"],
    ],
  },
];

export function CommoditiesView({
  tab,
  setTab,
  refresh,
  select,
}: {
  tab: string | undefined;
  setTab: (tab: Tab) => void;
  refresh: boolean;
  select: (symbol: string) => void;
}) {
  const current: Tab = isTab(tab) ? tab : "BOARD";
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <Segment
          label="Commodities section"
          value={current}
          onChange={setTab}
          options={tabs}
        />
      </div>
      {current === "BOARD" ? (
        <>
          <QuoteBoard
            groups={commodityBoard}
            refresh={refresh}
            select={select}
            source="Front-month futures via Yahoo Finance; exchange-delayed."
          />
          <QuoteBoard
            groups={fundsBoard}
            refresh={refresh}
            select={select}
            source="Exchange-traded commodity funds and producer ETFs via Yahoo Finance."
          />
        </>
      ) : null}
      {current === "CURVE" ? <FuturesCurves refresh={refresh} /> : null}
      {current === "COT" ? <Positioning select={select} /> : null}
      {current === "RATIO" ? <Ratios /> : null}
    </div>
  );
}

/* Futures curves */

function FuturesCurves({ refresh }: { refresh: boolean }) {
  const [root, setRoot] = useState("CL");
  const product =
    futuresProducts.find((item) => item.root === root) ?? futuresProducts[0];
  const chain = useMemo(() => contracts(product, 14), [product]);
  const { data, error, isLoading, mutate } = useQuotes(
    chain.map((contract) => contract.symbol),
    refresh,
  );
  const quotes = new Map(data?.quotes.map((quote) => [quote.symbol, quote]));
  const points = chain.flatMap((contract) => {
    const quote = quotes.get(contract.symbol);
    return quote ? [{ ...contract, price: quote.price, quote }] : [];
  });
  const front = points[0];
  const second = points[1];
  const last = points.at(-1);
  const sixth = points[Math.min(5, points.length - 1)];
  const sectors = ["Energy", "Metals", "Agriculture"] as const;
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <select
          className="studio-select"
          aria-label="Contract"
          value={root}
          onChange={(event) => setRoot(event.target.value)}
        >
          {sectors.map((sector) => (
            <optgroup key={sector} label={sector}>
              {futuresProducts
                .filter((item) => item.sector === sector)
                .map((item) => (
                  <option key={item.root} value={item.root}>
                    {item.name}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      </div>
      {error ? (
        <Failure error={error} retry={() => void mutate()} />
      ) : isLoading && !data ? (
        <Loading message="Loading contracts" />
      ) : points.length < 2 ? (
        <Empty title="Not enough listed contracts quoted for a curve" />
      ) : (
        <>
          <section className="term-block">
            <h3>
              {product.name} <small className="muted">{product.unit}</small>
            </h3>
            <dl className="term-fields">
              <div>
                <dt>Shape</dt>
                <dd>
                  {last && front
                    ? last.price > front.price
                      ? "Contango"
                      : "Backwardation"
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>Front</dt>
                <dd>
                  {amount(front?.price)}{" "}
                  <small className="muted">{front?.label}</small>
                </dd>
              </div>
              <div>
                <dt>Front to next, annualised</dt>
                <dd>{front && second ? pct(rollYield(front, second)) : "—"}</dd>
              </div>
              <div>
                <dt>Front to {sixth?.label}</dt>
                <dd>
                  {front && sixth && sixth !== front
                    ? pct(sixth.price / front.price - 1)
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>Front to {last?.label}</dt>
                <dd>
                  {front && last ? pct(last.price / front.price - 1) : "—"}
                </dd>
              </div>
            </dl>
            <div className="quant-chart">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={points}
                  margin={{ top: 12, right: 12, left: 0, bottom: 0 }}
                >
                  <CartesianGrid stroke="var(--rule)" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={axisTick}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    width={56}
                    tick={axisTick}
                    domain={["auto", "auto"]}
                    tickFormatter={(value: number) => amount(value)}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    isAnimationActive={false}
                    contentStyle={tooltipStyle}
                    formatter={(value) =>
                      typeof value === "number" ? amount(value) : value
                    }
                  />
                  <Line
                    dataKey="price"
                    name="Settle"
                    stroke="var(--term-header)"
                    strokeWidth={2}
                    dot={{ r: 3 }}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>
          <div className="desk-table-wrap">
            <table className="data-table term-table">
              <thead>
                <tr>
                  <th>Contract</th>
                  <th>Ticker</th>
                  <th className="num">Last</th>
                  <th className="num">%Chg</th>
                  <th className="num">vs front</th>
                  <th className="num">Roll to next, ann.</th>
                </tr>
              </thead>
              <tbody>
                {points.map((point, index) => {
                  const next = points[index + 1];
                  return (
                    <tr key={point.symbol}>
                      <th>{point.label}</th>
                      <td className="security-code">{point.symbol}</td>
                      <td className="num">{amount(point.price)}</td>
                      <td className={`num ${tone(point.quote.percent)}`}>
                        {point.quote.percent == null
                          ? "—"
                          : `${point.quote.percent.toFixed(2)}%`}
                      </td>
                      <td className="num">
                        {front && index > 0
                          ? pct(point.price / front.price - 1)
                          : "—"}
                      </td>
                      <td className="num">
                        {next ? pct(rollYield(point, next)) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="term-source">
            Individual contract months via Yahoo Finance, exchange-delayed. Roll
            yield is positive in backwardation, where a long position rolls into
            a cheaper contract.
          </p>
        </>
      )}
    </div>
  );
}

/* CFTC positioning */

function IndexBar({ value }: { value: number | null }) {
  if (value == null) return <span className="muted">—</span>;
  return (
    <span className="range-bar" title={`${value.toFixed(0)} of 100`}>
      <i style={{ left: `${Math.min(100, Math.max(0, value))}%` }} />
    </span>
  );
}

export function CotTable({
  board,
  active,
  choose,
}: {
  board: CotBoard;
  active: string;
  choose: (code: string) => void;
}) {
  const headline = board.traders.find((t) => t.key === board.headline);
  const sectors = [...new Set(board.markets.map((m) => m.sector))];
  return (
    <div className="desk-table-wrap">
      <table className="data-table term-table">
        <thead>
          <tr>
            <th>Market</th>
            <th className="num">{headline?.label ?? "Net"} net</th>
            <th className="num">Week change</th>
            <th className="num">% of open interest</th>
            <th className="num">3-year range</th>
            <th className="num">Open interest</th>
          </tr>
        </thead>
        {sectors.map((sector) => (
          <tbody key={sector}>
            {sectors.length > 1 ? (
              <tr className="group-row">
                <th colSpan={6}>{sector}</th>
              </tr>
            ) : null}
            {board.markets
              .filter((market) => market.sector === sector)
              .map((market) => {
                const net = market.latest.net[board.headline] ?? 0;
                return (
                  <tr
                    key={market.code}
                    className={market.code === active ? "selected" : undefined}
                  >
                    <td>
                      <button
                        type="button"
                        className="security-link"
                        aria-pressed={market.code === active}
                        onClick={() => choose(market.code)}
                      >
                        {market.name}
                      </button>
                    </td>
                    <td className={`num ${tone(net)}`}>
                      {net > 0 ? "+" : ""}
                      {compact(net)}
                    </td>
                    <td className={`num ${tone(market.weekChange)}`}>
                      {market.weekChange == null
                        ? "—"
                        : `${market.weekChange > 0 ? "+" : ""}${compact(market.weekChange)}`}
                    </td>
                    <td className="num">{pct(market.netShare)}</td>
                    <td className="num">
                      <IndexBar value={market.index} />
                    </td>
                    <td className="num">
                      {compact(market.latest.openInterest)}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

const traderColors = [
  "var(--term-header)",
  "var(--chart-3)",
  "var(--chart-5)",
  "var(--chart-4)",
];

export function CotChart({
  group,
  code,
  symbol,
}: {
  group: "commodities" | "treasuries";
  code: string;
  symbol: string | undefined;
}) {
  const history = useAlt<CotHistory>("cot.history", { group, code });
  const prices = useHistory(symbol ? [symbol] : [], 3, "1wk");
  const merged = useMemo(() => {
    const points = history.data?.data.points ?? [];
    const closes = prices.data?.series[0]?.points ?? [];
    return points.map((point) => {
      const time = Date.parse(`${point.date}T00:00:00Z`) / 1000;
      const close = closes.findLast((bar) => bar.time <= time + 4 * 86400);
      return { time, ...point.net, price: close?.close ?? null };
    });
  }, [history.data, prices.data]);
  return (
    <Gate state={history}>
      {(result) => (
        <section className="term-block">
          <h3>
            {result.data.name}{" "}
            <small className="muted">net contracts by trader, weekly</small>
          </h3>
          <div className="quant-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={merged}
                margin={{ top: 12, right: 0, left: 0, bottom: 0 }}
              >
                <CartesianGrid stroke="var(--rule)" vertical={false} />
                <XAxis
                  dataKey="time"
                  tick={axisTick}
                  minTickGap={50}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={monthYear}
                />
                <YAxis
                  yAxisId="net"
                  width={52}
                  tick={axisTick}
                  tickFormatter={(value: number) => compact(value)}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="price"
                  orientation="right"
                  width={68}
                  tick={axisTick}
                  domain={["auto", "auto"]}
                  tickFormatter={(value: number) => amount(value)}
                  axisLine={false}
                  tickLine={false}
                />
                <ReferenceLine yAxisId="net" y={0} stroke="var(--rule)" />
                <Tooltip
                  isAnimationActive={false}
                  contentStyle={tooltipStyle}
                  labelFormatter={(value) =>
                    typeof value === "number"
                      ? dateLabel(new Date(value * 1000).toISOString())
                      : String(value)
                  }
                  formatter={(value, name) =>
                    typeof value === "number"
                      ? [
                          name === "Price" ? amount(value) : compact(value),
                          name,
                        ]
                      : [value, name]
                  }
                />
                {result.data.traders.map((trader, index) => (
                  <Line
                    key={trader.key}
                    yAxisId="net"
                    dataKey={trader.key}
                    name={trader.label}
                    stroke={traderColors[index % traderColors.length]}
                    strokeWidth={index === 0 ? 1.8 : 1.1}
                    dot={false}
                    isAnimationActive={false}
                  />
                ))}
                {symbol ? (
                  <Line
                    yAxisId="price"
                    dataKey="price"
                    name="Price"
                    stroke="var(--foreground)"
                    strokeDasharray="4 3"
                    strokeWidth={1}
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                ) : null}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <ul className="quant-legend">
            {result.data.traders.map((trader, index) => (
              <li
                key={trader.key}
                style={{ color: traderColors[index % traderColors.length] }}
              >
                {trader.label}
              </li>
            ))}
            {symbol ? (
              <li style={{ color: "var(--foreground)" }}>
                {symbol} weekly close
              </li>
            ) : null}
          </ul>
        </section>
      )}
    </Gate>
  );
}

function Positioning({ select }: { select: (symbol: string) => void }) {
  const board = useAlt<CotBoard>(
    "cot.board",
    { group: "commodities" },
    60 * 60_000,
  );
  const [code, setCode] = useState("088691");
  return (
    <Gate state={board}>
      {(result) => {
        const market = result.data.markets.find((m) => m.code === code);
        return (
          <div className="term-stack">
            <CotChart group="commodities" code={code} symbol={market?.symbol} />
            {market ? (
              <p className="term-source">
                <button
                  type="button"
                  className="security-link"
                  onClick={() => select(market.symbol)}
                >
                  Open {market.symbol}
                </button>
              </p>
            ) : null}
            <CotTable board={result.data} active={code} choose={setCode} />
            <Provenance
              result={result}
              detail="positions as of Tuesday, released Friday; the 3-year range places managed money's net between its low and high"
            />
          </div>
        );
      }}
    </Gate>
  );
}

/* Spreads and ratios */

type Ratio = {
  key: string;
  label: string;
  unit: string;
  symbols: string[];
  compute: (closes: Record<string, number>) => number | null;
};

const ratios: Ratio[] = [
  {
    key: "gold-silver",
    label: "Gold / silver",
    unit: "oz of silver per oz of gold",
    symbols: ["GC=F", "SI=F"],
    compute: (c) => (c["SI=F"] ? c["GC=F"] / c["SI=F"] : null),
  },
  {
    key: "copper-gold",
    label: "Copper / gold × 1000",
    unit: "growth versus haven",
    symbols: ["HG=F", "GC=F"],
    compute: (c) => (c["GC=F"] ? (c["HG=F"] / c["GC=F"]) * 1000 : null),
  },
  {
    key: "gold-oil",
    label: "Gold / WTI",
    unit: "barrels per ounce",
    symbols: ["GC=F", "CL=F"],
    compute: (c) => (c["CL=F"] > 0 ? c["GC=F"] / c["CL=F"] : null),
  },
  {
    key: "brent-wti",
    label: "Brent − WTI",
    unit: "USD/bbl",
    symbols: ["BZ=F", "CL=F"],
    compute: (c) => c["BZ=F"] - c["CL=F"],
  },
  {
    key: "crack",
    label: "3-2-1 crack spread",
    unit: "USD/bbl refining margin",
    symbols: ["CL=F", "RB=F", "HO=F"],
    compute: (c) => (2 * c["RB=F"] * 42 + c["HO=F"] * 42 - 3 * c["CL=F"]) / 3,
  },
  {
    key: "soy-corn",
    label: "Soybeans / corn",
    unit: "planting economics",
    symbols: ["ZS=F", "ZC=F"],
    compute: (c) => (c["ZC=F"] ? c["ZS=F"] / c["ZC=F"] : null),
  },
  {
    key: "platinum-gold",
    label: "Platinum / gold",
    unit: "ratio",
    symbols: ["PL=F", "GC=F"],
    compute: (c) => (c["GC=F"] ? c["PL=F"] / c["GC=F"] : null),
  },
];

const ratioSymbols = [...new Set(ratios.flatMap((ratio) => ratio.symbols))];

function Ratios() {
  const [years, setYears] = useState<"1" | "3" | "5">("3");
  const [active, setActive] = useState(ratios[0].key);
  const { data, error, isLoading, mutate } = useHistory(
    ratioSymbols,
    Number(years),
  );
  const series = useMemo(() => {
    const byDay = new Map<number, Record<string, number>>();
    for (const item of data?.series ?? [])
      for (const point of item.points) {
        const day = Math.floor(point.time / 86400);
        const row = byDay.get(day) ?? {};
        row[item.symbol] = point.close;
        byDay.set(day, row);
      }
    const days = [...byDay.keys()].sort((a, b) => a - b);
    return Object.fromEntries(
      ratios.map((ratio) => [
        ratio.key,
        days.flatMap((day) => {
          const closes = byDay.get(day) ?? {};
          if (!ratio.symbols.every((symbol) => closes[symbol] != null))
            return [];
          const value = ratio.compute(closes);
          return value == null || !Number.isFinite(value)
            ? []
            : [{ time: day * 86400, value }];
        }),
      ]),
    ) as Record<string, { time: number; value: number }[]>;
  }, [data]);
  if (error) return <Failure error={error} retry={() => void mutate()} />;
  if (isLoading && !data) return <Loading message="Loading history" />;
  const chosen = ratios.find((ratio) => ratio.key === active) ?? ratios[0];
  const points = series[chosen.key] ?? [];
  const stats = (values: { value: number }[]) => {
    if (!values.length) return null;
    const list = values.map((v) => v.value);
    const latest = list.at(-1) ?? 0;
    const sorted = [...list].sort((a, b) => a - b);
    const rank = sorted.findIndex((v) => v >= latest);
    return {
      latest,
      low: sorted[0],
      high: sorted.at(-1) ?? 0,
      mean: list.reduce((a, b) => a + b, 0) / list.length,
      percentile: (rank / Math.max(1, sorted.length - 1)) * 100,
    };
  };
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <Segment
          label="History"
          value={years}
          onChange={setYears}
          options={[
            ["1", "1Y"],
            ["3", "3Y"],
            ["5", "5Y"],
          ]}
        />
      </div>
      <section className="term-block">
        <h3>
          {chosen.label} <small className="muted">{chosen.unit}</small>
        </h3>
        <div className="quant-chart">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={points}
              margin={{ top: 12, right: 0, left: 0, bottom: 0 }}
            >
              <CartesianGrid stroke="var(--rule)" vertical={false} />
              <XAxis
                dataKey="time"
                tick={axisTick}
                minTickGap={50}
                axisLine={false}
                tickLine={false}
                tickFormatter={monthYear}
              />
              <YAxis
                orientation="right"
                width={48}
                tick={axisTick}
                domain={["auto", "auto"]}
                tickFormatter={(value: number) => amount(value)}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                isAnimationActive={false}
                contentStyle={tooltipStyle}
                labelFormatter={(value) =>
                  typeof value === "number"
                    ? dateLabel(new Date(value * 1000).toISOString())
                    : String(value)
                }
                formatter={(value) =>
                  typeof value === "number" ? amount(value) : value
                }
              />
              <Line
                dataKey="value"
                name={chosen.label}
                stroke="var(--term-header)"
                strokeWidth={1.5}
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </section>
      <div className="desk-table-wrap">
        <table className="data-table term-table">
          <thead>
            <tr>
              <th>Spread or ratio</th>
              <th className="num">Latest</th>
              <th className="num">{years}Y low</th>
              <th className="num">{years}Y high</th>
              <th className="num">{years}Y mean</th>
              <th className="num">Percentile</th>
            </tr>
          </thead>
          <tbody>
            {ratios.map((ratio) => {
              const s = stats(series[ratio.key] ?? []);
              return (
                <tr
                  key={ratio.key}
                  className={ratio.key === active ? "selected" : undefined}
                >
                  <td>
                    <button
                      type="button"
                      className="security-link"
                      aria-pressed={ratio.key === active}
                      onClick={() => setActive(ratio.key)}
                    >
                      {ratio.label}
                    </button>
                  </td>
                  <td className="num">{amount(s?.latest)}</td>
                  <td className="num">{amount(s?.low)}</td>
                  <td className="num">{amount(s?.high)}</td>
                  <td className="num">{amount(s?.mean)}</td>
                  <td className="num">
                    {s ? `${s.percentile.toFixed(0)}` : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="term-source">
        Continuous front-month futures, daily closes via Yahoo Finance. The
        crack spread converts gasoline and heating oil from gallons to barrels
        (42 gallons each).
      </p>
    </div>
  );
}
