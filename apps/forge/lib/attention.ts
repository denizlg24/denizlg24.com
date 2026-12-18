import type {
  ForgeHostSnapshot,
  ObservabilityAlert,
} from "@repo/schemas/cloud";
import {
  CONDITION_LABELS,
  containerCondition,
  type HostContainer,
  needsAttention,
} from "./containers";
import { areaLabel, CHECK_STATUS_LABELS, type HealthRow } from "./health";
import { alertSeverity, isFiring } from "./observability";

export type AttentionSeverity = "critical" | "warning";

export interface AttentionItem {
  id: string;
  severity: AttentionSeverity;
  title: string;
  detail: string | null;
  href: string;
}

/**
 * What tells a group of same-named alerts apart: the values of the labels
 * that differ between them (or the one alert's instance or mountpoint), at
 * most four, joined with commas.
 */
function alertSubjects(group: readonly ObservabilityAlert[]): string | null {
  if (group.length === 1) {
    const labels = group[0]?.labels ?? {};
    return labels.instance ?? labels.mountpoint ?? labels.job ?? null;
  }
  const names = new Set(group.flatMap((alert) => Object.keys(alert.labels)));
  const differing = [...names].filter(
    (name) => new Set(group.map((alert) => alert.labels[name] ?? "")).size > 1,
  );
  const values = group.map((alert) =>
    differing.map((name) => alert.labels[name] ?? "").join(" "),
  );
  const shown = values.slice(0, 4).join(", ");
  return values.length > 4 ? `${shown} +${values.length - 4}` : shown || null;
}

export const FILESYSTEM_WARN_PERCENT = 85;
export const FILESYSTEM_CRITICAL_PERCENT = 95;
/** PSI `some` avg10: share of the last ten seconds some task stalled on memory. */
export const MEMORY_PRESSURE_WARN = 10;
export const IO_PRESSURE_WARN = 25;

/**
 * What on the host wants a look now, worst first: firing alerts, failing
 * checks, filling filesystems, broken containers, sustained stalls and hot
 * sensors.
 */
export function attentionItems(input: {
  host: ForgeHostSnapshot | null;
  containers: readonly HostContainer[];
  health: readonly HealthRow[];
  /** Alertmanager's alerts; empty when it is not configured. */
  alerts?: readonly ObservabilityAlert[];
}): AttentionItem[] {
  const items: AttentionItem[] = [];

  const firing = new Map<string, ObservabilityAlert[]>();
  for (const alert of input.alerts ?? []) {
    if (!isFiring(alert)) continue;
    firing.set(alert.name, [...(firing.get(alert.name) ?? []), alert]);
  }
  for (const [name, group] of firing) {
    const first = group[0];
    if (!first) continue;
    const summaries = new Set(group.map((alert) => alert.summary));
    const subject =
      summaries.size === 1 && first.summary !== name
        ? `${name} · ${first.summary}`
        : name;
    items.push({
      id: `alert:${name}`,
      severity: group.some((alert) => alertSeverity(alert) === "critical")
        ? "critical"
        : "warning",
      title: group.length > 1 ? `${subject} ×${group.length}` : subject,
      detail: alertSubjects(group),
      href: `/observability/alerts?q=${encodeURIComponent(name)}`,
    });
  }

  for (const row of input.health) {
    if (row.status !== "down" && row.status !== "degraded") continue;
    const name = row.site
      ? `${row.site.hostname} (${row.site.probe})`
      : row.check;
    items.push({
      id: `check:${row.id}`,
      severity: row.status === "down" ? "critical" : "warning",
      title: `${areaLabel(row.area)} · ${name} ${CHECK_STATUS_LABELS[row.status].toLowerCase()}`,
      detail: row.message,
      href: `/health?area=${encodeURIComponent(row.area)}&status=${row.status}`,
    });
  }

  for (const filesystem of input.host?.filesystems ?? []) {
    if (filesystem.usagePercent < FILESYSTEM_WARN_PERCENT) continue;
    items.push({
      id: `filesystem:${filesystem.mount}`,
      severity:
        filesystem.usagePercent >= FILESYSTEM_CRITICAL_PERCENT
          ? "critical"
          : "warning",
      title: `${filesystem.mount} ${Math.round(filesystem.usagePercent)}% full`,
      detail: filesystem.device,
      href: `/storage?q=${encodeURIComponent(filesystem.mount)}`,
    });
  }

  for (const container of input.containers) {
    if (!needsAttention(container)) continue;
    const condition = containerCondition(container);
    items.push({
      id: `container:${container.id}`,
      severity: condition === "down" ? "critical" : "warning",
      title: `${container.name} ${CONDITION_LABELS[condition].toLowerCase()}`,
      detail: container.status,
      href: `/containers/${encodeURIComponent(container.id)}`,
    });
  }

  const pressure = input.host?.pressure;
  const memoryStall = pressure?.memory?.some.avg10 ?? 0;
  if (memoryStall >= MEMORY_PRESSURE_WARN) {
    items.push({
      id: "pressure:memory",
      severity: "warning",
      title: `Memory stalls ${memoryStall.toFixed(0)}% of the last 10 s`,
      detail: null,
      href: "/",
    });
  }
  const ioStall = pressure?.io?.full?.avg10 ?? 0;
  if (ioStall >= IO_PRESSURE_WARN) {
    items.push({
      id: "pressure:io",
      severity: "warning",
      title: `IO fully stalled ${ioStall.toFixed(0)}% of the last 10 s`,
      detail: null,
      href: "/storage",
    });
  }

  for (const sensor of input.host?.sensors ?? []) {
    if (sensor.kind !== "temperature") continue;
    const limit = sensor.critical ?? sensor.max;
    if (limit === null || sensor.value < limit) continue;
    items.push({
      id: `sensor:${sensor.chip}:${sensor.key}`,
      severity: "critical",
      title: `${sensor.label} at ${Math.round(sensor.value)} °C`,
      detail: `limit ${Math.round(limit)} °C`,
      href: "/",
    });
  }

  return items.sort(
    (a, b) =>
      (a.severity === "critical" ? 0 : 1) - (b.severity === "critical" ? 0 : 1),
  );
}
