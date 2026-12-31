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
import { downloadCsv } from "@/lib/export";
import {
  infrastructureWindow,
  links,
  type Metric,
  macro,
  markets,
  type Point,
  type Sample,
  type SectorTable,
  transform,
} from "@/lib/market-indicators";
import { amount, percent, tone } from "@/lib/utils";
import { Segment, useAlt } from "./alt/market";
import { WidgetFrame } from "./desk/frame";

const number = (n: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: 3 });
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
function Plot({
  points,
  unit,
  height = 155,
}: {
  points: Point[];
  unit: string;
  height?: number;
}) {
  if (points.length < 2) return null;
  return (
    <div style={{ height, minWidth: 0 }}>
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
function changeText(value: number, previous?: number, scale = 1) {
  if (previous === undefined) return "—";
  const delta = Number(((value - previous) * scale).toFixed(3));
  return `${delta > 0 ? "+" : ""}${delta}`;
}
function ObservationHistory({
  points,
  label,
  source,
  unit,
  scale = 1,
  changeUnit = "",
}: {
  points: Point[];
  label: string;
  source: string;
  unit: string;
  scale?: number;
  changeUnit?: string;
}) {
  if (!points.length) return null;
  const rows = points.map(({ date, value }, i) => ({
    date,
    value,
    change: changeText(value, points[i - 1]?.value, scale),
    series: label,
    source,
    unit,
    changeUnit: changeUnit || unit,
  }));
  return (
    <details>
      <summary>History · {rows.length} observations</summary>
      <button
        type="button"
        className="desk-link"
        onClick={() => downloadCsv(rows, label.replace(/[^a-z0-9]+/gi, "-"))}
      >
        Download CSV
      </button>
      <div className="infra-history">
        <table className="indicator-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>{unit}</th>
              <th>Change ({changeUnit || unit})</th>
            </tr>
          </thead>
          <tbody>
            {rows.reverse().map((row) => (
              <tr key={row.date}>
                <td>{row.date}</td>
                <td>
                  {row.value.toLocaleString("en-US", {
                    maximumFractionDigits: 4,
                  })}
                </td>
                <td>{row.change}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function ForecastMonitor({ policy = false }: { policy?: boolean }) {
  const [quarter, setQuarter] = useState("");
  const [contract, setContract] = useState("1");
  const { data, isLoading } = useAlt<Sample[]>(
    "market.indicators",
    { feed: policy ? `fedfunds${contract}` : "gdpnow" },
    hour,
  );
  const rows = data?.data ?? [];
  const labels = [...new Set(rows.map((r) => r.label))].reverse();
  const selected = !policy && labels.includes(quarter) ? quarter : labels[0];
  const points = rows.filter((r) => r.label === selected);
  const last = points.at(-1),
    prev = points.at(-2);
  const scale = policy ? 100 : 1;
  const changeUnit = policy ? "bp" : "pp";
  const fmt = (n: number) => n.toFixed(policy ? 3 : 2);
  const values = points.map((p) => p.value);
  return (
    <section className="indicator-block infra-series">
      <div className="indicator-links">
        <h2>{policy ? "Fed funds futures" : "Atlanta Fed GDPNow"}</h2>
        {policy ? (
          <Segment
            label="Contract month"
            value={contract}
            onChange={setContract}
            options={[
              ["1", "+1 month"],
              ["3", "+3 months"],
              ["6", "+6 months"],
            ]}
          />
        ) : (
          <select
            className="studio-select"
            aria-label="Forecast quarter"
            value={selected ?? ""}
            onChange={(e) => setQuarter(e.target.value)}
          >
            {labels.map((label) => (
              <option key={label}>{label}</option>
            ))}
          </select>
        )}
        <a className="indicator-link" href="#monitor?fn=ECO">
          Economics →
        </a>
        <Link
          url={policy ? links.fedWatch : links.gdpNow}
          label={policy ? "CME FedWatch probabilities" : "Atlanta Fed"}
        />
      </div>
      <p className="meta">
        {policy
          ? "The chart tracks one contract over time. 100 minus its price gives the implied average effective rate for that month. See CME FedWatch for meeting probabilities."
          : "Annualized real GDP growth estimate. Each point is a forecast for the selected quarter. Changes are in percentage points."}
      </p>
      {last && data ? (
        <>
          <div className="infra-print">
            <strong>{fmt(last.value)}%</strong> {last.label} · {last.date}
            {prev && (
              <span className={tone(last.value - prev.value)}>
                {changeText(last.value, prev.value, scale)} {changeUnit} since{" "}
                {prev.date}
              </span>
            )}
          </div>
          <Plot points={points} unit="%" height={280} />
          <div className="infra-stats">
            <span>
              Low <b>{fmt(Math.min(...values))}%</b>
            </span>
            <span>
              High <b>{fmt(Math.max(...values))}%</b>
            </span>
            <span>
              Since first observation{" "}
              <b>
                {changeText(last.value, points[0]?.value, scale)} {changeUnit}
              </b>
            </span>
          </div>
          <p className="meta">
            {data.source} · fetched {new Date(data.fetchedAt).toLocaleString()}
            {data.stale ? " · stale" : ""}
          </p>
          <ObservationHistory
            points={points}
            label={`${policy ? "Fed funds" : "GDPNow"} ${selected}`}
            source={data.source}
            unit="%"
            changeUnit={changeUnit}
            scale={scale}
          />
        </>
      ) : (
        <p>{isLoading ? "Loading history…" : "History unavailable"}</p>
      )}
    </section>
  );
}

function Economy() {
  const { data, isLoading } = useAlt<Sample[]>(
    "market.indicators",
    { feed: "gdpnow" },
    hour,
  );
  const last = data?.data.at(-1);
  const { data: rates } = useAlt<Sample[]>(
    "market.indicators",
    { feed: "fedfunds1" },
    hour,
  );
  const rate = rates?.data.at(-1),
    prior = rates?.data.at(-2);
  const forecasts = data?.data.filter((p) => p.label === last?.label) ?? [];
  const prev = forecasts.at(-2);
  return (
    <div className="indicator-block">
      <div className="indicator-links">
        <a className="indicator-link" href="#monitor?fn=GDPNOW">
          GDPNow history →
        </a>
        <a className="indicator-link" href="#monitor?fn=FEDFUNDS">
          Fed funds futures →
        </a>
        <Link url={links.fedWatch} label="CME FedWatch" />
      </div>
      {last ? (
        <>
          <div className="indicator-value">
            <strong>{number(last.value)}%</strong> {last.label} · annualized ·{" "}
            {last.date}{" "}
            {prev && (
              <span className={tone(last.value - prev.value)}>
                {changeText(last.value, prev.value)} pp vs prior forecast
              </span>
            )}
            {data?.stale ? " · stale" : ""}
          </div>
          <Plot points={forecasts} unit="%" />
        </>
      ) : (
        <p>{isLoading ? "Loading GDPNow…" : "GDPNow unavailable"}</p>
      )}
      {rate && (
        <p className="meta">
          Fed funds · {rate.label} implied average{" "}
          <b>{rate.value.toFixed(3)}%</b>{" "}
          {prior && `(${changeText(rate.value, prior.value, 100)} bp)`} ·{" "}
          {rate.date}
          {rates?.stale ? " · stale" : ""}
        </p>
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
  const samples = data?.data.filter((p) => p.label === active?.label) ?? [];
  const previous = samples.at(-2);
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
      {active && data && (
        <>
          <p className="meta">
            {active.label} ·{" "}
            {previous
              ? `${changeText(active.value, previous.value)} ${gpu ? "USD / GPU-hour" : "T"} since ${previous.date}`
              : "First observation"}
          </p>
          <Plot points={samples} unit={gpu ? "USD" : "T"} />
          <ObservationHistory
            points={samples}
            label={active.label}
            source={data.source}
            unit={gpu ? "USD / GPU-hour" : "T"}
          />
        </>
      )}
    </div>
  );
}
const gpuRanges = [
  ["7", "7D"],
  ["30", "30D"],
  ["0", "All"],
] as const;
const tokenRanges = [
  ["28", "4W"],
  ["84", "12W"],
  ["0", "All"],
] as const;
function InfrastructureSeries({
  gpu,
  compact = false,
}: {
  gpu: boolean;
  compact?: boolean;
}) {
  const { data, isLoading } = useAlt<Sample[]>(
    "market.indicators",
    { feed: gpu ? "gpuindex" : "tokenhistory" },
    hour,
  );
  const [selected, select] = useState("H100 SXM");
  const [range, setRange] = useState<string>(gpu ? "30" : "84");
  const rows = data?.data ?? [];
  const names = [
    ...new Set(rows.filter((r) => r.date === data?.asOf).map((r) => r.label)),
  ];
  const name = names.includes(selected) ? selected : names[0];
  const series = rows.filter((r) => r.label === name);
  const period = infrastructureWindow(series, Number(range), gpu ? 1 : 7);
  const unit = gpu ? "USD / GPU-hour" : "trillion tokens";
  const label = gpu ? "GPU rental index" : "Weekly token usage";
  const source = gpu ? "United Compute · CC BY 4.0" : "OpenRouter";
  const url = gpu
    ? "https://unitedcompute.ai/gpu-price-index"
    : "https://openrouter.ai/rankings";
  return (
    <section className="infra-series" aria-label={label}>
      <div className="indicator-links">
        {gpu && name ? (
          <select
            className="studio-select"
            aria-label="GPU model"
            value={name}
            onChange={(event) => select(event.target.value)}
          >
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        ) : (
          <strong>{gpu ? label : "All models"}</strong>
        )}
        <Segment
          label={`${label} history`}
          value={range}
          onChange={setRange}
          options={gpu ? gpuRanges : tokenRanges}
        />
      </div>
      {period ? (
        <>
          <div className="infra-print">
            <strong>{amount(period.last.value)}</strong> {unit}
            <span className={tone(period.change)}>
              {period.delta !== null
                ? `${period.delta > 0 ? "+" : ""}${amount(period.delta)} (${percent(period.change)})`
                : "—"}{" "}
              {gpu ? "vs prior day" : "vs prior week"}
            </span>
          </div>
          <p className="meta">
            {gpu
              ? `${period.last.count} clouds · ${period.last.date} · today provisional`
              : `Week of ${period.last.date} · completed weeks`}
          </p>
          <Plot
            points={period.visible}
            unit={unit}
            height={compact ? 155 : 230}
          />
          <div className="infra-stats">
            <span>
              Low <b>{amount(period.low)}</b>
            </span>
            <span>
              High <b>{amount(period.high)}</b>
            </span>
            <span>
              Period{" "}
              <b className={tone(period.periodChange)}>
                {percent(period.periodChange)}
              </b>
            </span>
          </div>
          {!compact && (
            <details>
              <summary>History · {period.visible.length} observations</summary>
              <button
                type="button"
                className="desk-link"
                onClick={() =>
                  downloadCsv(
                    period.visible.map((p) => ({
                      date: p.date,
                      series: p.label,
                      value: p.value,
                      unit,
                      source,
                    })),
                    gpu ? "gpu-rentals" : "weekly-tokens",
                  )
                }
              >
                Download CSV
              </button>
              <div className="infra-history">
                <table className="indicator-table">
                  <thead>
                    <tr>
                      <th>{gpu ? "Date" : "Week of"}</th>
                      <th>{unit}</th>
                      <th>Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {period.visible
                      .slice()
                      .reverse()
                      .map((point) => {
                        const prev = series.find(
                          (p) =>
                            Date.parse(point.date) - Date.parse(p.date) ===
                            (gpu ? 1 : 7) * 86400000,
                        );
                        const change = prev?.value
                          ? (point.value / prev.value - 1) * 100
                          : null;
                        return (
                          <tr key={point.date}>
                            <td>{point.date}</td>
                            <td>{amount(point.value)}</td>
                            <td className={tone(change)}>{percent(change)}</td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      ) : (
        <p>{isLoading ? "Loading history…" : "History unavailable"}</p>
      )}
      <p className="meta">
        <Link url={url} label={source} />{" "}
        {data &&
          ` · fetched ${new Date(data.fetchedAt).toLocaleString()}${data.stale ? " · stale" : ""}`}
      </p>
    </section>
  );
}
function Infrastructure() {
  const [tab, set] = useState<"gpu" | "tokens">("gpu");
  return (
    <div className="indicator-block">
      <Segment
        label="AI infrastructure"
        options={[
          ["gpu", "GPU rentals"],
          ["tokens", "Tokens"],
        ]}
        value={tab}
        onChange={set}
      />
      <InfrastructureSeries compact key={tab} gpu={tab === "gpu"} />
    </div>
  );
}

export function InfrastructureMonitor() {
  return (
    <div className="indicator-block">
      <div className="indicator-links">
        <h2>AI infrastructure</h2>
        <Link url={links.ai} label="MacroMicro AI hub" />
      </div>
      <div className="infra-grid">
        {[true, false].map((gpu) => (
          <div className="section" key={String(gpu)}>
            <header className="section-head">
              <h2>{gpu ? "GPU rental index" : "Weekly token usage"}</h2>
            </header>
            <InfrastructureSeries gpu={gpu} />
            <p className="meta">
              {gpu
                ? "Median of each cloud’s lowest available on-demand rate for one GPU. Today’s price can change."
                : "Total across OpenRouter’s published weekly series, including other models. The ranking below covers a rolling week."}
            </p>
            <Compute gpu={gpu} />
          </div>
        ))}
      </div>
    </div>
  );
}
export function IndicatorWidget({ kind }: { kind: "economy" | "compute" }) {
  return (
    <WidgetFrame
      label={kind === "economy" ? "US economy" : "AI infrastructure"}
      actions={
        kind === "compute" ? (
          <a className="desk-link" href="#monitor?fn=AIX">
            Monitor →
          </a>
        ) : (
          <a className="desk-link" href="#monitor?fn=ECO">
            Monitor →
          </a>
        )
      }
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
          {last && prev && (
            <p className="meta">
              Change since {prev.date} · {changeText(last.value, prev.value)}{" "}
              {item.unit === "%" ? "pp" : item.unit}
            </p>
          )}
          <Plot points={points} unit={item.unit} />
          {data && (
            <ObservationHistory
              points={points}
              unit={item.unit}
              changeUnit={item.unit === "%" ? "pp" : item.unit}
              source={data.source}
              label={item.name}
            />
          )}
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
              <a className="indicator-link" href="#monitor?fn=AIX">
                AI infrastructure →
              </a>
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
