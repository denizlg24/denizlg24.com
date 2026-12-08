import type { AuthVariables, Database } from "@repo/cloud-core";
import {
  listNotificationEvents,
  loadNotificationMatrix,
  updateNotificationMatrix,
} from "@repo/cloud-core/ops";
import {
  notificationHistoryQuerySchema,
  putNotificationPreferencesRequestSchema,
  testNotificationRequestSchema,
} from "@repo/schemas/platform";
import { type Context, Hono } from "hono";

import type { NotificationDispatcher } from "../ops/notifications";
import { jsonBody } from "./http";

export interface NotificationRouteOptions {
  db: Database;
  /** Null when the host runs no ops scheduler; channel and test routes then answer 503. */
  notifications: NotificationDispatcher | null;
  /** Console base URL carried by the test message. */
  consoleUrl: string;
}

export function notificationRoutes(options: NotificationRouteOptions) {
  const { db, notifications } = options;
  const app = new Hono<{ Variables: AuthVariables }>();

  const notConfigured = (context: Context) =>
    context.json(
      {
        error: {
          code: "NOTIFICATIONS_NOT_CONFIGURED",
          message: "This host has no notification dispatcher",
        },
      },
      503,
    );

  app.get("/notifications/channels", (context) => {
    if (!notifications) return notConfigured(context);
    return context.json({ value: notifications.channelStatuses });
  });

  app.get("/notifications/preferences", async (context) =>
    context.json({ matrix: await loadNotificationMatrix(db) }),
  );

  app.put("/notifications/preferences", async (context) => {
    const body = putNotificationPreferencesRequestSchema.parse(
      await jsonBody(context),
    );
    return context.json({
      matrix: await updateNotificationMatrix(db, body.matrix),
    });
  });

  app.post("/notifications/test", async (context) => {
    const { channel } = testNotificationRequestSchema.parse(
      await jsonBody(context),
    );
    if (!notifications) return notConfigured(context);
    const status = notifications.channelStatuses.find(
      (entry) => entry.channel === channel,
    );
    if (!status?.configured) {
      return context.json(
        {
          error: {
            code: "CHANNEL_NOT_CONFIGURED",
            message: `The ${channel} channel is not configured`,
          },
        },
        409,
      );
    }
    // Forced, so a repeated probe is not swallowed by the cooldown.
    const { deliveries } = await notifications.dispatch(
      {
        type: "test",
        severity: "info",
        subjectKey: `${context.get("user").id}:${channel}`,
        title: "Test notification",
        message: "Sent from the platform console.",
        url: options.consoleUrl,
      },
      { force: true, channels: [channel] },
    );
    return context.json({ deliveries });
  });

  app.get("/notifications/history", async (context) => {
    const { limit } = notificationHistoryQuerySchema.parse(context.req.query());
    return context.json({ value: await listNotificationEvents(db, { limit }) });
  });

  return app;
}
