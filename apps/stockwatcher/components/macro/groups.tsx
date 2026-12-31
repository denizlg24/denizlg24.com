"use client";

import { Download } from "lucide-react";
import { useMemo, useState } from "react";
import {
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { Gate, Provenance, Segment, useAlt } from "@/components/alt/market";
import { Empty, SortHead, type SortValue, useSort } from "@/components/shared";
import { Button } from "@/components/ui/button";
import type { GroupBoard } from "@/lib/alt/macro/types";
import { downloadCsv } from "@/lib/export";
import {
  finvizGroups,
  type GroupKind,
  type GroupRow,
  type GroupView,
  groupKinds,
  groupViews,
  type Metric,
  maps,
  median,
  metricOf,
  metrics,
  ranks,
  readableLabels,
  robustDomain,
  viewColumns,
  viewSort,
} from "@/lib/groups";
import { heatTone } from "@/lib/heat";
import { compact } from "@/lib/utils";
import { axisTick, Outside, Section, signedPercent, Tip } from "./chart";

export function formatMetric(value: number | null | undefined, item: Metric) {
  if (value == null) return "—";
  if (item.format === "money") return `$${compact(value)}`;
  if (item.format === "count") return value.toLocaleString("en-US");
  if (item.format === "percent")
    return item.heat
      ? signedPercent(value, Math.abs(value) < 10 ? 2 : 1)
      : `${value.toFixed(1)}%`.replace("-", "−");
  return value.toFixed(2);
}

const accessors: Record<string, (row: GroupRow) => SortValue> = {
  name: (row) => row.name,
  ...Object.fromEntries(
    metrics.map((item) => [item.key, (row: GroupRow) => row.values[item.key]]),
  ),
};

function GroupTable({
  rows,
  view,
  kind,
  marked,
  mark,
}: {
  rows: GroupRow[];
  view: GroupView;
  kind: GroupKind;
  marked: string | null;
  mark: (name: string | null) => void;
}) {
  const { sorted, sort, toggle } = useSort(rows, accessors, {
    key: viewSort[view],
    dir: "desc",
  });
  const columns = viewColumns[view].map(metricOf);
  const places = useMemo(
    () => new Map(viewColumns[view].map((key) => [key, ranks(rows, key)])),
    [rows, view],
  );
  return (
    <div className="desk-table-wrap group-screen">
      <table className="data-table">
        <thead>
          <tr>
            <SortHead
              label={groupKinds.find(([key]) => key === kind)?.[1] ?? ""}
              column="name"
              sort={sort}
              toggle={toggle}
            />
            {columns.map((item) => (
              <SortHead
                key={item.key}
                label={item.label}
                column={item.key}
                sort={sort}
                toggle={toggle}
                numeric
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr
              key={row.name}
              data-selected={row.name === marked || undefined}
              onClick={() => mark(row.name === marked ? null : row.name)}
            >
              <td>{row.name}</td>
              {columns.map((item) => {
                const value = row.values[item.key];
                const place = places.get(item.key)?.get(row.name);
                return (
                  <td
                    key={item.key}
                    className={`num ${item.heat ? heatTone(value, item.heat) : ""}`}
                    title={item.hint}
                    style={
                      item.heat || place === undefined
                        ? undefined
                        : {
                            background: `color-mix(in srgb, var(--chart-1) ${Math.round(place * 20)}%, transparent)`,
                          }
                    }
                  >
                    {formatMetric(value, item)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MetricPick({
  value,
  label,
  onChange,
}: {
  value: string;
  label: string;
  onChange: (key: string) => void;
}) {
  return (
    <label className="macro-choose">
      <span className="muted">{label}</span>
      <select
        className="studio-select"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {metrics.map((item) => (
          <option key={item.key} value={item.key}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function GroupMap({
  rows,
  marked,
  mark,
}: {
  rows: GroupRow[];
  marked: string | null;
  mark: (name: string | null) => void;
}) {
  const [x, setX] = useState<string>(maps[0].x);
  const [y, setY] = useState<string>(maps[0].y);
  const [size, setSize] = useState({ width: 860, height: 460 });
  const across = metricOf(x);
  const up = metricOf(y);
  const points = rows.flatMap((row) => {
    const left = row.values[x];
    const right = row.values[y];
    return left == null || right == null
      ? []
      : [
          {
            name: row.name,
            x: left,
            y: right,
            size: row.values["Market Cap"] ?? 0,
          },
        ];
  });
  const domainX = robustDomain(points.map((point) => point.x));
  const domainY = robustDomain(points.map((point) => point.y));
  const inside = points.filter(
    (point) =>
      point.x >= domainX[0] &&
      point.x <= domainX[1] &&
      point.y >= domainY[0] &&
      point.y <= domainY[1],
  );
  const named = readableLabels(inside, domainX, domainY, {
    width: Math.max(200, size.width - 66),
    height: Math.max(200, size.height - 48),
  });
  const shown = inside.map((point) => ({
    ...point,
    label: named.has(point.name) || point.name === marked ? point.name : "",
  }));
  const outside = points.filter((point) => !inside.includes(point));
  const middleX = median(points.map((point) => point.x));
  const middleY = median(points.map((point) => point.y));
  const preset = maps.find((item) => item.x === x && item.y === y);
  return (
    <Section
      title="Map"
      subtitle="Sized by market cap; dashed lines are the medians"
      actions={
        <select
          className="studio-select"
          aria-label="Ready-made map"
          value={preset?.key ?? ""}
          onChange={(event) => {
            const next = maps.find((item) => item.key === event.target.value);
            if (!next) return;
            setX(next.x);
            setY(next.y);
          }}
        >
          {preset ? null : <option value="">Your own</option>}
          {maps.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </select>
      }
    >
      <div className="term-toolbar">
        <div className="row-actions">
          <MetricPick label="Up" value={y} onChange={setY} />
          <MetricPick label="Across" value={x} onChange={setX} />
        </div>
      </div>
      {shown.length > 1 ? (
        <div
          className="group-map"
          role="img"
          aria-label={`${up.label} against ${across.label}`}
        >
          <ResponsiveContainer
            width="100%"
            height="100%"
            minWidth={0}
            onResize={(width, height) => setSize({ width, height })}
          >
            <ScatterChart margin={{ top: 14, right: 0, left: 8, bottom: 4 }}>
              <CartesianGrid stroke="var(--rule)" vertical={false} />
              <XAxis
                dataKey="x"
                type="number"
                domain={domainX}
                tick={axisTick}
                tickFormatter={(value: number) => formatTick(value, across)}
                axisLine={{ stroke: "var(--strong-border)" }}
                tickLine={false}
              />
              <YAxis
                dataKey="y"
                type="number"
                orientation="right"
                width={58}
                domain={domainY}
                tick={axisTick}
                tickFormatter={(value: number) => formatTick(value, up)}
                axisLine={false}
                tickLine={false}
              />
              <ZAxis dataKey="size" range={[24, 520]} />
              {middleX === null ? null : (
                <ReferenceLine
                  x={middleX}
                  stroke="var(--muted-foreground)"
                  strokeDasharray="4 3"
                />
              )}
              {middleY === null ? null : (
                <ReferenceLine
                  y={middleY}
                  stroke="var(--muted-foreground)"
                  strokeDasharray="4 3"
                />
              )}
              <Tooltip
                isAnimationActive={false}
                cursor={false}
                content={({ active, payload }) => {
                  const name: unknown = payload?.[0]?.payload?.name;
                  const row = rows.find((item) => item.name === name);
                  return active && row ? (
                    <Tip
                      title={row.name}
                      rows={[up, across, metricOf("Market Cap")].map(
                        (item) => ({
                          name: item.label,
                          value: formatMetric(row.values[item.key], item),
                        }),
                      )}
                    />
                  ) : null;
                }}
              />
              <Scatter
                data={shown}
                isAnimationActive={false}
                shape={({
                  cx = 0,
                  cy = 0,
                  size = 0,
                  name,
                  label,
                }: {
                  cx?: number;
                  cy?: number;
                  size?: number;
                  name?: string;
                  label?: string;
                }) => (
                  <g>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={Math.sqrt(size / Math.PI)}
                      fill={
                        name === marked ? "var(--chart-2)" : "var(--chart-1)"
                      }
                      fillOpacity={name === marked ? 0.85 : 0.4}
                      stroke={
                        name === marked ? "var(--chart-2)" : "var(--chart-1)"
                      }
                      onClick={() =>
                        mark(name && name !== marked ? name : null)
                      }
                    />
                    {label ? (
                      <text
                        x={cx}
                        y={cy - Math.sqrt(size / Math.PI) - 4}
                        textAnchor="middle"
                        fontSize={11}
                        fill="var(--foreground)"
                      >
                        {label}
                      </text>
                    ) : null}
                  </g>
                )}
              ></Scatter>
            </ScatterChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <Empty title="Finviz has no figures for this pair" />
      )}
      {outside.length ? (
        <p className="term-source">
          Off the scale:{" "}
          {outside
            .slice(0, 6)
            .map(
              (point) =>
                `${point.name} (${formatMetric(point.x, across)}, ${formatMetric(point.y, up)})`,
            )
            .join(", ")}
          {outside.length > 6 ? ` and ${outside.length - 6} more` : ""}.
        </p>
      ) : null}
    </Section>
  );
}
const formatTick = (value: number, item: Metric) =>
  item.format === "money"
    ? `$${compact(value)}`
    : item.format === "percent"
      ? `${Math.round(value)}%`.replace("-", "−")
      : String(Number(value.toFixed(1)));

/** The whole US-listed market, grouped by Finviz; the active universe does not apply. */
export function GroupScreener() {
  const [kind, setKind] = useState<GroupKind>("sector");
  const [view, setView] = useState<GroupView>("performance");
  const [search, setSearch] = useState("");
  const [marked, setMarked] = useState<string | null>(null);
  const state = useAlt<GroupBoard>("market.groups", { by: kind }, 15 * 60_000);
  return (
    <div className="term-stack macro-scope macro-stack">
      <div className="term-toolbar">
        <div className="row-actions">
          <Segment
            label="Group by"
            value={kind}
            options={groupKinds}
            onChange={(next) => {
              setKind(next);
              setSearch("");
              setMarked(null);
            }}
          />
          <Segment
            label="Figures"
            value={view}
            options={groupViews}
            onChange={setView}
          />
          {kind === "industry" || kind === "country" ? (
            <input
              className="studio-select"
              type="search"
              placeholder="Filter"
              aria-label="Filter groups"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          ) : null}
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Download as CSV"
          title="Download CSV"
          disabled={!state.data}
          onClick={() =>
            downloadCsv(
              (state.data?.data.rows ?? []).map((row) => ({
                name: row.name,
                ...row.values,
              })),
              `groups-${kind}`,
            )
          }
        >
          <Download />
        </Button>
      </div>
      <Gate state={state}>
        {(result) => {
          const needle = search.trim().toLowerCase();
          const rows = needle
            ? result.data.rows.filter((row) =>
                row.name.toLowerCase().includes(needle),
              )
            : result.data.rows;
          if (!rows.length) return <Empty title="No group matches" />;
          return (
            <>
              <GroupTable
                key={view}
                rows={rows}
                view={view}
                kind={kind}
                marked={marked}
                mark={setMarked}
              />
              <Provenance
                result={result}
                detail={
                  <>
                    all US-listed stocks, weighted by market cap ·{" "}
                    <Outside href={finvizGroups(kind, view)}>
                      this table at Finviz
                    </Outside>
                  </>
                }
              />
              <GroupMap rows={rows} marked={marked} mark={setMarked} />
            </>
          );
        }}
      </Gate>
    </div>
  );
}
