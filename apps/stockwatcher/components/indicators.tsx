"use client";
import { useState } from "react";
import {
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  links,
  type Metric,
  macro,
  markets,
  type Point,
  type Sample,
  type SectorTable,
  transform,
} from "@/lib/market-indicators";
import { tone } from "@/lib/utils";
import { Segment, useAlt } from "./alt/market";
import { WidgetFrame } from "./desk/frame";

const number = (n: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const hour = 3600000;
function Link({ url, label }: { url: string; label: string }) {
  return (
    <a
      className="indicator-link"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
    >
      {label} ↗
    </a>
  );
}
function Plot({ points, unit }: { points: Point[]; unit: string }) {
  if (points.length < 2) return null;
  return (
    <div style={{ height: 155, minWidth: 0 }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points}>
          <XAxis dataKey="date" minTickGap={45} fontSize={10} />
          <YAxis
            width={65}
            fontSize={10}
            domain={["auto", "auto"]}
            tickFormatter={number}
          />
          <Tooltip
            contentStyle={{
              background: "var(--card)",
              borderColor: "var(--rule)",
            }}
            formatter={(v) => `${number(Number(v))} ${unit}`}
          />
          <Line
            name="Value"
            type="linear"
            dataKey="value"
            stroke="var(--primary)"
            strokeWidth={2}
            dot={points.length < 4}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
function Economy() {
  const { data, isLoading } = useAlt<Sample[]>(
    "market.indicators",
    { feed: "gdpnow" },
    hour,
  );
  const last = data?.data.at(-1);
  return (
    <div className="indicator-block">
      <div className="indicator-links">
        <Link url={links.gdpNow} label="Atlanta Fed GDPNow" />
        <Link url={links.fedWatch} label="CME FedWatch" />
      </div>
      {last ? (
        <>
          <div className="indicator-value">
            <strong>{number(last.value)}%</strong> {last.label} · annualized ·{" "}
            {last.date}
            {data?.stale ? " · stale" : ""}
          </div>
          <Plot
            points={data?.data.filter((p) => p.label === last.label) ?? []}
            unit="%"
          />
        </>
      ) : (
        <p>{isLoading ? "Loading GDPNow…" : "GDPNow unavailable"}</p>
      )}
    </div>
  );
}
function Compute({ gpu }: { gpu: boolean }) {
  const { data, isLoading } = useAlt<Sample[]>(
    "market.indicators",
    { feed: gpu ? "gpu" : "tokens" },
    hour,
  );
  const [selected, select] = useState("");
  const rows = data?.data.filter((p) => p.date === data.asOf) ?? [];
  if (!gpu) rows.sort((a, b) => b.value - a.value);
  const active = rows.find((p) => p.label === selected) ?? rows[0];
  return (
    <div className="indicator-block">
      <Link
        url={gpu ? "https://cloud.vast.ai/" : "https://openrouter.ai/rankings"}
        label={
          gpu
            ? "Vast.ai · median USD / GPU-hour"
            : "OpenRouter · weekly tokens, trillions"
        }
      />
      <p className="meta">
        {gpu
          ? "Sample of verified offers · listing count in parentheses"
          : "Top five model variants · prompt + completion"}{" "}
        · {data?.asOf ?? (isLoading ? "Loading…" : "Unavailable")}
        {data?.stale ? " · stale" : ""}
      </p>
      {rows.map((p) => (
        <button
          type="button"
          className="indicator-row"
          key={p.label}
          aria-pressed={p === active}
          onClick={() => select(p.label)}
        >
          <span>
            {p.label} {p.count ? `(${p.count})` : ""}
          </span>
          <b>{number(p.value)}</b>
        </button>
      ))}
      <Plot
        points={data?.data.filter((p) => p.label === active?.label) ?? []}
        unit={gpu ? "USD" : "T"}
      />
    </div>
  );
}
function Infrastructure() {
  const [tab, set] = useState<"gpu" | "tokens">("gpu");
  return (
    <div className="indicator-block">
      <div className="indicator-links">
        <Segment
          label="AI infrastructure"
          options={[
            ["gpu", "GPU rentals"],
            ["tokens", "Tokens"],
          ]}
          value={tab}
          onChange={set}
        />
        <Link url={links.ai} label="AI hub" />
      </div>
      <Compute key={tab} gpu={tab === "gpu"} />
    </div>
  );
}
export function IndicatorWidget({ kind }: { kind: "economy" | "compute" }) {
  return (
    <WidgetFrame
      label={kind === "economy" ? "US economy" : "AI infrastructure"}
    >
      {kind === "economy" ? <Economy /> : <Infrastructure />}
    </WidgetFrame>
  );
}
function MetricRow({ item }: { item: Metric }) {
  const [expanded, set] = useState(false);
  const { data, isLoading } = useAlt<Sample[] | { observations: Point[] }>(
    item.series ? "fred.series" : "market.indicators",
    item.series
      ? { id: item.series, from: `${new Date().getFullYear() - 6}-01-01` }
      : { feed: item.feed ?? "" },
    hour,
  );
  const points = !data
    ? []
    : Array.isArray(data.data)
      ? data.data.filter((p) => p.label === item.name)
      : transform(data.data.observations, item.mode);
  const last = points.at(-1);
  const prev = points.at(-2);
  return (
    <div className="metric">
      <button
        className="indicator-row"
        type="button"
        aria-expanded={expanded}
        onClick={() => set(!expanded)}
      >
        <span>
          {expanded ? "−" : "+"} {item.name}
        </span>
        <small>
          {last?.date}
          {data?.stale ? " · stale" : ""}
        </small>
        <b>
          {last ? `${number(last.value)} ${item.unit}` : isLoading ? "…" : "—"}
        </b>
        <span>{prev ? number(prev.value) : "—"}</span>
      </button>
      {data && (
        <p className="meta">
          {data.source} · fetched {new Date(data.fetchedAt).toLocaleString()}
          {prev ? ` · Previous ${prev.date}` : ""}
        </p>
      )}
      {expanded && (
        <div className="indicator-block">
          <Plot points={points} unit={item.unit} />
          <div className="indicator-links">
            {!data && !isLoading && <span>Data unavailable</span>}
            {item.series && (
              <Link
                url={`https://fred.stlouisfed.org/series/${item.series}`}
                label={item.series}
              />
            )}
            {item.url && (
              <Link
                url={item.url}
                label={
                  item.url.includes("macromicro")
                    ? "MacroMicro"
                    : "Trading Economics"
                }
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
export function EconomicMonitor({ catalog }: { catalog: React.ReactNode }) {
  const [tab, set] = useState<"us" | "markets" | "fred">("us");
  return (
    <div className="indicator-block">
      <Segment
        label="Economics"
        value={tab}
        onChange={set}
        options={[
          ["us", "US indicators"],
          ["markets", "Market charts"],
          ["fred", "FRED explorer"],
        ]}
      />
      {tab === "fred" ? (
        catalog
      ) : (
        <>
          {tab === "us" ? (
            <Economy />
          ) : (
            <>
              <Infrastructure />
              <div className="indicator-links">
                <Link
                  url={links.surprise}
                  label="Citi surprises & earnings revisions"
                />
                <Link
                  url="https://yardeni.com/charts/us-economy/us-economic-indicators/citigroup-economic-surprise"
                  label="Citi surprises · Yardeni"
                />
                <Link url={links.delinquency} label="Loan delinquency" />
                <Link url={links.margin} label="S&P 500 & FINRA ratios" />
              </div>
              <p className="meta">
                MacroMicro may require a subscription. FINRA ratio below uses
                debit balances divided by combined free credit balances in cash
                and margin accounts.
              </p>
            </>
          )}
          <div className="metric">
            <div className="indicator-row meta">
              <span>Series · select for chart</span>
              <span>Period</span>
              <span>Latest</span>
              <span>Prior</span>
            </div>
          </div>
          {(tab === "us" ? macro : markets).map((m) => (
            <MetricRow item={m} key={m.name} />
          ))}
        </>
      )}
    </div>
  );
}
function SectorValue({ header, value }: { header: string; value: string }) {
  const signed =
    /^(Change|Perf)\b/.test(header) && /^[+-]?\d+(?:\.\d+)?%$/.test(value);
  if (!signed) return <td>{value}</td>;
  const change = Number.parseFloat(value);
  return (
    <td className={tone(change)}>
      {change > 0 && !value.startsWith("+") ? "+" : ""}
      {value}
    </td>
  );
}
function Groups({ view }: { view: string }) {
  const { data, isLoading } = useAlt<SectorTable>(
    "market.sectors",
    { view },
    900000,
  );
  if (!data)
    return <p>{isLoading ? "Loading sectors…" : "Sector data unavailable"}</p>;
  return (
    <>
      <div style={{ overflowX: "auto" }}>
        <table className="indicator-table">
          <thead>
            <tr>
              {data.data.headers.map((h) => (
                <th key={h}>{h === "Market Cap" ? "Market Cap (USD)" : h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.data.rows.map((r) => (
              <tr key={r[1]}>
                {r.map((v, i) => (
                  <SectorValue
                    key={data.data.headers[i]}
                    header={data.data.headers[i]}
                    value={v}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="meta">
        Finviz · USD · fetched {new Date(data.fetchedAt).toLocaleString()}
        {data.stale ? " · stale" : ""}
      </p>
    </>
  );
}
export function SectorGroups() {
  const [view, set] = useState("110");
  const [open, setOpen] = useState(false);
  return (
    <details
      className="indicator-block"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Finviz · US sector screener</summary>
      <div className="indicator-links">
        <Segment
          label="Finviz"
          options={[
            ["110", "Overview"],
            ["120", "Valuation"],
            ["160", "Financial"],
            ["140", "Performance"],
          ]}
          value={view}
          onChange={set}
        />
        <Link url={links.groups} label="All groups" />
        <Link url={links.sector("410")} label="Sector charts" />
        <Link url={links.sector(view)} label="Open table" />
      </div>
      {open && <Groups key={view} view={view} />}
    </details>
  );
}
