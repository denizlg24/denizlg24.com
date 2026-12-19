import type {
  ForgeHardwareDisk,
  ForgeMemorySlot,
  ForgeSensor,
} from "@repo/schemas/cloud";

/**
 * How much of a disk's rated life is spent, 0–100: NVMe's own percentage
 * used, else 100 minus an SSD's life-remaining attribute; null for disks that
 * report neither (spinning disks, unreadable SMART).
 */
export function diskWearPercent(disk: ForgeHardwareDisk): number | null {
  if (
    disk.nvme?.percentageUsed !== null &&
    disk.nvme?.percentageUsed !== undefined
  ) {
    return Math.min(100, Math.max(0, disk.nvme.percentageUsed));
  }
  const life = disk.ata?.lifeRemainingPercent;
  if (life !== null && life !== undefined) {
    return Math.min(100, Math.max(0, 100 - life));
  }
  return null;
}

export type DiskHealth = "failing" | "attention" | "ok" | "unknown";

export function diskHealth(disk: ForgeHardwareDisk): DiskHealth {
  if (disk.smartPassed === false) return "failing";
  if (!disk.smartAvailable) return "unknown";
  if (disk.attention.length > 0) return "attention";
  return "ok";
}

/** Power-on time the way a disk's age is read: years and days past a year, else days, else hours. */
export function formatPowerOn(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours) || hours < 0) return "—";
  const days = Math.floor(hours / 24);
  if (days >= 365) {
    const years = Math.floor(days / 365);
    const rest = days % 365;
    return rest > 0 ? `${years}y ${rest}d` : `${years}y`;
  }
  if (days >= 1) return `${days}d`;
  return `${Math.round(hours)}h`;
}

/** A populated slot running slower than its rated speed, as "configured / rated". */
export function slotSpeedShortfall(
  slot: ForgeMemorySlot,
): { configured: number; rated: number } | null {
  if (
    !slot.populated ||
    slot.speedMtps === null ||
    slot.configuredSpeedMtps === null ||
    slot.configuredSpeedMtps >= slot.speedMtps
  ) {
    return null;
  }
  return { configured: slot.configuredSpeedMtps, rated: slot.speedMtps };
}

export interface SensorGroup {
  chip: string;
  sensors: ForgeSensor[];
}

/**
 * Temperatures and fans by chip, chips in first-seen order; other kinds
 * (voltages, PWM, energy) are left to the charts.
 */
export function sensorGroups(sensors: readonly ForgeSensor[]): SensorGroup[] {
  const groups = new Map<string, ForgeSensor[]>();
  for (const sensor of sensors) {
    if (sensor.kind !== "temperature" && sensor.kind !== "fan") continue;
    groups.set(sensor.chip, [...(groups.get(sensor.chip) ?? []), sensor]);
  }
  return [...groups.entries()].map(([chip, list]) => ({
    chip,
    sensors: [...list].sort((a, b) =>
      a.kind === b.kind ? 0 : a.kind === "temperature" ? -1 : 1,
    ),
  }));
}

/** A temperature as a share of its limit (critical, else max), for a meter; null without a limit. */
export function temperatureShare(sensor: ForgeSensor): number | null {
  const limit = sensor.critical ?? sensor.max;
  if (limit === null || limit <= 0) return null;
  return Math.min(100, Math.max(0, (sensor.value / limit) * 100));
}
