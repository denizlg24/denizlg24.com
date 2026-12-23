import "server-only";
import { connection } from "next/server";
import { cache } from "react";
import type { ChartPoint } from "@/components/response-chart";
import {
  type AuditRow,
  auditResult,
  type BackupRow,
  type CommandRow,
  type HistoryCounts,
  type IncidentDetail,
  type IncidentRow,
  type MaintenanceRow,
  RANGE_MS,
  type Range,
  type SampleRow,
  type ServiceDay,
  type ServiceRow,
  type SourceRow,
} from "./admin-rows";
import { adminSession } from "./auth";
import { backupHealth, backupStateLabel } from "./backups";
import { catalog, drJobs, isRetiredBackupJob } from "./catalog";
import { resolveBinding, resolveServices, type StatusConfig } from "./config";
import { collections, statusConfig } from "./db";
import {
  dailyHealth,
  freshStatus,
  maintenanceCovers,
  maintenanceOccurrence,
} from "./health";
import type { Backup, Command, Incident, Maintenance } from "./model";

export type AdminGate =
  | { kind: "ok"; user: { id: string; username: string } }
  | { kind: "signed-out" }
  | { kind: "auth-unavailable" };

export const adminGate = cache(async (): Promise<AdminGate> => {
  // Everything after the gate reads the clock and the store per request.
  await connection();
  try {
    const user = await adminSession();
    return user
      ? { kind: "ok", user: { id: user.id, username: user.username } }
      : { kind: "signed-out" };
  } catch {
    return { kind: "auth-unavailable" };
  }
});

/** Pages re-check the session themselves: a layout is not re-run on navigation. */
export async function signedIn(): Promise<boolean> {
  return (await adminGate()).kind === "ok";
}

export const loadConfig = cache(
  async (): Promise<StatusConfig> => statusConfig(),
);

const loadSnapshot = cache(async () => {
  const c = await collections();
  return c.snapshots.findOne({ _id: "latest" });
});

export async function loadSnapshotMeta(): Promise<{
  at: string | null;
  warnings: string[];
}> {
  const snapshot = await loadSnapshot();
  return { at: snapshot?.at ?? null, warnings: snapshot?.warnings ?? [] };
}

/** Every tile the collector knows about, hidden ones included. */
export const loadServices = cache(async (): Promise<ServiceRow[]> => {
  const [snapshot, config] = await Promise.all([loadSnapshot(), loadConfig()]);
  const observed = snapshot?.services ?? catalog;
  const defaults = new Map(observed.map((service) => [service.id, service]));
  const now = Date.now();
  const resolved = resolveServices(observed, {
    ...config,
    services: Object.fromEntries(
      [
        ...new Set([
          ...Object.keys(config.services),
          ...observed.map((s) => s.id),
        ]),
      ].map((id) => [id, { ...config.services[id], visible: true }]),
    ),
  });
  return resolved.map((service) => {
    const original = defaults.get(service.id) ?? service;
    return {
      id: service.id,
      name: service.name,
      defaultName: original.name,
      group: service.group,
      defaultGroup: original.group,
      description: service.description,
      defaultDescription: original.description,
      visible: config.services[service.id]?.visible !== false,
      status: freshStatus(service.status, service.checkedAt, now),
      observed: service.observed ?? null,
      since: service.since ?? null,
      checkedAt: service.checkedAt,
      latencyMs: service.latencyMs,
      evidence: service.evidence,
    };
  });
});

export function toIncidentRow(incident: Incident): IncidentRow {
  const last = incident.updates.at(-1);
  return {
    id: incident._id,
    title: incident.title,
    serviceIds: incident.serviceIds,
    source: incident._id.startsWith("auto:")
      ? "auto"
      : incident._id.startsWith("manual:")
        ? "manual"
        : "betterstack",
    state: incident.resolvedAt
      ? "resolved"
      : incident.recoveredAt
        ? "recovering"
        : incident.acknowledgedAt
          ? "acknowledged"
          : "open",
    phase: incident.resolvedAt ? "resolved" : (last?.state ?? "investigating"),
    startedAt: incident.startedAt,
    acknowledgedAt: incident.acknowledgedAt,
    recoveredAt: incident.recoveredAt ?? null,
    resolvedAt: incident.resolvedAt,
    cause: incident.cause,
    verdict: incident.agentVerdict ?? null,
    runId: incident.agentRunId ?? null,
    issueUrl: incident.issueUrl ?? null,
    betterStackId: incident.betterStackId,
    updateCount: incident.updates.length,
  };
}

export async function loadIncidents(limit = 500): Promise<IncidentRow[]> {
  const c = await collections();
  const rows = await c.incidents
    .find({}, { projection: { evidence: 0 } })
    .sort({ startedAt: -1 })
    .limit(limit)
    .toArray();
  return rows.map((row) => toIncidentRow({ ...row, evidence: [] }));
}

export const loadOpenIncidents = cache(async (): Promise<IncidentRow[]> => {
  const c = await collections();
  const rows = await c.incidents
    .find({ resolvedAt: null }, { projection: { evidence: 0 } })
    .sort({ startedAt: -1 })
    .limit(100)
    .toArray();
  return rows.map((row) => toIncidentRow({ ...row, evidence: [] }));
});

export async function loadIncident(id: string): Promise<IncidentDetail | null> {
  const c = await collections();
  const incident = await c.incidents.findOne({ _id: id });
  if (!incident) return null;
  return {
    ...toIncidentRow(incident),
    evidence: incident.evidence,
    updates: incident.updates,
  };
}

export function toMaintenanceRow(
  window: Maintenance,
  now: number,
): MaintenanceRow {
  const next = maintenanceOccurrence(window, now);
  const state = window.cancelledAt
    ? "cancelled"
    : maintenanceCovers(window, now)
      ? "active"
      : Date.parse(next.startsAt) > now
        ? "upcoming"
        : "past";
  return {
    id: window._id,
    title: window.title,
    description: window.description,
    serviceIds: window.serviceIds,
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    repeat: window.repeat ?? null,
    cancelledAt: window.cancelledAt,
    author: window.author,
    state,
    nextStartsAt: next.startsAt,
    nextEndsAt: next.endsAt,
  };
}

export async function loadMaintenance(): Promise<MaintenanceRow[]> {
  const c = await collections();
  const now = Date.now();
  const rows = await c.maintenance
    .find({})
    .sort({ startsAt: -1 })
    .limit(500)
    .toArray();
  return rows.map((row) => toMaintenanceRow(row, now));
}

export async function loadMaintenanceWindow(
  id: string,
): Promise<MaintenanceRow | null> {
  const c = await collections();
  const row = await c.maintenance.findOne({ _id: id });
  return row ? toMaintenanceRow(row, Date.now()) : null;
}

function placeholderBackup(job: (typeof drJobs)[number]): Backup {
  return {
    id: job.id,
    name: job.name,
    provider: "dr",
    profile: job.profile,
    job: job.job,
    status: "unknown",
    reportedAt: "",
    runId: null,
    startedAt: null,
    completedAt: null,
    lastSuccessAt: null,
    nextRunAt: null,
    durationMs: null,
    sizeBytes: null,
    enabled: true,
    schedule: null,
    detail: null,
    verification: null,
  };
}

function toBackupRow(backup: Backup, now: number): BackupRow {
  const { id, name, provider, profile, job, status, reportedAt, runId } =
    backup;
  return {
    id,
    name: drJobs.find((entry) => entry.id === id)?.name ?? name,
    provider,
    ...(profile ? { profile } : {}),
    ...(job ? { job } : {}),
    status,
    reportedAt,
    runId,
    startedAt: backup.startedAt,
    completedAt: backup.completedAt,
    lastSuccessAt: backup.lastSuccessAt,
    nextRunAt: backup.nextRunAt,
    durationMs: backup.durationMs,
    sizeBytes: backup.sizeBytes,
    enabled: backup.enabled,
    schedule: backup.schedule,
    detail: backup.detail,
    verification: backup.verification,
    health: backupHealth(backup, now),
    stateLabel: backupStateLabel(backup, now),
  };
}

export const loadBackups = cache(async (): Promise<BackupRow[]> => {
  const c = await collections();
  const now = Date.now();
  const stored = await c.backups
    .find({})
    .sort({ provider: 1, name: 1 })
    .toArray();
  const rows = stored
    .filter((backup) => !isRetiredBackupJob(backup.job))
    .map((backup) => toBackupRow(backup, now));
  for (const job of drJobs)
    if (!rows.some((row) => row.id === job.id))
      rows.push(toBackupRow(placeholderBackup(job), now));
  return rows;
});

export async function loadBackupRuns(id: string): Promise<BackupRow[]> {
  const c = await collections();
  const now = Date.now();
  const runs = await c.backupRuns
    .find({ id })
    .sort({ startedAt: -1 })
    .limit(50)
    .toArray();
  return runs.map((run) => ({
    ...toBackupRow(run, now),
    runId: run.runId ?? run._id,
  }));
}

function toCommandRow(command: Command): CommandRow {
  return {
    id: command._id,
    profile: command.profile,
    job: command.job,
    action: command.action,
    schedule: command.schedule,
    enabled: command.enabled,
    state: command.state,
    createdAt: command.createdAt.toISOString(),
    completedAt: command.completedAt?.toISOString() ?? null,
    actor: command.actor,
    detail: command.detail,
  };
}

export async function loadCommands(
  filter: { profile?: Command["profile"]; job?: Command["job"] } = {},
): Promise<CommandRow[]> {
  const c = await collections();
  const rows = await c.commands
    .find({
      ...(filter.profile ? { profile: filter.profile } : {}),
      ...(filter.job ? { job: filter.job } : {}),
    })
    .sort({ createdAt: -1 })
    .limit(50)
    .toArray();
  return rows.map(toCommandRow);
}

export async function loadAudit(limit = 1000): Promise<AuditRow[]> {
  const c = await collections();
  const rows = await c.audit.find({}).sort({ at: -1 }).limit(limit).toArray();
  return rows.map((row) => ({
    id: row._id,
    at: row.at.toISOString(),
    actor: row.actor,
    action: row.action,
    target: row.target,
    outcome: row.outcome,
    result: auditResult(row.outcome),
  }));
}

export async function loadSources(): Promise<SourceRow[]> {
  const c = await collections();
  const [sources, config] = await Promise.all([
    c.sources.find({}).sort({ kind: 1, name: 1 }).toArray(),
    loadConfig(),
  ]);
  return sources.map((source) => ({
    id: source._id,
    kind: source.kind,
    externalId: source.externalId,
    name: source.name,
    url: source.url,
    monitorType: source.monitorType,
    upstreamStatus: source.upstreamStatus,
    lastCheckedAt: source.lastCheckedAt,
    lastSeenAt: source.lastSeenAt,
    missingSince: source.missingSince,
    binding: resolveBinding(config, source),
    explicit: config.bindings[source._id] !== undefined,
  }));
}

export async function loadSamples(
  serviceId: string,
  limit = 240,
): Promise<SampleRow[]> {
  const c = await collections();
  const rows = await c.samples
    .find({ serviceId })
    .sort({ at: -1 })
    .limit(limit)
    .toArray();
  return rows.map((row) => ({
    id: row._id,
    at: row.at.toISOString(),
    status: row.status,
    observed: row.observed ?? row.status,
    latencyMs: row.latencyMs,
    evidence: row.evidence,
  }));
}

export async function loadServiceDays(
  serviceId: string,
  days = 90,
): Promise<ServiceDay[]> {
  const c = await collections();
  const now = Date.now();
  const since = new Date(now - (days - 1) * 86400_000)
    .toISOString()
    .slice(0, 10);
  const rows = await c.daily
    .find(
      { serviceId, day: { $gte: since } },
      { projection: { _id: 0, expiresAt: 0 } },
    )
    .toArray();
  const byDay = new Map(rows.map((row) => [row.day, row]));
  return Array.from({ length: days }, (_, index) => {
    const day = new Date(now - (days - 1 - index) * 86400_000)
      .toISOString()
      .slice(0, 10);
    const row = byDay.get(day);
    return {
      day,
      status: dailyHealth(row),
      measured: row ? row.operational + row.degraded + row.down : 0,
      down: row?.down ?? 0,
    };
  });
}

export async function loadServiceIncidents(
  serviceId: string,
  limit = 10,
): Promise<IncidentRow[]> {
  const c = await collections();
  const rows = await c.incidents
    .find({ serviceIds: serviceId }, { projection: { evidence: 0 } })
    .sort({ startedAt: -1 })
    .limit(limit)
    .toArray();
  return rows.map((row) => toIncidentRow({ ...row, evidence: [] }));
}

export async function loadMetrics(
  serviceId: string,
  region: string,
  range: Range,
) {
  const c = await collections();
  const duration = RANGE_MS[range];
  const step =
    duration <= RANGE_MS.hour
      ? 30_000
      : duration <= RANGE_MS.day
        ? 300_000
        : duration <= RANGE_MS.week
          ? 1800_000
          : 7200_000;
  const to = Date.now();
  const from = to - duration;
  const match = {
    serviceId,
    region,
    at: { $gte: new Date(from), $lte: new Date(to) },
  };
  const [regions, points, summary, incidents] = await Promise.all([
    c.timings.distinct("region", { serviceId }),
    c.timings
      .aggregate<ChartPoint>(
        [
          { $match: match },
          {
            $group: {
              _id: {
                $multiply: [
                  { $floor: { $divide: [{ $toLong: "$at" }, step] } },
                  step,
                ],
              },
              total: { $avg: "$total" },
              peak: { $max: "$total" },
              dns: { $avg: "$dns" },
              connection: { $avg: "$connection" },
              tls: { $avg: "$tls" },
              transfer: { $avg: "$transfer" },
            },
          },
          {
            $project: {
              _id: 0,
              at: "$_id",
              total: 1,
              peak: 1,
              dns: 1,
              connection: 1,
              tls: 1,
              transfer: 1,
            },
          },
          { $sort: { at: 1 } },
        ],
        { maxTimeMS: 8000 },
      )
      .toArray(),
    c.timings
      .aggregate<{ count: number; average: number; peak: number }>(
        [
          { $match: match },
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              average: { $avg: "$total" },
              peak: { $max: "$total" },
            },
          },
        ],
        { maxTimeMS: 8000 },
      )
      .toArray(),
    c.incidents
      .find(
        {
          serviceIds: serviceId,
          startedAt: { $lte: new Date(to).toISOString() },
          $or: [
            { resolvedAt: null },
            { resolvedAt: { $gte: new Date(from).toISOString() } },
          ],
        },
        { projection: { startedAt: 1, resolvedAt: 1 } },
      )
      .toArray(),
  ]);
  const stat = summary[0];
  return {
    from,
    to,
    regions: regions.filter(
      (value): value is string => typeof value === "string",
    ),
    points,
    summary: {
      count: stat?.count ?? 0,
      average: stat?.average ?? null,
      peak: stat?.peak ?? null,
    },
    outages: incidents.map((incident) => ({
      from: Date.parse(incident.startedAt),
      to: incident.resolvedAt ? Date.parse(incident.resolvedAt) : to,
    })),
  };
}

export async function loadHistoryCounts(): Promise<HistoryCounts> {
  const c = await collections();
  const [samples, daily, timings, incidents, maintenance] = await Promise.all([
    c.samples.estimatedDocumentCount(),
    c.daily.estimatedDocumentCount(),
    c.timings.estimatedDocumentCount(),
    c.incidents.estimatedDocumentCount(),
    c.maintenance.estimatedDocumentCount(),
  ]);
  return { samples, daily, timings, incidents, maintenance };
}
