"use client";

import { cn } from "@repo/ui/utils";
import { X } from "lucide-react";
import { type PointerEvent, useRef, useState } from "react";
import { exact } from "@/lib/format";
import type { HistogramPoint } from "@/lib/traces";
import { formatMoment, useZone } from "./time";
import { useServerUrl } from "./use-server-url";

const PARTS = [
  { key: "error", label: "error", fill: "bg-status-critical" },
  { key: "rejected", label: "rejected", fill: "bg-status-warning" },
  { key: "cancelled", label: "cancelled", fill: "bg-muted-foreground/40" },
  { key: "live", label: "live", fill: "bg-status-info" },
  { key: "ok", label: "ok", fill: "bg-series-1" },
] as const;

const sum = (point: HistogramPoint) =>
  point.ok + point.error + point.rejected + point.cancelled + point.live;

/** Requests over the filter's window; dragging across it narrows the window. */
export function TraceHistogram({
  points,
  bucket,
  brushed,
}: {
  points: readonly HistogramPoint[];
  bucket: number;
  brushed: boolean;
}) {
  const url = useServerUrl(["after", "before"]);
  const zone = useZone();
  const strip = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const top = Math.max(...points.map(sum), 1);

  const indexAt = (event: PointerEvent) => {
    const box = strip.current?.getBoundingClientRect();
    if (!box) return 0;
    const share = (event.clientX - box.left) / box.width;
    return Math.min(
      points.length - 1,
      Math.max(0, Math.floor(share * points.length)),
    );
  };
  const range = drag ? ([Math.min(...drag), Math.max(...drag)] as const) : null;
  const shown = hover === null ? undefined : points[hover];
  const from = range ? points[range[0]] : shown;
  const to = range ? points[range[1]] : shown;
  const inside = range
    ? points.slice(range[0], range[1] + 1)
    : shown
      ? [shown]
      : [];

  return (
    <div className="flex flex-col gap-1 select-none">
      <div className="flex h-4 items-center gap-3 text-[11px] tabular-nums text-muted-foreground">
        {from && to ? (
          <>
            <span className="text-accent-strong">
              {formatMoment(from.at, zone)} –{" "}
              {formatMoment(to.at + bucket, zone)}
            </span>
            {PARTS.toReversed().map((part) => {
              const n = inside.reduce(
                (total, point) => total + point[part.key],
                0,
              );
              return n > 0 ? (
                <span key={part.key} className="flex items-center gap-1">
                  <span
                    aria-hidden
                    className={cn("size-1.5 rounded-[1px]", part.fill)}
                  />
                  {exact(n)} {part.label}
                </span>
              ) : null;
            })}
          </>
        ) : (
          <>
            <span>{points[0] ? formatMoment(points[0].at, zone) : null}</span>
            <span className="flex-1" />
            <span>
              {points.length > 0
                ? formatMoment((points.at(-1)?.at ?? 0) + bucket, zone)
                : null}
            </span>
          </>
        )}
        {brushed ? (
          <button
            type="button"
            onClick={() => url.set({ from: null, to: null })}
            className="ml-auto flex items-center gap-1 rounded-sm hover:text-accent-strong focus-visible:text-accent-strong focus-visible:outline-none"
          >
            <X className="size-3" />
            Reset window
          </button>
        ) : null}
      </div>
      <div
        ref={strip}
        role="img"
        aria-label={`${exact(points.reduce((total, point) => total + sum(point), 0))} requests over time`}
        className={cn(
          "flex h-12 cursor-crosshair touch-pan-y items-stretch border-b transition-opacity",
          url.pending && "opacity-60",
        )}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const index = indexAt(event);
          setDrag([index, index]);
        }}
        onPointerMove={(event) => {
          const index = indexAt(event);
          setHover(index);
          setDrag((current) => (current ? [current[0], index] : null));
        }}
        onPointerUp={() => {
          const start = range ? points[range[0]] : undefined;
          const end = range ? points[range[1]] : undefined;
          setDrag(null);
          if (start && end)
            url.set({ from: String(start.at), to: String(end.at + bucket) });
        }}
        onPointerCancel={() => setDrag(null)}
        onPointerLeave={() => setHover(null)}
      >
        {points.map((point, index) => (
          <span
            key={point.at}
            className={cn(
              "flex min-w-0 flex-1 flex-col justify-end px-px",
              (hover === index ||
                (range && index >= range[0] && index <= range[1])) &&
                "bg-surface dark:bg-muted/60",
            )}
          >
            {PARTS.map((part) =>
              point[part.key] > 0 ? (
                <span
                  key={part.key}
                  className={part.fill}
                  style={{
                    height: `${(point[part.key] / top) * 100}%`,
                    minHeight: 1,
                  }}
                />
              ) : null,
            )}
          </span>
        ))}
      </div>
    </div>
  );
}
