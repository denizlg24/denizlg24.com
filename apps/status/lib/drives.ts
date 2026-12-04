import type { Health, RecoveryDrive } from "./model";

// The app reports every five minutes; three missed reports means the PC is
// off, asleep or offline.
export const DRIVE_STALE_MS = 15 * 60_000;

export function driveHealth(drive: RecoveryDrive, now: number): Health {
  if (now - Date.parse(drive.reportedAt) > DRIVE_STALE_MS) return "unknown";
  if (drive.phase === "problem" || drive.phase === "not-a-recovery-drive")
    return "degraded";
  return drive.phase === "connected" ? "operational" : "unknown";
}

export function driveStateLabel(drive: RecoveryDrive, now: number) {
  if (now - Date.parse(drive.reportedAt) > DRIVE_STALE_MS) return "Offline";
  if (drive.phase === "problem") return drive.problem ?? "Problem";
  if (drive.phase === "not-a-recovery-drive") return "Wrong drive plugged in";
  if (drive.phase === "connecting") return "Connecting";
  if (drive.phase === "no-drive") return "Drive unplugged";
  return drive.mode === "maintenance" ? "Maintenance window" : "Connected";
}

export function lastDriveBackup(drive: RecoveryDrive) {
  const times = Object.values(drive.lastSnapshot).map(Date.parse);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}
