import { timingSafeEqual } from "node:crypto";
import {
  type ActivitySeverity,
  ALERTMANAGER_WEBHOOK_MAX_BYTES,
  type AlertmanagerAlert,
  alertmanagerWebhookSchema,
  type NotificationChannel,
  type NotificationPayload,
} from "@repo/schemas/cloud";
import { Hono } from "hono";

import type { NotificationDispatcher } from "./notifications";

/**
 * Longer than the 4 h `page` repeat_interval in alertmanager.yml, so a repeat
 * or a retried delivery of the same (fingerprint, status, startsAt) is
 * suppressed for as long as Alertmanager would keep re-sending it.
 */
const DEDUPE_WINDOW_MINUTES = 6 * 60;

export interface AlertmanagerRoutesOptions {
  /** `ALERTMANAGER_WEBHOOK_TOKEN`. Unset refuses every request. */
  token: string | undefined;
  notifications: Pick<NotificationDispatcher, "dispatch">;
}

function tokenMatches(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

function severityFor(alert: AlertmanagerAlert): ActivitySeverity {
  if (alert.status === "resolved") return "info";
  return alert.labels.severity === "page" ? "error" : "warn";
}

export function toNotificationPayload(
  alert: AlertmanagerAlert,
): NotificationPayload {
  const name = alert.labels.alertname ?? "Alert";
  const resolved = alert.status === "resolved";
  const summary = alert.annotations.summary ?? name;
  const description = alert.annotations.description ?? summary;
  const details: Record<string, string> = {
    alertname: name,
    severity: alert.labels.severity ?? "none",
  };
  for (const key of ["instance", "job", "mountpoint", "device"]) {
    const value = alert.labels[key];
    if (value) details[key] = value;
  }
  return {
    type: resolved ? "metric_rule_resolved" : "metric_rule",
    severity: severityFor(alert),
    subjectKey: `${alert.fingerprint}:${alert.status}:${alert.startsAt}`,
    title: (resolved ? `Resolved: ${summary}` : summary).slice(0, 255),
    message: description.slice(0, 4_000),
    details,
  };
}

/**
 * Alertmanager's webhook receiver. Both `page` and `warn` land here; only
 * `page` reaches the phone, because Alertmanager sends the email itself and
 * the dispatcher's own email and webhook channels would duplicate it.
 */
export function alertmanagerRoutes(options: AlertmanagerRoutesOptions) {
  const app = new Hono();

  app.post("/webhook", async (context) => {
    const expected = options.token;
    if (!expected) {
      return context.json(
        errorBody(
          "ALERTMANAGER_WEBHOOK_DISABLED",
          "The Alertmanager webhook is not configured",
        ),
        503,
      );
    }
    const header = context.req.header("authorization") ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (presented.length === 0 || !tokenMatches(presented, expected)) {
      return context.json(
        errorBody("ALERTMANAGER_UNAUTHORIZED", "A valid token is required"),
        401,
      );
    }

    const declared = Number(context.req.header("content-length") ?? "0");
    if (declared > ALERTMANAGER_WEBHOOK_MAX_BYTES) {
      return context.json(
        errorBody("PAYLOAD_TOO_LARGE", "Request body is too large"),
        413,
      );
    }
    const raw = await context.req.text();
    if (Buffer.byteLength(raw) > ALERTMANAGER_WEBHOOK_MAX_BYTES) {
      return context.json(
        errorBody("PAYLOAD_TOO_LARGE", "Request body is too large"),
        413,
      );
    }

    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return context.json(
        errorBody("INVALID_JSON", "Body is not valid JSON"),
        400,
      );
    }
    const parsed = alertmanagerWebhookSchema.safeParse(json);
    if (!parsed.success) {
      return context.json(
        errorBody("INVALID_PAYLOAD", "Not an Alertmanager v4 webhook payload"),
        400,
      );
    }

    let recorded = 0;
    let pushed = 0;
    let duplicates = 0;
    let failed = 0;
    for (const alert of parsed.data.alerts) {
      const payload = toNotificationPayload(alert);
      const channels: readonly NotificationChannel[] =
        alert.labels.severity === "page" ? ["mobile"] : [];
      try {
        const result = await options.notifications.dispatch(payload, {
          cooldownMinutes: DEDUPE_WINDOW_MINUTES,
          channels,
        });
        // A suppressed repeat still lands in the history; only the push is skipped.
        recorded += 1;
        if (result.suppressed) {
          duplicates += 1;
          continue;
        }
        if (result.deliveries.some((delivery) => delivery.sent)) pushed += 1;
      } catch (error) {
        failed += 1;
        console.error("[alertmanager] Failed to record alert", error);
      }
    }

    // A 5xx makes Alertmanager retry the whole group; the dedupe window makes
    // that safe for alerts that already went out.
    if (failed > 0) {
      return context.json(
        errorBody("RECORD_FAILED", `${failed} alerts could not be recorded`),
        500,
      );
    }
    return context.json({
      alerts: parsed.data.alerts.length,
      recorded,
      pushed,
      duplicates,
    });
  });

  return app;
}
