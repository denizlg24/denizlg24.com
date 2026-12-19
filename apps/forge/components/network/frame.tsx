"use client";

import {
  ConsolePage,
  ConsoleTabs,
  ConsoleTitle,
  Figures,
  LoadFailure,
} from "@repo/console/page";
import type { ForgeNetworkOverview } from "@repo/schemas/cloud";
import { Skeleton } from "@repo/ui/skeleton";
import type { ReactNode } from "react";
import { Ago, formatCount, MetaList } from "@/components/marks";
import {
  networkFindings,
  publicEndpointRows,
  routeTraffic,
  tunnelHealth,
} from "@/lib/network";
import { ALL, networkQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

export const NETWORK_REFRESH_MS = 30_000;

/** The shared read every Network tab renders from. */
export function useNetwork() {
  return useQuery(networkQuery, ALL, { intervalMs: NETWORK_REFRESH_MS });
}

function NetworkFigures({ overview }: { overview: ForgeNetworkOverview }) {
  const snapshot = overview.snapshot;
  const routes = overview.routes;
  const requests = routes.reduce(
    (sum, route) => sum + (route.requests ?? 0),
    0,
  );
  const failingRoutes = routes.filter(
    (route) => routeTraffic(route) === "errors",
  ).length;
  const tunnels = snapshot?.tunnels ?? [];
  const running = tunnels.filter((tunnel) => tunnelHealth(tunnel) !== "idle");
  const healthy = running.filter(
    (tunnel) => tunnelHealth(tunnel) === "healthy",
  ).length;
  const endpoints = snapshot ? publicEndpointRows(snapshot) : [];
  const reachable = endpoints.filter((row) => row.state === "ok").length;
  const peers = snapshot?.tailnet?.peers ?? [];
  const online = peers.filter((peer) => peer.online).length;

  return (
    <Figures
      figures={[
        {
          label: "Edge",
          value: formatCount(requests),
          href: "/network/edge",
          detail: `${routes.length} routes · ${overview.trafficWindowMinutes}m${
            failingRoutes > 0 ? ` · ${failingRoutes} 5xx` : ""
          }`,
          tone: failingRoutes > 0 ? "warning" : "default",
        },
        {
          label: "Tunnels",
          value: running.length === 0 ? "—" : `${healthy}/${running.length}`,
          detail: `${tunnels.length - running.length} idle`,
          tone:
            running.length === 0
              ? "muted"
              : healthy === running.length
                ? "good"
                : running.some((tunnel) => tunnelHealth(tunnel) === "down")
                  ? "critical"
                  : "warning",
        },
        {
          label: "Public ports",
          value:
            endpoints.length === 0 ? "—" : `${reachable}/${endpoints.length}`,
          detail: endpoints.map((row) => row.endpoint.port).join(" "),
          tone: endpoints.some((row) => row.state === "broken")
            ? "critical"
            : reachable === endpoints.length
              ? "good"
              : "warning",
        },
        {
          label: "Tailnet",
          value: peers.length === 0 ? "—" : `${online}/${peers.length}`,
          href: "/network/tailnet",
          detail: snapshot?.tailnet?.state ?? "unavailable",
          tone:
            snapshot?.tailnet && snapshot.tailnet.state !== "Running"
              ? "critical"
              : "default",
        },
      ]}
    />
  );
}

/** Title, figures and tabs over every Network route. */
export function NetworkFrame({ children }: { children: ReactNode }) {
  const network = useNetwork();
  const overview = network.data;
  const snapshot = overview?.snapshot ?? null;
  const attention = overview
    ? networkFindings(overview).filter((finding) => finding.tone !== "info")
        .length
    : 0;
  const peers = snapshot?.tailnet?.peers ?? [];

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Network"
        meta={
          <MetaList
            items={[
              snapshot?.host ? <span key="host">{snapshot.host}</span> : null,
              snapshot?.publicAddress ? (
                <span key="public" className="font-mono">
                  {snapshot.publicAddress}
                </span>
              ) : null,
              snapshot?.tailnet?.tailnet ? (
                <span key="tailnet">{snapshot.tailnet.tailnet}</span>
              ) : null,
              snapshot ? (
                <span
                  key="collected"
                  className={
                    snapshot.stale.stale ? "text-status-warning" : undefined
                  }
                >
                  collected <Ago value={snapshot.collectedAt} suffix />
                </span>
              ) : null,
            ]}
          />
        }
      />
      {overview ? <NetworkFigures overview={overview} /> : null}
      <ConsoleTabs
        tabs={[
          {
            href: "/network",
            label: "Overview",
            exact: true,
            badge: attention > 0 ? attention : undefined,
          },
          {
            href: "/network/edge",
            label: "Edge routes",
            badge: overview ? overview.routes.length : undefined,
          },
          {
            href: "/network/tailnet",
            label: "Tailnet",
            badge:
              peers.length > 0
                ? `${peers.filter((peer) => peer.online).length}/${peers.length}`
                : undefined,
          },
          {
            href: "/network/host",
            label: "Interfaces & ports",
            badge: snapshot ? snapshot.links.length : undefined,
          },
        ]}
      />
      {overview ? (
        children
      ) : network.loading ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <LoadFailure
          error={network.error}
          onRetry={() => void network.reload()}
        />
      )}
    </ConsolePage>
  );
}

/** What a tab shows when the agent answered but the collector snapshot is missing. */
export function MissingSnapshot({ error }: { error: string | null }) {
  return <LoadFailure error={error ?? "No network snapshot"} />;
}
