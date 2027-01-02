import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationChannel,
  type NotificationType,
} from "@repo/schemas/cloud";
import type { NotificationMatrix } from "@repo/schemas/platform";

export type MatrixPatch = Partial<
  Record<NotificationType, Partial<Record<NotificationChannel, boolean>>>
>;

export interface NotificationGroup {
  id: string;
  label: string;
  types: readonly NotificationType[];
}

/**
 * Display order of the matrix. `test` is absent on purpose: a test send is
 * forced past the preferences, so a row for it would toggle nothing.
 */
export const NOTIFICATION_GROUPS: readonly NotificationGroup[] = [
  {
    id: "deploys",
    label: "Deploys",
    types: [
      "deployment_failed",
      "production_deployed",
      "forge_deploy_failed",
      "forge_disk_low",
      "synthesis_failed",
      "synthesis_finished",
      "host_job_failed",
      "host_job_finished",
    ],
  },
  {
    id: "tasks",
    label: "Tasks & backups",
    types: [
      "task_failed",
      "task_recovered",
      "job_failed",
      "job_recovered",
      "backup_failed",
      "backup_completed",
    ],
  },
  {
    id: "health",
    label: "Host health",
    types: [
      "service_down",
      "service_recovered",
      "container_oom",
      "container_crash_loop",
      "api_error_rate",
      "disk_critical",
      "disk_usage_high",
      "memory_high",
      "temperature_high",
    ],
  },
  {
    id: "metrics",
    label: "Metric rules",
    types: ["metric_rule", "metric_rule_resolved"],
  },
  {
    id: "storage",
    label: "Storage",
    types: ["tiering_quarantined", "tiering_orphaned", "tiering_moved"],
  },
  {
    id: "auth",
    label: "Auth",
    types: ["auth_failure_burst", "auth_credential_changed", "auth_sign_in"],
  },
];

export const UNMATRIXED_TYPES: readonly NotificationType[] = ["test"];

const LABELS: Partial<Record<NotificationType, string>> = {
  deployment_failed: "Deployment failed",
  production_deployed: "Production deployed",
  forge_deploy_failed: "Forge deploy failed",
  forge_disk_low: "Forge disk low",
  synthesis_failed: "Synthesis failed",
  synthesis_finished: "Synthesis finished",
  host_job_failed: "Forge job failed",
  host_job_finished: "Forge job finished",
  api_error_rate: "API error rate",
  auth_failure_burst: "Failed sign-in burst",
  auth_sign_in: "Sign-in",
  auth_credential_changed: "Credential changed",
  container_oom: "Container OOM",
  metric_rule: "Rule firing",
  metric_rule_resolved: "Rule resolved",
  tiering_moved: "Tiering moved",
  tiering_orphaned: "Tiering orphaned",
  tiering_quarantined: "Tiering quarantined",
};

/** `disk_usage_high` -> `Disk usage high`; a few types carry a hand-written label. */
export function notificationTypeLabel(type: NotificationType): string {
  const known = LABELS[type];
  if (known) return known;
  const words = type.split("_").filter(Boolean).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The groups with every type the schema knows placed exactly once: a type the
 * table above does not name lands in a trailing `Other` group, so a new type
 * shows up without a console release. Empty groups are dropped.
 */
export function matrixGroups(
  types: readonly NotificationType[] = NOTIFICATION_TYPES,
): NotificationGroup[] {
  const present = new Set(types);
  const placed = new Set<NotificationType>(UNMATRIXED_TYPES);
  const groups: NotificationGroup[] = [];
  for (const group of NOTIFICATION_GROUPS) {
    const kept = group.types.filter(
      (type) => present.has(type) && !placed.has(type),
    );
    for (const type of kept) placed.add(type);
    if (kept.length > 0) groups.push({ ...group, types: kept });
  }
  const rest = types.filter((type) => !placed.has(type));
  if (rest.length > 0)
    groups.push({ id: "other", label: "Other", types: rest });
  return groups;
}

/** Which group a type is shown in; `null` for `test` and nothing else. */
export function groupOfType(type: NotificationType): NotificationGroup | null {
  return matrixGroups().find((group) => group.types.includes(type)) ?? null;
}

/** An absent cell is enabled, matching the API's "absent row = enabled". */
export function cellEnabled(
  matrix: NotificationMatrix,
  type: NotificationType,
  channel: NotificationChannel,
): boolean {
  return matrix[type]?.[channel] ?? true;
}

export type CellsState = "on" | "off" | "mixed";

/** `on` when every listed cell is enabled, `off` when none is; `on` for no cells. */
export function cellsState(
  matrix: NotificationMatrix,
  types: readonly NotificationType[],
  channels: readonly NotificationChannel[],
): CellsState {
  let on = 0;
  let total = 0;
  for (const type of types) {
    for (const channel of channels) {
      total += 1;
      if (cellEnabled(matrix, type, channel)) on += 1;
    }
  }
  if (on === total) return "on";
  return on === 0 ? "off" : "mixed";
}

/** Sets every listed cell to `value`. */
export function patchCells(
  types: readonly NotificationType[],
  channels: readonly NotificationChannel[],
  value: boolean,
): MatrixPatch {
  const patch: MatrixPatch = {};
  for (const type of types) {
    const row: Partial<Record<NotificationChannel, boolean>> = {};
    for (const channel of channels) row[channel] = value;
    if (channels.length > 0) patch[type] = row;
  }
  return patch;
}

/** A new matrix with the patch's cells written over `matrix`; neither input changes. */
export function applyPatch(
  matrix: NotificationMatrix,
  patch: MatrixPatch,
): NotificationMatrix {
  const next: NotificationMatrix = { ...matrix };
  for (const type of NOTIFICATION_TYPES) {
    const row = patch[type];
    if (!row) continue;
    next[type] = { ...matrix[type], ...row };
  }
  return next;
}

/** `later` wins on a cell both name. */
export function mergePatches(
  earlier: MatrixPatch,
  later: MatrixPatch,
): MatrixPatch {
  const merged: MatrixPatch = {};
  for (const type of NOTIFICATION_TYPES) {
    const a = earlier[type];
    const b = later[type];
    if (a || b) merged[type] = { ...a, ...b };
  }
  return merged;
}

/** Drops cells that already hold the patched value, then empty rows. */
export function effectivePatch(
  matrix: NotificationMatrix,
  patch: MatrixPatch,
): MatrixPatch {
  const result: MatrixPatch = {};
  for (const type of NOTIFICATION_TYPES) {
    const row = patch[type];
    if (!row) continue;
    const kept: Partial<Record<NotificationChannel, boolean>> = {};
    for (const channel of NOTIFICATION_CHANNELS) {
      const value = row[channel];
      if (value !== undefined && value !== cellEnabled(matrix, type, channel)) {
        kept[channel] = value;
      }
    }
    if (Object.keys(kept).length > 0) result[type] = kept;
  }
  return result;
}

export function isEmptyPatch(patch: MatrixPatch): boolean {
  return NOTIFICATION_TYPES.every(
    (type) => Object.keys(patch[type] ?? {}).length === 0,
  );
}

/**
 * What the matrix shows while writes are outstanding: the last answer the
 * server gave, with every unacknowledged patch applied in order. A failed
 * write is dropped from `pending`, which is the whole rollback.
 */
export function optimisticMatrix(
  server: NotificationMatrix,
  pending: readonly MatrixPatch[],
): NotificationMatrix {
  return pending.reduce(applyPatch, server);
}

/** Number of enabled cells per channel, over the matrixed types only. */
export function enabledCounts(
  matrix: NotificationMatrix,
): Record<NotificationChannel, number> {
  const types = matrixGroups().flatMap((group) => group.types);
  const counts: Record<NotificationChannel, number> = {
    email: 0,
    webhook: 0,
    mobile: 0,
  };
  for (const channel of NOTIFICATION_CHANNELS) {
    counts[channel] = types.filter((type) =>
      cellEnabled(matrix, type, channel),
    ).length;
  }
  return counts;
}
