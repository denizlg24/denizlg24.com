"use client";

import { useState } from "react";
import { Gate, Provenance, Segment, useAlt } from "@/components/alt/market";
import { Empty } from "@/components/shared";
import type { GdpParts, Nowcast, NowcastQuarter } from "@/lib/alt/macro/types";
import { nowcastMoves, trackRecord, typicalMiss } from "@/lib/macro";
import { tone } from "@/lib/utils";
import {
  dayLabel,
  Figure,
  Legend,
  MacroChart,
  Outside,
  palette,
  Section,
  shortDay,
  signed,
} from "./chart";

export const gdpNowUrl =
  "https://www.atlantafed.org/research-and-data/data/gdpnow";
export const useNowcast = () => useAlt<Nowcast>("gdp.nowcast", {}, 3_600_000);
const growth = (value: number) => `${signed(value, 1)}%`;
const quarterName = (quarter: string) =>
  `Q${quarter.slice(5)} ${quarter.slice(0, 4)}`;

export const partNames: Record<keyof GdpParts, string> = {
  consumption: "Consumers",
  investment: "Business investment",
  housing: "Housing",
  inventories: "Inventories",
  trade: "Net exports",
  government: "Government",
};
const partKeys = [
  "consumption",
  "investment",
  "housing",
  "inventories",
  "trade",
  "government",
] as const;
const partSeries = partKeys.map((key, i) => ({
  key,
  name: partNames[key],
  color: palette[i],
}));

function PartsTable({ entry }: { entry: NowcastQuarter }) {
  const first = entry.points[0]?.parts;
  const last = entry.points.at(-1)?.parts;
  if (!first || !last) return null;
  const reach = Math.max(...partKeys.map((key) => Math.abs(last[key])), 0.5);
  return (
    <ul className="macro-misses gdp-parts">
      {partKeys
        .toSorted((a, b) => last[b] - last[a])
        .map((key) => (
          <li key={key}>
            <span>{partNames[key]}</span>
            <span className="macro-miss" aria-hidden>
              <i
                data-down={last[key] < 0 || undefined}
                style={{
                  left: `${last[key] < 0 ? 50 + (last[key] / reach) * 50 : 50}%`,
                  width: `${(Math.abs(last[key]) / reach) * 50}%`,
                }}
              />
            </span>
            <b className={tone(last[key])}>{signed(last[key], 2)}</b>
            <small className="muted" title="Change since the first forecast">
              {signed(last[key] - first[key], 2)}
            </small>
          </li>
        ))}
    </ul>
  );
}

export function GdpMonitor() {
  const state = useNowcast();
  const [chosen, setChosen] = useState("");
  const [view, setView] = useState<"forecast" | "parts">("forecast");
  const [sort, setSort] = useState<"latest" | "largest">("latest");
  return (
    <Gate state={state}>
      {(result) => {
        const { quarters } = result.data;
        const current =
          quarters.find((item) => item.quarter === chosen) ??
          quarters[quarters.length - 1];
        const moves = nowcastMoves(current.points);
        const last = moves[moves.length - 1];
        const detailed = current.points.some((point) => point.parts);
        const record = trackRecord(quarters);
        const recent = record.slice(-20);
        const miss = typicalMiss(recent);
        const values = current.points.map((point) => point.value);
        const log = moves.filter((row) => row.move !== null && row.release);
        const listed =
          sort === "latest"
            ? log.toReversed()
            : log.toSorted(
                (a, b) => Math.abs(b.move ?? 0) - Math.abs(a.move ?? 0),
              );
        const parts = view === "parts" && detailed;
        const today = new Date(result.fetchedAt).toISOString().slice(0, 10);
        return (
          <div className="term-stack macro-scope macro-stack">
            <div className="term-toolbar">
              <div className="stat-row">
                <Figure
                  lead
                  label={`Real GDP, ${quarterName(current.quarter)}`}
                  value={growth(last.value)}
                  sub={`annual rate · ${dayLabel(last.date)}`}
                />
                <Figure
                  label="Last update"
                  value={
                    last.move === null ? "—" : `${signed(last.move, 2)} pp`
                  }
                  tone={tone(last.move)}
                />
                <Figure
                  label="Since first forecast"
                  value={`${signed(last.value - values[0], 2)} pp`}
                  tone={tone(last.value - values[0])}
                  sub={`${growth(Math.min(...values))} to ${growth(Math.max(...values))}`}
                />
                {current.actual ? (
                  <Figure
                    label="First official figure"
                    value={growth(current.actual.value)}
                    sub={dayLabel(current.actual.date)}
                  />
                ) : miss !== null ? (
                  <Figure
                    label="Typical miss"
                    value={`±${miss.toFixed(1)} pp`}
                    sub={`last ${recent.length} quarters`}
                  />
                ) : null}
              </div>
              <select
                className="studio-select"
                aria-label="Quarter"
                value={current.quarter}
                onChange={(event) => setChosen(event.target.value)}
              >
                {quarters.toReversed().map((item) => (
                  <option key={item.quarter} value={item.quarter}>
                    {quarterName(item.quarter)}
                  </option>
                ))}
              </select>
            </div>
            <div className="macro-split">
              <Section
                title="Through the quarter"
                subtitle={
                  parts
                    ? "Percentage points each part adds to growth"
                    : "The forecast after every data release"
                }
                actions={
                  detailed ? (
                    <Segment
                      label="View"
                      value={view}
                      onChange={setView}
                      options={[
                        ["forecast", "Forecast"],
                        ["parts", "Contributions"],
                      ]}
                    />
                  ) : undefined
                }
              >
                <MacroChart
                  label={`GDPNow for ${quarterName(current.quarter)}`}
                  height={300}
                  rows={[
                    ...current.points.map((point) => ({
                      date: point.date,
                      value: point.value,
                      release: point.release,
                      ...point.parts,
                    })),
                    // The last forecast holds until today, and shows as a step.
                    ...(!parts && !current.actual && today > last.date
                      ? [{ date: today, value: last.value }]
                      : []),
                  ]}
                  note={(row) =>
                    typeof row.release === "string" ? row.release : undefined
                  }
                  levels={[
                    { value: 0 },
                    ...(current.actual
                      ? [
                          {
                            value: current.actual.value,
                            label: `First official figure ${growth(current.actual.value)}`,
                          },
                        ]
                      : []),
                  ]}
                  series={[
                    ...(parts
                      ? partSeries.map((item) => ({
                          ...item,
                          kind: "bar" as const,
                          stack: "parts",
                          format: (value: number) => signed(value, 2),
                        }))
                      : []),
                    {
                      key: "value",
                      name: "GDP growth",
                      color: parts ? "var(--foreground)" : "var(--chart-1)",
                      kind: parts ? "line" : "step",
                      format: growth,
                    },
                  ]}
                />
                {parts ? <Legend series={partSeries} /> : null}
              </Section>
              {detailed ? (
                <Section
                  title="What drives it"
                  subtitle="Points of growth now, and the change since the first forecast"
                >
                  <PartsTable entry={current} />
                </Section>
              ) : null}
            </div>
            <div className="macro-split">
              <Section
                title="Track record"
                subtitle="Last forecast before each quarter’s first official figure"
              >
                {recent.length ? (
                  <MacroChart
                    label="GDPNow against the first official figure"
                    height={250}
                    levels={[{ value: 0 }]}
                    period="quarter"
                    rows={recent.map((row) => ({
                      date: `${row.quarter.slice(0, 4)}-${String(Number(row.quarter.slice(5)) * 3 - 1).padStart(2, "0")}-15`,
                      actual: row.actual,
                      forecast: row.forecast,
                    }))}
                    note={(row) =>
                      `Missed by ${signed(Number(row.actual) - Number(row.forecast), 2)} pp`
                    }
                    series={[
                      {
                        key: "actual",
                        name: "Official",
                        color: "var(--chart-1)",
                        kind: "bar",
                        format: growth,
                      },
                      {
                        key: "forecast",
                        name: "GDPNow",
                        color: "var(--chart-2)",
                        format: growth,
                      },
                    ]}
                  />
                ) : (
                  <Empty title="No finished quarters" />
                )}
                <Legend
                  series={[
                    { key: "a", name: "Official", color: "var(--chart-1)" },
                    { key: "f", name: "GDPNow", color: "var(--chart-2)" },
                  ]}
                />
              </Section>
              {log.length ? (
                <Section
                  title="What moved it"
                  actions={
                    <Segment
                      label="Order"
                      value={sort}
                      onChange={setSort}
                      options={[
                        ["latest", "Latest"],
                        ["largest", "Largest"],
                      ]}
                    />
                  }
                >
                  <ul className="ruled-list gdp-log">
                    {listed.map((row) => (
                      <li key={row.date}>
                        <span className="muted">{shortDay(row.date)}</span>
                        <span>{row.release}</span>
                        <b className={tone(row.move)}>{signed(row.move, 2)}</b>
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}
            </div>
            <Provenance
              result={result}
              detail={<Outside href={gdpNowUrl}>Atlanta Fed</Outside>}
            />
          </div>
        );
      }}
    </Gate>
  );
}
