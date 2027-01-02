import {
  type HostJob,
  hostJobFinishedEventSchema,
  type NotificationPayload,
} from "@repo/schemas/cloud";
import { relayToService, type ServiceTarget } from "@repo/utils/service-relay";
import { Hono } from "hono";

import { finishedHookRoutes, notableDuration } from "../finished-hook";
import type { NotificationDispatcher } from "../ops/notifications";

export const HOST_JOBS_MOUNT_PATH = "/api/host-jobs";

export function hostJobNotification(
  job: HostJob,
  consoleBaseUrl: string,
): NotificationPayload | null {
  const duration = notableDuration(job);
  if (duration === null || job.status === "cancelled") return null;
  const failed = job.status !== "succeeded";
  const name = job.label ?? job.command.split("\n")[0] ?? "";
  return {
    type: failed ? "host_job_failed" : "host_job_finished",
    severity: failed ? "error" : "info",
    subjectKey: job.id,
    title: `${name.slice(0, 200)} ${failed ? "failed" : "finished"}`,
    message: [failed ? (job.error ?? "Failed") : null, duration]
      .filter((fact) => fact !== null)
      .join(" · ")
      .slice(0, 4_000),
    url: `${consoleBaseUrl.replace(/\/$/, "")}/jobs/${job.id}`,
    details: { jobId: job.id, workspace: job.workspaceId },
  };
}

export function hostJobsHookRoutes(options: {
  target: ServiceTarget | null;
  consoleBaseUrl: string;
  notifications: Pick<NotificationDispatcher, "dispatch">;
}) {
  return finishedHookRoutes({
    ...options,
    event: hostJobFinishedEventSchema,
    payload: ({ job }) => hostJobNotification(job, options.consoleBaseUrl),
  });
}

export function hostJobsRoutes(options: { target: ServiceTarget | null }) {
  const app = new Hono();
  app.all("/*", (context) =>
    relayToService(context.req.raw, {
      target: options.target,
      path: new URL(context.req.url).pathname.slice(
        HOST_JOBS_MOUNT_PATH.length,
      ),
      name: "Job queue",
    }),
  );
  return app;
}
