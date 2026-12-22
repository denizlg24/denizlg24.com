"use client";

import { Download } from "lucide-react";
import { useMemo, useState } from "react";
import { useSize } from "@/components/chart/frame";
import { sessionEnded, useDailyBars } from "@/components/chart/use-daily";
import { Empty, Failure, Loading } from "@/components/shared";
import { rangeDays } from "@/lib/chart-interval";
import {
  barClocks,
  barGeometry,
  extent,
  histogramPaths,
  linearTicks,
  linePath,
  timeTicks,
} from "@/lib/chart-view";
import { downloadCsv } from "@/lib/export";
import { sma } from "@/lib/indicators";
import { type Range, rangeKeys } from "@/lib/universes";
import { compact, percent, tone } from "@/lib/utils";
import {
  aggregateVolume,
  hasVolume,
  type VolumePeriod,
  type VolumeRow,
  volumePeriods,
  volumeSummary,
} from "@/lib/volume";

const periodNames: Record<VolumePeriod, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
};
const adverbs: Record<VolumePeriod, string> = {
  day: "Daily",
  week: "Weekly",
  month: "Monthly",
  quarter: "Quarterly",
  year: "Yearly",
};
/** Periods in the average: a year of the shorter ones where 20 would be too long. */
const averaged: Record<VolumePeriod, number> = {
  day: 20,
  week: 20,
  month: 12,
  quarter: 4,
  year: 3,
};
/** Shortest range in which a period leaves a few bars to compare. */
const leastDays: Record<VolumePeriod, number> = {
  day: 28,
  week: 90,
  month: 180,
  quarter: 366,
  year: 731,
};
const ranges = rangeKeys.filter(
  (range) => !["1D", "5D", "YTD", "MAX"].includes(range),
);
const PAGE = 60;
const AXIS = 58;
type Basis = "change" | "yearChange";

export function VolumeAnalysis({ ticker }: { ticker: string }) {
  const [period, setPeriod] = useState<VolumePeriod>("month");
  const [range, setRange] = useState<Range>("5Y");
  const [basis, setBasis] = useState<Basis>("change");
  const [all, setAll] = useState(false);
  const { data, error, mutate, isLoading } = useDailyBars(ticker, range);
  const closed = sessionEnded(data?.quote);
  const options = useMemo(
    () => ({ timeZone: data?.timezone, sessionClosed: closed }),
    [data?.timezone, closed],
  );
  const rows = useMemo(() => {
    const points = data?.points ?? [];
    const start = points[data?.lead ?? 0]?.time ?? 0;
    const every = aggregateVolume(points, period, options);
    const average = sma(
      every.map((row) => row.volume),
      averaged[period],
    );
    return every
      .map((row, i) => ({ row, average: average[i] }))
      .filter(({ row }) => row.end >= start);
  }, [data, period, options]);
  const summary = useMemo(
    () => volumeSummary(data?.points ?? [], options),
    [data, options],
  );
  const change = (next: VolumePeriod) => {
    setPeriod(next);
    setAll(false);
    if (rangeDays(range) < leastDays[next])
      setRange(next === "year" ? "10Y" : "5Y");
  };
  if (error) return <Failure error={error} retry={() => void mutate()} />;
  if (data && !hasVolume(data.points))
    return (
      <Empty title="No volume reported">
        {data.source ?? "The source"} gives prices without volume for {ticker}.
      </Empty>
    );
  const listed = rows.map(({ row }) => row).toReversed();
  return (
    <div className="stack-layout">
      <div className="stat-row">
        {summary.map((item) => (
          <div className="figure" key={item.key}>
            <span className="figure-label">
              {item.key === "today"
                ? item.partial
                  ? "Today so far"
                  : "Last session"
                : `${item.key} average`}
            </span>
            <strong className="figure-value">{compact(item.average)}</strong>
            <span className="figure-sub">
              {item.partial ? (
                item.ofPrevious == null ? (
                  "Session in progress"
                ) : (
                  `${item.ofPrevious.toFixed(0)}% of the prior session`
                )
              ) : (
                <>
                  <span className={tone(item.change)}>
                    {percent(item.change)}
                  </span>{" "}
                  {item.sessions === 1
                    ? "vs prior session"
                    : `vs prior ${item.sessions} sessions`}
                </>
              )}
            </span>
          </div>
        ))}
      </div>
      <section className="section">
        <header className="section-head">
          <div>
            <h2>{adverbs[period]} volume</h2>
            <p>
              Shares traded per {period}, with the {averaged[period]}-{period}{" "}
              average
            </p>
          </div>
        </header>
        <div className="volu-controls">
          <div className="seg" role="group" aria-label="Total volume by">
            {volumePeriods.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={item === period}
                onClick={() => change(item)}
              >
                {periodNames[item]}
              </button>
            ))}
          </div>
          <div className="seg chart-ranges" role="group" aria-label="Period">
            {ranges.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={item === range}
                disabled={rangeDays(item) < leastDays[period]}
                title={
                  rangeDays(item) < leastDays[period]
                    ? `Too short to compare ${period}s`
                    : undefined
                }
                onClick={() => {
                  setRange(item);
                  setAll(false);
                }}
              >
                {item}
              </button>
            ))}
          </div>
          {period === "year" ? null : (
            <div
              className="seg"
              role="group"
              aria-label="Rate of change measured against"
            >
              <button
                type="button"
                aria-pressed={basis === "change"}
                onClick={() => setBasis("change")}
              >
                vs prior {period}
              </button>
              <button
                type="button"
                aria-pressed={basis === "yearChange"}
                onClick={() => setBasis("yearChange")}
              >
                vs year earlier
              </button>
            </div>
          )}
          <button
            type="button"
            className="chip"
            disabled={!listed.length}
            onClick={() =>
              downloadCsv(
                listed.map((row) => ({
                  period: row.key,
                  label: row.label,
                  partial: row.partial,
                  sessions: row.sessions,
                  volume: row.volume ?? "",
                  averageDaily: row.average ?? "",
                  changePercent: row.change ?? "",
                  yearChangePercent: row.yearChange ?? "",
                  upVolume: row.up,
                  downVolume: row.down,
                  priceChangePercent: row.priceChange ?? "",
                })),
                `${ticker}-volume-${period}-${range}`,
              )
            }
          >
            <Download size={13} aria-hidden /> CSV
          </button>
        </div>
        {isLoading ? (
          <Loading message="Loading volume history" />
        ) : (
          <VolumeChart
            rows={rows}
            basis={period === "year" ? "change" : basis}
            period={period}
          />
        )}
      </section>
      <section className="section">
        <header className="section-head">
          <div>
            <h2>By {period}</h2>
            <p>
              A {period} still running is compared over its completed sessions
              with the same number of sessions of the other {period}
            </p>
          </div>
        </header>
        <div className="volu-table">
          <table className="data-table">
            <thead>
              <tr>
                <th>{periodNames[period]}</th>
                <th className="num">Volume</th>
                {period === "day" ? null : (
                  <>
                    <th className="num">Avg per day</th>
                    <th className="num">Days</th>
                  </>
                )}
                <th className="num">vs prior</th>
                {period === "year" ? null : (
                  <th className="num">vs year earlier</th>
                )}
                <th className="num" title="Volume on days that closed higher">
                  Up volume
                </th>
                <th className="num">Price</th>
              </tr>
            </thead>
            <tbody>
              {(all ? listed : listed.slice(0, PAGE)).map((row) => (
                <PeriodRow key={row.key} row={row} period={period} />
              ))}
            </tbody>
          </table>
        </div>
        {listed.length > PAGE && !all ? (
          <button type="button" className="chip" onClick={() => setAll(true)}>
            Show all {listed.length}
          </button>
        ) : null}
        <footer className="section-foot">
          <span>
            Source: {data?.source ?? "Yahoo Finance"} daily volume, adjusted for
            splits
          </span>
          {summary[0]?.through ? (
            <span>Through {summary[0].through}</span>
          ) : null}
        </footer>
      </section>
    </div>
  );
}

function PeriodRow({ row, period }: { row: VolumeRow; period: VolumePeriod }) {
  const directed = row.up + row.down;
  const share = directed ? (row.up / directed) * 100 : null;
  return (
    <tr>
      <td>
        {row.label} {row.partial ? <span className="tag">So far</span> : null}
      </td>
      <td className="num">{compact(row.volume)}</td>
      {period === "day" ? null : (
        <>
          <td className="num">{compact(row.average)}</td>
          <td className="num">{row.sessions}</td>
        </>
      )}
      <td className={`num ${tone(row.change)}`}>{percent(row.change)}</td>
      {period === "year" ? null : (
        <td className={`num ${tone(row.yearChange)}`}>
          {percent(row.yearChange)}
        </td>
      )}
      <td
        className="num"
        title={`${compact(row.up)} up, ${compact(row.down)} down`}
      >
        {share == null ? (
          "—"
        ) : (
          <>
            {period === "day" ? null : (
              <span className="volu-split" aria-hidden>
                <i style={{ width: `${share}%` }} />
                <i />
              </span>
            )}
            {share.toFixed(0)}%
          </>
        )}
      </td>
      <td className={`num ${tone(row.priceChange)}`}>
        {percent(row.priceChange)}
      </td>
    </tr>
  );
}

function VolumeChart({
  rows,
  basis,
  period,
}: {
  rows: { row: VolumeRow; average: number | null }[];
  basis: Basis;
  period: VolumePeriod;
}) {
  const [ref, { width: full }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const width = Math.max(0, full - AXIS);
  const count = rows.length;
  const clocks = useMemo(
    () =>
      barClocks(
        rows.map(({ row }) => Date.parse(row.key) / 1000),
        "UTC",
      ),
    [rows],
  );
  if (!count) return <Empty title="No volume in this period" />;
  const window = { from: 0, to: count };
  const slot = Math.max(1, width) / count;
  const x = (index: number) => (index + 0.5) * slot;
  const active = rows[hover != null && hover < count ? hover : count - 1];

  const TOP = 260;
  const BOTTOM = 160;
  const most =
    extent(rows.flatMap(({ row, average }) => [row.volume, average]))?.high ??
    1;
  const volumeY = (value: number) =>
    TOP - 1 - (value / (most || 1)) * (TOP - 14);
  const drawn = (partial: boolean) =>
    histogramPaths(
      (i) => (rows[i].row.partial === partial ? rows[i].row.volume : null),
      (i) => (rows[i].row.priceChange ?? 0) >= 0,
      window,
      slot,
      volumeY,
      61,
    );
  const whole = drawn(false);
  const running = drawn(true);

  const changes = rows.map(({ row }) => row[basis]);
  const found = extent([0, ...changes]) ?? { low: -1, high: 1 };
  const span = found.high - found.low || 1;
  const plot = BOTTOM - 24;
  const changeY = (value: number) =>
    24 + ((found.high - value) / span) * (plot - 30);
  const ticks = timeTicks(clocks, window, slot);
  const { body } = barGeometry(slot);
  const cross =
    hover != null && hover < count ? (
      <rect
        className="chart-crosshair"
        x={Math.floor(x(hover))}
        y={0}
        width={1}
        height="100%"
      />
    ) : null;
  return (
    <>
      <dl className="chart-readout">
        <div className="readout-date">
          <dt className="sr-only">Period</dt>
          <dd>
            {active.row.label}
            {active.row.partial ? " so far" : ""}
          </dd>
        </div>
        <div>
          <dt>Volume</dt>
          <dd>{compact(active.row.volume)}</dd>
        </div>
        {period === "day" ? null : (
          <div>
            <dt>Avg per day</dt>
            <dd>{compact(active.row.average)}</dd>
          </div>
        )}
        <div>
          <dt style={{ color: "var(--chart-3)" }}>Avg {averaged[period]}</dt>
          <dd>{compact(active.average)}</dd>
        </div>
        <div>
          <dt>vs prior</dt>
          <dd className={tone(active.row.change)}>
            {percent(active.row.change)}
          </dd>
        </div>
        {period === "year" ? null : (
          <div>
            <dt>vs year earlier</dt>
            <dd className={tone(active.row.yearChange)}>
              {percent(active.row.yearChange)}
            </dd>
          </div>
        )}
      </dl>
      <div
        ref={ref}
        className="volu-chart"
        role="img"
        aria-label={`Volume and its rate of change, ${count} bars; the table below lists them`}
        onPointerMove={(event) => {
          const at =
            event.clientX - event.currentTarget.getBoundingClientRect().left;
          setHover(
            at >= 0 && at < width
              ? Math.min(count - 1, Math.floor(at / slot))
              : null,
          );
        }}
        onPointerLeave={() => setHover(null)}
      >
        <div className="volu-pane">
          {width > 0 ? (
            <svg className="chart-surface" width={full} height={TOP}>
              <Rules
                ticks={linearTicks(0, most, 4).filter((tick) => tick > 0)}
                toY={volumeY}
                width={width}
                format={compact}
              />
              <g shapeRendering="crispEdges">
                <path d={whole.up} fill="var(--gain)" fillOpacity={0.6} />
                <path d={whole.down} fill="var(--loss)" fillOpacity={0.6} />
                <path d={running.up} fill="var(--gain)" fillOpacity={0.25} />
                <path d={running.down} fill="var(--loss)" fillOpacity={0.25} />
              </g>
              <path
                d={linePath(
                  (i) => rows[i].average,
                  window,
                  count,
                  slot,
                  volumeY,
                )}
                fill="none"
                stroke="var(--chart-3)"
                strokeWidth={1.4}
              />
              {cross}
            </svg>
          ) : null}
        </div>
        <div className="volu-pane">
          <div className="study-legend">
            <strong>
              Rate of change, vs{" "}
              {basis === "change" ? `prior ${period}` : "year earlier"}
            </strong>
          </div>
          {width > 0 ? (
            <svg className="chart-surface" width={full} height={BOTTOM}>
              <Rules
                ticks={linearTicks(found.low, found.high, 4)}
                toY={changeY}
                width={width}
                format={(value) => `${value > 0 ? "+" : ""}${compact(value)}%`}
              />
              <line
                x1={0}
                x2={width}
                y1={changeY(0)}
                y2={changeY(0)}
                stroke="var(--strong-border)"
              />
              <path
                d={linePath((i) => changes[i], window, count, slot, changeY)}
                fill="none"
                stroke="var(--chart-2)"
                strokeWidth={1.5}
                strokeLinejoin="round"
              />
              {body > 5
                ? changes.map((value, i) =>
                    value == null ? null : (
                      <circle
                        key={rows[i].row.key}
                        cx={x(i)}
                        cy={changeY(value)}
                        r={2.4}
                        fill="var(--chart-2)"
                      />
                    ),
                  )
                : null}
              <g className="chart-axis">
                {ticks.map(({ index, label, major }) => (
                  <text
                    key={index}
                    x={Math.min(width - 14, Math.max(14, x(index)))}
                    y={BOTTOM - 7}
                    textAnchor="middle"
                    data-major={major || undefined}
                  >
                    {label}
                  </text>
                ))}
              </g>
              {cross}
            </svg>
          ) : null}
        </div>
      </div>
    </>
  );
}

function Rules({
  ticks,
  toY,
  width,
  format,
}: {
  ticks: number[];
  toY: (value: number) => number;
  width: number;
  format: (value: number) => string;
}) {
  return (
    <g className="chart-axis">
      {ticks.map((tick) => (
        <g key={tick}>
          <rect
            className="chart-grid"
            x={0}
            y={Math.round(toY(tick))}
            width={width}
            height={1}
          />
          <text x={width + 8} y={Math.max(9, toY(tick) + 4)}>
            {format(tick)}
          </text>
        </g>
      ))}
    </g>
  );
}
