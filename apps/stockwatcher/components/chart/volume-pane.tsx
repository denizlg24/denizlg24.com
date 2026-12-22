"use client";

import { memo, useMemo } from "react";
import { barMinutes, isIntraday } from "@/lib/chart-interval";
import {
  extent,
  histogramPaths,
  linearTicks,
  linePath,
} from "@/lib/chart-view";
import { relativeVolume, sma } from "@/lib/indicators";
import {
  type ChartPoint,
  type VolumePanePeriod,
  volumePanePeriods,
} from "@/lib/models";
import { compact, percent, tone } from "@/lib/utils";
import {
  aggregateVolume,
  hasVolume,
  localDates,
  periodStart,
  type VolumeRow,
} from "@/lib/volume";
import {
  type ChartFrame,
  Crosshair,
  TIME_AXIS,
  TimeAxis,
  useSize,
  ValueAxis,
} from "./frame";
import { useHover } from "./hover";

const periodMinutes: Record<VolumePanePeriod, number> = {
  bar: 0,
  day: 1440,
  week: 10_080,
  month: 43_200,
  quarter: 129_600,
  year: 525_600,
};
const periodNames: Record<VolumePanePeriod, string> = {
  bar: "Bar",
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
};
const AVERAGE = 20;

type Unit = {
  /** First and last bar index it spans, inclusive. */
  from: number;
  to: number;
  volume: number | null;
  average: number | null;
  relative: number | null;
  up: boolean;
  row?: VolumeRow;
};

function withAverages(
  units: Omit<Unit, "average" | "relative">[],
  history: (number | null)[],
): Unit[] {
  const average = sma(history, AVERAGE);
  const relative = relativeVolume(history, AVERAGE);
  const skip = history.length - units.length;
  return units.map((unit, i) => ({
    ...unit,
    average: average[skip + i],
    relative: relative[skip + i],
  }));
}

/**
 * Volume totalled per calendar period and laid under the bars it covers.
 * Intraday charts take the totals from `daily` bars: a sum of intraday bars
 * leaves out the auctions and starts where the loaded history does.
 */
function periodUnits(
  points: ChartPoint[],
  daily: ChartPoint[] | undefined,
  intraday: boolean,
  period: Exclude<VolumePanePeriod, "bar">,
  timeZone: string | undefined,
  sessionClosed: boolean,
): Unit[] {
  const rows = aggregateVolume(
    intraday && daily?.length ? daily : points,
    period,
    { timeZone, sessionClosed },
  );
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const dateOf = localDates(timeZone);
  const units: Omit<Unit, "average" | "relative">[] = [];
  let open = "";
  points.forEach((point, index) => {
    const key = periodStart(dateOf(point.time), period);
    if (key === open) {
      units[units.length - 1].to = index;
      return;
    }
    open = key;
    const row = byKey.get(key);
    units.push({
      from: index,
      to: index,
      volume: row?.volume ?? null,
      up: (row?.priceChange ?? 0) >= 0,
      row,
    });
  });
  const last = open ? rows.findIndex((row) => row.key === open) : -1;
  const history = rows.slice(0, last + 1).map((row) => row.volume);
  return history.length >= units.length
    ? withAverages(units, history)
    : withAverages(
        units,
        units.map((unit) => unit.volume),
      );
}

const Body = memo(function Body({
  frame,
  units,
  bar,
  height,
  showTime,
}: {
  frame: ChartFrame;
  units: Unit[];
  bar: boolean;
  height: number;
  showTime: boolean;
}) {
  const { window, slot, width } = frame;
  const visible = units.filter(
    (unit) => unit.to >= window.from && unit.from < window.to,
  );
  const plot = height - (showTime ? TIME_AXIS : 0);
  const high =
    extent(visible.flatMap((unit) => [unit.volume, unit.average]))?.high ?? 0;
  const top = 25;
  const toY = (value: number) =>
    plot - (value / (high || 1)) * Math.max(1, plot - top);
  const left = (index: number) => (index - window.from) * slot;
  const bars = bar
    ? histogramPaths(
        (i) => units[i]?.volume ?? null,
        (i) => units[i]?.up ?? true,
        window,
        slot,
        toY,
      )
    : null;
  return (
    <>
      <ValueAxis
        frame={frame}
        ticks={high ? linearTicks(0, high, 2).filter((tick) => tick > 0) : []}
        toY={toY}
        format={compact}
      />
      <svg x={0} y={0} width={width} height={plot} overflow="hidden">
        {bars ? (
          <g fillOpacity={0.5} shapeRendering="crispEdges">
            <path d={bars.up} fill="var(--gain)" />
            <path d={bars.down} fill="var(--loss)" />
          </g>
        ) : (
          visible.map((unit) => {
            if (!unit.volume) return null;
            const x = Math.round(left(unit.from));
            const right = Math.round(left(unit.to + 1));
            const gap = right - x > 8 ? 2 : right - x > 2 ? 1 : 0;
            const y = Math.round(toY(unit.volume));
            // Label the part on screen, not a centre that may be off it.
            const shownFrom = Math.max(0, x);
            const shown = Math.min(width, right) - shownFrom;
            return (
              <g key={unit.from}>
                <rect
                  x={x}
                  y={y}
                  width={Math.max(1, right - x - gap)}
                  height={Math.max(1, plot - y)}
                  fill={unit.up ? "var(--gain)" : "var(--loss)"}
                  fillOpacity={unit.row?.partial ? 0.2 : 0.42}
                />
                {shown > 44 ? (
                  <text
                    className="volume-total"
                    x={shownFrom + shown / 2}
                    y={plot - 5}
                    textAnchor="middle"
                  >
                    {compact(unit.volume)}
                    {shown > 104 && unit.row?.change != null
                      ? ` ${unit.row.change > 0 ? "+" : ""}${unit.row.change.toFixed(0)}%`
                      : ""}
                    {shown > 150 && unit.row?.partial ? " so far" : ""}
                  </text>
                ) : null}
              </g>
            );
          })
        )}
        <path
          d={
            bar
              ? linePath(
                  (i) => units[i]?.average ?? null,
                  window,
                  units.length,
                  slot,
                  toY,
                )
              : visible
                  .map((unit) =>
                    unit.average == null
                      ? ""
                      : `M${left(unit.from).toFixed(1)} ${toY(unit.average).toFixed(1)}H${left(unit.to + 1).toFixed(1)}`,
                  )
                  .join("")
          }
          fill="none"
          stroke="var(--chart-3)"
          strokeWidth={1.3}
        />
      </svg>
      {showTime ? <TimeAxis frame={frame} y={plot} /> : null}
    </>
  );
});

function Legend({
  frame,
  units,
  period,
}: {
  frame: ChartFrame;
  units: Unit[];
  period: VolumePanePeriod;
}) {
  const index = useHover(frame.hover) ?? frame.window.to - 1;
  const unit =
    period === "bar"
      ? units[index]
      : units.findLast((item) => item.from <= index);
  return (
    <>
      <span className="legend-value">
        {unit?.row ? `${unit.row.label} ` : ""}
        {compact(unit?.volume)}
        {unit?.row?.partial ? " so far" : ""}
      </span>
      {unit?.row?.change != null ? (
        <span
          className={tone(unit.row.change)}
          title={
            unit.row.partial
              ? "Completed sessions against the same number of sessions at the start of the period before"
              : "Against the period before"
          }
        >
          {percent(unit.row.change)}
        </span>
      ) : null}
      <span style={{ color: "var(--chart-3)" }}>
        Avg {AVERAGE} {compact(unit?.average)}
      </span>
      <span title={`Volume against the average of the ${AVERAGE} before it`}>
        RVOL{" "}
        {unit?.relative == null || unit.row?.partial
          ? "—"
          : `${unit.relative.toFixed(2)}×`}
      </span>
    </>
  );
}

export function VolumePane({
  frame,
  daily,
  timeZone,
  sessionClosed,
  period: chosen,
  onPeriod,
  showTime,
}: {
  frame: ChartFrame;
  daily?: ChartPoint[];
  timeZone?: string;
  sessionClosed: boolean;
  period: VolumePanePeriod;
  onPeriod?: (period: VolumePanePeriod) => void;
  showTime: boolean;
}) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const { points, size } = frame;
  const allowed = (period: VolumePanePeriod) =>
    period === "bar" || periodMinutes[period] > barMinutes[size];
  // A saved period the bar size already exceeds falls back to bars.
  const period = allowed(chosen) ? chosen : "bar";
  const intraday = isIntraday(size);
  const units = useMemo<Unit[]>(() => {
    if (period !== "bar")
      return periodUnits(
        points,
        daily,
        intraday,
        period,
        timeZone,
        sessionClosed,
      );
    return withAverages(
      points.map((point, i) => ({
        from: i,
        to: i,
        volume: point.volume,
        up: point.close >= (points[i - 1]?.close ?? point.open),
      })),
      points.map((point) => point.volume),
    );
  }, [points, daily, intraday, period, timeZone, sessionClosed]);
  return (
    <div className="study-pane volume-pane" data-last={showTime || undefined}>
      <div className="study-legend">
        <strong>Vol</strong>
        {onPeriod ? (
          <select
            className="volume-period"
            aria-label="Total volume by"
            value={period}
            onChange={(event) => {
              const next = volumePanePeriods.find(
                (item) => item === event.target.value,
              );
              if (next) onPeriod(next);
            }}
          >
            {volumePanePeriods.map((item) => (
              <option key={item} value={item} disabled={!allowed(item)}>
                {item === "bar" ? `Bar (${size})` : periodNames[item]}
              </option>
            ))}
          </select>
        ) : null}
        <Legend frame={frame} units={units} period={period} />
      </div>
      <div className="chart-canvas" ref={ref}>
        {width > 0 && height > 0 ? (
          <svg className="chart-surface" width={width} height={height}>
            <Body
              frame={frame}
              units={units}
              bar={period === "bar"}
              height={height}
              showTime={showTime}
            />
            <Crosshair
              frame={frame}
              top={0}
              height={height - (showTime ? TIME_AXIS : 0)}
            />
          </svg>
        ) : null}
      </div>
      {hasVolume(points) ? null : (
        <p className="study-empty">No volume reported for this instrument</p>
      )}
    </div>
  );
}
