"use client";

import { Download, Minus, Plus } from "lucide-react";
import { memo, type ReactNode, useMemo, useState } from "react";
import { z } from "zod";
import { Segment } from "@/components/alt/market";
import {
  AXIS_WIDTH,
  type ChartFrame,
  Crosshair,
  TIME_AXIS,
  TimeAxis,
  useSize,
  ValueAxis,
} from "@/components/chart/frame";
import { createHoverStore, useHover } from "@/components/chart/hover";
import { Overview } from "@/components/chart/overview";
import { useChartView } from "@/components/chart/use-chart-view";
import {
  barClocks,
  barDate,
  extent,
  linearTicks,
  logTicks,
  timeTicks,
} from "@/lib/chart-view";
import { downloadCsv } from "@/lib/export";
import { sma } from "@/lib/indicators";
import type { ChartPoint } from "@/lib/models";
import type { ContractHistory } from "@/lib/options-types";
import { amount, compact, tone } from "@/lib/utils";
import { aggregateVolume, localDates, periodStart } from "@/lib/volume";
import { count, fixed, money, vol, points as volPoints } from "./parts";

type Day = ContractHistory["points"][number];

const lines = {
  price: { label: "Price", color: "var(--foreground)", grow: 3 },
  iv: { label: "Implied volatility", color: "var(--term-header)", grow: 2.4 },
  spot: { label: "Underlying", color: "var(--chart-3)", grow: 1.6 },
  delta: { label: "Delta", color: "var(--chart-2)", grow: 1.4 },
} as const;
type Measure = keyof typeof lines;
const VOLUME_GROW = 2.4;
const AVERAGE = 20;
const CONTRACT_SIZE = 100;

const paneKeys = ["price", "iv", "volume", "spot", "delta"] as const;
type PaneKey = (typeof paneKeys)[number];
const paneNames: Record<PaneKey, string> = {
  price: "Price",
  iv: "IV",
  volume: "Volume",
  spot: "Underlying",
  delta: "Delta",
};

const settingsSchema = z.object({
  panes: z.array(z.enum(paneKeys)).min(1).catch(["price", "iv", "volume"]),
  period: z.enum(["day", "week", "month"]).catch("day"),
  unit: z.enum(["contracts", "premium"]).catch("contracts"),
  scale: z.enum(["linear", "log"]).catch("linear"),
});
type Settings = z.infer<typeof settingsSchema>;
const SETTINGS_KEY = "stockwatcher:contract-chart";

function readSettings(): Settings {
  try {
    return settingsSchema.parse(
      JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? "{}"),
    );
  } catch {
    return settingsSchema.parse({});
  }
}

const ranges = [
  ["1M", 21],
  ["3M", 63],
  ["6M", 126],
] as const;

const measureFormat = (measure: Measure, value: number | null | undefined) =>
  measure === "iv"
    ? vol(value)
    : measure === "delta"
      ? fixed(value)
      : amount(value);

/** Joins the days that have a reading, so one without a trade is no gap. */
function joinedPath(
  days: Day[],
  measure: Measure,
  { window, slot }: ChartFrame,
  toY: (value: number) => number,
) {
  let path = "";
  const last = Math.min(days.length, window.to + 1);
  for (let i = Math.max(0, window.from - 1); i < last; i++) {
    const value = days[i][measure];
    if (value == null) continue;
    path += `${path ? "L" : "M"}${((i - window.from + 0.5) * slot).toFixed(1)} ${toY(value).toFixed(1)}`;
  }
  return path;
}

function Pane({
  grow,
  legend,
  children,
  after,
}: {
  grow: number;
  legend: ReactNode;
  children: (height: number) => ReactNode;
  after?: ReactNode;
}) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  return (
    <div className="oc-pane" style={{ flexGrow: grow }}>
      <div className="oc-legend">{legend}</div>
      <div className="chart-canvas" ref={ref}>
        {width > 0 && height > 0 ? (
          <svg className="chart-surface" width={width} height={height}>
            {children(height)}
          </svg>
        ) : null}
      </div>
      {after}
    </div>
  );
}

const LEGEND = 22;

const LineBody = memo(function LineBody({
  days,
  measure,
  frame,
  height,
  showTime,
}: {
  days: Day[];
  measure: Measure;
  frame: ChartFrame;
  height: number;
  showTime: boolean;
}) {
  const { window, width } = frame;
  const plot = height - (showTime ? TIME_AXIS : 0);
  const shown = days.slice(window.from, window.to).map((day) => day[measure]);
  const found = extent(shown);
  if (!found || plot <= LEGEND)
    return showTime ? <TimeAxis frame={frame} y={plot} /> : null;
  const pad = (found.high - found.low || Math.abs(found.high) || 1) * 0.06;
  const low = found.low - pad;
  const high = found.high + pad;
  const toY = (value: number) =>
    LEGEND + ((high - value) / (high - low)) * (plot - LEGEND - 2);
  const latest = shown.findLast((value) => value != null) ?? null;
  const tag = latest == null ? null : toY(latest);
  const { color } = lines[measure];
  return (
    <>
      <ValueAxis
        frame={frame}
        ticks={linearTicks(low, high, Math.max(2, Math.floor(plot / 48)))}
        toY={toY}
        avoid={tag}
        format={(value) => measureFormat(measure, value)}
      />
      <svg x={0} y={0} width={width} height={plot} overflow="hidden">
        <path
          d={joinedPath(days, measure, frame, toY)}
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinejoin="round"
        />
      </svg>
      {tag == null ? null : (
        <>
          <line
            x1={0}
            x2={width}
            y1={tag}
            y2={tag}
            stroke="var(--strong-border)"
            strokeDasharray="2 3"
          />
          <rect
            x={width + 2}
            y={tag - 8}
            width={AXIS_WIDTH - 4}
            height={16}
            fill={color}
          />
          <text className="oc-tag" x={width + 8} y={tag + 4}>
            {measureFormat(measure, latest)}
          </text>
        </>
      )}
      {showTime ? <TimeAxis frame={frame} y={plot} /> : null}
    </>
  );
});

function LineLegend({
  days,
  measure,
  frame,
}: {
  days: Day[];
  measure: Measure;
  frame: ChartFrame;
}) {
  const hovered = useHover(frame.hover);
  const index = Math.min(hovered ?? frame.window.to - 1, days.length - 1);
  const value = days[index]?.[measure];
  const shown = extent(
    days.slice(frame.window.from, frame.window.to).map((day) => day[measure]),
  );
  return (
    <>
      <strong>{lines[measure].label}</strong>
      <span style={{ color: lines[measure].color }}>
        {measureFormat(measure, value)}
      </span>
      {shown ? (
        <span>
          Range {measureFormat(measure, shown.low)} –{" "}
          {measureFormat(measure, shown.high)}
        </span>
      ) : null}
    </>
  );
}

/** One column: a session, or every session of a week or month. */
type Column = {
  from: number;
  to: number;
  label: string;
  value: number | null;
  up: boolean;
  /** Against the average of the columns before it. */
  relative: number | null;
  average: number | null;
};

function columnsOf(
  points: ChartPoint[],
  period: Settings["period"],
  label: (index: number) => string,
): Column[] {
  const groups: Omit<Column, "average" | "relative">[] = [];
  if (period === "day")
    points.forEach((point, i) => {
      groups.push({
        from: i,
        to: i,
        label: label(i),
        value: point.volume,
        up: point.close >= (points[i - 1]?.close ?? point.close),
      });
    });
  else {
    const rows = new Map(
      aggregateVolume(points, period, { timeZone: "UTC" }).map((row) => [
        row.key,
        row,
      ]),
    );
    const dateOf = localDates("UTC");
    let open = "";
    points.forEach((point, i) => {
      const key = periodStart(dateOf(point.time), period);
      const current = groups.at(-1);
      if (key === open && current) {
        current.to = i;
        return;
      }
      open = key;
      const row = rows.get(key);
      groups.push({
        from: i,
        to: i,
        label: row?.label ?? key,
        value: row?.volume ?? null,
        up: (row?.priceChange ?? 0) >= 0,
      });
    });
  }
  const averages = sma(
    groups.map((group) => group.value),
    AVERAGE,
  );
  return groups.map((group, i) => {
    const before = averages[i - 1] ?? null;
    return {
      ...group,
      average: averages[i] ?? null,
      relative: before && group.value != null ? group.value / before : null,
    };
  });
}

/** Columns fill their slot, less a gap once there is room for one. */
function columnBox(column: Column, { window, slot }: ChartFrame) {
  const x = Math.round((column.from - window.from) * slot);
  const right = Math.round((column.to + 1 - window.from) * slot);
  const gap = right - x > 10 ? 2 : right - x > 2 ? 1 : 0;
  return { x, width: Math.max(1, right - x - gap) };
}

function volumeScale(
  columns: Column[],
  { window }: ChartFrame,
  plot: number,
  scale: Settings["scale"],
) {
  const visible = columns.filter(
    (column) => column.to >= window.from && column.from < window.to,
  );
  const high =
    extent(visible.flatMap((column) => [column.value, column.average]))?.high ??
    0;
  const room = Math.max(1, plot - LEGEND - 4);
  const share = (value: number) =>
    scale === "log"
      ? Math.log10(1 + value) / Math.log10(1 + Math.max(1, high))
      : value / (high || 1);
  return { visible, high, toY: (value: number) => plot - share(value) * room };
}

const VolumeBody = memo(function VolumeBody({
  columns,
  frame,
  height,
  showTime,
  settings,
  format,
}: {
  columns: Column[];
  frame: ChartFrame;
  height: number;
  showTime: boolean;
  settings: Settings;
  format: (value: number) => string;
}) {
  const plot = height - (showTime ? TIME_AXIS : 0);
  const { visible, high, toY } = volumeScale(
    columns,
    frame,
    plot,
    settings.scale,
  );
  const wanted = Math.max(2, Math.floor(plot / 48));
  const ticks = !high
    ? []
    : (settings.scale === "log"
        ? logTicks(1, high, wanted)
        : linearTicks(0, high, wanted)
      ).filter((tick) => tick > 0);
  const average = visible
    .flatMap((column) => {
      if (column.average == null) return [];
      const { x, width } = columnBox(column, frame);
      return [
        `${(x + width / 2).toFixed(1)} ${toY(column.average).toFixed(1)}`,
      ];
    })
    .join("L");
  return (
    <>
      <ValueAxis frame={frame} ticks={ticks} toY={toY} format={format} />
      <svg x={0} y={0} width={frame.width} height={plot} overflow="hidden">
        <g fillOpacity={0.6} shapeRendering="crispEdges">
          {visible.map((column) => {
            if (!column.value) return null;
            const y = Math.round(toY(column.value));
            return (
              <rect
                key={column.from}
                {...columnBox(column, frame)}
                y={y}
                height={Math.max(1, plot - y)}
                fill={column.up ? "var(--gain)" : "var(--loss)"}
              />
            );
          })}
        </g>
        {average ? (
          <path
            d={`M${average}`}
            fill="none"
            stroke="var(--foreground)"
            strokeOpacity={0.7}
            strokeWidth={1.3}
          />
        ) : null}
      </svg>
      {showTime ? <TimeAxis frame={frame} y={plot} /> : null}
    </>
  );
});

const columnAt = (columns: Column[], index: number | null) =>
  index == null
    ? undefined
    : columns.find((column) => index >= column.from && index <= column.to);

function ColumnHighlight({
  columns,
  frame,
  height,
  showTime,
  settings,
}: {
  columns: Column[];
  frame: ChartFrame;
  height: number;
  showTime: boolean;
  settings: Settings;
}) {
  const column = columnAt(columns, useHover(frame.hover));
  if (!column) return null;
  const plot = height - (showTime ? TIME_AXIS : 0);
  const { toY } = volumeScale(columns, frame, plot, settings.scale);
  const place = columnBox(column, frame);
  const y = column.value ? Math.round(toY(column.value)) : plot;
  return (
    <svg x={0} y={0} width={frame.width} height={plot} overflow="hidden">
      <rect
        {...place}
        y={LEGEND}
        height={Math.max(0, plot - LEGEND)}
        fill="var(--foreground)"
        fillOpacity={0.09}
      />
      {column.value ? (
        <rect
          {...place}
          y={y}
          height={Math.max(1, plot - y)}
          fill={column.up ? "var(--gain)" : "var(--loss)"}
        />
      ) : null}
    </svg>
  );
}

function ColumnTip({
  columns,
  days,
  frame,
  period,
  currency,
}: {
  columns: Column[];
  days: Day[];
  frame: ChartFrame;
  period: Settings["period"];
  currency: string | null;
}) {
  const column = columnAt(columns, useHover(frame.hover));
  if (!column) return null;
  const inside = days.slice(column.from, column.to + 1);
  const last = inside.at(-1);
  if (!last) return null;
  const before = days[column.from - 1];
  const change = before?.price ? (last.price / before.price - 1) * 100 : null;
  const earlierIv = days
    .slice(0, column.from)
    .findLast((day) => day.iv != null)?.iv;
  const iv = inside.findLast((day) => day.iv != null)?.iv ?? null;
  const volume = inside.reduce((sum, day) => sum + (day.volume ?? 0), 0);
  const premium = inside.reduce(
    (sum, day) => sum + (day.volume ?? 0) * day.price * CONTRACT_SIZE,
    0,
  );
  const { x, width } = columnBox(column, frame);
  const flip = x + width / 2 > frame.width / 2;
  const rows: [string, ReactNode][] = [
    ["Volume", count(volume)],
    [
      `Against ${AVERAGE}-${period} average`,
      column.relative == null ? "—" : `${column.relative.toFixed(1)}×`,
    ],
    ["Premium", money(premium, currency)],
    [
      "Price",
      <>
        {amount(last.price)}
        {change == null ? null : (
          <span className={tone(change)}>
            {" "}
            {change > 0 ? "+" : ""}
            {change.toFixed(1)}%
          </span>
        )}
      </>,
    ],
    [
      "Implied volatility",
      iv != null && earlierIv != null
        ? `${vol(iv)} ${volPoints(iv - earlierIv)}`
        : vol(iv),
    ],
    ["Underlying", amount(last.spot)],
    ["Delta", fixed(last.delta)],
  ];
  return (
    <div
      className="oc-tip"
      style={
        flip
          ? { right: frame.width + AXIS_WIDTH - x + 10 }
          : { left: x + width + 10 }
      }
    >
      <strong>{column.label}</strong>
      <dl>
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function VolumeLegend({
  columns,
  frame,
  settings,
  format,
}: {
  columns: Column[];
  frame: ChartFrame;
  settings: Settings;
  format: (value: number) => string;
}) {
  const index = useHover(frame.hover) ?? frame.window.to - 1;
  const column = columnAt(columns, index);
  const show = (value: number | null | undefined) =>
    value == null ? "—" : format(value);
  return (
    <>
      <strong>
        {settings.unit === "premium" ? "Premium traded" : "Volume"}
      </strong>
      <span className="legend-value">{show(column?.value)}</span>
      <span>
        {AVERAGE}-{settings.period} average {show(column?.average)}
      </span>
    </>
  );
}

export function ContractChart({
  days,
  contract,
  currency,
}: {
  days: Day[];
  contract: string;
  currency: string | null;
}) {
  const [settings, setSettings] = useState(readSettings);
  const change = (next: Partial<Settings>) => {
    const merged = { ...settings, ...next };
    setSettings(merged);
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
    } catch {}
  };
  const [hover] = useState(createHoverStore);
  const [stack, { width: full }] = useSize<HTMLDivElement>();
  const width = Math.max(0, full - AXIS_WIDTH);
  const points = useMemo<ChartPoint[]>(
    () =>
      days.map(({ date, price, volume }) => ({
        time: Date.parse(date) / 1000,
        open: price,
        high: price,
        low: price,
        close: price,
        volume,
      })),
    [days],
  );
  const times = useMemo(() => points.map((point) => point.time), [points]);
  const clocks = useMemo(() => barClocks(times, "UTC"), [times]);
  const view = useChartView({
    stack,
    times,
    lead: 0,
    width,
    enabled: true,
    onHover: hover.set,
  });
  const { window: shown, slot } = view;
  const frame = useMemo<ChartFrame>(
    () => ({
      points,
      bars: points,
      rows: [],
      times,
      clocks,
      size: "1d",
      window: shown,
      width,
      slot,
      ticks: timeTicks(clocks, shown, slot),
      hover,
      crosshair: true,
      grid: true,
    }),
    [points, times, clocks, shown, width, slot, hover],
  );
  const { period, unit } = settings;
  const columns = useMemo(
    () =>
      columnsOf(
        unit === "premium"
          ? points.map((point) => ({
              ...point,
              volume:
                point.volume == null
                  ? null
                  : point.volume * point.close * CONTRACT_SIZE,
            }))
          : points,
        period,
        (index) => barDate(clocks[index], "1d"),
      ),
    [points, clocks, period, unit],
  );
  const format = unit === "premium" ? premiumFormat(currency) : compact;
  const panes = paneKeys.filter((key) => settings.panes.includes(key));
  const lastPane = panes.at(-1);
  const total = points.length;
  const bars = shown.to - shown.from;
  const span = `${barDate(clocks[shown.from], "1d")} – ${barDate(clocks[shown.to - 1], "1d")}`;
  return (
    <div className="oc-chart">
      <div className="oc-toolbar">
        <div className="seg" role="group" aria-label="Range">
          {ranges
            .filter(([, size]) => size < total)
            .map(([name, size]) => (
              <button
                key={name}
                type="button"
                aria-pressed={bars === size && shown.to === total}
                onClick={() => view.select(total - size, total)}
              >
                {name}
              </button>
            ))}
          <button
            type="button"
            aria-pressed={bars === total}
            onClick={view.showAll}
          >
            All
          </button>
        </div>
        <div className="seg" role="group" aria-label="Zoom">
          <button
            type="button"
            aria-label="Zoom in"
            title="Zoom in (+)"
            onClick={() => view.zoomBy(0.6)}
          >
            <Plus aria-hidden size={12} />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            title="Zoom out (-)"
            disabled={bars >= total}
            onClick={() => view.zoomBy(1 / 0.6)}
          >
            <Minus aria-hidden size={12} />
          </button>
        </div>
        <div className="oc-group" role="group" aria-label="Charts shown">
          {paneKeys.map((key) => {
            const on = settings.panes.includes(key);
            return (
              <button
                key={key}
                type="button"
                className="chip"
                aria-pressed={on}
                disabled={on && settings.panes.length === 1}
                onClick={() =>
                  change({
                    panes: on
                      ? settings.panes.filter((pane) => pane !== key)
                      : [...settings.panes, key],
                  })
                }
              >
                {paneNames[key]}
              </button>
            );
          })}
        </div>
        {settings.panes.includes("volume") ? (
          <div className="oc-group">
            <Segment
              label="Volume per"
              value={period}
              onChange={(next) => change({ period: next })}
              options={[
                ["day", "Day"],
                ["week", "Week"],
                ["month", "Month"],
              ]}
            />
            <Segment
              label="Volume measured in"
              value={unit}
              onChange={(next) => change({ unit: next })}
              options={[
                ["contracts", "Contracts"],
                ["premium", "Premium"],
              ]}
            />
            <Segment
              label="Volume scale"
              value={settings.scale}
              onChange={(next) => change({ scale: next })}
              options={[
                ["linear", "Linear"],
                ["log", "Log"],
              ]}
            />
          </div>
        ) : null}
        <button
          type="button"
          className="chip oc-export"
          onClick={() => downloadCsv(days, contract)}
        >
          <Download aria-hidden /> CSV
        </button>
      </div>
      <div
        ref={stack}
        className="price-chart-stack oc-stack"
        data-tool="cursor"
        data-zoomable
        role="group"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart takes the zoom and pan keys
        tabIndex={0}
        aria-label={`${contract}, ${bars} sessions, ${span}`}
        aria-keyshortcuts="+ - ArrowLeft ArrowRight Home End 0"
        {...view.handlers}
      >
        {width > 0
          ? panes.map((key) => {
              const showTime = key === lastPane;
              if (key === "volume")
                return (
                  <Pane
                    key={key}
                    grow={VOLUME_GROW}
                    legend={
                      <VolumeLegend
                        columns={columns}
                        frame={frame}
                        settings={settings}
                        format={format}
                      />
                    }
                    after={
                      <ColumnTip
                        columns={columns}
                        days={days}
                        frame={frame}
                        period={period}
                        currency={currency}
                      />
                    }
                  >
                    {(height) => (
                      <>
                        <VolumeBody
                          columns={columns}
                          frame={frame}
                          height={height}
                          showTime={showTime}
                          settings={settings}
                          format={format}
                        />
                        <ColumnHighlight
                          columns={columns}
                          frame={frame}
                          height={height}
                          showTime={showTime}
                          settings={settings}
                        />
                      </>
                    )}
                  </Pane>
                );
              return (
                <Pane
                  key={key}
                  grow={lines[key].grow}
                  legend={
                    <LineLegend days={days} measure={key} frame={frame} />
                  }
                >
                  {(height) => (
                    <>
                      <LineBody
                        days={days}
                        measure={key}
                        frame={frame}
                        height={height}
                        showTime={showTime}
                      />
                      <Crosshair
                        frame={frame}
                        top={0}
                        height={height - (showTime ? TIME_AXIS : 0)}
                      />
                    </>
                  )}
                </Pane>
              );
            })
          : null}
        {view.selection ? (
          <div
            className="chart-selection"
            style={{
              left: Math.min(...view.selection),
              width: Math.abs(view.selection[1] - view.selection[0]),
            }}
          />
        ) : null}
      </div>
      <Overview points={points} window={shown} onSelect={view.select} />
      <p className="oc-span" role="status">
        {span} · {count(bars)} sessions
      </p>
    </div>
  );
}

const premiumFormat = (currency: string | null) => (value: number) =>
  money(value, currency);
