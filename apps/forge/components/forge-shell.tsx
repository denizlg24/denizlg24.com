"use client";

import { ThemeToggle } from "@repo/cloud-ui/theme";
import type { NavSection, PaletteCommand } from "@repo/console/nav";
import { ConsoleShell } from "@repo/console/shell";
import {
  ArrowUpRight,
  Boxes,
  Container,
  Database,
  Gauge,
  HardDrive,
  HeartPulse,
} from "lucide-react";
import type { ReactNode } from "react";
import { useSession } from "@/components/session-provider";
import {
  containerCondition,
  mergeContainers,
  needsAttention,
} from "@/lib/containers";
import { ENGINES } from "@/lib/engines";
import { CLOUD_URL } from "@/lib/env";
import {
  areaLabel,
  healthRowsFromChecks,
  healthRowsFromSnapshot,
} from "@/lib/health";
import {
  ALL,
  agentQuery,
  checksQuery,
  LIVE_MS,
  platformContainersQuery,
  snapshotQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { CHECK_TONE, CONDITION_TONE, Dot } from "./marks";

function Badge({ count }: { count: number }) {
  if (count === 0) return null;
  return <span className="text-status-critical">{count}</span>;
}

function SourceBanner({
  agentError,
  sentinelError,
}: {
  agentError: string | null;
  sentinelError: string | null;
}) {
  const lines = [
    agentError ? { source: "Host agent", error: agentError } : null,
    sentinelError ? { source: "Health sentinel", error: sentinelError } : null,
  ].filter((line) => line !== null);
  if (lines.length === 0) return null;
  return (
    <div
      role="status"
      className="flex flex-col gap-0.5 border-b border-status-warning/40 bg-status-warning/10 px-4 py-1.5 text-xs text-accent-strong md:px-8"
    >
      {lines.map((line) => (
        <span key={line.source} className="flex min-w-0 items-center gap-2">
          <span className="size-1.5 shrink-0 rounded-full bg-status-warning" />
          <span className="shrink-0">{line.source} unreachable</span>
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {line.error}
          </span>
        </span>
      ))}
    </div>
  );
}

function firstLine(message: string | null | undefined): string | null {
  if (!message) return null;
  return message.split("\n")[0]?.slice(0, 160) ?? null;
}

export function ForgeShell({ children }: { children: ReactNode }) {
  const { user, signOut } = useSession();
  const agent = useQuery(agentQuery, ALL, { intervalMs: LIVE_MS });
  const platformContainers = useQuery(platformContainersQuery, ALL, {
    intervalMs: LIVE_MS,
  });
  const snapshot = useQuery(snapshotQuery, ALL, { intervalMs: LIVE_MS });
  const checks = useQuery(checksQuery, ALL, { intervalMs: 30_000 });

  const containers = mergeContainers(
    agent.data?.agent?.containers ?? null,
    platformContainers.data ?? null,
  );
  const healthRows = snapshot.data?.snapshot
    ? healthRowsFromSnapshot(snapshot.data.snapshot)
    : checks.data
      ? healthRowsFromChecks(checks.data)
      : [];
  const failing = healthRows.filter(
    (row) => row.status === "down" || row.status === "degraded",
  ).length;

  const nav: NavSection[] = [
    {
      items: [
        { href: "/", label: "Overview", icon: Gauge, match: "exact" },
        {
          href: "/health",
          label: "Health",
          icon: HeartPulse,
          badge: <Badge count={failing} />,
          keywords: ["sentinel", "checks", "probes", "status"],
        },
      ],
    },
    {
      label: "Platform",
      items: [
        {
          href: "/engines",
          label: "Engines",
          icon: Database,
          keywords: ["postgres", "mongo", "redis", "meili", "s3", "databases"],
        },
        {
          href: "/storage",
          label: "Storage",
          icon: HardDrive,
          keywords: ["disks", "filesystems", "files", "buckets", "tiering"],
        },
        {
          href: "/containers",
          label: "Containers",
          icon: Container,
          badge: <Badge count={containers.filter(needsAttention).length} />,
          keywords: ["docker", "apps", "logs"],
        },
      ],
    },
  ];

  const commands: PaletteCommand[] = [
    {
      id: "cloud",
      label: "Open the resource console",
      group: "Actions",
      icon: <ArrowUpRight />,
      keywords: ["cloud", "resources", "groups", "sites", "deployments"],
      onSelect: () => window.location.assign(CLOUD_URL),
    },
    ...ENGINES.map((engine) => ({
      id: `engine:${engine.id}`,
      label: engine.label,
      group: "Engines",
      icon: <Database />,
      keywords: [engine.label, engine.id, ...engine.keywords],
      href: `/engines/${engine.id}`,
    })),
    ...containers.map((container) => ({
      id: `container:${container.id}`,
      label: container.name,
      group: "Containers",
      icon: <Dot tone={CONDITION_TONE[containerCondition(container)]} />,
      hint: container.project ?? container.role,
      keywords: [
        container.name,
        container.shortId,
        container.image,
        container.project ?? "",
      ],
      href: `/containers/${encodeURIComponent(container.id)}`,
    })),
    ...healthRows
      .filter((row) => row.status !== "ok")
      .map((row) => ({
        id: `check:${row.id}`,
        label: row.site ? `${row.site.hostname} ${row.site.probe}` : row.check,
        group: "Checks not OK",
        icon: <Dot tone={CHECK_TONE[row.status]} />,
        hint: areaLabel(row.area),
        keywords: [row.check, row.area, row.message ?? ""],
        href: `/health?status=${row.status}&area=${encodeURIComponent(row.area)}`,
      })),
  ];

  return (
    <ConsoleShell
      brand={{
        name: "deniz",
        product: "forge",
        href: "/",
        mark: (
          <img
            src="/forge-icon.png"
            width={18}
            height={18}
            alt=""
            className="size-full rounded-[4px]"
          />
        ),
      }}
      nav={nav}
      footerNav={[
        {
          href: CLOUD_URL,
          label: "Resource console",
          icon: Boxes,
          keywords: ["cloud"],
        },
      ]}
      user={{ name: user.username, detail: user.role }}
      onSignOut={() => void signOut()}
      themeToggle={<ThemeToggle />}
      commands={commands}
      banner={
        <SourceBanner
          agentError={
            agent.data && !agent.data.agent
              ? (firstLine(agent.data.errors.agent) ?? "no snapshot")
              : agent.unreachable
                ? null
                : firstLine(agent.error)
          }
          sentinelError={
            snapshot.data?.configured && !snapshot.data.snapshot
              ? firstLine(snapshot.data.error)
              : null
          }
        />
      }
      storageKey="deniz-forge-sidebar"
    >
      {children}
    </ConsoleShell>
  );
}
