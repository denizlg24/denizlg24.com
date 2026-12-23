import { randomUUID } from "node:crypto";
import type {
  StatusIncidentCreateInput,
  StatusIncidentEscalateInput,
  StatusIncidentListQuery,
  StatusIncidentUpdateInput,
  StatusMaintenanceInput,
} from "@repo/schemas/status";
import { z } from "zod";
import { AccessError, cloudRequest } from "./auth";
import { backupHealth, backupRunSummary } from "./backups";
import { betterList, betterRequest, textAttribute } from "./better-stack";
import {
  catalog,
  groups as catalogGroups,
  drJobs,
  isRetiredBackupJob,
} from "./catalog";
import {
  resolveServices,
  type ServiceOverride,
  type SourceBinding,
  type SourceKind,
} from "./config";
import { collections, statusConfig } from "./db";
import { createIssue, ESCALATION_LABELS, githubConfig } from "./github";
import {
  freshStatus,
  maintenanceCovers,
  maintenanceOccurrence,
  overallHealth,
} from "./health";
import { describeEvidence, isProblem } from "./incidents";
import type { Command, Incident, Maintenance, Service } from "./model";
import { fireRoutine, routineConfig, routineFireText } from "./routine";

/**
 * Every write the admin surface and the HTTP API share. The server actions in
 * `app/admin/actions.ts` and the routes under `app/api/admin` both call in
 * here with whoever they authenticated; nothing below reads a request.
 */
export type Actor = { id: string; username: string };

const stamp = () => new Date().toISOString();

// Only what the page actually shows can be named by an incident or a
// maintenance window; a hidden tile would announce impact nobody can see.
export async function visibleServices(): Promise<Service[]> {
  const c = await collections();
  const [snapshot, config] = await Promise.all([
    c.snapshots.findOne({ _id: "latest" }),
    statusConfig(),
  ]);
  return resolveServices(snapshot?.services ?? catalog, config);
}

async function validateServices(ids: string[]) {
  const services = await visibleServices();
  if (ids.some((id) => !services.some((service) => service.id === id)))
    throw new AccessError(
      400,
      "Select services from the latest monitoring report.",
    );
}

export async function audited<T>(
  actor: Actor,
  action: string,
  target: string,
  operation: () => Promise<T>,
  auditId = `${actor.id}:${randomUUID()}`,
): Promise<T> {
  const c = await collections();
  await c.audit.insertOne({
    _id: auditId,
    at: new Date(),
    actor: actor.username,
    action,
    target,
    outcome: "started",
  });
  try {
    const result = await operation();
    await c.audit.updateOne(
      { _id: auditId },
      { $set: { outcome: "completed" } },
    );
    return result;
  } catch (error) {
    await c.audit.updateOne(
      { _id: auditId },
      {
        $set: {
          outcome: `failed: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`,
        },
      },
    );
    throw error;
  }
}

async function loadIncident(id: string): Promise<Incident> {
  const c = await collections();
  const incident = await c.incidents.findOne({ _id: id });
  if (!incident) throw new AccessError(404, "Incident not found.");
  return incident;
}

export async function createIncident(
  actor: Actor,
  input: StatusIncidentCreateInput,
): Promise<Incident> {
  await validateServices(input.serviceIds);
  const c = await collections();
  const now = stamp();
  const incident: Incident = {
    _id: `manual:${randomUUID()}`,
    betterStackId: null,
    title: input.title,
    serviceIds: input.serviceIds,
    startedAt: now,
    acknowledgedAt: now,
    recoveredAt: null,
    resolvedAt: null,
    cause: "Manually reported",
    evidence: [],
    updates: [
      {
        id: randomUUID(),
        at: now,
        author: actor.username,
        visibility: "public",
        state: "investigating",
        text: input.text,
      },
    ],
    agentRunId: null,
    agentVerdict: null,
    issueUrl: null,
  };
  await c.incidents.insertOne(incident);
  return incident;
}

export async function postIncidentUpdate(
  actor: Actor,
  id: string,
  input: StatusIncidentUpdateInput,
): Promise<Incident> {
  const incident = await loadIncident(id);
  if (input.state === "resolved" && !incident.resolvedAt)
    throw new AccessError(
      400,
      "Resolve the incident before posting a resolved update.",
    );
  if (incident.betterStackId)
    await betterRequest(
      `/api/v2/incidents/${encodeURIComponent(incident.betterStackId)}/comments`,
      {
        method: "POST",
        body: JSON.stringify({
          content: `[${input.visibility} status-page note · ${input.state}] ${input.text}\n\nBy ${actor.username}`,
        }),
      },
    );
  const c = await collections();
  const now = stamp();
  await c.incidents.updateOne(
    { _id: incident._id },
    {
      $push: {
        updates: {
          id: randomUUID(),
          at: now,
          author: actor.username,
          visibility: input.visibility,
          state: input.state,
          text: input.text,
        },
      },
      ...(input.verdict ? { $set: { agentVerdict: input.verdict } } : {}),
    },
  );
  return loadIncident(id);
}

export async function settleIncident(
  actor: Actor,
  id: string,
  outcome: "acknowledge" | "resolve",
): Promise<Incident> {
  const incident = await loadIncident(id);
  const resolve = outcome === "resolve";
  if (incident.betterStackId)
    await betterRequest(
      `/api/v3/incidents/${encodeURIComponent(incident.betterStackId)}/${outcome}`,
      {
        method: "POST",
        body: JSON.stringify(
          resolve
            ? { resolved_by: actor.username }
            : { acknowledged_by: actor.username },
        ),
      },
    );
  const c = await collections();
  const now = stamp();
  await c.incidents.updateOne(
    { _id: incident._id },
    { $set: resolve ? { resolvedAt: now } : { acknowledgedAt: now } },
  );
  return loadIncident(id);
}

export function escalationConfigured(): boolean {
  return githubConfig() !== null;
}

/**
 * One issue per incident, ever: a second escalation returns the first one.
 * The issue body is the agent's diagnosis; the incident's own evidence is
 * appended so the repository agent starts from the same facts.
 */
export async function escalateIncident(
  actor: Actor,
  id: string,
  input: StatusIncidentEscalateInput,
): Promise<{ incident: Incident; issueUrl: string; created: boolean }> {
  const incident = await loadIncident(id);
  if (incident.issueUrl)
    return { incident, issueUrl: incident.issueUrl, created: false };
  const services = await visibleServices();
  const names = incident.serviceIds.map(
    (serviceId) =>
      services.find((service) => service.id === serviceId)?.name ?? serviceId,
  );
  const evidence = describeEvidence(incident.evidence);
  const labels = Array.from(new Set([...ESCALATION_LABELS, ...input.labels]));
  const issue = await createIssue({
    title: input.title ?? `Incident: ${incident.title}`,
    body: [
      input.body,
      "",
      "---",
      `Status page incident \`${incident._id}\` · started ${incident.startedAt}`,
      `Services: ${names.join(", ")}`,
      evidence.length
        ? [
            "",
            "Evidence at open:",
            ...evidence.map((line) => `- ${line}`),
          ].join("\n")
        : "",
      `Escalated by ${actor.username}.`,
    ].join("\n"),
    labels,
  });
  const c = await collections();
  const now = stamp();
  await c.incidents.updateOne(
    { _id: incident._id },
    {
      $set: { issueUrl: issue.url, agentVerdict: "code" },
      $push: {
        updates: {
          id: randomUUID(),
          at: now,
          author: actor.username,
          visibility: "private",
          state: "identified",
          text: `Escalated to ${issue.url}`,
        },
      },
    },
  );
  // The issue already exists and the daily sweep finds it, so a refused fire
  // is a note on the incident, never a failed escalation.
  if (labels.includes("agent-fix") && routineConfig()) {
    const text = await fireRoutine(routineFireText(issue.url, incident._id))
      .then((session) => `Repository agent started: ${session}`)
      .catch(
        (error: unknown) =>
          `Repository agent not started (${error instanceof Error ? error.message : "unknown error"}); the daily sweep will pick the issue up.`,
      );
    await c.incidents.updateOne(
      { _id: incident._id },
      {
        $push: {
          updates: {
            id: randomUUID(),
            at: stamp(),
            author: actor.username,
            visibility: "private",
            state: "identified",
            text,
          },
        },
      },
    );
  }
  return {
    incident: await loadIncident(id),
    issueUrl: issue.url,
    created: true,
  };
}

export async function saveMaintenance(
  actor: Actor,
  id: string | null,
  input: StatusMaintenanceInput,
): Promise<Maintenance> {
  await validateServices(input.serviceIds);
  const c = await collections();
  if (id && !(await c.maintenance.findOne({ _id: id })))
    throw new AccessError(404, "Maintenance window not found.");
  const _id = id || randomUUID();
  await c.maintenance.updateOne(
    { _id },
    { $set: { ...input, author: actor.username, cancelledAt: null } },
    { upsert: !id },
  );
  const stored = await c.maintenance.findOne({ _id });
  if (!stored) throw new AccessError(500, "Maintenance window was not saved.");
  return stored;
}

export async function cancelMaintenance(
  _actor: Actor,
  id: string,
): Promise<Maintenance> {
  const c = await collections();
  const result = await c.maintenance.findOneAndUpdate(
    { _id: id },
    { $set: { cancelledAt: stamp() } },
    { returnDocument: "after" },
  );
  if (!result) throw new AccessError(404, "Maintenance window not found.");
  return result;
}

/** Reads for the HTTP API. Shapes are what the tools pass through. */

export function incidentSummary(incident: Incident) {
  const last = incident.updates.at(-1);
  return {
    id: incident._id,
    title: incident.title,
    serviceIds: incident.serviceIds,
    origin: incident._id.startsWith("auto:")
      ? "auto"
      : incident._id.startsWith("manual:")
        ? "manual"
        : "betterstack",
    startedAt: incident.startedAt,
    acknowledgedAt: incident.acknowledgedAt,
    recoveredAt: incident.recoveredAt ?? null,
    resolvedAt: incident.resolvedAt,
    state: incident.resolvedAt ? "resolved" : (last?.state ?? "investigating"),
    cause: incident.cause,
    agentRunId: incident.agentRunId ?? null,
    agentVerdict: incident.agentVerdict ?? null,
    issueUrl: incident.issueUrl ?? null,
    updates: incident.updates.length,
  };
}

export function incidentDetail(incident: Incident) {
  return {
    ...incidentSummary(incident),
    betterStackId: incident.betterStackId,
    evidence: incident.evidence,
    updates: incident.updates,
  };
}

export async function listIncidents(query: StatusIncidentListQuery) {
  const c = await collections();
  const rows = await c.incidents
    .find(query.state === "open" ? { resolvedAt: null } : {})
    .sort({ startedAt: -1 })
    .limit(query.limit)
    .toArray();
  return { incidents: rows.map(incidentSummary) };
}

export async function getIncident(id: string) {
  return { incident: incidentDetail(await loadIncident(id)) };
}

export function maintenanceView(window: Maintenance, now: number) {
  return {
    id: window._id,
    title: window.title,
    description: window.description,
    serviceIds: window.serviceIds,
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    repeat: window.repeat ?? null,
    cancelledAt: window.cancelledAt,
    active: !window.cancelledAt && maintenanceCovers(window, now),
    next: window.cancelledAt ? null : maintenanceOccurrence(window, now),
  };
}

export async function listMaintenance(now = Date.now()) {
  const c = await collections();
  const rows = await c.maintenance
    .find({
      cancelledAt: null,
      $or: [
        { repeat: "weekly" },
        { endsAt: { $gte: new Date(now - 30 * 86400_000).toISOString() } },
      ],
    })
    .sort({ startsAt: 1 })
    .limit(100)
    .toArray();
  return { maintenance: rows.map((row) => maintenanceView(row, now)) };
}

export async function overview(now = Date.now()) {
  const c = await collections();
  const [snapshot, config, incidents, maintenance] = await Promise.all([
    c.snapshots.findOne({ _id: "latest" }),
    statusConfig(),
    c.incidents.find({ resolvedAt: null }).sort({ startedAt: -1 }).toArray(),
    c.maintenance.find({ cancelledAt: null }).toArray(),
  ]);
  const active = maintenance.filter((window) => maintenanceCovers(window, now));
  const services = resolveServices(snapshot?.services ?? catalog, config).map(
    (service) => {
      const status = active.some((window) =>
        window.serviceIds.includes(service.id),
      )
        ? "maintenance"
        : freshStatus(service.status, service.checkedAt, now);
      return {
        id: service.id,
        name: service.name,
        group: service.group,
        status,
        observed: service.observed ?? null,
        since: service.since ?? null,
        checkedAt: service.checkedAt,
        latencyMs: service.latencyMs,
        problems: describeEvidence(service.evidence),
        evidenceCount: service.evidence.length,
      };
    },
  );
  return {
    at: snapshot?.at ?? null,
    status: overallHealth(services.map((service) => service.status)),
    services,
    warnings: snapshot?.warnings ?? [],
    incidents: incidents.map(incidentSummary),
    maintenance: active.map((window) => maintenanceView(window, now)),
    escalation: escalationConfigured() ? "configured" : "unconfigured",
  };
}

export async function serviceSamples(serviceId: string, minutes: number) {
  const c = await collections();
  const since = new Date(Date.now() - minutes * 60_000);
  const rows = await c.samples
    .find({ serviceId, at: { $gte: since } })
    .sort({ at: -1 })
    .limit(minutes)
    .toArray();
  return {
    serviceId,
    since: since.toISOString(),
    samples: rows.map((row) => ({
      at: row.at.toISOString(),
      status: row.status,
      observed: row.observed ?? row.status,
      latencyMs: row.latencyMs,
      problems: row.evidence.filter(isProblem).map((item) => ({
        source: item.source,
        status: item.status,
        detail: item.detail,
      })),
    })),
  };
}

export async function backupsOverview(now = Date.now()) {
  const c = await collections();
  const rows = (await c.backups.find({}).toArray()).filter(
    (backup) => !isRetiredBackupJob(backup.job),
  );
  const backups = rows.map((backup) => ({
    id: backup.id,
    name: drJobs.find((job) => job.id === backup.id)?.name ?? backup.name,
    provider: backup.provider,
    status: backup.status,
    health: backupHealth(backup, now),
    enabled: backup.enabled,
    schedule: backup.schedule,
    reportedAt: backup.reportedAt,
    lastSuccessAt: backup.lastSuccessAt,
    nextRunAt: backup.nextRunAt,
    durationMs: backup.durationMs,
    sizeBytes: backup.sizeBytes,
    runSummary: backupRunSummary(backup),
    detail: backup.detail?.slice(-1500) ?? null,
  }));
  return { backups };
}

/** Writes behind the admin console's settings, sources and backups pages. */

export async function editIncident(
  _actor: Actor,
  id: string,
  input: { title: string; serviceIds: string[]; cause?: string },
): Promise<Incident> {
  await loadIncident(id);
  await validateServices(input.serviceIds);
  const c = await collections();
  await c.incidents.updateOne(
    { _id: id },
    {
      $set: {
        title: input.title,
        serviceIds: input.serviceIds,
        ...(input.cause ? { cause: input.cause } : {}),
      },
    },
  );
  return loadIncident(id);
}

export async function saveServiceConfig(
  actor: Actor,
  id: string,
  override: Required<Omit<ServiceOverride, "order">>,
): Promise<void> {
  const c = await collections();
  const config = await statusConfig();
  const order = config.services[id]?.order;
  await c.config.updateOne(
    { _id: "config" },
    {
      $set: {
        [`services.${id}`]:
          order === undefined ? override : { ...override, order },
        updatedAt: stamp(),
        updatedBy: actor.username,
      },
    },
    { upsert: true },
  );
}

export async function moveService(
  actor: Actor,
  id: string,
  direction: "up" | "down",
): Promise<string> {
  const c = await collections();
  const config = await statusConfig();
  const snapshot = await c.snapshots.findOne({ _id: "latest" });
  // Hidden tiles keep their place in the order, so rank them with the rest.
  const services = resolveServices(snapshot?.services ?? catalog, {
    ...config,
    services: Object.fromEntries(
      (snapshot?.services ?? catalog).map((service) => [
        service.id,
        { ...config.services[service.id], visible: true },
      ]),
    ),
  });
  const target = services.find((service) => service.id === id);
  if (!target) throw new AccessError(404, "Service not found.");
  // Writing explicit ranks for the whole group is what makes the next move
  // deterministic: an implicit catalog rank cannot be swapped against a stored one.
  const peers = services.filter((service) => service.group === target.group);
  const from = peers.findIndex((service) => service.id === id);
  const to = from + (direction === "up" ? -1 : 1);
  if (to < 0 || to >= peers.length)
    throw new AccessError(400, "Already at that end.");
  const reordered = [...peers];
  const moved = reordered[from];
  const swapped = reordered[to];
  if (!moved || !swapped) throw new AccessError(400, "Already at that end.");
  reordered[from] = swapped;
  reordered[to] = moved;
  await c.config.updateOne(
    { _id: "config" },
    {
      $set: {
        ...Object.fromEntries(
          reordered.map((service, index) => [
            `services.${service.id}`,
            { ...config.services[service.id], order: index },
          ]),
        ),
        updatedAt: stamp(),
        updatedBy: actor.username,
      },
    },
    { upsert: true },
  );
  return target.name;
}

export async function saveGroups(
  actor: Actor,
  groups: string[],
): Promise<void> {
  const unique = Array.from(
    new Set(groups.map((group) => group.trim()).filter(Boolean)),
  );
  for (const group of catalogGroups)
    if (!unique.includes(group)) unique.push(group);
  const c = await collections();
  await c.config.updateOne(
    { _id: "config" },
    { $set: { groups: unique, updatedAt: stamp(), updatedBy: actor.username } },
    { upsert: true },
  );
}

export async function saveBinding(
  actor: Actor,
  id: string,
  binding: SourceBinding,
): Promise<void> {
  if (binding.kind === "service") {
    const services = await visibleServices();
    if (!services.some((service) => service.id === binding.serviceId))
      throw new AccessError(400, "Choose a service that is on the page.");
  }
  const c = await collections();
  await c.config.updateOne(
    { _id: "config" },
    {
      $set: {
        [`bindings.${id}`]: binding,
        updatedAt: stamp(),
        updatedBy: actor.username,
      },
    },
    { upsert: true },
  );
}

export async function forgetSource(actor: Actor, id: string): Promise<void> {
  const c = await collections();
  await c.sources.deleteOne({ _id: id });
  await c.config.updateOne(
    { _id: "config" },
    {
      $unset: { [`bindings.${id}`]: "", [`services.${id}`]: "" },
      $set: { updatedAt: stamp(), updatedBy: actor.username },
    },
  );
}

export async function refreshSources(_actor: Actor): Promise<number> {
  const c = await collections();
  const seenAt = stamp();
  const found: string[] = [];
  for (const [kind, path] of [
    ["monitor", "/api/v2/monitors?per_page=50"],
    ["heartbeat", "/api/v2/heartbeats?per_page=50"],
  ] as const satisfies readonly (readonly [SourceKind, string])[]) {
    for (const item of await betterList(path)) {
      if (!/^\d+$/.test(item.id)) continue;
      const _id = `${kind}:${item.id}`;
      found.push(_id);
      await c.sources.updateOne(
        { _id },
        {
          $set: {
            kind,
            externalId: item.id,
            name:
              textAttribute(item, "pronounceable_name") ??
              textAttribute(item, "name") ??
              _id,
            url: textAttribute(item, "url"),
            monitorType: textAttribute(item, "monitor_type"),
            upstreamStatus: textAttribute(item, "status"),
            lastCheckedAt:
              textAttribute(item, "last_checked_at") ??
              textAttribute(item, "last_ping_at"),
            lastSeenAt: seenAt,
            missingSince: null,
          },
        },
        { upsert: true },
      );
    }
  }
  await c.sources.updateMany(
    { _id: { $nin: found }, missingSince: null },
    { $set: { missingSince: seenAt } },
  );
  return found.length;
}

export async function resetHistory(
  _actor: Actor,
  scope: "history" | "history-and-incidents",
): Promise<number> {
  const c = await collections();
  // Uptime is derived from these three and nothing else, so clearing them is
  // what makes the published percentages start from now.
  const cleared = await Promise.all([
    c.samples.deleteMany({}),
    c.daily.deleteMany({}),
    c.timings.deleteMany({}),
  ]);
  let removed = cleared.reduce((sum, result) => sum + result.deletedCount, 0);
  if (scope === "history-and-incidents") {
    const incidents = await c.incidents.deleteMany({});
    const maintenance = await c.maintenance.deleteMany({});
    removed += incidents.deletedCount + maintenance.deletedCount;
  }
  // The snapshot stays: it is the current reading, not history, and dropping
  // it would blank the page until the next collection.
  return removed;
}

export async function queueHostCommand(
  actor: Actor,
  input: Pick<Command, "profile" | "job" | "action" | "schedule" | "enabled">,
): Promise<void> {
  const c = await collections();
  await c.commands.insertOne({
    _id: randomUUID(),
    ...input,
    state: "queued",
    createdAt: new Date(),
    claimedAt: null,
    completedAt: null,
    actor: actor.username,
    detail: null,
  });
}

const BACKUP_TASK_TYPES = new Set([
  "backup_postgres",
  "backup_mongodb",
  "backup_files",
  "backup_all",
]);

async function backupTask(id: string) {
  const task = z
    .object({ data: z.object({ type: z.string() }) })
    .parse(await cloudRequest(`/api/ops/tasks/${id}`));
  if (!BACKUP_TASK_TYPES.has(task.data.type))
    throw new AccessError(403, "Only backup tasks can be changed here.");
}

export async function runCloudBackup(_actor: Actor, id: string): Promise<void> {
  await backupTask(id);
  await cloudRequest(`/api/ops/tasks/${id}/run`, { method: "POST" });
}

export async function scheduleCloudBackup(
  _actor: Actor,
  id: string,
  cronExpression: string,
  enabled: boolean,
): Promise<void> {
  await backupTask(id);
  await cloudRequest(`/api/ops/tasks/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ cronExpression, enabled }),
  });
}
