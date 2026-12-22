"use client";

import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { BarSize } from "@/lib/chart-interval";
import type { BarClock, ChartWindow, TimeTick } from "@/lib/chart-view";
import type { StudyRow } from "@/lib/indicators";
import type { ChartPoint } from "@/lib/models";
import { amount } from "@/lib/utils";
import { type HoverStore, useHover } from "./hover";

export const AXIS_WIDTH = 66;
export const TIME_AXIS = 24;

/** Everything the panes of one chart share. */
export type ChartFrame = {
  /** Traded bars, warm-up included. */
  points: ChartPoint[];
  /** Bars as drawn: Heikin-Ashi replaces them, otherwise the same array. */
  bars: ChartPoint[];
  rows: StudyRow[];
  times: number[];
  clocks: BarClock[];
  size: BarSize;
  window: ChartWindow;
  /** Plot width in pixels, and the width of one bar in it. */
  width: number;
  slot: number;
  ticks: TimeTick[];
  hover: HoverStore;
  crosshair: boolean;
  grid: boolean;
};

export const cell = (rows: StudyRow[], index: number, key: string) => {
  const value = rows[index]?.[key];
  return typeof value === "number" ? value : null;
};

export function useSize<T extends HTMLElement>(): [
  RefObject<T | null>,
  { width: number; height: number },
] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const width = Math.floor(element.clientWidth);
      const height = Math.floor(element.clientHeight);
      setSize((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

export const axisPrice = (value: number, step = 1) =>
  Math.abs(value) >= 10_000
    ? Math.round(value).toLocaleString("en-US")
    : step < 0.01
      ? value.toFixed(Math.min(8, Math.ceil(-Math.log10(step))))
      : amount(value);

export function TimeAxis({ frame, y }: { frame: ChartFrame; y: number }) {
  return (
    <g className="chart-axis">
      <rect
        x={0}
        y={Math.round(y)}
        width={frame.width}
        height={1}
        className="chart-axis-line"
      />
      {frame.ticks.map(({ index, label, major }) => {
        const x = (index - frame.window.from + 0.5) * frame.slot;
        // A label centred on the first bars would be cut by the edge.
        const half = label.length * 3.2;
        if (x < half || x > frame.width - half) return null;
        return (
          <text
            key={index}
            x={x}
            y={y + 17}
            textAnchor="middle"
            data-major={major || undefined}
          >
            {label}
          </text>
        );
      })}
    </g>
  );
}

export function ValueAxis({
  frame,
  ticks,
  toY,
  format,
  avoid,
}: {
  frame: ChartFrame;
  ticks: number[];
  /** Height of a price tag that labels should make room for. */
  avoid?: number | null;
  toY: (value: number) => number;
  format: (value: number) => string;
}) {
  return (
    <g className="chart-axis">
      {ticks.map((tick) => (
        <g key={tick}>
          {frame.grid ? (
            <rect
              x={0}
              y={Math.round(toY(tick))}
              width={frame.width}
              height={1}
              className="chart-grid"
            />
          ) : null}
          {avoid != null && Math.abs(toY(tick) - avoid) < 15 ? null : (
            <text x={frame.width + 8} y={toY(tick) + 4}>
              {format(tick)}
            </text>
          )}
        </g>
      ))}
    </g>
  );
}

export function Crosshair({
  frame,
  top,
  height,
}: {
  frame: ChartFrame;
  top: number;
  height: number;
}) {
  const index = useHover(frame.hover);
  if (
    !frame.crosshair ||
    index == null ||
    index < frame.window.from ||
    index >= frame.window.to
  )
    return null;
  return (
    <rect
      className="chart-crosshair"
      x={Math.floor((index - frame.window.from + 0.5) * frame.slot)}
      y={top}
      width={1}
      height={height}
    />
  );
}
