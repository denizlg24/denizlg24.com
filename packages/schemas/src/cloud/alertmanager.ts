import { z } from "zod";

const labelSetSchema = z.record(z.string().max(256), z.string().max(2_048));

export const alertmanagerAlertSchema = z.object({
  status: z.enum(["firing", "resolved"]),
  labels: labelSetSchema,
  annotations: labelSetSchema,
  startsAt: z.string().min(1).max(64),
  endsAt: z.string().max(64).optional(),
  generatorURL: z.string().max(2_048).optional(),
  fingerprint: z.string().min(1).max(128),
});
export type AlertmanagerAlert = z.infer<typeof alertmanagerAlertSchema>;

/** Alertmanager's webhook payload, `version: "4"`. */
export const alertmanagerWebhookSchema = z.object({
  version: z.literal("4"),
  groupKey: z.string().max(2_048),
  truncatedAlerts: z.number().int().nonnegative().optional(),
  status: z.enum(["firing", "resolved"]),
  receiver: z.string().max(256),
  groupLabels: labelSetSchema,
  commonLabels: labelSetSchema,
  commonAnnotations: labelSetSchema,
  externalURL: z.string().max(2_048).optional(),
  alerts: z.array(alertmanagerAlertSchema).max(500),
});
export type AlertmanagerWebhook = z.infer<typeof alertmanagerWebhookSchema>;

export const ALERTMANAGER_WEBHOOK_MAX_BYTES = 512 * 1_024;

export const alertmanagerWebhookResultSchema = z.object({
  alerts: z.number().int().nonnegative(),
  recorded: z.number().int().nonnegative(),
  pushed: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
});
export type AlertmanagerWebhookResult = z.infer<
  typeof alertmanagerWebhookResultSchema
>;
