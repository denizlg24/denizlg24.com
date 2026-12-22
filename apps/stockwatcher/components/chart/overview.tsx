"use client";

import { type PointerEvent, useMemo, useRef, useState } from "react";
import { type ChartWindow, clampWindow, extent } from "@/lib/chart-view";
import type { ChartPoint } from "@/lib/models";
import { useSize } from "./frame";

type Drag =
  | { kind: "move"; at: number; window: ChartWindow }
  | { kind: "new"; at: number }
  | { kind: "from" | "to" };

/**
 * All loaded bars in one strip. Drag the window to move it, its edges to
 * resize it, or anywhere else to mark a new one.
 */
export function Overview({
  points,
  window,
  onSelect,
}: {
  points: ChartPoint[];
  window: ChartWindow;
  onSelect: (from: number, to: number) => void;
}) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const drag = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<[number, number] | null>(null);
  const total = points.length;
  const area = useMemo(() => {
    if (!width || !height || total < 2) return "";
    const found = extent(points.map((point) => point.close));
    if (!found) return "";
    const span = found.high - found.low || 1;
    const stride = Math.max(1, Math.floor(total / width));
    let path = `M0 ${height}`;
    for (let i = 0; i < total; i += stride)
      path += `L${((i / (total - 1)) * width).toFixed(1)} ${(3 + ((found.high - points[i].close) / span) * (height - 6)).toFixed(1)}`;
    return `${path}L${width} ${height}Z`;
  }, [points, total, width, height]);
  const left = (window.from / total) * width;
  const right = (window.to / total) * width;
  const at = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.min(
      total,
      Math.max(0, ((event.clientX - box.left) / Math.max(1, width)) * total),
    );
  };
  function end() {
    if (drag.current?.kind === "new" && draft) {
      const [a, b] = draft;
      // A click without a drag centres the window there.
      if (Math.abs(b - a) < (total / Math.max(1, width)) * 4) {
        const span = window.to - window.from;
        const next = clampWindow(a - span / 2, span, total);
        onSelect(next.from, next.to);
      } else onSelect(Math.round(Math.min(a, b)), Math.round(Math.max(a, b)));
    }
    drag.current = null;
    setDraft(null);
  }
  return (
    <div className="chart-overview" ref={ref} aria-hidden>
      {width > 0 && height > 0 ? (
        <svg
          width={width}
          height={height}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const index = at(event);
            const x = (index / total) * width;
            const reach = event.pointerType === "touch" ? 14 : 6;
            if (Math.abs(x - left) <= reach) drag.current = { kind: "from" };
            else if (Math.abs(x - right) <= reach)
              drag.current = { kind: "to" };
            else if (x > left && x < right && window.to - window.from < total)
              drag.current = { kind: "move", at: index, window };
            else {
              drag.current = { kind: "new", at: index };
              setDraft([index, index]);
            }
          }}
          onPointerMove={(event) => {
            const current = drag.current;
            if (!current) return;
            const index = at(event);
            if (current.kind === "new") setDraft([current.at, index]);
            else if (current.kind === "move") {
              const { from, to } = current.window;
              const next = clampWindow(
                from + index - current.at,
                to - from,
                total,
              );
              onSelect(next.from, next.to);
            } else if (current.kind === "from")
              onSelect(Math.min(Math.round(index), window.to - 2), window.to);
            else
              onSelect(
                window.from,
                Math.max(Math.round(index), window.from + 2),
              );
          }}
          onPointerUp={end}
          onPointerCancel={() => {
            drag.current = null;
            setDraft(null);
          }}
        >
          <path d={area} className="overview-area" />
          <rect
            className="overview-shade"
            x={0}
            y={0}
            width={Math.max(0, left)}
            height={height}
          />
          <rect
            className="overview-shade"
            x={right}
            y={0}
            width={Math.max(0, width - right)}
            height={height}
          />
          <rect
            className="overview-window"
            x={left + 0.5}
            y={0.5}
            width={Math.max(2, right - left - 1)}
            height={height - 1}
          />
          {[left, right].map((x, index) => (
            <rect
              key={index}
              className="overview-handle"
              x={Math.min(width - 4, Math.max(0, x - 2))}
              y={height / 2 - 7}
              width={4}
              height={14}
              rx={1}
            />
          ))}
          {draft ? (
            <rect
              className="overview-draft"
              x={(Math.min(...draft) / total) * width}
              y={0}
              width={(Math.abs(draft[1] - draft[0]) / total) * width}
              height={height}
            />
          ) : null}
        </svg>
      ) : null}
    </div>
  );
}
