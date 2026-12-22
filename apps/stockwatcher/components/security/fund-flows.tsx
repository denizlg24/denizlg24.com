"use client";

import { type ReactNode, useMemo, useState } from "react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  dateLabel,
  Provenance,
  Segment,
  Tip,
  useAlt,
} from "@/components/alt/market";
import { Empty, Failure, Loading } from "@/components/shared";
import type { EtfFlows } from "@/lib/alt/market/finviz-types";
import { downloadCsv } from "@/lib/export";
import {
  assetsBefore,
  dailyFlows,
  type FlowRange,
  type FlowUnit,
  flowHeadlines,
  flowRanges,
  flowUnitLabels,
  flowUnits,
  monthlyFlows,
  rangeStart,
} from "@/lib/fund-flows";
import { amount, compact, percent, tone } from "@/lib/utils";
import { axisTick, useHistory } from "./quant";

const monthFormat = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const monthLabel = (month: string) =>
  monthFormat.format(new Date(`${month}-15T00:00:00Z`));
const signedCompact = (value: number | null | undefined) =>
  value == null ? "—" : `${value > 0 ? "+" : ""}${compact(value)}`;

/** A period key as a reader would write it: "24 Nov 2026", "Nov 2026", "Q3 2026". */
const periodLabel = (period: string) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(period)) return dateLabel(period);
  if (/^\d{4}-\d{2}$/.test(period)) return monthLabel(period);
  const quarter = /^(\d{4})-(Q\d)$/.exec(period);
  return quarter ? `${quarter[2]} ${quarter[1]}` : period;
};

const historyYears: Record<FlowRange, number> = {
  "1M": 1,
  "3M": 1,
  "6M": 1,
  YTD: 1,
  "1Y": 2,
  "3Y": 3,
  "5Y": 5,
  ALL: 20,
};

type Row = {
  period: string;
  end: string;
  net: number | null;
  inflow: number | null;
  outflow: number | null;
  cumulative: number | null;
  price: number | null;
};

const xAxis = (
  <XAxis
    dataKey="period"
    scale="band"
    tickFormatter={periodLabel}
    tick={axisTick}
    minTickGap={48}
    axisLine={false}
    tickLine={false}
  />
);
const yAxis = (format: (value: number) => string) => (
  <YAxis
    orientation="right"
    width={56}
    tick={axisTick}
    tickFormatter={format}
    domain={["auto", "auto"]}
    axisLine={false}
    tickLine={false}
  />
);

function Pane({
  title,
  rows,
  short,
  children,
}: {
  title: string;
  rows: Row[];
  short?: boolean;
  children: ReactNode;
}) {
  return (
    <figure className="flow-pane">
      <figcaption>{title}</figcaption>
      <div className={short ? "flow-chart-short" : "flow-chart"}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={rows}
            syncId="fund-flows"
            stackOffset="sign"
            margin={{ top: 4, right: 0, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            {children}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

function FlowCharts({
  rows,
  currency,
  gross,
  price,
}: {
  rows: Row[];
  currency: string;
  gross: boolean;
  price: { currency: string | null } | null;
}) {
  const bars = (key: "net" | "inflow" | "outflow", name: string) => (
    <Bar
      dataKey={key}
      name={name}
      stackId="flow"
      maxBarSize={24}
      isAnimationActive={false}
      fill={key === "outflow" ? "var(--loss)" : "var(--gain)"}
    >
      {key === "net"
        ? rows.map((row) => (
            <Cell
              key={row.period}
              fill={
                row.net != null && row.net < 0 ? "var(--loss)" : "var(--gain)"
              }
            />
          ))
        : null}
    </Bar>
  );
  return (
    <div className="flow-panes">
      <Pane
        title={
          gross
            ? `Sales above the line, redemptions below, ${currency}`
            : `Net flow, ${currency}`
        }
        rows={rows}
      >
        {xAxis}
        {yAxis(compact)}
        <ReferenceLine y={0} stroke="var(--strong-border)" />
        <Tooltip
          isAnimationActive={false}
          cursor={{ fill: "var(--muted)", opacity: 0.6 }}
          content={({ active, label }) => {
            const row = rows.find((item) => item.period === label);
            if (!active || !row) return null;
            return (
              <Tip>
                <b>{periodLabel(row.period)}</b>
                {gross ? (
                  <>
                    <span>In {signedCompact(row.inflow)}</span>
                    <span>Out {signedCompact(row.outflow)}</span>
                  </>
                ) : null}
                <span>Net {signedCompact(row.net)}</span>
                <span>Running total {signedCompact(row.cumulative)}</span>
                {price ? (
                  <span>
                    Price {amount(row.price)} {price.currency}
                  </span>
                ) : null}
              </Tip>
            );
          }}
        />
        {gross ? (
          <>
            {bars("inflow", "Sales")}
            {bars("outflow", "Redemptions")}
          </>
        ) : (
          bars("net", "Net flow")
        )}
      </Pane>
      <Pane title={`Running total of net flow, ${currency}`} rows={rows} short>
        {xAxis}
        {yAxis(compact)}
        <ReferenceLine y={0} stroke="var(--strong-border)" />
        <Tooltip
          isAnimationActive={false}
          content={() => null}
          cursor={{ stroke: "var(--strong-border)" }}
        />
        <Line
          dataKey="cumulative"
          stroke="var(--chart-3)"
          strokeWidth={1.8}
          dot={rows.length < 3}
          connectNulls
          isAnimationActive={false}
        />
      </Pane>
      {price ? (
        <Pane
          title={`Price, adjusted for dividends${price.currency ? `, ${price.currency}` : ""}`}
          rows={rows}
          short
        >
          {xAxis}
          {yAxis((value) => value.toFixed(0))}
          <Tooltip
            isAnimationActive={false}
            content={() => null}
            cursor={{ stroke: "var(--strong-border)" }}
          />
          <Line
            dataKey="price"
            stroke="var(--chart-2)"
            strokeWidth={1.8}
            dot={rows.length < 3}
            connectNulls
            isAnimationActive={false}
          />
        </Pane>
      ) : null}
    </div>
  );
}

function SharesChart({ data }: { data: EtfFlows }) {
  const rows = data.daily
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .map((day) => ({ period: day.date, shares: day.sharesOutstanding }));
  return (
    <section className="term-block">
      <h3>Shares outstanding</h3>
      <div className="flow-chart-short">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={rows}
            margin={{ top: 4, right: 0, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            {xAxis}
            {yAxis(compact)}
            <Tooltip
              isAnimationActive={false}
              content={({ active, label }) => {
                const row = rows.find((item) => item.period === label);
                return active && row ? (
                  <Tip>
                    <b>{dateLabel(row.period)}</b>
                    <span>{compact(row.shares)} shares</span>
                  </Tip>
                ) : null;
              }}
            />
            <Line
              dataKey="shares"
              stroke="var(--chart-3)"
              strokeWidth={1.8}
              dot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="term-source">
        Creations add shares and redemptions remove them. {data.dailySource}
      </p>
    </section>
  );
}

const MAX_ROWS = 60;

function FlowTable({
  data,
  source,
  unit,
  after,
}: {
  data: EtfFlows;
  source: "daily" | "monthly";
  unit: FlowUnit;
  after: string | null;
}) {
  const [all, setAll] = useState(false);
  const daily =
    source === "daily" ? dailyFlows(data.daily, unit, after).reverse() : [];
  const monthly =
    source === "monthly" && unit !== "day" && unit !== "week"
      ? monthlyFlows(
          data.monthly,
          unit,
          after,
          assetsBefore(data.daily),
        ).reverse()
      : [];
  const count = daily.length + monthly.length;
  const limit = all ? count : MAX_ROWS;
  return (
    <section className="term-block">
      <h3>By {flowUnitLabels[unit].toLowerCase()}</h3>
      <div className="desk-table-wrap flow-table">
        <table className="data-table term-table">
          {source === "daily" ? (
            <>
              <thead>
                <tr>
                  <th>Period</th>
                  <th className="num">Net flow</th>
                  <th className="num">% of assets</th>
                  <th className="num">Running total</th>
                  <th className="num">Net assets</th>
                  <th className="num">Shares out</th>
                  <th className="num">NAV</th>
                </tr>
              </thead>
              <tbody>
                {daily.slice(0, limit).map((row) => (
                  <tr key={row.period}>
                    <td>
                      {unit === "week"
                        ? `Week of ${periodLabel(row.period)}`
                        : periodLabel(row.period)}
                      {row.missing && row.flow != null ? (
                        <span className="beta-thin">
                          {" "}
                          {row.missing} days missing
                        </span>
                      ) : null}
                    </td>
                    <td className={`num ${tone(row.flow)}`}>
                      {signedCompact(row.flow)}
                    </td>
                    <td className="num">{percent(row.percentOfAssets)}</td>
                    <td className="num">{signedCompact(row.cumulative)}</td>
                    <td className="num">{compact(row.netAssets)}</td>
                    <td className="num">{compact(row.sharesOutstanding)}</td>
                    <td className="num">{amount(row.nav)}</td>
                  </tr>
                ))}
              </tbody>
            </>
          ) : (
            <>
              <thead>
                <tr>
                  <th>Period</th>
                  <th className="num">Inflow</th>
                  <th className="num">Outflow</th>
                  <th className="num">Reinvested</th>
                  <th className="num">Net</th>
                  <th
                    className="num"
                    title="Net flow over net assets at the start of the period, where a daily figure exists"
                  >
                    % of assets
                  </th>
                  <th className="num">Running total</th>
                </tr>
              </thead>
              <tbody>
                {monthly.slice(0, limit).map((row) => (
                  <tr key={row.period}>
                    <td>
                      {periodLabel(row.period)}
                      {unit !== "month" &&
                      row.months < (unit === "quarter" ? 3 : 12) ? (
                        <span className="beta-thin"> {row.months} months</span>
                      ) : null}
                    </td>
                    <td className="num">{compact(row.inflow)}</td>
                    <td className="num">{compact(row.outflow)}</td>
                    <td className="num">{compact(row.reinvested)}</td>
                    <td className={`num ${tone(row.net)}`}>
                      {signedCompact(row.net)}
                    </td>
                    <td className="num">{percent(row.percentOfAssets)}</td>
                    <td className="num">{signedCompact(row.cumulative)}</td>
                  </tr>
                ))}
              </tbody>
            </>
          )}
        </table>
      </div>
      {count > limit ? (
        <button
          type="button"
          className="beta-suggest"
          onClick={() => setAll(true)}
        >
          Show all {count}
        </button>
      ) : null}
    </section>
  );
}

function FlowStudio({ ticker, data }: { ticker: string; data: EtfFlows }) {
  const hasDaily = data.daily.some((day) => day.flow != null);
  const hasMonthly = data.monthly.length > 0;
  const [picked, setPicked] = useState<"daily" | "monthly">("daily");
  const source =
    (picked === "daily" && hasDaily) || !hasMonthly ? "daily" : "monthly";
  const [pickedUnit, setUnit] = useState<FlowUnit | null>(null);
  const units = flowUnits.filter(
    (unit) => source === "daily" || (unit !== "day" && unit !== "week"),
  );
  const unit =
    pickedUnit && units.includes(pickedUnit)
      ? pickedUnit
      : source === "daily"
        ? "day"
        : "month";
  const [range, setRange] = useState<FlowRange>("1Y");
  const [showPrice, setShowPrice] = useState(false);
  const prices = useHistory(showPrice ? [ticker] : [], historyYears[range]);
  const series = showPrice ? prices.data?.series[0] : undefined;

  const last =
    source === "daily"
      ? data.daily.reduce((max, day) => (day.date > max ? day.date : max), "")
      : `${data.monthly.reduce((max, row) => (row.month > max ? row.month : max), "")}-28`;
  const after = rangeStart(range, last);

  const rows = useMemo((): Row[] => {
    const closes = (series?.points ?? []).map((point) => ({
      date: new Date(point.time * 1000).toISOString().slice(0, 10),
      close: point.close,
    }));
    const priceAt = (end: string) =>
      closes.findLast((item) => item.date <= end)?.close ?? null;
    if (source === "daily")
      return dailyFlows(data.daily, unit, after).map((row) => ({
        period: row.period,
        end: row.end,
        net: row.flow,
        inflow: null,
        outflow: null,
        cumulative: row.cumulative,
        price: priceAt(row.end),
      }));
    if (unit === "day" || unit === "week") return [];
    return monthlyFlows(data.monthly, unit, after).map((row) => ({
      period: row.period,
      end: `${row.to}-31`,
      net: row.net,
      inflow: row.inflow,
      outflow: row.outflow == null ? null : -Math.abs(row.outflow),
      cumulative: row.cumulative,
      price: priceAt(`${row.to}-31`),
    }));
  }, [data, source, unit, after, series]);

  const headlines = flowHeadlines(data.daily, data.monthly);
  const lastDay = data.daily.toSorted((a, b) =>
    b.date.localeCompare(a.date),
  )[0];
  const exportRows = () => {
    if (source === "daily")
      downloadCsv(
        dailyFlows(data.daily, unit, after).map((row) => ({
          symbol: ticker,
          currency: data.currency,
          period: row.period,
          from: row.start,
          to: row.end,
          net_flow: row.flow,
          percent_of_assets: row.percentOfAssets,
          cumulative: row.cumulative,
          net_assets: row.netAssets,
          shares_outstanding: row.sharesOutstanding,
          nav: row.nav,
        })),
        `${ticker}-flows-${unit}`,
      );
    else if (unit !== "day" && unit !== "week")
      downloadCsv(
        monthlyFlows(data.monthly, unit, after, assetsBefore(data.daily)).map(
          (row) => ({
            symbol: ticker,
            currency: data.currency,
            period: row.period,
            from: row.from,
            to: row.to,
            inflow: row.inflow,
            outflow: row.outflow,
            reinvested: row.reinvested,
            net_flow: row.net,
            percent_of_assets: row.percentOfAssets,
            cumulative: row.cumulative,
          }),
        ),
        `${ticker}-reported-flows-${unit}`,
      );
  };

  return (
    <div className="term-stack">
      <p className="flow-fund">
        {[...new Set([data.fund, data.issuer])].filter(Boolean).join(", ")}
      </p>
      <dl className="flow-headlines">
        {headlines.map((item) => (
          <div key={item.window}>
            <dt>{item.window} net flow</dt>
            <dd className={tone(item.net)}>{signedCompact(item.net)}</dd>
            <small>
              {item.net == null
                ? "not published"
                : item.source === "monthly"
                  ? `to ${monthLabel(item.to ?? "")}`
                  : `${percent(item.percentOfAssets)} of assets`}
            </small>
          </div>
        ))}
        <div>
          <dt>Net assets</dt>
          <dd>{compact(data.netAssets ?? lastDay?.netAssets)}</dd>
          <small>{data.currency}</small>
        </div>
        <div>
          <dt>Shares out</dt>
          <dd>{compact(lastDay?.sharesOutstanding)}</dd>
          <small>{lastDay ? dateLabel(lastDay.date) : "not published"}</small>
        </div>
      </dl>
      <div className="term-toolbar">
        <div className="beta-controls">
          {hasDaily && hasMonthly ? (
            <Segment
              label="Flow data"
              value={source}
              options={[
                ["daily", "Daily net"],
                ["monthly", "In and out"],
              ]}
              onChange={setPicked}
            />
          ) : null}
          <Segment
            label="Group by"
            value={unit}
            options={units.map((key) => [key, flowUnitLabels[key]] as const)}
            onChange={setUnit}
          />
          <Segment
            label="Range"
            value={range}
            options={flowRanges.map(
              (key) => [key, key === "ALL" ? "All" : key] as const,
            )}
            onChange={setRange}
          />
        </div>
        <div className="row-actions">
          <button
            type="button"
            className="chip"
            aria-pressed={showPrice}
            onClick={() => setShowPrice(!showPrice)}
          >
            Price
          </button>
          <button
            type="button"
            className="chip"
            disabled={!rows.length}
            onClick={exportRows}
          >
            Export CSV
          </button>
        </div>
      </div>
      {showPrice && prices.error ? (
        <Failure error={prices.error} retry={() => void prices.mutate()} />
      ) : null}
      {rows.length ? (
        <FlowCharts
          rows={rows}
          currency={data.currency}
          gross={source === "monthly"}
          price={series ? { currency: series.currency } : null}
        />
      ) : (
        <Empty title="No flows in this range">Pick a longer range.</Empty>
      )}
      <p className="term-source">
        {source === "daily"
          ? `Change in shares outstanding × NAV: creations less redemptions. ${data.dailySource ?? ""}`
          : `Shares sold and redeemed as the fund reported them. ${data.monthlySource ?? "SEC Form N-PORT"}, public about 60 days after each quarter ends.`}
        {!hasDaily
          ? " This issuer publishes no daily share count, so there is no daily net flow."
          : ""}
      </p>
      {rows.length ? (
        <FlowTable
          key={`${source}-${unit}-${range}`}
          data={data}
          source={source}
          unit={unit}
          after={after}
        />
      ) : null}
      {data.daily.length > 1 ? <SharesChart data={data} /> : null}
    </div>
  );
}

export function FundFlows({ ticker }: { ticker: string }) {
  const state = useAlt<EtfFlows>("etf.flows", { symbol: ticker });
  const result = state.data?.data.symbol === ticker ? state.data : undefined;
  if (!result) {
    const status =
      state.error && "status" in state.error ? state.error.status : null;
    if (status === 404)
      return (
        <Empty title={`${ticker} is not a fund with published flows`}>
          Flows exist for US-listed ETFs that report to the SEC.
        </Empty>
      );
    if (state.error) return <Failure error={state.error} retry={state.retry} />;
    return <Loading message="Loading fund flows" />;
  }
  if (!result.data.daily.length && !result.data.monthly.length)
    return (
      <Empty title={`No flows published for ${ticker}`}>
        Neither the issuer nor the SEC has a flow figure for it.
      </Empty>
    );
  return (
    <>
      <FlowStudio key={ticker} ticker={ticker} data={result.data} />
      <Provenance result={result} />
    </>
  );
}
