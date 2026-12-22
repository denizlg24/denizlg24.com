"use client";

import { memo, type RefObject, useId, useMemo } from "react";
import type { Overlay } from "@/components/chart/study-specs";
import { isIntraday } from "@/lib/chart-interval";
import {
  barGeometry,
  candlePaths,
  extent,
  histogramPaths,
  linearTicks,
  linePath,
  logTicks,
} from "@/lib/chart-view";
import type {
  ChartAppearance,
  ChartScale,
  ChartStyle,
  CorporateEvent,
  Drawing,
} from "@/lib/models";
import { amount } from "@/lib/utils";
import { type DrawingFrame, DrawingLayer, type Tool } from "./drawing-layer";
import {
  AXIS_WIDTH,
  axisPrice,
  type ChartFrame,
  Crosshair,
  cell,
  TIME_AXIS,
  TimeAxis,
  useSize,
  ValueAxis,
} from "./frame";
import { useHover } from "./hover";

export type AlertLevel = { target: number; direction: "above" | "below" };
export type CompareLine = {
  symbol: string;
  color: string;
  /** Closes aligned to the chart's bars, in the symbol's own currency. */
  values: (number | null)[];
};
export type DrawingProps = {
  drawings: Drawing[];
  tool: Tool;
  color: string;
  symbol: string;
  onAdd: (drawing: Drawing) => void;
  onRemove: (id: string) => void;
  onAlert?: (price: number) => void;
  onNote: (points: { t: number; p: number }[]) => void;
  locatorRef: RefObject<((clientY: number) => number | null) | null>;
};

const candleStyles = new Set<ChartStyle>([
  "candles",
  "hollow",
  "bars",
  "heikin",
]);
export const isCandle = (style: ChartStyle) => candleStyles.has(style);

/** Bar an event happened in: the last one opening on or before it. */
export function eventIndex(points: { time: number }[], time: number) {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (points[middle].time <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

type Bounds = {
  low: number;
  high: number;
  ticks: number[];
  /** Distance between price labels, for their decimals. */
  step: number;
};

function PriceTag({
  y,
  x,
  text,
  fill,
}: {
  y: number;
  x: number;
  text: string;
  fill?: string;
}) {
  return (
    <g className="price-tag">
      <rect
        x={x + 2}
        y={Math.round(y) - 9}
        width={AXIS_WIDTH - 4}
        height={18}
        rx={2}
        style={fill ? { fill } : undefined}
      />
      <text x={x + 8} y={Math.round(y) + 4}>
        {text}
      </text>
    </g>
  );
}

const Marks = memo(function Marks({
  frame,
  style,
  overlays,
  compare,
  appearance,
  markers,
  toY,
  bounds,
  axisLabel,
  tagY,
  color,
  top,
  height,
  volumeStrip,
  extremes,
}: {
  frame: ChartFrame;
  style: ChartStyle;
  overlays: Overlay[];
  compare: { color: string; at: (index: number) => number | null }[];
  appearance: ChartAppearance;
  markers: { event: CorporateEvent; index: number }[];
  toY: (price: number) => number;
  bounds: Bounds;
  axisLabel: (value: number) => string;
  /** Height of the last-price tag, when shown. */
  tagY: number | null;
  color: string;
  top: number;
  height: number;
  volumeStrip: boolean;
  extremes: { high: number; low: number } | null;
}) {
  const gradient = useId().replaceAll(":", "");
  const { bars, points, rows, window, slot, width } = frame;
  const x = (index: number) => (index - window.from + 0.5) * slot;
  const { body } = barGeometry(slot);
  const total = bars.length;
  const line = (value: (index: number) => number | null) =>
    linePath(value, window, total, slot, toY);
  const candles = isCandle(style)
    ? candlePaths(
        bars,
        window,
        slot,
        toY,
        style === "bars" ? "bars" : style === "hollow" ? "hollow" : "candles",
      )
    : null;
  const close = candles ? "" : line((i) => bars[i].close);
  const bottom = top + height;
  const strip = volumeStrip
    ? histogramPaths(
        (i) => points[i].volume,
        () => true,
        window,
        slot,
        (() => {
          const most =
            extent(
              points.slice(window.from, window.to).map((bar) => bar.volume),
            )?.high ?? 1;
          return (value: number) =>
            bottom - (value / (most || 1)) * height * 0.2;
        })(),
      ).up
    : "";
  const band = (key: string) => {
    let upper = "";
    let lower = "";
    let path = "";
    const flush = () => {
      if (upper) path += `M${upper.slice(1)}${lower}Z`;
      upper = "";
      lower = "";
    };
    for (
      let i = Math.max(0, window.from - 1);
      i < Math.min(total, window.to + 1);
      i++
    ) {
      const value = rows[i]?.[key];
      if (!Array.isArray(value)) {
        flush();
        continue;
      }
      const at = x(i).toFixed(1);
      upper += `L${at} ${toY(value[1]).toFixed(1)}`;
      lower = `L${at} ${toY(value[0]).toFixed(1)}${lower}`;
    }
    flush();
    return path;
  };
  return (
    <>
      <defs>
        <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.14} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
        <clipPath id={`${gradient}-clip`}>
          <rect x={0} y={0} width={width} height={bottom + 20} />
        </clipPath>
      </defs>
      <ValueAxis
        frame={frame}
        ticks={bounds.ticks}
        toY={toY}
        format={axisLabel}
        avoid={tagY}
      />
      <g clipPath={`url(#${gradient}-clip)`}>
        {strip ? <path d={strip} className="chart-volume-strip" /> : null}
        {overlays.map(({ band: area }) =>
          area ? (
            <path
              key={area.key}
              d={band(area.key)}
              fill={area.color}
              fillOpacity={area.opacity}
            />
          ) : null,
        )}
        {candles ? (
          <g data-bars={window.to - window.from} className="chart-candles">
            {(
              [
                [candles.upWick, "var(--gain)", true],
                [candles.downWick, "var(--loss)", true],
                [candles.upBody, "var(--gain)", false],
                [candles.downBody, "var(--loss)", false],
              ] as const
            ).map(([d, fill, wick], index) =>
              d ? (
                <path
                  key={index}
                  d={d}
                  fill={fill}
                  fillRule="evenodd"
                  fillOpacity={wick && body === 1 ? 0.5 : 1}
                  shapeRendering="crispEdges"
                />
              ) : null,
            )}
          </g>
        ) : (
          <>
            {style === "area" && close ? (
              <path
                d={`${close}L${x(Math.min(total, window.to + 1) - 1).toFixed(1)} ${bottom}L${x(Math.max(0, window.from - 1)).toFixed(1)} ${bottom}Z`}
                fill={`url(#${gradient})`}
              />
            ) : null}
            <path
              d={close}
              fill="none"
              stroke={color}
              strokeWidth={appearance.lineWidth}
              strokeLinejoin="round"
            />
          </>
        )}
        {overlays.flatMap((overlay) => [
          ...overlay.lines.map((spec) => (
            <path
              key={spec.key}
              d={line((i) => cell(rows, i, spec.key))}
              fill="none"
              stroke={spec.color}
              strokeWidth={spec.width ?? 1.2}
              strokeDasharray={spec.dash}
              strokeOpacity={spec.opacity ?? 1}
              strokeLinejoin="round"
            />
          )),
          overlay.dots ? (
            <path
              key={overlay.dots.key}
              d={rows
                .slice(window.from, window.to)
                .map((_, i) => {
                  const value = cell(
                    rows,
                    window.from + i,
                    overlay.dots?.key ?? "",
                  );
                  return value == null
                    ? ""
                    : `M${x(window.from + i).toFixed(1)} ${toY(value).toFixed(1)}h0`;
                })
                .join("")}
              stroke={overlay.dots.color}
              strokeWidth={Math.min(2.6, Math.max(1.2, slot * 0.5))}
              strokeLinecap="round"
              fill="none"
            />
          ) : null,
        ])}
        {compare.map((item, index) => (
          <path
            key={index}
            d={line(item.at)}
            fill="none"
            stroke={item.color}
            strokeWidth={1.4}
            strokeDasharray="5 2"
          />
        ))}
        {markers.map(({ event, index }) => {
          const cx = x(index);
          const cy = toY(points[index].low) + 12;
          const date = new Date(event.time * 1000).toISOString().slice(0, 10);
          return (
            <g
              key={`${event.kind}-${event.time}`}
              className="event-marker"
              data-kind={event.kind}
            >
              <circle cx={cx} cy={cy} r={6} />
              <text x={cx} y={cy + 3.5} textAnchor="middle">
                {event.kind === "dividend" ? "D" : "S"}
              </text>
              <title>
                {event.kind === "dividend"
                  ? `Dividend ${amount(event.amount)} · ex-date ${date}`
                  : `Split ${event.ratio} · ${date}`}
              </title>
            </g>
          );
        })}
        {extremes
          ? (["high", "low"] as const).map((side) => {
              const index = extremes[side];
              const value = points[index][side];
              const at = x(index);
              return (
                <text
                  key={side}
                  className="chart-extreme"
                  x={at}
                  y={toY(value) + (side === "high" ? -4 : 12)}
                  textAnchor={
                    at < 40 ? "start" : at > width - 40 ? "end" : "middle"
                  }
                  fill={side === "high" ? "var(--gain)" : "var(--loss)"}
                >
                  {side === "high" ? "H" : "L"} {amount(value)}
                </text>
              );
            })
          : null}
      </g>
    </>
  );
});

export function PricePane({
  frame,
  style,
  scale,
  overlays,
  compare,
  appearance,
  events,
  alertLevels,
  previousClose,
  small,
  showTime,
  volumeStrip,
  drawing,
}: {
  frame: ChartFrame;
  style: ChartStyle;
  scale: ChartScale;
  overlays: Overlay[];
  compare: CompareLine[];
  appearance: ChartAppearance;
  events: CorporateEvent[];
  alertLevels: AlertLevel[];
  /** Set only when the previous-close study is on. */
  previousClose: number | null;
  small: boolean;
  showTime: boolean;
  volumeStrip: boolean;
  drawing?: DrawingProps;
}) {
  const [ref, { width: full, height }] = useSize<HTMLDivElement>();
  const { bars, points, rows, window, width } = frame;
  const { from, to } = window;
  const intraday = isIntraday(frame.size);
  const markers = useMemo(() => {
    if (!appearance.events || small) return [];
    const inWindow = events.flatMap((event) => {
      const index = eventIndex(points, event.time + (intraday ? 0 : 43200));
      return index >= from && index < to ? [{ event, index }] : [];
    });
    // Splits are rare and move the price; dividends give way to them.
    const kept: typeof inWindow = [];
    for (const item of [
      ...inWindow.filter(({ event }) => event.kind === "split"),
      ...inWindow.filter(({ event }) => event.kind === "dividend"),
    ])
      if (
        kept.every(
          (other) => Math.abs(other.index - item.index) * frame.slot >= 14,
        )
      )
        kept.push(item);
    return kept;
  }, [
    appearance.events,
    small,
    events,
    points,
    intraday,
    from,
    to,
    frame.slot,
  ]);

  const base = bars[from]?.close ?? 0;
  const lines = useMemo(
    () =>
      compare.map((item) => {
        const anchor = item.values.slice(from, to).find((value) => value);
        return {
          color: item.color,
          at: (index: number) => {
            const value = item.values[index];
            return value == null || !anchor ? null : (value / anchor) * base;
          },
        };
      }),
    [compare, from, to, base],
  );

  const extremes = useMemo(() => {
    if (!appearance.extremes || small || to <= from) return null;
    let high = from;
    let low = from;
    for (let i = from; i < to; i++) {
      if (points[i].high > points[high].high) high = i;
      if (points[i].low < points[low].low) low = i;
    }
    return { high, low };
  }, [appearance.extremes, small, points, from, to]);

  const log = scale === "log";
  const bounds = useMemo<Bounds>(() => {
    const whole = isCandle(style) || extremes != null || markers.length > 0;
    const keys = overlays.flatMap((item) => [
      ...item.lines.map((line) => line.key),
      ...(item.dots ? [item.dots.key] : []),
    ]);
    function* values() {
      for (let i = from; i < to; i++) {
        const bar = bars[i];
        yield whole ? bar.high : bar.close;
        yield whole ? bar.low : bar.close;
        for (const key of keys) yield cell(rows, i, key);
        for (const item of lines) yield item.at(i);
      }
    }
    const found = extent(values()) ?? { low: 0, high: 1 };
    let { low, high } = found;
    if (previousClose != null) {
      // Reached for only while it leaves the bars most of the pane.
      const reach = (high - low) * 0.6;
      if (previousClose > low - reach && previousClose < high + reach) {
        low = Math.min(low, previousClose);
        high = Math.max(high, previousClose);
      }
    }
    if (high === low) {
      const pad = Math.abs(high) * 0.01 || 1;
      low -= pad;
      high += pad;
    }
    if (log && low > 0) {
      const pad = (high / low) ** 0.04;
      low /= pad;
      high *= pad;
    } else {
      const pad = (high - low) * 0.04;
      // A price axis never needs to run below zero.
      low = found.low >= 0 ? Math.max(0, low - pad) : low - pad;
      high += pad;
    }
    const count = Math.max(2, Math.round(height / 48));
    const ticks =
      scale === "percent" && base
        ? linearTicks(
            (low / base - 1) * 100,
            (high / base - 1) * 100,
            count,
          ).map((value) => base * (1 + value / 100))
        : log
          ? logTicks(low, high, count)
          : linearTicks(low, high, count);
    return {
      low,
      high,
      ticks,
      step: ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : 1,
    };
  }, [
    style,
    extremes,
    markers.length,
    overlays,
    lines,
    bars,
    rows,
    from,
    to,
    previousClose,
    log,
    scale,
    base,
    height,
  ]);

  const top = small ? 4 : 16;
  const plotHeight = Math.max(
    1,
    height -
      top -
      (showTime ? TIME_AXIS : 0) -
      (markers.length ? 18 : extremes ? 12 : 4),
  );
  const toY = useMemo(() => {
    const map = log && bounds.low > 0 ? Math.log : (value: number) => value;
    const high = map(bounds.high);
    const span = high - map(bounds.low) || 1;
    return (price: number) => top + ((high - map(price)) / span) * plotHeight;
  }, [bounds, log, top, plotHeight]);
  const toPrice = (y: number) => {
    const share = (y - top) / plotHeight;
    return log && bounds.low > 0
      ? bounds.high * (bounds.low / bounds.high) ** share
      : bounds.high - share * (bounds.high - bounds.low);
  };
  const axisLabel = useMemo(
    () => (value: number) => {
      if (scale !== "percent" || !base) return axisPrice(value, bounds.step);
      const change = (value / base - 1) * 100;
      const decimals = (bounds.step / base) * 100 < 1 ? 1 : 0;
      return `${change > 0 ? "+" : ""}${change.toFixed(decimals)}%`;
    },
    [scale, base, bounds.step],
  );

  const last = bars[bars.length - 1];
  const color =
    (bars[to - 1]?.close ?? 0) >= base ? "var(--gain)" : "var(--loss)";
  const bottom = top + plotHeight;
  const inView = (price: number) => price >= bounds.low && price <= bounds.high;
  const showLast =
    appearance.lastPrice && !small && last != null && inView(last.close);
  const layer: DrawingFrame = {
    plot: { x: 0, y: top, width, height: plotHeight },
    from,
    slot: frame.slot,
    toY,
    toPrice,
  };
  return (
    <div className="chart-canvas" ref={ref}>
      {full > 0 && height > 0 && last ? (
        <svg className="chart-surface" width={full} height={height}>
          <Marks
            frame={frame}
            style={style}
            overlays={overlays}
            compare={lines}
            appearance={appearance}
            markers={markers}
            toY={toY}
            bounds={bounds}
            axisLabel={axisLabel}
            tagY={showLast ? toY(last.close) : null}
            color={color}
            top={top}
            height={plotHeight}
            volumeStrip={volumeStrip}
            extremes={extremes}
          />
          {previousClose != null && inView(previousClose) ? (
            <Level
              y={toY(previousClose)}
              width={width}
              stroke="var(--muted-foreground)"
              dash="6 4"
              label="PREV"
            />
          ) : null}
          {appearance.alerts && !small
            ? alertLevels
                .filter((alert) => inView(alert.target))
                .map((alert) => (
                  <Level
                    key={`${alert.direction}-${alert.target}`}
                    y={toY(alert.target)}
                    width={width}
                    stroke="var(--term-key)"
                    dash="6 3"
                    label={`ALERT ${alert.direction === "above" ? "≥" : "≤"} ${amount(alert.target)}`}
                  />
                ))
            : null}
          {showLast ? (
            <>
              <line
                x1={0}
                x2={width}
                y1={toY(last.close)}
                y2={toY(last.close)}
                stroke={color}
                strokeOpacity={0.55}
                strokeDasharray="1 3"
              />
              <PriceTag
                x={width}
                y={toY(last.close)}
                text={axisLabel(last.close)}
                fill={color}
              />
            </>
          ) : null}
          {showTime ? <TimeAxis frame={frame} y={height - TIME_AXIS} /> : null}
          <Crosshair frame={frame} top={top} height={plotHeight} />
          <HoverPrice
            frame={frame}
            toY={toY}
            label={axisLabel}
            dot={isCandle(style) ? null : color}
            bottom={bottom}
          />
          {drawing ? (
            <DrawingLayer
              frame={layer}
              times={frame.times}
              drawings={drawing.drawings}
              tool={drawing.tool}
              color={drawing.color}
              symbol={drawing.symbol}
              onAdd={drawing.onAdd}
              onRemove={drawing.onRemove}
              onAlert={drawing.onAlert}
              onNote={drawing.onNote}
              locatorRef={drawing.locatorRef}
            />
          ) : null}
        </svg>
      ) : null}
    </div>
  );
}

function Level({
  y,
  width,
  stroke,
  dash,
  label,
}: {
  y: number;
  width: number;
  stroke: string;
  dash: string;
  label: string;
}) {
  return (
    <g>
      <line
        x1={0}
        x2={width}
        y1={y}
        y2={y}
        stroke={stroke}
        strokeDasharray={dash}
      />
      <text className="chart-level" x={4} y={y - 4} fill={stroke}>
        {label}
      </text>
    </g>
  );
}

function HoverPrice({
  frame,
  toY,
  label,
  dot,
  bottom,
}: {
  frame: ChartFrame;
  toY: (price: number) => number;
  label: (price: number) => string;
  dot: string | null;
  bottom: number;
}) {
  const index = useHover(frame.hover);
  if (index == null || index < frame.window.from || index >= frame.window.to)
    return null;
  const bar = frame.bars[index];
  if (!bar) return null;
  const y = toY(bar.close);
  if (y > bottom) return null;
  return (
    <>
      <line
        x1={0}
        x2={frame.width}
        y1={y}
        y2={y}
        stroke="var(--muted-foreground)"
        strokeDasharray="2 3"
      />
      {dot ? (
        <circle
          cx={(index - frame.window.from + 0.5) * frame.slot}
          cy={y}
          r={3.5}
          fill={dot}
          stroke="var(--background)"
          strokeWidth={2}
        />
      ) : null}
      <PriceTag x={frame.width} y={y} text={label(bar.close)} />
    </>
  );
}
