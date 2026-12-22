"use client";

import { useMemo } from "react";
import { SortHead, useSort } from "@/components/shared";
import { heatScale, heatTone } from "@/lib/heat";
import {
  type GroupSummary,
  type PerformanceWindow,
  performanceWindows,
} from "@/lib/universe";
import { amount, cn, compact, percent } from "@/lib/utils";

const counted = new Intl.NumberFormat("en-US");
const tenths = (value: number | null) =>
  value == null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;

function Breadth({ group }: { group: GroupSummary }) {
  const moved = group.advancers + group.decliners;
  return (
    <span
      className="breadth-bar"
      title={`${group.advancers} up, ${group.decliners} down, ${group.count - moved} flat or without a quote`}
    >
      <span className="positive">{group.advancers}</span>
      <i aria-hidden>
        <b
          style={{ width: `${moved ? (group.advancers / moved) * 100 : 0}%` }}
        />
      </i>
      <span className="negative">{group.decliners}</span>
    </span>
  );
}

/** Sectors or industries side by side, every window at once. */
export function GroupTable({
  groups,
  by,
  selected,
  select,
}: {
  groups: GroupSummary[];
  by: "Sector" | "Industry";
  selected?: string;
  select: (name: string) => void;
}) {
  const accessors = useMemo(
    () => ({
      name: (group: GroupSummary) => group.name,
      count: (group: GroupSummary) => group.count,
      marketCap: (group: GroupSummary) => group.marketCap,
      breadth: (group: GroupSummary) =>
        group.advancers + group.decliners
          ? group.advancers / (group.advancers + group.decliners)
          : null,
      volume: (group: GroupSummary) => group.volume,
      relativeVolume: (group: GroupSummary) => group.relativeVolume,
      "1D": (group: GroupSummary) => group.performance["1D"],
      "1W": (group: GroupSummary) => group.performance["1W"],
      "1M": (group: GroupSummary) => group.performance["1M"],
      "3M": (group: GroupSummary) => group.performance["3M"],
      "6M": (group: GroupSummary) => group.performance["6M"],
      YTD: (group: GroupSummary) => group.performance.YTD,
      "1Y": (group: GroupSummary) => group.performance["1Y"],
    }),
    [],
  );
  const { sorted, sort, toggle } = useSort(groups, accessors, {
    key: "marketCap",
    dir: "desc",
  });
  const head = { sort, toggle };
  const heat = (group: GroupSummary, window: PerformanceWindow) => (
    <td
      key={window}
      className={cn(
        "num stock-heat",
        heatTone(group.performance[window], heatScale[window]),
      )}
    >
      {tenths(group.performance[window])}
    </td>
  );
  return (
    <div className="stock-table-wrap group-table-wrap">
      <table className="data-table group-table" aria-label={`${by} returns`}>
        <thead>
          <tr>
            <SortHead
              label={by}
              column="name"
              {...head}
              className="stock-lead"
            />
            <SortHead label="Stocks" column="count" {...head} numeric />
            <SortHead label="Mkt cap" column="marketCap" {...head} numeric />
            <SortHead label="Up / down" column="breadth" {...head} numeric />
            <SortHead label="Volume" column="volume" {...head} numeric />
            <SortHead
              label="Rel vol"
              column="relativeVolume"
              {...head}
              numeric
            />
            {performanceWindows.map((window) => (
              <SortHead
                key={window}
                label={window}
                column={window}
                {...head}
                numeric
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((group) => (
            <tr
              key={group.name}
              data-selected={group.name === selected || undefined}
              onClick={(event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest("button")
                )
                  return;
                select(group.name);
              }}
            >
              <th scope="row" className="stock-lead">
                <button
                  type="button"
                  className="sym-link"
                  aria-pressed={
                    selected === undefined ? undefined : group.name === selected
                  }
                  onClick={() => select(group.name)}
                >
                  {group.name}
                </button>
              </th>
              <td className="num">{counted.format(group.count)}</td>
              <td className="num">{compact(group.marketCap)}</td>
              <td className="num">
                <Breadth group={group} />
              </td>
              <td className="num">{compact(group.volume)}</td>
              <td className="num">
                {group.relativeVolume == null
                  ? "—"
                  : `${amount(group.relativeVolume)}×`}
              </td>
              {performanceWindows.map((window) => heat(group, window))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One bar per group around zero, best first. */
export function PerformanceBars({
  groups,
  window,
  select,
}: {
  groups: GroupSummary[];
  window: PerformanceWindow;
  select: (name: string) => void;
}) {
  const ranked = groups
    .flatMap((group) => {
      const value = group.performance[window];
      return value == null ? [] : [{ name: group.name, value }];
    })
    .sort((a, b) => b.value - a.value);
  const high = Math.max(0, ...ranked.map((item) => item.value));
  const low = Math.min(0, ...ranked.map((item) => item.value));
  const span = high - low || 1;
  const zero = (-low / span) * 100;
  return (
    <ul className="perf-bars" aria-label={`${window} return`}>
      {ranked.map(({ name, value }) => (
        <li key={name}>
          <button type="button" onClick={() => select(name)}>
            <span>{name}</span>
            <span className="perf-track" aria-hidden>
              <i
                data-down={value < 0 || undefined}
                style={{
                  left: `${value < 0 ? zero + (value / span) * 100 : zero}%`,
                  width: `${(Math.abs(value) / span) * 100}%`,
                }}
              />
              <b style={{ left: `${zero}%` }} />
            </span>
            <span className={value < 0 ? "negative" : "positive"}>
              {percent(value)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
