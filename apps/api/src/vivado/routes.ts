import { timingSafeEqual } from "node:crypto";
import {
  type NotificationPayload,
  type VivadoJob,
  vivadoJobFinishedEventSchema,
} from "@repo/schemas/cloud";
import { relayToService, type ServiceTarget } from "@repo/utils/service-relay";
import { Hono } from "hono";

import type { NotificationDispatcher } from "../ops/notifications";

export const VIVADO_MOUNT_PATH = "/api/vivado";

/** Anyone waiting on a shorter job is still looking at it. */
const NOTIFY_AFTER_MS = 2 * 60_000;

function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function vivadoJobNotification(
  job: VivadoJob,
  consoleBaseUrl: string,
): NotificationPayload | null {
  if (!job.startedAt || !job.finishedAt) return null;
  if (job.status !== "succeeded" && job.status !== "failed") return null;
  const ms = Date.parse(job.finishedAt) - Date.parse(job.startedAt);
  if (ms < NOTIFY_AFTER_MS) return null;
  const failed = job.status === "failed";
  const name = job.projectId ?? "Vivado";
  const wns = job.metrics?.timing?.wnsNs ?? null;
  const facts = [
    failed ? (job.error ?? "Failed") : null,
    wns === null ? null : `WNS ${wns.toFixed(3)} ns`,
    duration(ms),
  ].filter((fact) => fact !== null);
  return {
    type: failed ? "synthesis_failed" : "synthesis_finished",
    severity: failed ? "error" : "info",
    subjectKey: job.id,
    title: `${name} ${job.flow} ${failed ? "failed" : "finished"}`,
    message: facts.join(" · ").slice(0, 4_000),
    url: `${consoleBaseUrl.replace(/\/$/, "")}/vivado/jobs/${job.id}`,
    details: { jobId: job.id, flow: job.flow, command: job.command },
  };
}

/** The agent presents its own token, so this mounts ahead of the user guard. */
export function vivadoHookRoutes(options: {
  target: ServiceTarget | null;
  consoleBaseUrl: string;
  notifications: Pick<NotificationDispatcher, "dispatch">;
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
    const event = vivadoJobFinishedEventSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!event.success) {
      return context.json(
        { error: { code: "INVALID_INPUT", message: "Not a finished job" } },
        400,
      );
    }
    const payload = vivadoJobNotification(
      event.data.job,
      options.consoleBaseUrl,
    );
    if (payload) await options.notifications.dispatch(payload);
    return context.json({ notified: payload !== null });
  });
  return app;
}

export function vivadoRoutes(options: { target: ServiceTarget | null }) {
  const app = new Hono();
  app.all("/*", (context) =>
    relayToService(context.req.raw, {
      target: options.target,
      path: new URL(context.req.url).pathname.slice(VIVADO_MOUNT_PATH.length),
      name: "Vivado",
    }),
  );
  return app;
}
