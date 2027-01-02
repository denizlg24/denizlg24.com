import { z } from "zod";

import { activitySeveritySchema } from "./activity";
import { cloudDateTimeSchema } from "./common";

export const NOTIFICATION_TYPES = [
  "task_failed",
  "task_recovered",
  "backup_completed",
  "backup_failed",
  "disk_usage_high",
  "disk_critical",
  "memory_high",
  "temperature_high",
  "service_down",
  "service_recovered",
  "container_oom",
  "container_crash_loop",
  "api_error_rate",
  "auth_failure_burst",
  "tiering_moved",
  "tiering_orphaned",
  // Distinct from orphaned: an orphan is a row with no blob on either disk, a
  // quarantine is one path present on both branches whose copies disagree.
  // Sharing a type would misfile every quarantine in the notification history.
  "tiering_quarantined",
  // The deploy host filling up is the failure that takes every build down at
  // once, and the sweep that would report it is the same pass that cannot free
  // anything more. It is raised from the report, not from a disk threshold on
  // the Pi: the two hosts are different machines.
  "forge_disk_low",
  "metric_rule",
  "metric_rule_resolved",
  // A Forge deployment that failed to build or start. The site keeps serving
  // the previous one, so nothing else would say so.
  "forge_deploy_failed",
  // Security events from the auth hooks, for the owner's phone.
  "auth_sign_in",
  "auth_credential_changed",
  // Any deployment of a platform site that failed, and a production deployment
  // that reached healthy. Both carry the site's resource id and console URL.
  "deployment_failed",
  "production_deployed",
  // A scheduler job that failed `notify.afterConsecutiveFailures` runs in a
  // row, once, and its first success after that when the job asks for it.
  "job_failed",
  "job_recovered",
  // A Vivado job long enough that nobody was watching it.
  "synthesis_finished",
  "synthesis_failed",
  // The same for a job of Forge's queue.
  "host_job_finished",
  "host_job_failed",
  "test",
] as const;
export const notificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

export const NOTIFICATION_CHANNELS = ["email", "webhook", "mobile"] as const;
export const notificationChannelSchema = z.enum(NOTIFICATION_CHANNELS);
export type NotificationChannel = z.infer<typeof notificationChannelSchema>;

/**
 * `subjectKey` scopes throttling within a type: one noisy container must not
 * suppress the alert for a different one, but the same container repeating is
 * exactly what the cooldown is for.
 */
export const notificationPayloadSchema = z.object({
  type: notificationTypeSchema,
  severity: activitySeveritySchema,
  subjectKey: z.string().min(1).max(255),
  title: z.string().min(1).max(255),
  message: z.string().max(4_000),
  url: z.url().optional(),
  details: z.record(z.string(), z.string()).optional(),
});
export type NotificationPayload = z.infer<typeof notificationPayloadSchema>;

export const safeNotificationEventSchema = z.object({
  id: z.uuid(),
  eventKey: z.string(),
  type: notificationTypeSchema,
  severity: activitySeveritySchema,
  firstSeenAt: cloudDateTimeSchema,
  lastSeenAt: cloudDateTimeSchema,
  lastSentAt: cloudDateTimeSchema.nullable(),
  sendCount: z.number().int().nonnegative(),
  suppressedCount: z.number().int().nonnegative(),
  lastPayload: notificationPayloadSchema.nullable(),
});
export type SafeNotificationEvent = z.infer<typeof safeNotificationEventSchema>;

export const notificationDeliverySchema = z.object({
  channel: notificationChannelSchema,
  enabled: z.boolean(),
  sent: z.boolean(),
  error: z.string().nullable(),
});
export type NotificationDelivery = z.infer<typeof notificationDeliverySchema>;

export const notificationTestResultSchema = z.object({
  deliveries: z.array(notificationDeliverySchema),
});
export type NotificationTestResult = z.infer<
  typeof notificationTestResultSchema
>;

/**
 * Per-type cooldowns in minutes. A disk filling up is worth repeating every few
 * hours; a container OOM that keeps recurring is worth knowing about sooner.
 */
export const NOTIFICATION_COOLDOWN_MINUTES: Record<NotificationType, number> = {
  task_failed: 60,
  task_recovered: 0,
  backup_completed: 0,
  backup_failed: 60,
  disk_usage_high: 360,
  disk_critical: 60,
  memory_high: 180,
  temperature_high: 60,
  service_down: 30,
  service_recovered: 0,
  container_oom: 30,
  container_crash_loop: 60,
  api_error_rate: 60,
  auth_failure_burst: 30,
  tiering_moved: 0,
  tiering_orphaned: 0,
  tiering_quarantined: 0,
  // The sweep runs hourly and cannot free what it already could not free, so
  // repeating on every pass would be four notifications before anyone reads the
  // first one.
  forge_disk_low: 360,
  // Rules carry their own cooldown and pass it explicitly; this is only the
  // fallback for a dispatch that somehow arrives without one.
  metric_rule: 60,
  metric_rule_resolved: 0,
  // One per deployment, keyed by it; a repeat would be the same failure.
  forge_deploy_failed: 0,
  auth_sign_in: 0,
  auth_credential_changed: 0,
  deployment_failed: 0,
  production_deployed: 0,
  // The poller sends one per streak itself; a cooldown on top would only hide a
  // second job's failure behind the first's key.
  job_failed: 0,
  job_recovered: 0,
  synthesis_finished: 0,
  synthesis_failed: 0,
  host_job_finished: 0,
  host_job_failed: 0,
  test: 0,
};
