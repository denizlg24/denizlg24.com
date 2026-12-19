"use client";

import { cn } from "@repo/ui/utils";
import { useEffect, useRef, useState } from "react";
import {
  formatTick,
  linePath,
  nearestIndex,
  niceTicks,
  seriesStyle,
  timeTicks,
} from "@/lib/chart";
import { formatValue, type ValueUnit } from "@/lib/observability";

export interface ChartSeries {
  key: string;
  name: string;
  /** Position in the full result, so a series keeps its colour when others hide. */
  index: number;
  points: readonly { ts: number; value: number }[];
}

const PAD = { top: 10, right: 12, bottom: 22, left: 56 };
const TOOLTIP_ROWS = 10;

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/**
 * Lines for every visible series over [start, end], a value axis from zero
 * (or the lowest value when it is negative), and a crosshair that reads every
 * series back at the hovered step, nearest line first.
 */
export function MetricChart({
  series,
  start,
  end,
  stepMs,
  unit,
  height = 280,
  focus,
}: {
  series: readonly ChartSeries[];
  start: number;
  end: number;
  stepMs: number;
  unit: ValueUnit;
  height?: number;
  /** A series the legend is pointing at; the others fade. */
  focus: string | null;
}) {
  const { ref, width } = useWidth();
  const [hover, setHover] = useState<{ ts: number; y: number } | null>(null);

  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const entry of series) {
    for (const point of entry.points) {
      if (!Number.isFinite(point.value)) continue;
      low = Math.min(low, point.value);
      high = Math.max(high, point.value);
    }
  }
  const empty = !Number.isFinite(low);
  const floor = Math.min(0, low);
  const ticks = empty
    ? [0, 1]
    : niceTicks(floor, high + (high - floor) * 0.04, 4);
  const yMin = ticks[0] ?? 0;
  const yMax = ticks.at(-1) ?? 1;
  const innerWidth = Math.max(1, width - PAD.left - PAD.right);
  const innerHeight = height - PAD.top - PAD.bottom;
  const x = (ts: number) =>
    PAD.left + ((ts - start) / Math.max(1, end - start)) * innerWidth;
  const y = (value: number) =>
    PAD.top + (1 - (value - yMin) / (yMax - yMin || 1)) * innerHeight;
  const xTicks = timeTicks(
    start,
    end,
    Math.max(3, Math.floor(innerWidth / 90)),
  );

  const readings =
    hover === null
      ? []
      : series
          .map((entry) => {
            const index = nearestIndex(entry.points, hover.ts);
            const point = entry.points[index];
            if (!point || Math.abs(point.ts - hover.ts) > stepMs * 1.5) {
              return null;
            }
            return { entry, point };
          })
          .filter((reading) => reading !== null);
  const nearest =
    hover === null
      ? null
      : (readings.reduce<(typeof readings)[number] | null>(
          (best, reading) =>
            best === null ||
            Math.abs(y(reading.point.value) - hover.y) <
              Math.abs(y(best.point.value) - hover.y)
              ? reading
              : best,
          null,
        )?.entry.key ?? null);
  readings.sort((a, b) => b.point.value - a.point.value);
  const highlighted = focus ?? (hover ? nearest : null);
  const hoverX = hover ? x(hover.ts) : 0;
  const tooltipLeft = hoverX > PAD.left + innerWidth / 2;

  return (
    <div ref={ref} className="relative w-full select-none" style={{ height }}>
      {width > 0 ? (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`${series.length} series`}
          className="block touch-none"
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const px = event.clientX - box.left;
            const py = event.clientY - box.top;
            if (px < PAD.left || px > PAD.left + innerWidth) {
              setHover(null);
              return;
            }
            const ts = start + ((px - PAD.left) / innerWidth) * (end - start);
            setHover({ ts: Math.round(ts / stepMs) * stepMs, y: py });
          }}
          onPointerLeave={() => setHover(null)}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={PAD.left}
                x2={PAD.left + innerWidth}
                y1={y(tick)}
                y2={y(tick)}
                stroke="var(--border)"
                strokeOpacity={tick === 0 ? 1 : 0.6}
                strokeDasharray={tick === 0 ? undefined : "2 3"}
              />
              <text
                x={PAD.left - 8}
                y={y(tick)}
                dy="0.32em"
                textAnchor="end"
                className="fill-muted-foreground font-mono text-[10px] tabular-nums"
              >
                {formatValue(tick, unit)}
              </text>
            </g>
          ))}
          {xTicks.map((tick) => (
            <text
              key={tick}
              x={x(tick)}
              y={height - 6}
              textAnchor="middle"
              className="fill-muted-foreground font-mono text-[10px] tabular-nums"
            >
              {formatTick(tick, end - start)}
            </text>
          ))}
          {series.map((entry) => {
            const style = seriesStyle(entry.index);
            const faded = highlighted !== null && highlighted !== entry.key;
            return (
              <path
                key={entry.key}
                d={linePath(entry.points, x, y, stepMs * 1.5)}
                fill="none"
                stroke={style.color}
                strokeDasharray={style.dash || undefined}
                strokeWidth={highlighted === entry.key ? 2 : 1.4}
                strokeOpacity={faded ? 0.25 : 1}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            );
          })}
          {hover ? (
            <g>
              <line
                x1={hoverX}
                x2={hoverX}
                y1={PAD.top}
                y2={PAD.top + innerHeight}
                stroke="var(--muted-foreground)"
                strokeOpacity={0.5}
              />
              {readings.map(({ entry, point }) => (
                <circle
                  key={entry.key}
                  cx={x(point.ts)}
                  cy={y(point.value)}
                  r={entry.key === nearest ? 3.5 : 2.5}
                  fill="var(--background)"
                  stroke={seriesStyle(entry.index).color}
                  strokeWidth={1.5}
                />
              ))}
            </g>
          ) : null}
        </svg>
      ) : null}
      {empty && width > 0 ? (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[13px] text-muted-foreground">
          No data points
        </span>
      ) : null}
      {hover && readings.length > 0 ? (
        <div
          className={cn(
            "pointer-events-none absolute top-2 z-10 w-max max-w-[min(26rem,80%)] rounded-md border bg-popover px-2.5 py-2 shadow-md",
          )}
          style={
            tooltipLeft ? { right: width - hoverX + 12 } : { left: hoverX + 12 }
          }
        >
          <p className="pb-1 font-mono text-[11px] text-muted-foreground tabular-nums">
            {new Date(hover.ts).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              second: stepMs < 60_000 ? "2-digit" : undefined,
              hour12: false,
            })}
          </p>
          <ul className="flex flex-col gap-0.5">
            {readings.slice(0, TOOLTIP_ROWS).map(({ entry, point }) => {
              const style = seriesStyle(entry.index);
              return (
                <li
                  key={entry.key}
                  className={cn(
                    "flex items-center gap-2 font-mono text-[11px]",
                    entry.key === nearest
                      ? "text-accent-strong"
                      : "text-muted-foreground",
                  )}
                >
                  <SeriesSwatch color={style.color} dash={style.dash} />
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  <span className="shrink-0 tabular-nums">
                    {formatValue(point.value, unit)}
                  </span>
                </li>
              );
            })}
          </ul>
          {readings.length > TOOLTIP_ROWS ? (
            <p className="pt-1 font-mono text-[11px] text-muted-foreground">
              +{readings.length - TOOLTIP_ROWS}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function SeriesSwatch({
  color,
  dash,
  muted = false,
}: {
  color: string;
  dash: string;
  muted?: boolean;
}) {
  return (
    <svg aria-hidden width="14" height="6" className="shrink-0">
      <line
        x1="1"
        x2="13"
        y1="3"
        y2="3"
        stroke={muted ? "var(--border)" : color}
        strokeWidth="2"
        strokeDasharray={dash || undefined}
        strokeLinecap="round"
      />
    </svg>
  );
}
