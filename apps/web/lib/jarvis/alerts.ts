import type { DashboardNotificationKind, JarvisAlert } from "@repo/schemas";
import mongoose from "mongoose";
import { connectDB } from "@/lib/mongodb";
import {
  type IJarvisAlert,
  JarvisAlert as JarvisAlertModel,
} from "@/models/JarvisAlert";

/** Kinds worth a call: something is wrong, or about to be, and he can act. */
export const JARVIS_ALERT_KINDS: ReadonlySet<DashboardNotificationKind> =
  new Set<DashboardNotificationKind>([
    "incident",
    "resource_down",
    "margin_call",
    "stop_triggered",
    "triage_urgent",
    "assignment_due",
    "forge_deploy_failed",
    "backup_failed",
    "new_sign_in",
    "credential_changed",
    "sprint_run_failed",
    "task_failed",
  ]);

export function jarvisAlertUrl(id: string): string {
  return `jarvis://listen?alert=${id}`;
}

export function serializeAlert(alert: IJarvisAlert): JarvisAlert {
  return {
    id: alert._id.toString(),
    kind: alert.kind,
    title: alert.title,
    ...(alert.body ? { body: alert.body } : {}),
    ...(alert.context ? { context: alert.context } : {}),
    createdAt: alert.createdAt.toISOString(),
    ...(alert.handledAt ? { handledAt: alert.handledAt.toISOString() } : {}),
  };
}

export async function createJarvisAlert(input: {
  kind: string;
  title: string;
  body?: string;
  context?: string;
}): Promise<string> {
  await connectDB();
  const alert = await JarvisAlertModel.create(input);
  return alert._id.toString();
}

/** Null for an id that is malformed, unknown or already expired. */
export async function getJarvisAlert(id: string): Promise<JarvisAlert | null> {
  await connectDB();
  if (!mongoose.isValidObjectId(id)) return null;
  const alert = await JarvisAlertModel.findById(id);
  return alert ? serializeAlert(alert) : null;
}

/** Stamps `handledAt` once, on the first session that opens on the alert. */
export async function markJarvisAlertHandled(id: string): Promise<void> {
  await connectDB();
  if (!mongoose.isValidObjectId(id)) return;
  await JarvisAlertModel.updateOne(
    { _id: id, handledAt: { $exists: false } },
    { $set: { handledAt: new Date() } },
  );
}
