"use client";

import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  type Figure,
  Figures,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { cn } from "@repo/ui/utils";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Dot, healthText } from "@/components/health";
import type {
  AuditRow,
  BackupRow,
  IncidentRow,
  ServiceRow,
} from "@/lib/admin-rows";
import { span } from "@/lib/admin-rows";
import { healthLabels } from "@/lib/health";
import { Ago } from "./ago";
import { AuditOutcomeText } from "./audit";
import { backupHref, incidentHref, serviceHref } from "./links";

type Attention = {
  key: string;
  severity: "critical" | "warning";
  kind: string;
  name: string;
  href: string | null;
  reason: string;
  at: string | null;
};

const STALE_MS = 180_000;

function backupNeedsAttention(backup: BackupRow): boolean {
  return (
    backup.health === "down" ||
    backup.health === "degraded" ||
    (backup.health === "unknown" && backup.enabled)
  );
}

function attentionItems({
  services,
  incidents,
  backups,
  warnings,
}: {
  services: ServiceRow[];
  incidents: IncidentRow[];
  backups: BackupRow[];
  warnings: string[];
}): Attention[] {
  const items: Attention[] = [];
  for (const incident of incidents)
    if (incident.state === "open")
      items.push({
        key: `incident:${incident.id}`,
        severity: "critical",
        kind: "Incident",
        name: incident.title,
        href: incidentHref(incident.id),
        reason: `Unacknowledged · ${incident.serviceIds.length} service${incident.serviceIds.length === 1 ? "" : "s"}`,
        at: incident.startedAt,
      });
  for (const service of services) {
    if (!service.visible) continue;
    if (service.status !== "down" && service.status !== "degraded") continue;
    const problem = service.evidence.find(
      (item) => item.status !== "operational",
    );
    items.push({
      key: `service:${service.id}`,
      severity: service.status === "down" ? "critical" : "warning",
      kind: "Service",
      name: service.name,
      href: serviceHref(service.id),
      reason: problem
        ? `${problem.source}: ${problem.detail ?? problem.status}`
        : healthLabels[service.status],
      at: service.since,
    });
  }
  for (const backup of backups)
    if (backupNeedsAttention(backup))
      items.push({
        key: `backup:${backup.id}`,
        severity: backup.health === "down" ? "critical" : "warning",
        kind: "Backup",
        name: backup.name,
        href: backupHref(backup.id),
        reason: backup.stateLabel,
        at: backup.reportedAt || null,
      });
  warnings.forEach((warning, index) => {
    items.push({
      key: `warning:${index}`,
      severity: "warning",
      kind: "warning",
      name: "Collector",
      href: null,
      reason: warning,
      at: null,
    });
  });
  return items.sort(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === "critical" ? -1 : 1) ||
      Date.parse(b.at ?? "0") - Date.parse(a.at ?? "0"),
  );
}

const ATTENTION_ROW =
  "grid grid-cols-[0.375rem_minmax(0,1fr)_4.5rem] items-center gap-x-3 py-2 md:grid-cols-[0.375rem_minmax(0,14rem)_minmax(0,1fr)_4.5rem] md:gap-x-4";

function AttentionList({ items }: { items: Attention[] }) {
  if (items.length === 0) return <EmptyLine label="Nothing needs attention" />;
  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {items.map((item) => (
        <li key={item.key} className={TABLE_ROW}>
          <div className={ATTENTION_ROW}>
            <span
              aria-hidden
              className={cn(
                "mt-[7px] size-1.5 self-start rounded-full",
                item.severity === "critical"
                  ? "bg-status-critical"
                  : "bg-status-warning",
              )}
            />
            <span className="flex min-w-0 flex-col">
              {item.href ? (
                <Link href={item.href} className={ROW_LINK}>
                  {item.name}
                </Link>
              ) : (
                <span className="truncate text-[13px] font-medium text-accent-strong">
                  {item.name}
                </span>
              )}
              <span className="font-mono text-[11px] text-muted-foreground">
                {item.kind}
              </span>
              <span className="truncate text-xs text-foreground md:hidden">
                {item.reason}
              </span>
            </span>
            <span
              className="hidden min-w-0 truncate text-[13px] text-foreground md:block"
              title={item.reason}
            >
              {item.reason}
            </span>
            <span className="text-right text-xs text-muted-foreground">
              <Ago value={item.at} />
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

const SERVICE_ROW =
  "grid min-h-9 grid-cols-[minmax(0,1fr)_5.5rem_3rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_6rem_5rem_3.5rem]";

function ServiceHealth({ services }: { services: ServiceRow[] }) {
  return (
    <div className="flex flex-col">
      <div
        className={cn(
          SERVICE_ROW,
          "h-8 min-h-0 border-b text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground",
        )}
      >
        <span>Service</span>
        <span className="hidden md:block">Group</span>
        <span>Status</span>
        <span className="hidden text-right md:block">Latency</span>
        <span className="text-right">Checked</span>
      </div>
      <ul className="flex flex-col divide-y divide-border/60">
        {services.map((service) => (
          <li key={service.id} className={TABLE_ROW}>
            <div className={SERVICE_ROW}>
              <span className="flex min-w-0 items-center gap-2.5">
                <Dot status={service.status} />
                <Link href={serviceHref(service.id)} className={ROW_LINK}>
                  {service.name}
                </Link>
              </span>
              <span className="hidden truncate text-xs text-muted-foreground md:block">
                {service.group}
              </span>
              <span className={cn("text-[13px]", healthText[service.status])}>
                {healthLabels[service.status]}
              </span>
              <span className="hidden text-right text-xs tabular-nums text-muted-foreground md:block">
                {span(service.latencyMs)}
              </span>
              <span className="text-right text-xs text-muted-foreground">
                <Ago value={service.checkedAt} />
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

const AUDIT_ROW =
  "grid min-h-9 grid-cols-[3rem_minmax(0,1fr)_5rem] items-center gap-x-4 md:grid-cols-[3.5rem_7rem_minmax(0,1fr)_minmax(0,1fr)_6rem]";

function RecentAudit({ entries }: { entries: AuditRow[] }) {
  if (entries.length === 0) return <EmptyLine label="—" />;
  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {entries.map((entry) => (
        <li key={entry.id} className={AUDIT_ROW}>
          <span className="text-xs text-muted-foreground">
            <Ago value={entry.at} />
          </span>
          <span className="hidden truncate text-xs text-foreground md:block">
            {entry.actor}
          </span>
          <span className="truncate font-mono text-xs text-accent-strong">
            {entry.action}
          </span>
          <span className="hidden truncate font-mono text-[11px] text-muted-foreground md:block">
            {entry.target || "—"}
          </span>
          <span className="text-right text-xs">
            <AuditOutcomeText entry={entry} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function AllLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-accent-strong"
    >
      {label}
      <ArrowRight className="size-3" />
    </Link>
  );
}

export function OverviewView({
  services,
  incidents,
  backups,
  audit,
  collectedAt,
  warnings,
  activeMaintenance,
}: {
  services: ServiceRow[];
  incidents: IncidentRow[];
  backups: BackupRow[];
  audit: AuditRow[];
  collectedAt: string | null;
  warnings: string[];
  activeMaintenance: number;
}) {
  const shown = services.filter((service) => service.visible);
  const count = (status: ServiceRow["status"]) =>
    shown.filter((service) => service.status === status).length;
  const down = count("down");
  const degraded = count("degraded");
  const unacknowledged = incidents.filter(
    (incident) => incident.state === "open",
  ).length;
  const backupIssues = backups.filter(backupNeedsAttention).length;
  const stale = !collectedAt || Date.now() - Date.parse(collectedAt) > STALE_MS;

  const figures: Figure[] = [
    {
      label: "Operational",
      value: count("operational"),
      tone: "good",
      detail: `of ${shown.length}`,
      href: "/admin/services?status=operational",
    },
    {
      label: "Degraded",
      value: degraded,
      tone: degraded > 0 ? "warning" : "muted",
      href: degraded > 0 ? "/admin/services?status=degraded" : undefined,
    },
    {
      label: "Down",
      value: down,
      tone: down > 0 ? "critical" : "muted",
      href: down > 0 ? "/admin/services?status=down" : undefined,
    },
    {
      label: "Open incidents",
      value: incidents.length,
      tone:
        unacknowledged > 0
          ? "critical"
          : incidents.length > 0
            ? "warning"
            : "muted",
      detail:
        unacknowledged > 0 ? `${unacknowledged} unacknowledged` : undefined,
      href: "/admin/incidents?state=open&state=acknowledged&state=recovering",
    },
    {
      label: "Last collection",
      value: <Ago value={collectedAt} />,
      tone: stale ? "warning" : "default",
      detail:
        activeMaintenance > 0
          ? `${activeMaintenance} in maintenance`
          : undefined,
    },
    {
      label: "Backups",
      value: backupIssues,
      tone: backupIssues > 0 ? "warning" : "muted",
      detail: `of ${backups.length} need attention`,
      href: "/admin/backups",
    },
  ];

  const attention = attentionItems({ services, incidents, backups, warnings });

  return (
    <ConsolePage>
      <ConsoleTitle title="Overview" />
      <Figures figures={figures} />
      <ConsoleSection label="Attention" count={attention.length || undefined}>
        <AttentionList items={attention} />
      </ConsoleSection>
      <ConsoleSection
        label="Services"
        count={shown.length}
        actions={<AllLink href="/admin/services" label="All services" />}
      >
        <ServiceHealth services={shown} />
      </ConsoleSection>
      <ConsoleSection
        label="Recent"
        actions={<AllLink href="/admin/audit" label="Audit" />}
      >
        <RecentAudit entries={audit} />
      </ConsoleSection>
    </ConsolePage>
  );
}
