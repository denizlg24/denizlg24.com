import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationChannel,
  type NotificationType,
} from "@repo/schemas/cloud";
import {
  type NotificationMatrix,
  notificationMatrixSchema,
  type PutNotificationPreferencesRequest,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";

import type { Database } from "../db";
import { notificationPreferences } from "../db/schema";

function channelFlags(
  rows: readonly { channel: NotificationChannel; enabled: boolean }[],
): Record<NotificationChannel, boolean> {
  const stored = new Map(rows.map((row) => [row.channel, row.enabled]));
  return {
    email: stored.get("email") ?? true,
    webhook: stored.get("webhook") ?? true,
    mobile: stored.get("mobile") ?? true,
  };
}

/** Every type against every channel, with an absent row read as enabled. */
export async function loadNotificationMatrix(
  db: Database,
): Promise<NotificationMatrix> {
  const rows = await db.select().from(notificationPreferences);
  return notificationMatrixSchema.parse(
    Object.fromEntries(
      NOTIFICATION_TYPES.map((type) => [
        type,
        channelFlags(rows.filter((row) => row.type === type)),
      ]),
    ),
  );
}

/** Upserts only the entries named; everything else keeps its value. */
export async function updateNotificationMatrix(
  db: Database,
  patch: PutNotificationPreferencesRequest["matrix"],
): Promise<NotificationMatrix> {
  const values = NOTIFICATION_TYPES.flatMap((type) =>
    NOTIFICATION_CHANNELS.flatMap((channel) => {
      const enabled = patch[type]?.[channel];
      return enabled === undefined ? [] : [{ type, channel, enabled }];
    }),
  );
  if (values.length > 0) {
    await db
      .insert(notificationPreferences)
      .values(values)
      .onConflictDoUpdate({
        target: [notificationPreferences.type, notificationPreferences.channel],
        set: { enabled: sql`excluded.enabled`, updatedAt: sql`now()` },
      });
  }
  return loadNotificationMatrix(db);
}

export async function disabledNotificationChannels(
  db: Database,
  type: NotificationType,
): Promise<NotificationChannel[]> {
  const rows = await db
    .select({
      channel: notificationPreferences.channel,
      enabled: notificationPreferences.enabled,
    })
    .from(notificationPreferences)
    .where(eq(notificationPreferences.type, type));
  return rows.filter((row) => !row.enabled).map((row) => row.channel);
}
