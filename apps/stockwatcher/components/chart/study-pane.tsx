"use client";

import { memo } from "react";
import {
  extent,
  histogramPaths,
  linearTicks,
  linePath,
} from "@/lib/chart-view";
import { type StudyKey, studyInfo } from "@/lib/indicators";
import { amount, compact, percent } from "@/lib/utils";
import {
  type ChartFrame,
  Crosshair,
  cell,
  TIME_AXIS,
  TimeAxis,
  useSize,
  ValueAxis,
} from "./frame";
import { useHover } from "./hover";
import type { PaneSpec } from "./study-specs";

const formats = {
  compact,
  percent: (value: number) => percent(value),
  times: (value: number) => `${value.toFixed(2)}×`,
  plain: (value: number) =>
    Math.abs(value) >= 10_000 ? compact(value) : amount(value),
};
const axisFormats = {
  ...formats,
  percent: (value: number) => `${value > 0 ? "+" : ""}${compact(value)}%`,
};

const Body = memo(function Body({
  frame,
  spec,
  height,
  showTime,
}: {
  frame: ChartFrame;
  spec: PaneSpec;
  height: number;
  showTime: boolean;
}) {
  const { rows, window, slot, width } = frame;
  const { histogram } = spec;
  function* values() {
    if (spec.domain) yield* spec.domain;
    else {
      if (histogram) yield 0;
      yield* spec.levels ?? [];
      for (let i = window.from; i < window.to; i++) {
        for (const line of spec.lines) yield cell(rows, i, line.key);
        if (histogram) yield cell(rows, i, histogram);
      }
    }
  }
  const found = extent(values());
  const plot = height - (showTime ? TIME_AXIS : 0);
  if (!found || plot <= 0)
    return showTime ? <TimeAxis frame={frame} y={plot} /> : null;
  const top = 18;
  const span = found.high - found.low || 1;
  const toY = (value: number) =>
    top + ((found.high - value) / span) * (plot - top - 5);
  const bars = histogram
    ? histogramPaths(
        (i) => cell(rows, i, histogram),
        (i) => (cell(rows, i, histogram) ?? 0) >= 0,
        window,
        slot,
        toY,
      )
    : null;
  return (
    <>
      <ValueAxis
        frame={frame}
        ticks={
          spec.domain && spec.levels
            ? spec.levels
            : linearTicks(found.low, found.high, 2)
        }
        toY={toY}
        format={axisFormats[spec.format ?? "plain"]}
      />
      {spec.levels?.map((level) => (
        <line
          key={level}
          x1={0}
          x2={width}
          y1={toY(level)}
          y2={toY(level)}
          stroke="var(--strong-border)"
          strokeDasharray="3 3"
        />
      ))}
      <svg x={0} y={0} width={width} height={plot} overflow="hidden">
        {bars ? (
          <g fillOpacity={0.7} shapeRendering="crispEdges">
            <path d={bars.up} fill="var(--gain)" />
            <path d={bars.down} fill="var(--loss)" />
          </g>
        ) : null}
        {spec.lines.map((line) => (
          <path
            key={line.key}
            d={linePath(
              (i) => cell(rows, i, line.key),
              window,
              rows.length,
              slot,
              toY,
            )}
            fill="none"
            stroke={line.color}
            strokeWidth={1.2}
            strokeLinejoin="round"
          />
        ))}
      </svg>
      {showTime ? <TimeAxis frame={frame} y={plot} /> : null}
    </>
  );
});

function Legend({ frame, spec }: { frame: ChartFrame; spec: PaneSpec }) {
  const index = useHover(frame.hover) ?? frame.window.to - 1;
  const format = formats[spec.format ?? "plain"];
  return (
    <div className="study-legend">
      <strong>
        {spec.label ?? studyInfo.get(spec.key as StudyKey)?.short}
      </strong>
      {spec.lines.map((line) => {
        const value = cell(frame.rows, index, line.key);
        return (
          <span key={line.key} style={{ color: line.color }}>
            {line.label} {value == null ? "—" : format(value)}
          </span>
        );
      })}
    </div>
  );
}

export function StudyPane({
  frame,
  spec,
  showTime,
}: {
  frame: ChartFrame;
  spec: PaneSpec;
  showTime: boolean;
}) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  return (
    <div className="study-pane" data-last={showTime || undefined}>
      <Legend frame={frame} spec={spec} />
      <div className="chart-canvas" ref={ref}>
        {width > 0 && height > 0 ? (
          <svg className="chart-surface" width={width} height={height}>
            <Body
              frame={frame}
              spec={spec}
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
    </div>
  );
}
