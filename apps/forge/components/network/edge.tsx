"use client";

import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsoleSection,
  EmptyLine,
  ROW_CONTROL,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { useUrlState } from "@repo/console/use-url-state";
import type {
  DeploymentKind,
  ForgeEdgeRoute,
  ForgeNetworkSnapshot,
  ForgeTunnel,
} from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import {
  Ago,
  Dot,
  formatCount,
  formatLatency,
  Meter,
  TONE_TEXT,
  type Tone,
} from "@/components/marks";
import {
  type DnsAnswerState,
  dnsAnswerState,
  type EndpointState,
  type FindingArea,
  type FindingTone,
  formatLease,
  type NetworkFinding,
  publicEndpointRows,
  type RouteTraffic,
  routeDisplayHost,
  routeErrorShare,
  routeTraffic,
  TUNNEL_CONNECTIONS,
  type TunnelHealth,
  tunnelHealth,
} from "@/lib/network";

const HEAD =
  "h-8 min-h-0 border-b text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase";

export const FINDING_TONE: Record<FindingTone, Tone> = {
  critical: "critical",
  warning: "warning",
  info: "info",
};
const AREA_LABEL: Record<FindingArea, string> = {
  collector: "Collector",
  edge: "Edge",
  tunnels: "Tunnels",
  ports: "Ports",
  dns: "DNS",
  tailnet: "Tailnet",
  listeners: "Listeners",
};
const SEVERITY_LABEL: Record<FindingTone, string> = {
  critical: "Critical",
  warning: "Warning",
  info: "Info",
};

export function Findings({
  findings,
}: {
  findings: readonly NetworkFinding[];
}) {
  const url = useUrlState();
  const severities = url.getAll("fsev");
  const areas = url.getAll("farea");
  const query = url.get("fq");
  if (findings.length === 0) return null;
  const filtered = findings.filter(
    (finding) =>
      (severities.length === 0 || severities.includes(finding.tone)) &&
      (areas.length === 0 || areas.includes(finding.area)) &&
      matchesQuery(query, [finding.title, finding.detail, finding.area]),
  );
  const presentAreas = [...new Set(findings.map((finding) => finding.area))];
  return (
    <ConsoleSection label="Needs a look" count={findings.length}>
      {findings.length > 4 ? (
        <FilterBar
          compact
          query={query}
          onQueryChange={(value) => url.set({ fq: value })}
          placeholder="Search findings"
          shown={filtered.length}
          total={findings.length}
          facets={[
            {
              key: "fsev",
              label: "Severity",
              options: (["critical", "warning", "info"] as const)
                .filter((tone) => findings.some((item) => item.tone === tone))
                .map((tone) => ({
                  value: tone,
                  label: SEVERITY_LABEL[tone],
                  icon: <Dot tone={FINDING_TONE[tone]} />,
                  hint: findings.filter((item) => item.tone === tone).length,
                })),
              selected: severities,
              onChange: (value) => url.set({ fsev: value }),
            },
            {
              key: "farea",
              label: "Area",
              options: presentAreas.map((area) => ({
                value: area,
                label: AREA_LABEL[area],
                hint: findings.filter((item) => item.area === area).length,
              })),
              selected: areas,
              onChange: (value) => url.set({ farea: value }),
            },
          ]}
        />
      ) : null}
      <ul className="flex flex-col divide-y divide-border/60">
        {filtered.map((finding) => (
          <li
            key={finding.id}
            className="flex min-h-10 items-center gap-3 py-1.5"
          >
            <Dot
              tone={FINDING_TONE[finding.tone]}
              pulse={finding.tone === "critical"}
            />
            <span className="w-16 shrink-0 text-xs text-muted-foreground">
              {AREA_LABEL[finding.area]}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span
                className={cn(
                  "truncate text-[13px] font-medium",
                  finding.tone === "info"
                    ? "text-accent-strong"
                    : TONE_TEXT[FINDING_TONE[finding.tone]],
                )}
              >
                {finding.title}
              </span>
              {finding.detail ? (
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  {finding.detail}
                </span>
              ) : null}
            </span>
            {finding.since ? (
              <span className="shrink-0 text-xs text-muted-foreground">
                <Ago value={finding.since} suffix />
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </ConsoleSection>
  );
}

const TRAFFIC_TONE: Record<RouteTraffic, Tone> = {
  errors: "critical",
  serving: "good",
  idle: "muted",
  unknown: "muted",
};
const TRAFFIC_LABEL: Record<RouteTraffic, string> = {
  errors: "5xx",
  serving: "Serving",
  idle: "Idle",
  unknown: "No data",
};
const KIND_LABEL: Record<DeploymentKind, string> = {
  production: "Production",
  preview: "Preview",
  environment: "Environment",
};

const ROUTE_ROW =
  "grid min-h-12 grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] items-center gap-x-5 md:grid-cols-[minmax(0,1.8fr)_6rem_minmax(0,0.8fr)_5rem_4.5rem_4.5rem]";

export function EdgeRoutes({
  routes,
  windowMinutes,
  error,
}: {
  routes: readonly ForgeEdgeRoute[];
  windowMinutes: number;
  error: string | null;
}) {
  const url = useUrlState();
  const query = url.get("q");
  const kinds = url.getAll("kind");
  const traffic = url.getAll("traffic");
  const filtered = routes.filter(
    (route) =>
      (kinds.length === 0 ||
        (route.kind !== null && kinds.includes(route.kind))) &&
      (traffic.length === 0 || traffic.includes(routeTraffic(route))) &&
      matchesQuery(query, [
        route.project,
        route.upstream,
        ...route.hostnames,
        ...route.redirectHostnames,
      ]),
  );
  const total = routes.reduce((sum, route) => sum + (route.requests ?? 0), 0);
  const presentKinds = (
    ["production", "environment", "preview"] as const
  ).filter((kind) => routes.some((route) => route.kind === kind));

  return (
    <ConsoleSection label="Edge routes" count={routes.length}>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search hostnames, projects, upstreams"
        shown={filtered.length}
        total={routes.length}
        facets={[
          {
            key: "traffic",
            label: "Traffic",
            options: (["errors", "serving", "idle", "unknown"] as const)
              .filter((value) =>
                routes.some((route) => routeTraffic(route) === value),
              )
              .map((value) => ({
                value,
                label: TRAFFIC_LABEL[value],
                icon: <Dot tone={TRAFFIC_TONE[value]} />,
                hint: routes.filter((route) => routeTraffic(route) === value)
                  .length,
              })),
            selected: traffic,
            onChange: (value) => url.set({ traffic: value }),
          },
          {
            key: "kind",
            label: "Kind",
            options: presentKinds.map((kind) => ({
              value: kind,
              label: KIND_LABEL[kind],
              hint: routes.filter((route) => route.kind === kind).length,
            })),
            selected: kinds,
            onChange: (value) => url.set({ kind: value }),
          },
        ]}
      >
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {formatCount(total)} req · {windowMinutes}m
        </span>
      </FilterBar>
      {error && routes.length === 0 ? (
        <EmptyLine label={error} />
      ) : filtered.length === 0 ? (
        <EmptyLine label={routes.length === 0 ? "No routes" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROUTE_ROW, HEAD)}>
            <span>Route</span>
            <span className="hidden md:block">Kind</span>
            <span className="hidden md:block">Upstream</span>
            <span className="text-right">Requests</span>
            <span className="text-right">5xx</span>
            <span className="hidden text-right md:block">p95</span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {filtered.map((route) => {
              const state = routeTraffic(route);
              const share = routeErrorShare(route);
              const primary = routeDisplayHost(route);
              const aliases = route.hostnames.filter(
                (hostname) => hostname !== primary,
              );
              return (
                <li key={route.deploymentId} className={TABLE_ROW}>
                  <div className={cn(ROUTE_ROW, "py-2")}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Dot tone={TRAFFIC_TONE[state]} />
                      <span className="flex min-w-0 flex-col">
                        <Link
                          href={`/deployments/${route.deploymentId}`}
                          className={ROW_LINK}
                        >
                          {primary}
                        </Link>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {[
                            route.project,
                            aliases.length > 0 ? `+${aliases.length}` : null,
                            route.redirectHostnames.length > 0
                              ? `${route.redirectHostnames.length} redirect${route.redirectHostnames.length === 1 ? "" : "s"}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                      {primary.includes(".") ? (
                        <a
                          href={`https://${primary}`}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open ${primary}`}
                          className={cn(
                            ROW_CONTROL,
                            "shrink-0 text-muted-foreground transition-colors hover:text-accent-strong",
                          )}
                        >
                          <ArrowUpRight className="size-3.5" />
                        </a>
                      ) : null}
                    </span>
                    <span className="hidden text-xs text-muted-foreground md:block">
                      {route.kind ? KIND_LABEL[route.kind] : "—"}
                    </span>
                    <span className="hidden truncate font-mono text-xs text-muted-foreground md:block">
                      {route.upstream}
                    </span>
                    <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                      {formatCount(route.requests)}
                    </span>
                    <span
                      className={cn(
                        "text-right font-mono text-xs tabular-nums",
                        state === "errors"
                          ? "text-status-critical"
                          : "text-muted-foreground",
                      )}
                    >
                      {share === null
                        ? "—"
                        : share === 0
                          ? "0"
                          : `${(share * 100).toFixed(share < 0.01 ? 2 : 1)}%`}
                    </span>
                    <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                      {formatLatency(route.p95Ms)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}

const TUNNEL_TONE: Record<TunnelHealth, Tone> = {
  healthy: "good",
  degraded: "warning",
  down: "critical",
  idle: "muted",
};

const TUNNEL_ROW =
  "grid min-h-12 grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-5 md:grid-cols-[minmax(0,1.4fr)_8rem_minmax(0,1fr)_5rem_6rem]";

export function Tunnels({ tunnels }: { tunnels: readonly ForgeTunnel[] }) {
  return (
    <ConsoleSection label="Tunnels" count={tunnels.length}>
      {tunnels.length === 0 ? (
        <EmptyLine label="No cloudflared units" />
      ) : (
        <div className="flex flex-col">
          <div className={cn(TUNNEL_ROW, HEAD)}>
            <span>Unit</span>
            <span>Connections</span>
            <span className="hidden md:block">Edge</span>
            <span className="hidden text-right md:block">Up</span>
            <span className="hidden text-right md:block">Errors</span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {tunnels.map((tunnel) => {
              const health = tunnelHealth(tunnel);
              const connections = tunnel.connections;
              return (
                <li key={tunnel.unit} className={cn(TUNNEL_ROW, "py-2")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot tone={TUNNEL_TONE[health]} pulse={health === "down"} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-mono text-[13px] text-accent-strong">
                        {tunnel.unit.replace(/\.service$/, "")}
                      </span>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {[
                          tunnel.subState
                            ? `${tunnel.state}/${tunnel.subState}`
                            : tunnel.state,
                          tunnel.metricsAddress,
                          tunnel.restarts > 0
                            ? `${tunnel.restarts} restart${tunnel.restarts === 1 ? "" : "s"}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                  </span>
                  <span className="flex items-center gap-2.5">
                    {connections === null ? (
                      <span className="text-xs text-muted-foreground">—</span>
                    ) : (
                      <>
                        <Meter
                          percent={(connections / TUNNEL_CONNECTIONS) * 100}
                          tone={TUNNEL_TONE[health]}
                          label={`${tunnel.unit} connections`}
                        />
                        <span
                          className={cn(
                            "shrink-0 font-mono text-xs tabular-nums",
                            health === "healthy"
                              ? "text-accent-strong"
                              : TONE_TEXT[TUNNEL_TONE[health]],
                          )}
                        >
                          {connections}/{TUNNEL_CONNECTIONS}
                        </span>
                      </>
                    )}
                  </span>
                  <span className="hidden truncate font-mono text-xs text-muted-foreground md:block">
                    {tunnel.edgeLocations.join(" ") || "—"}
                  </span>
                  <span className="hidden text-right text-xs text-muted-foreground md:block">
                    {tunnel.since ? <Ago value={tunnel.since} /> : "—"}
                  </span>
                  <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                    {tunnel.requestErrors === null
                      ? "—"
                      : `${formatCount(tunnel.requestErrors)} / ${formatCount(tunnel.requests)}`}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}

const ENDPOINT_TONE: Record<EndpointState, Tone> = {
  ok: "good",
  drift: "warning",
  broken: "critical",
  unknown: "muted",
};

const ENDPOINT_ROW =
  "grid min-h-12 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-5 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)]";

export function PublicEndpoints({
  snapshot,
}: {
  snapshot: ForgeNetworkSnapshot;
}) {
  const rows = publicEndpointRows(snapshot);
  return (
    <ConsoleSection label="Public ports" count={rows.length}>
      <div className="flex flex-col">
        <div className={cn(ENDPOINT_ROW, HEAD)}>
          <span>Endpoint</span>
          <span>DNS</span>
          <span className="hidden md:block">Router</span>
          <span className="hidden md:block">Listener</span>
        </div>
        <ul className="flex flex-col divide-y divide-border/60">
          {rows.map((row) => (
            <li key={row.endpoint.service} className="py-2">
              <div className={ENDPOINT_ROW}>
                <span className="flex min-w-0 items-center gap-2.5">
                  <Dot
                    tone={ENDPOINT_TONE[row.state]}
                    pulse={row.state === "broken"}
                  />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[13px] font-medium text-accent-strong">
                      {row.endpoint.hostname}
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {row.endpoint.service} :{row.endpoint.port}
                    </span>
                  </span>
                </span>
                <span
                  className={cn(
                    "truncate font-mono text-xs",
                    row.dnsMatches === false
                      ? "text-status-warning"
                      : row.resolved?.length === 0
                        ? "text-status-critical"
                        : "text-muted-foreground",
                  )}
                >
                  {row.resolved === null
                    ? "—"
                    : row.resolved.length === 0
                      ? "NXDOMAIN"
                      : row.resolved.join(", ")}
                </span>
                <span
                  className={cn(
                    "hidden truncate font-mono text-xs md:block",
                    row.mapping === null && snapshot.upnp !== null
                      ? "text-status-critical"
                      : "text-muted-foreground",
                  )}
                >
                  {row.mapping
                    ? `→ ${row.mapping.internalAddress}:${row.mapping.internalPort} · ${formatLease(row.mapping.leaseSeconds)}`
                    : snapshot.upnp
                      ? "not forwarded"
                      : "—"}
                </span>
                <span
                  className={cn(
                    "hidden truncate font-mono text-xs md:block",
                    row.listener === null && snapshot.listeners.length > 0
                      ? "text-status-critical"
                      : "text-muted-foreground",
                  )}
                >
                  {row.listener
                    ? `${row.listener.process ?? "?"} · ${row.listener.exposure}`
                    : snapshot.listeners.length > 0
                      ? "nothing listening"
                      : "—"}
                </span>
              </div>
              {row.problems.length > 0 ? (
                <p
                  className={cn(
                    "pt-1 pl-[1.125rem] font-mono text-[11px]",
                    TONE_TEXT[ENDPOINT_TONE[row.state]],
                  )}
                >
                  {row.problems.join(" · ")}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </ConsoleSection>
  );
}

const DNS_ROW =
  "grid min-h-10 grid-cols-[minmax(0,1fr)_3.5rem_minmax(0,1fr)] items-center gap-x-5";

const DNS_TONE: Record<DnsAnswerState, Tone> = {
  home: "good",
  proxied: "info",
  drift: "warning",
  empty: "muted",
  resolved: "good",
};

export function DnsAnswers({ snapshot }: { snapshot: ForgeNetworkSnapshot }) {
  const url = useUrlState();
  const query = url.get("dq");
  const types = url.getAll("dtype");
  const answers = snapshot.dns;
  const filtered = answers.filter(
    (answer) =>
      (types.length === 0 || types.includes(answer.type)) &&
      matchesQuery(query, [answer.name, ...answer.values]),
  );
  return (
    <ConsoleSection label="DNS" count={answers.length}>
      {answers.length === 0 ? (
        <EmptyLine label="No names resolved" />
      ) : (
        <>
          <FilterBar
            compact
            query={query}
            onQueryChange={(value) => url.set({ dq: value })}
            placeholder="Search names, answers"
            shown={filtered.length}
            total={answers.length}
            facets={[
              {
                key: "dtype",
                label: "Type",
                options: [...new Set(answers.map((answer) => answer.type))].map(
                  (type) => ({
                    value: type,
                    label: type,
                    hint: answers.filter((answer) => answer.type === type)
                      .length,
                  }),
                ),
                selected: types,
                onChange: (value) => url.set({ dtype: value }),
              },
            ]}
          />
          <ul className="flex flex-col divide-y divide-border/60">
            {filtered.map((answer) => {
              const state = dnsAnswerState(answer, snapshot.publicAddress);
              const tone = DNS_TONE[state];
              return (
                <li
                  key={`${answer.name}|${answer.type}`}
                  className={cn(DNS_ROW, "py-1.5")}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot tone={tone} />
                    <span className="truncate font-mono text-[13px] text-accent-strong">
                      {answer.name}
                    </span>
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {answer.type}
                  </span>
                  <span
                    className={cn(
                      "truncate font-mono text-xs",
                      state === "drift"
                        ? TONE_TEXT.warning
                        : "text-muted-foreground",
                    )}
                  >
                    {answer.values.length === 0
                      ? "no answer"
                      : answer.values.join(", ")}
                    {state === "proxied" ? " · proxied" : ""}
                    {state === "home" ? " · home" : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </ConsoleSection>
  );
}
