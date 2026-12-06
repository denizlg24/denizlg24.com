"use client";

import { type FormEvent, useMemo, useState } from "react";
import useSWR from "swr";
import { z } from "zod";
import { Gate, Provenance, Segment, Stat, Tip } from "@/components/alt/market";
import { api, Empty, SortHead, SymbolLink, useSort } from "@/components/shared";
import type { AltResult } from "@/lib/alt/types";
import {
  maxCustomPeers,
  type Relationships,
  type RelsFund,
  type RelsLookback,
  type RelsPeer,
  relsLookbacks,
} from "@/lib/relationship-types";
import { compact, percent, tone } from "@/lib/utils";

const kinds = ["peers", "supply", "holders", "funds", "officers"] as const;
type Kind = (typeof kinds)[number];
const kindLabels: Record<Kind, string> = {
  peers: "Peers",
  supply: "Supply chain",
  holders: "Holders",
  funds: "Funds & indices",
  officers: "Officers",
};
const nodeCounts = [8, 12, 16, 20, 30] as const;
const symbolPattern = /^[A-Z0-9^][A-Z0-9.^=-]{0,19}$/;

const viewSchema = z.object({
  lookback: z.enum(relsLookbacks).catch("1Y"),
  kinds: z.array(z.enum(kinds)).catch([...kinds]),
  minCorrelation: z.number().min(0).max(0.95).catch(0),
  maxNodes: z.number().int().min(1).max(30).catch(16),
});
type View = z.infer<typeof viewSchema>;
const defaultView: View = {
  lookback: "1Y",
  kinds: [...kinds],
  minCorrelation: 0,
  maxNodes: 16,
};

const listsSchema = z.object({
  custom: z.array(z.string()).catch([]),
  excluded: z.array(z.string()).catch([]),
});
type Lists = z.infer<typeof listsSchema>;

const viewKey = "stockwatcher:rels:view";
const listsKey = (ticker: string) => `stockwatcher:rels:${ticker}`;

function load<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

function persist(key: string, value: object) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or a full quota: the setting simply does not stick.
  }
}

function useRelationships(
  ticker: string,
  lookback: RelsLookback,
  custom: string[],
) {
  const query = new URLSearchParams({ symbol: ticker, fn: "rels", lookback });
  if (custom.length) query.set("custom", custom.toSorted().join(","));
  const { data, error, isLoading, isValidating, mutate } = useSWR<
    AltResult<Relationships>
  >(`/api/security?${query}`, api, {
    errorRetryCount: 1,
    revalidateOnFocus: false,
    keepPreviousData: true,
  });
  return { data, error, isLoading, isValidating, retry: () => void mutate() };
}

const rho = (value: number | null) =>
  value == null ? "—" : value.toFixed(2).replace(/^(-?)0\./, "$1.");
const beta = (value: number | null) =>
  value == null ? "—" : (Math.abs(value) < 0.005 ? 0 : value).toFixed(2);
const fraction = (value: number | null) =>
  value == null ? "—" : `${(value * 100).toFixed(2)}%`;
const visiblePeer = (peer: RelsPeer, shown: Set<Kind>) =>
  (shown.has("peers") && peer.sources.some((source) => source !== "supply")) ||
  (shown.has("supply") && peer.sources.includes("supply"));

export function RelationshipsView({
  ticker,
  select,
}: {
  ticker: string;
  select: (symbol: string) => void;
}) {
  return <Relations key={ticker} ticker={ticker} select={select} />;
}

function Relations({
  ticker,
  select,
}: {
  ticker: string;
  select: (symbol: string) => void;
}) {
  const [view, setViewState] = useState<View>(() =>
    load(viewKey, viewSchema, defaultView),
  );
  const [lists, setListsState] = useState<Lists>(() =>
    load(listsKey(ticker), listsSchema, { custom: [], excluded: [] }),
  );
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const state = useRelationships(ticker, view.lookback, lists.custom);

  const setView = (patch: Partial<View>) =>
    setViewState((current) => {
      const next = { ...current, ...patch };
      persist(viewKey, next);
      return next;
    });
  const setLists = (update: (current: Lists) => Lists) =>
    setListsState((current) => {
      const next = update(current);
      persist(listsKey(ticker), next);
      return next;
    });
  const shown = new Set(view.kinds);
  const toggleKind = (kind: Kind) =>
    setView({
      kinds: shown.has(kind)
        ? view.kinds.filter((item) => item !== kind)
        : [...view.kinds, kind],
    });
  const exclude = (symbol: string) =>
    setLists((current) => ({
      custom: current.custom.filter((item) => item !== symbol),
      excluded: current.custom.includes(symbol)
        ? current.excluded
        : [...new Set([...current.excluded, symbol])],
    }));
  const restore = (symbol: string) =>
    setLists((current) => ({
      ...current,
      excluded: current.excluded.filter((item) => item !== symbol),
    }));

  function addPeer(event: FormEvent) {
    event.preventDefault();
    const symbol = draft.trim().toUpperCase();
    if (!symbol) return;
    if (!symbolPattern.test(symbol) || symbol === ticker) {
      setDraftError(`${symbol} is not a valid peer.`);
      return;
    }
    if (
      !lists.custom.includes(symbol) &&
      lists.custom.length >= maxCustomPeers
    ) {
      setDraftError(`Up to ${maxCustomPeers} added peers.`);
      return;
    }
    setLists((current) => ({
      custom: [...new Set([...current.custom, symbol])],
      excluded: current.excluded.filter((item) => item !== symbol),
    }));
    setDraft("");
    setDraftError(null);
  }

  return (
    <div className="rels term-stack">
      <div className="term-toolbar rels-toolbar">
        <div className="row-actions rels-controls">
          <Segment
            label="Lookback"
            value={view.lookback}
            options={relsLookbacks.map((item) => [item, item] as const)}
            onChange={(lookback) => setView({ lookback })}
          />
          <div className="rels-kinds" role="group" aria-label="Show">
            {kinds.map((kind) => (
              <button
                key={kind}
                type="button"
                className="chip"
                data-kind={kind}
                aria-pressed={shown.has(kind)}
                onClick={() => toggleKind(kind)}
              >
                {kindLabels[kind]}
              </button>
            ))}
          </div>
        </div>
        <div className="row-actions rels-controls">
          <label className="graph-select">
            Min |ρ|
            <input
              type="range"
              min={0}
              max={0.9}
              step={0.05}
              value={view.minCorrelation}
              onChange={(event) =>
                setView({ minCorrelation: Number(event.target.value) })
              }
            />
            <output className="rels-output">{rho(view.minCorrelation)}</output>
          </label>
          <label className="graph-select">
            Nodes
            <select
              value={view.maxNodes}
              onChange={(event) =>
                setView({ maxNodes: Number(event.target.value) })
              }
            >
              {nodeCounts.map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </label>
          <form className="rels-add" onSubmit={addPeer}>
            <input
              className="studio-select"
              placeholder="Add peer"
              value={draft}
              maxLength={20}
              aria-label="Add a peer by ticker"
              aria-invalid={draftError ? true : undefined}
              onChange={(event) => {
                setDraft(event.target.value.toUpperCase());
                setDraftError(null);
              }}
            />
            <button type="submit" className="chip">
              Add
            </button>
          </form>
        </div>
      </div>
      {draftError ? (
        <p className="rels-error" role="alert">
          {draftError}
        </p>
      ) : null}
      <Gate state={state}>
        {(result) => (
          <Body
            result={result}
            view={view}
            shown={shown}
            lists={lists}
            updating={state.isValidating}
            select={select}
            exclude={exclude}
            restore={restore}
          />
        )}
      </Gate>
    </div>
  );
}

function Body({
  result,
  view,
  shown,
  lists,
  updating,
  select,
  exclude,
  restore,
}: {
  result: AltResult<Relationships>;
  view: View;
  shown: Set<Kind>;
  lists: Lists;
  updating: boolean;
  select: (symbol: string) => void;
  exclude: (symbol: string) => void;
  restore: (symbol: string) => void;
}) {
  const data = result.data;
  const excluded = new Set(lists.excluded);
  const pending = lists.custom.filter(
    (symbol) => !data.peers.some((peer) => peer.ticker === symbol),
  );
  const candidates = data.peers.filter(
    (peer) => !excluded.has(peer.ticker) && visiblePeer(peer, shown),
  );
  const passing = candidates.filter(
    (peer) =>
      peer.correlation != null &&
      Math.abs(peer.correlation) >= view.minCorrelation,
  );
  const mapped = passing
    .toSorted(
      (a, b) => Math.abs(b.correlation ?? 0) - Math.abs(a.correlation ?? 0),
    )
    .slice(0, view.maxNodes);
  const measured = data.peers
    .map((peer) => peer.correlation)
    .filter((value): value is number => value != null)
    .toSorted((a, b) => a - b);
  const median = measured.length
    ? measured[Math.floor(measured.length / 2)]
    : null;
  const strongest = data.peers
    .filter((peer) => peer.correlation != null && !excluded.has(peer.ticker))
    .toSorted((a, b) => (b.correlation ?? 0) - (a.correlation ?? 0))[0];
  const counts = (["yahoo", "sector", "supply", "custom"] as const)
    .filter((source) => data.sourceCounts[source])
    .map((source) => `${source} ${data.sourceCounts[source]}`)
    .join(" · ");

  return (
    <>
      <dl className="quant-stats rels-stats">
        <Stat
          label={`${data.ticker} ${data.lookback}`}
          value={
            <span className={tone(data.self.periodReturn)}>
              {data.self.periodReturn == null
                ? "—"
                : percent(data.self.periodReturn * 100)}
            </span>
          }
        />
        <Stat label="Mkt cap" value={compact(data.self.marketCap)} />
        <Stat label="Peers" value={`${data.peers.length}`} />
        <Stat label="Median ρ" value={rho(median)} />
        <Stat
          label="Closest"
          value={
            strongest
              ? `${strongest.ticker} ${rho(strongest.correlation)}`
              : "—"
          }
        />
        <Stat label="Sessions" value={`${data.self.observations}`} />
      </dl>
      <p className="term-source rels-context">
        {[data.sector, data.industry].filter(Boolean).join(" · ") || data.name}
        {counts ? ` · candidates: ${counts}` : ""}
        {updating ? " · updating…" : ""}
        {pending.length ? ` · measuring ${pending.join(", ")}` : ""}
      </p>
      <div className="rels-body">
        <aside className="rels-side" aria-label="Holders and officers">
          {shown.has("holders") ? (
            <SideList
              kind="holders"
              title="Top holders"
              rows={data.holders.map((holder) => ({
                key: holder.holder,
                label: holder.holder,
                value: fraction(holder.percentHeld),
                detail:
                  holder.change == null
                    ? undefined
                    : `${holder.change > 0 ? "+" : ""}${(holder.change * 100).toFixed(1)}%`,
                detailTone: tone(holder.change),
              }))}
            />
          ) : null}
          {shown.has("officers") ? (
            <SideList
              kind="officers"
              title="Officers"
              rows={data.officers.map((officer) => ({
                key: officer.name,
                label: officer.name.replace(/^(Mr|Ms|Mrs|Dr)\.?\s+/, ""),
                value: officer.title?.split(/[,&]/)[0]?.trim() ?? "",
              }))}
            />
          ) : null}
        </aside>
        <PeerMap
          data={data}
          peers={mapped}
          hiddenCount={candidates.length - mapped.length}
          minCorrelation={view.minCorrelation}
          select={select}
          exclude={exclude}
        />
        <aside className="rels-side" aria-label="Funds and indices">
          {shown.has("funds") ? (
            <>
              <SideList
                kind="funds"
                title="Funds & ETFs"
                rows={data.funds.map((fund) => ({
                  key: `${fund.source}-${fund.symbol ?? fund.name}`,
                  label: fund.name,
                  symbol: fund.symbol ?? undefined,
                  value: fundWeight(fund),
                }))}
                select={select}
              />
              <SideList
                kind="funds"
                title="Indices & groups"
                rows={data.indices.map((name) => ({
                  key: name,
                  label: name,
                  value: "",
                }))}
              />
            </>
          ) : null}
        </aside>
      </div>
      <PeerTable
        peers={data.peers.filter((peer) => visiblePeer(peer, shown))}
        lookback={data.lookback}
        excluded={excluded}
        custom={new Set(lists.custom)}
        minCorrelation={view.minCorrelation}
        select={select}
        exclude={exclude}
        restore={restore}
      />
      <Provenance
        result={result}
        detail="ρ and β from daily total returns; β is this ticker on the peer. SPLC links count only once SPLC has run."
      />
    </>
  );
}

function fundWeight(fund: RelsFund) {
  if (fund.source === "sector") return "sector";
  if (fund.weight == null) return "—";
  return fund.weightOf === "fund"
    ? `${fraction(fund.weight)} of fund`
    : fraction(fund.weight);
}

type SideRow = {
  key: string;
  label: string;
  value: string;
  symbol?: string;
  detail?: string;
  detailTone?: string;
};

function SideList({
  kind,
  title,
  rows,
  select,
}: {
  kind: Kind;
  title: string;
  rows: SideRow[];
  select?: (symbol: string) => void;
}) {
  return (
    <section className="rels-list" data-kind={kind}>
      <h4>{title}</h4>
      {rows.length ? (
        <ul>
          {rows.map((row) => (
            <li key={row.key}>
              <span className="rels-list-label" title={row.label}>
                {row.symbol && select ? (
                  <SymbolLink
                    symbol={row.symbol}
                    select={select}
                    label={row.label}
                  />
                ) : null}
                {row.symbol && select ? " " : null}
                {row.label}
              </span>
              <span className="rels-list-value">
                {row.value}
                {row.detail ? (
                  <small className={row.detailTone}> {row.detail}</small>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted rels-none">—</p>
      )}
    </section>
  );
}

const W = 640;
const H = 520;
const CX = W / 2;
const CY = H / 2;
const R_MIN = 70;
const R_MAX = 222;
const X_STRETCH = 1.12;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

const radiusFor = (correlation: number) =>
  R_MIN + (1 - Math.min(1, Math.abs(correlation))) * (R_MAX - R_MIN);

function capRadius(cap: number | null) {
  if (!cap) return 4;
  const t = Math.min(1, Math.max(0, (Math.log10(cap) - 9) / 3.5));
  return 4 + t * 7;
}

function PeerMap({
  data,
  peers,
  hiddenCount,
  minCorrelation,
  select,
  exclude,
}: {
  data: Relationships;
  peers: RelsPeer[];
  hiddenCount: number;
  minCorrelation: number;
  select: (symbol: string) => void;
  exclude: (symbol: string) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const nodes = useMemo(
    () =>
      peers.map((peer, i) => {
        const angle = -Math.PI / 2 + i * GOLDEN;
        const r = radiusFor(peer.correlation ?? 0);
        const x = CX + Math.cos(angle) * r * X_STRETCH;
        const y = CY + Math.sin(angle) * r;
        return { peer, x, y, cos: Math.cos(angle) };
      }),
    [peers],
  );
  const active = nodes.find((node) => node.peer.ticker === hover);
  return (
    <figure className="rels-figure">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="rels-map"
        role="group"
        aria-label={`Peers of ${data.name} by return correlation`}
      >
        {[0.75, 0.5, 0.25].map((level) => (
          <g key={level} className="rels-ring">
            <ellipse
              cx={CX}
              cy={CY}
              rx={radiusFor(level) * X_STRETCH}
              ry={radiusFor(level)}
            />
            <text x={CX + radiusFor(level) * X_STRETCH + 3} y={CY - 3}>
              ρ {rho(level)}
            </text>
          </g>
        ))}
        {nodes.map(({ peer, x, y }) => {
          const strength = Math.abs(peer.correlation ?? 0);
          return (
            <line
              key={`l-${peer.ticker}`}
              x1={CX}
              y1={CY}
              x2={x}
              y2={y}
              className="rels-edge"
              data-sign={(peer.correlation ?? 0) < 0 ? "negative" : "positive"}
              data-active={hover === peer.ticker || undefined}
              strokeWidth={0.6 + strength * 3.4}
              strokeOpacity={0.25 + strength * 0.55}
            />
          );
        })}
        <g className="rels-center">
          <rect x={CX - 62} y={CY - 24} width={124} height={48} />
          <text x={CX} y={CY - 4} className="rels-title">
            {data.ticker}
          </text>
          <text
            x={CX}
            y={CY + 13}
            className={`rels-detail ${tone(data.self.periodReturn)}`}
          >
            {data.self.periodReturn == null
              ? data.lookback
              : `${data.lookback} ${percent(data.self.periodReturn * 100)}`}
          </text>
        </g>
        {nodes.map(({ peer, x, y, cos }) => {
          const radius = capRadius(peer.marketCap);
          const right = cos >= -0.15;
          const lx = x + (right ? radius + 4 : -radius - 4);
          return (
            <g
              key={peer.ticker}
              className="rels-node"
              data-sign={(peer.correlation ?? 0) < 0 ? "negative" : "positive"}
              data-supply={peer.sources.includes("supply") || undefined}
              data-custom={peer.sources.includes("custom") || undefined}
              role="button"
              tabIndex={0}
              aria-label={`${peer.ticker}, correlation ${rho(peer.correlation)}. Enter opens, Delete hides.`}
              onClick={() => select(peer.ticker)}
              onMouseEnter={() => setHover(peer.ticker)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(peer.ticker)}
              onBlur={() => setHover(null)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  select(peer.ticker);
                } else if (
                  event.key === "Delete" ||
                  event.key === "Backspace"
                ) {
                  event.preventDefault();
                  exclude(peer.ticker);
                }
              }}
            >
              <circle cx={x} cy={y} r={radius} />
              <text
                x={lx}
                y={y - 1}
                textAnchor={right ? "start" : "end"}
                className="rels-label"
              >
                {peer.ticker}
              </text>
              <text
                x={lx}
                y={y + 10}
                textAnchor={right ? "start" : "end"}
                className="rels-detail"
              >
                {rho(peer.correlation)}
              </text>
            </g>
          );
        })}
        {!nodes.length ? (
          <text x={CX} y={CY + 60} className="rels-empty">
            {minCorrelation > 0
              ? `No peers at |ρ| ≥ ${rho(minCorrelation)}`
              : "No peers to plot"}
          </text>
        ) : null}
      </svg>
      {active ? (
        <div
          className="rels-tip"
          style={{
            left: `${(active.x / W) * 100}%`,
            top: `${(active.y / H) * 100}%`,
          }}
        >
          <Tip>
            <span>
              <strong>{active.peer.ticker}</strong>{" "}
              <span className="muted">{active.peer.name ?? ""}</span>
            </span>
            <span>
              ρ {rho(active.peer.correlation)} · β {beta(active.peer.beta)} ·{" "}
              <span className={tone(active.peer.periodReturn)}>
                {active.peer.periodReturn == null
                  ? "—"
                  : percent(active.peer.periodReturn * 100)}
              </span>{" "}
              · {compact(active.peer.marketCap)}
            </span>
            <span className="muted">
              {[...active.peer.sources, ...active.peer.roles].join(" · ")}
            </span>
          </Tip>
        </div>
      ) : null}
      <figcaption className="rels-legend">
        <span data-sign="positive">Positive ρ</span>
        <span data-sign="negative">Negative ρ</span>
        <span data-mark="supply">Supply-chain link</span>
        <span className="muted">
          Closer and heavier = more correlated · dot size = market cap
          {hiddenCount > 0 ? ` · ${hiddenCount} below threshold or limit` : ""}
        </span>
      </figcaption>
    </figure>
  );
}

type PeerColumn =
  | "ticker"
  | "name"
  | "correlation"
  | "beta"
  | "periodReturn"
  | "marketCap";

function PeerTable({
  peers,
  lookback,
  excluded,
  custom,
  minCorrelation,
  select,
  exclude,
  restore,
}: {
  peers: RelsPeer[];
  lookback: RelsLookback;
  excluded: Set<string>;
  custom: Set<string>;
  minCorrelation: number;
  select: (symbol: string) => void;
  exclude: (symbol: string) => void;
  restore: (symbol: string) => void;
}) {
  const { sorted, sort, toggle } = useSort<RelsPeer, PeerColumn>(
    peers,
    {
      ticker: (peer) => peer.ticker,
      name: (peer) => peer.name,
      correlation: (peer) => peer.correlation,
      beta: (peer) => peer.beta,
      periodReturn: (peer) => peer.periodReturn,
      marketCap: (peer) => peer.marketCap,
    },
    { key: "correlation", dir: "desc" },
  );
  const rows = [
    ...sorted.filter((peer) => !excluded.has(peer.ticker)),
    ...sorted.filter((peer) => excluded.has(peer.ticker)),
  ];
  if (!rows.length)
    return (
      <Empty title="No peers">Turn on Peers or Supply chain, or add one.</Empty>
    );
  return (
    <section className="term-block term-wide">
      <h3>
        Peer table{" "}
        <small className="muted">
          ·{" "}
          {peers.length -
            peers.filter((peer) => excluded.has(peer.ticker)).length}{" "}
          shown
          {excluded.size
            ? ` · ${[...excluded].filter((symbol) => peers.some((peer) => peer.ticker === symbol)).length} hidden`
            : ""}
        </small>
      </h3>
      <div className="desk-table-wrap term-table-wrap">
        <table className="data-table alt-table rels-table">
          <thead>
            <tr>
              <SortHead
                label="Ticker"
                column="ticker"
                sort={sort}
                toggle={toggle}
              />
              <SortHead
                label="Name"
                column="name"
                sort={sort}
                toggle={toggle}
              />
              <SortHead
                label="ρ"
                column="correlation"
                sort={sort}
                toggle={toggle}
                numeric
              />
              <SortHead
                label="β"
                column="beta"
                sort={sort}
                toggle={toggle}
                numeric
              />
              <SortHead
                label={lookback}
                column="periodReturn"
                sort={sort}
                toggle={toggle}
                numeric
              />
              <SortHead
                label="Mkt cap"
                column="marketCap"
                sort={sort}
                toggle={toggle}
                numeric
              />
              <th>Sources</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((peer) => {
              const hidden = excluded.has(peer.ticker);
              const below =
                peer.correlation == null ||
                Math.abs(peer.correlation) < minCorrelation;
              const onlyCustom =
                custom.has(peer.ticker) &&
                peer.sources.every((source) => source === "custom");
              return (
                <tr
                  key={peer.ticker}
                  data-excluded={hidden || undefined}
                  data-below={(!hidden && below) || undefined}
                >
                  <td>
                    <SymbolLink
                      symbol={peer.ticker}
                      select={select}
                      label={peer.name ?? undefined}
                    />
                  </td>
                  <td className="rels-name" title={peer.name ?? undefined}>
                    {peer.name ?? "—"}
                  </td>
                  <td className="num">
                    <span
                      className="rels-rho"
                      data-sign={
                        (peer.correlation ?? 0) < 0 ? "negative" : "positive"
                      }
                    >
                      <span
                        className="rels-rho-bar"
                        aria-hidden
                        style={{
                          width: `${Math.round(Math.abs(peer.correlation ?? 0) * 100)}%`,
                        }}
                      />
                      {rho(peer.correlation)}
                    </span>
                  </td>
                  <td className="num">{beta(peer.beta)}</td>
                  <td className={`num ${tone(peer.periodReturn)}`}>
                    {peer.periodReturn == null
                      ? "—"
                      : percent(peer.periodReturn * 100)}
                  </td>
                  <td className="num">{compact(peer.marketCap)}</td>
                  <td>
                    <span className="rels-tags">
                      {peer.sources.map((source) => (
                        <span key={source} className="tag" data-source={source}>
                          {source === "supply" && peer.roles.length
                            ? `supply · ${peer.roles.join("/")}`
                            : source}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td className="rels-action">
                    {hidden ? (
                      <button
                        type="button"
                        className="rels-row-action"
                        onClick={() => restore(peer.ticker)}
                      >
                        Restore
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="rels-row-action"
                        onClick={() => exclude(peer.ticker)}
                      >
                        {onlyCustom ? "Remove" : "Hide"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
