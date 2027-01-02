import {
  type NotificationPayload,
  type VivadoJob,
  vivadoJobFinishedEventSchema,
} from "@repo/schemas/cloud";
import { relayToService, type ServiceTarget } from "@repo/utils/service-relay";
import { Hono } from "hono";

import { finishedHookRoutes, notableDuration } from "../finished-hook";
import type { NotificationDispatcher } from "../ops/notifications";

export const VIVADO_MOUNT_PATH = "/api/vivado";

export function vivadoJobNotification(
  job: VivadoJob,
  consoleBaseUrl: string,
): NotificationPayload | null {
  if (job.status !== "succeeded" && job.status !== "failed") return null;
  const duration = notableDuration(job);
  if (duration === null) return null;
  const failed = job.status === "failed";
  const name = job.projectId ?? "Vivado";
  const wns = job.metrics?.timing?.wnsNs ?? null;
  const facts = [
    failed ? (job.error ?? "Failed") : null,
    wns === null ? null : `WNS ${wns.toFixed(3)} ns`,
    duration,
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

export function vivadoHookRoutes(options: {
  target: ServiceTarget | null;
  consoleBaseUrl: string;
  notifications: Pick<NotificationDispatcher, "dispatch">;
}) {
  return finishedHookRoutes({
    ...options,
    event: vivadoJobFinishedEventSchema,
    payload: ({ job }) => vivadoJobNotification(job, options.consoleBaseUrl),
  });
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
