import { z } from "zod";

import {
  notificationChannelSchema,
  notificationDeliverySchema,
  notificationTypeSchema,
  safeNotificationEventSchema,
} from "../cloud/notifications";

export const notificationChannelStatusSchema = z.object({
  channel: notificationChannelSchema,
  configured: z.boolean(),
  /** Redacted: a host or a masked address, never a credential or a path. */
  target: z.string().nullable(),
});
export type NotificationChannelStatus = z.infer<
  typeof notificationChannelStatusSchema
>;

export const notificationChannelListSchema = z.object({
  value: z.array(notificationChannelStatusSchema),
});

const channelFlagsSchema = z.record(notificationChannelSchema, z.boolean());

/** Every type against every channel; zod's enum-keyed record is exhaustive. */
export const notificationMatrixSchema = z.record(
  notificationTypeSchema,
  channelFlagsSchema,
);
export type NotificationMatrix = z.infer<typeof notificationMatrixSchema>;

export const notificationPreferencesSchema = z.object({
  matrix: notificationMatrixSchema,
});
export type NotificationPreferences = z.infer<
  typeof notificationPreferencesSchema
>;

/** Entries not named keep their current value; unknown types or channels are rejected. */
export const putNotificationPreferencesRequestSchema = z.object({
  matrix: z.partialRecord(
    notificationTypeSchema,
    z.partialRecord(notificationChannelSchema, z.boolean()),
  ),
});
export type PutNotificationPreferencesRequest = z.infer<
  typeof putNotificationPreferencesRequestSchema
>;

export const testNotificationRequestSchema = z.object({
  channel: notificationChannelSchema,
});
export type TestNotificationRequest = z.infer<
  typeof testNotificationRequestSchema
>;

export const testNotificationResultSchema = z.object({
  deliveries: z.array(notificationDeliverySchema),
});

export const notificationHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type NotificationHistoryQuery = z.infer<
  typeof notificationHistoryQuerySchema
>;

export const notificationHistorySchema = z.object({
  value: z.array(safeNotificationEventSchema),
});
