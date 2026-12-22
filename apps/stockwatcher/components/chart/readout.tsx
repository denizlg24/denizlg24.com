"use client";

import { averageKey, averageLabel } from "@/lib/chart-studio";
import { barDate } from "@/lib/chart-view";
import { type StudyKey, studyInfo } from "@/lib/indicators";
import type { CustomAverage } from "@/lib/models";
import { amount, compact, percent, tone } from "@/lib/utils";
import { type ChartFrame, cell } from "./frame";
import { useHover } from "./hover";
import type { CompareLine } from "./price-pane";
import { readoutLines, studyColors } from "./study-specs";

export function Readout({
  frame,
  range,
  moved,
  studies,
  averages,
  compare,
  currency,
  zone,
}: {
  frame: ChartFrame;
  /** Name of the window while it is the chosen period. */
  range: string;
  /** The window was zoomed or panned away from the chosen period. */
  moved: boolean;
  studies: StudyKey[];
  averages: CustomAverage[];
  compare: CompareLine[];
  currency?: string;
  /** Short name of the exchange's time zone, for intraday bars. */
  zone?: string;
}) {
  const hovered = useHover(frame.hover);
  const { points, rows, window, clocks, size } = frame;
  const inside =
    hovered != null && hovered >= window.from && hovered < window.to;
  const index = inside ? hovered : window.to - 1;
  const bar = points[index];
  const first = points[window.from];
  if (!bar || !first) return <dl className="chart-readout" />;
  const prior = points[index - 1]?.close;
  const barChange = prior ? (bar.close / prior - 1) * 100 : null;
  const change = first.close ? (bar.close / first.close - 1) * 100 : null;
  return (
    <dl className="chart-readout" aria-live="off">
      <div className="readout-date">
        <dt className="sr-only">Date</dt>
        <dd>
          {barDate(clocks[index], size)}
          {zone ? ` ${zone}` : ""}
        </dd>
      </div>
      {(
        [
          ["O", bar.open],
          ["H", bar.high],
          ["L", bar.low],
          ["C", bar.close],
        ] as const
      ).map(([label, price]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{amount(price)}</dd>
        </div>
      ))}
      {barChange != null ? (
        <div>
          <dt>Chg</dt>
          <dd className={tone(barChange)}>{percent(barChange)}</dd>
        </div>
      ) : null}
      {bar.volume != null ? (
        <div>
          <dt>Vol</dt>
          <dd>{compact(bar.volume)}</dd>
        </div>
      ) : null}
      <div className="readout-range">
        <dt
          title={`Change since the first bar on screen, ${barDate(clocks[window.from], size)}`}
        >
          {moved ? "In view" : range}
        </dt>
        <dd className={tone(change)}>{percent(change)}</dd>
      </div>
      {studies.flatMap((key) =>
        (
          readoutLines[key] ?? [
            { key, label: studyInfo.get(key)?.short ?? key },
          ]
        ).flatMap((line) => {
          const value = cell(rows, index, line.key);
          return value == null
            ? []
            : [
                <div
                  key={line.key}
                  className="readout-study"
                  style={{ color: studyColors[key] }}
                >
                  <dt>{line.label}</dt>
                  <dd>{amount(value)}</dd>
                </div>,
              ];
        }),
      )}
      {averages.map((average, i) => {
        const value = cell(rows, index, averageKey(i));
        return value == null ? null : (
          <div
            key={averageKey(i)}
            className="readout-study"
            style={{ color: average.color }}
          >
            <dt>{averageLabel(average)}</dt>
            <dd>{amount(value)}</dd>
          </div>
        );
      })}
      {compare.map((item) => {
        const anchor = item.values
          .slice(window.from, window.to)
          .find((value) => value);
        const value = item.values[index];
        return (
          <div
            key={item.symbol}
            className="readout-study"
            style={{ color: item.color }}
            title={`${item.symbol} rebased to the first visible bar`}
          >
            <dt>{item.symbol}</dt>
            <dd>
              {percent(value && anchor ? (value / anchor - 1) * 100 : null)}
            </dd>
          </div>
        );
      })}
      {currency ? <div className="readout-unit">{currency}</div> : null}
    </dl>
  );
}
