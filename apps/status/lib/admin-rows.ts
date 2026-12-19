import type { SourceBinding, SourceKind } from "./config";
import type { Backup, DayHealth, Evidence, Health, Update } from "./model";

/** Plain, serialisable rows the admin's server pages hand to client tables. */

export type ServiceRow = {
  id: string;
  name: string;
  defaultName: string;
  group: string;
  defaultGroup: string;
  description: string;
  defaultDescription: string;
  visible: boolean;
  status: Health;
  observed: Health | null;
  since: string | null;
  checkedAt: string | null;
  latencyMs: number | null;
  evidence: Evidence[];
};

export type IncidentSource = "auto" | "manual" | "betterstack";
export type IncidentState = "open" | "acknowledged" | "recovering" | "resolved";
export type Verdict = "transient" | "operational" | "code";

export type IncidentRow = {
  id: string;
  title: string;
  serviceIds: string[];
  source: IncidentSource;
  state: IncidentState;
  phase: Update["state"];
  startedAt: string;
  acknowledgedAt: string | null;
  recoveredAt: string | null;
  resolvedAt: string | null;
  cause: string;
  verdict: Verdict | null;
  runId: string | null;
  issueUrl: string | null;
  betterStackId: string | null;
  updateCount: number;
};

export type IncidentDetail = IncidentRow & {
  evidence: Evidence[];
  updates: Update[];
};

export type MaintenanceState = "upcoming" | "active" | "past" | "cancelled";

export type MaintenanceRow = {
  id: string;
  title: string;
  description: string;
  serviceIds: string[];
  startsAt: string;
  endsAt: string;
  repeat: "weekly" | null;
  cancelledAt: string | null;
  author: string;
  state: MaintenanceState;
  nextStartsAt: string;
  nextEndsAt: string;
};

export type BackupRow = Backup & {
  health: Health;
  stateLabel: string;
};

export type CommandRow = {
  id: string;
  profile: string;
  job: string;
  action: string;
  schedule: string | null;
  enabled: boolean | null;
  state: string;
  createdAt: string;
  completedAt: string | null;
  actor: string;
  detail: string | null;
};

export type AuditOutcome = "completed" | "failed" | "started";

export type AuditRow = {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string;
  outcome: string;
  result: AuditOutcome;
};

export type SourceRow = {
  id: string;
  kind: SourceKind;
  externalId: string;
  name: string;
  url: string | null;
  monitorType: string | null;
  upstreamStatus: string | null;
  lastCheckedAt: string | null;
  lastSeenAt: string;
  missingSince: string | null;
  binding: SourceBinding;
  explicit: boolean;
};

export type ServiceDay = {
  day: string;
  status: DayHealth;
  measured: number;
  down: number;
};

export type SampleRow = {
  id: string;
  at: string;
  status: Health;
  observed: Health;
  latencyMs: number | null;
  evidence: Evidence[];
};

export const incidentStateLabels: Record<IncidentState, string> = {
  open: "Unacknowledged",
  acknowledged: "Acknowledged",
  recovering: "Recovering",
  resolved: "Resolved",
};

export const incidentSourceLabels: Record<IncidentSource, string> = {
  auto: "Automatic",
  manual: "Manual",
  betterstack: "Better Stack",
};

export const phaseLabels: Record<Update["state"], string> = {
  investigating: "Investigating",
  identified: "Identified",
  monitoring: "Monitoring",
  resolved: "Resolved",
};

export const maintenanceStateLabels: Record<MaintenanceState, string> = {
  upcoming: "Upcoming",
  active: "Active",
  past: "Past",
  cancelled: "Cancelled",
};

/** The health colour an incident state reads as. */
export const incidentStateHealth: Record<IncidentState, Health> = {
  open: "down",
  acknowledged: "degraded",
  recovering: "maintenance",
  resolved: "operational",
};

export const maintenanceStateHealth: Record<MaintenanceState, Health> = {
  upcoming: "maintenance",
  active: "degraded",
  past: "operational",
  cancelled: "unknown",
};

export function auditResult(outcome: string): AuditOutcome {
  if (outcome === "completed") return "completed";
  if (outcome.startsWith("failed")) return "failed";
  return "started";
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `now`, `4m`, `3h`, `2d`, `5w`, then a date; `in 3h` for the future. */
export function shortAge(iso: string | null, now: number): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "—";
  const delta = now - at;
  const abs = Math.abs(delta);
  if (abs < 45_000) return "now";
  let text: string;
  if (abs < HOUR) text = `${Math.max(1, Math.round(abs / MINUTE))}m`;
  else if (abs < DAY) text = `${Math.round(abs / HOUR)}h`;
  else if (abs < 14 * DAY) text = `${Math.round(abs / DAY)}d`;
  else if (abs < 60 * DAY) text = `${Math.round(abs / (7 * DAY))}w`;
  else {
    const date = new Date(at);
    const sameYear = date.getUTCFullYear() === new Date(now).getUTCFullYear();
    return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}${sameYear ? "" : ` ’${String(date.getUTCFullYear()).slice(2)}`}`;
  }
  return delta < 0 ? `in ${text}` : text;
}

/** `850 ms`, `4.2 s`, `3m 4s`, `2h 5m`, `3d 4h`. */
export function span(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < MINUTE) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < HOUR)
    return `${Math.floor(ms / MINUTE)}m ${Math.round((ms % MINUTE) / 1000)}s`;
  if (ms < DAY)
    return `${Math.floor(ms / HOUR)}h ${Math.round((ms % HOUR) / MINUTE)}m`;
  return `${Math.floor(ms / DAY)}d ${Math.round((ms % DAY) / HOUR)}h`;
}

export function incidentDuration(row: IncidentRow, now: number): number {
  const end = row.resolvedAt ? Date.parse(row.resolvedAt) : now;
  return Math.max(0, end - Date.parse(row.startedAt));
}

/** A `datetime-local` value in UTC, which is what the maintenance forms take. */
export function utcInput(iso: string): string {
  return iso.slice(0, 16);
}

export function evidenceLine(evidence: Evidence): string {
  return `${evidence.source} · ${evidence.status}${evidence.latencyMs !== null ? ` · ${span(evidence.latencyMs)}` : ""}${evidence.detail ? ` · ${evidence.detail}` : ""}`;
}

export const RANGES = ["hour", "day", "week", "month"] as const;
export type Range = (typeof RANGES)[number];
export const RANGE_MS: Record<Range, number> = {
  hour: HOUR,
  day: DAY,
  week: 7 * DAY,
  month: 30 * DAY,
};

/** Route params may arrive encoded or not depending on the path taken. */
export function routeId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export type HistoryCounts = {
  samples: number;
  daily: number;
  timings: number;
  incidents: number;
  maintenance: number;
};
