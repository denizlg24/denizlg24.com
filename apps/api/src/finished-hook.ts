import { timingSafeEqual } from "node:crypto";
import type { NotificationPayload } from "@repo/schemas/cloud";
import type { ServiceTarget } from "@repo/utils/service-relay";
import { Hono } from "hono";
import type { z } from "zod";

import type { NotificationDispatcher } from "./ops/notifications";

/** Anyone waiting on a shorter job is still looking at it. */
const NOTIFY_AFTER_MS = 2 * 60_000;

/** Null when the job was too short to tell anyone about, or never ran. */
export function notableDuration(job: {
  startedAt: string | null;
  finishedAt: string | null;
}): string | null {
  if (!job.startedAt || !job.finishedAt) return null;
  const ms = Date.parse(job.finishedAt) - Date.parse(job.startedAt);
  if (ms < NOTIFY_AFTER_MS) return null;
  const minutes = Math.round(ms / 60_000);
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * `POST /finished` from a daemon on the host. It presents its own token, so
 * this mounts ahead of the user guard.
 */
export function finishedHookRoutes<S extends z.ZodType>(options: {
  target: ServiceTarget | null;
  notifications: Pick<NotificationDispatcher, "dispatch">;
  event: S;
  payload: (event: z.output<S>) => NotificationPayload | null;
}) {
  const app = new Hono();
  app.post("/finished", async (context) => {
    const expected = Buffer.from(`Bearer ${options.target?.token ?? ""}`);
    const presented = Buffer.from(context.req.header("authorization") ?? "");
    if (
      !options.target ||
      presented.length !== expected.length ||
      !timingSafeEqual(presented, expected)
    ) {
      return context.json(
        {
          error: { code: "UNAUTHORIZED", message: "A valid token is required" },
        },
        401,
      );
    }
    const event = options.event.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!event.success) {
      return context.json(
        { error: { code: "INVALID_INPUT", message: "Not a finished job" } },
        400,
      );
    }
    const payload = options.payload(event.data);
    if (payload) await options.notifications.dispatch(payload);
    return context.json({ notified: payload !== null });
  });
  return app;
}
