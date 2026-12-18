"use client";

import { cn } from "@repo/ui/utils";
import { useId, useState } from "react";

export interface SparkPoint {
  ts: string;
  value: number;
}

const WIDTH = 240;
const HEIGHT = 48;

/**
 * A quiet area chart for a figure's recent history. Hover reads a point back
 * out; the scale starts at zero unless `min` says otherwise, so a flat line at
 * 3% never looks like a crisis.
 */
export function Sparkline({
  points,
  max,
  min = 0,
  format,
  className,
  label,
}: {
  points: readonly SparkPoint[];
  max?: number;
  min?: number;
  format: (value: number) => string;
  className?: string;
  label: string;
}) {
  const gradient = useId();
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) {
    return (
      <div
        className={cn(
          "flex h-12 items-end border-b border-dashed border-border/70",
          className,
        )}
      />
    );
  }
  const values = points.map((point) => point.value);
  const top = Math.max(max ?? 0, ...values, min + 1e-9);
  const span = top - min || 1;
  const x = (index: number) => (index / (points.length - 1)) * WIDTH;
  const y = (value: number) =>
    HEIGHT - ((Math.max(min, value) - min) / span) * (HEIGHT - 2) - 1;
  const line = points
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`,
    )
    .join(" ");
  const area = `${line} L${WIDTH},${HEIGHT} L0,${HEIGHT} Z`;
  const active = hover === null ? null : points[hover];

  return (
    <div className={cn("relative", className)}>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={label}
        className="block h-12 w-full overflow-visible"
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const ratio = (event.clientX - box.left) / box.width;
          setHover(
            Math.max(
              0,
              Math.min(
                points.length - 1,
                Math.round(ratio * (points.length - 1)),
              ),
            ),
          );
        }}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.45" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#${gradient})`} />
        <path
          d={line}
          fill="none"
          stroke="var(--accent-strong)"
          strokeOpacity="0.7"
          strokeWidth="1.25"
          vectorEffect="non-scaling-stroke"
        />
        {hover !== null && active ? (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={0}
            y2={HEIGHT}
            stroke="var(--border)"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>
      {active ? (
        <span className="pointer-events-none absolute -top-5 right-0 font-mono text-[11px] tabular-nums text-muted-foreground">
          {format(active.value)} ·{" "}
          {new Date(active.ts).toLocaleTimeString(undefined, {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </span>
      ) : null}
    </div>
  );
}
