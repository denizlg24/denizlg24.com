import { describe, expect, test } from "bun:test";
import type { JobHealthEvent } from "@repo/cloud-core/platform";
import { notificationPayloadSchema } from "@repo/schemas/cloud";
import { type PicronRun, picronRunSchema } from "@repo/schemas/platform";

import { jobNotification } from "./scheduler-health";

const CONSOLE = "https://cloud.denizlg24.com";
const JOB = {
  group: "macros-prod",
  name: "reset-days",
  resourceId:
    "/resourceGroups/macros-prod/providers/Deniz.Scheduler/jobs/reset-days",
};

function wire(status: string, error: string): PicronRun {
  return picronRunSchema.parse({
    id: `run-${status}`,
    started_at: "2026-12-10T06:00:00.000Z",
    duration_ms: 1_500,
    status,
    http_status: status === "failed" ? 502 : 0,
    error,
    attempt: 1,
    trigger: "schedule",
    response: "",
    attempts: [],
  });
}

const FAILED: JobHealthEvent = {
  kind: "failed",
  consecutiveFailures: 3,
  run: wire("failed", "upstream answered 502"),
};
const RESOLVE_FAILED: JobHealthEvent = {
  kind: "failed",
  consecutiveFailures: 4,
  run: wire("resolve_failed", "resolver returned 424"),
};
const RECOVERED: JobHealthEvent = {
  kind: "recovered",
  run: wire("success", ""),
};

function text(event: JobHealthEvent): string {
  const payload = jobNotification(event, JOB, CONSOLE);
  return [
    payload.title,
    payload.message,
    ...Object.values(payload.details ?? {}),
  ].join("\n");
}

describe("jobNotification", () => {
  test("a failure builds a valid job_failed payload", () => {
    const payload = jobNotification(FAILED, JOB, CONSOLE);
    expect(notificationPayloadSchema.safeParse(payload).success).toBe(true);
    expect(payload.type).toBe("job_failed");
  });

  test("a recovery builds a valid job_recovered payload", () => {
    const payload = jobNotification(RECOVERED, JOB, CONSOLE);
    expect(notificationPayloadSchema.safeParse(payload).success).toBe(true);
    expect(payload.type).toBe("job_recovered");
  });

  test("a failure is more severe than a recovery", () => {
    const rank = { info: 0, warn: 1, error: 2 } as const;
    const failed = jobNotification(FAILED, JOB, CONSOLE).severity;
    const recovered = jobNotification(RECOVERED, JOB, CONSOLE).severity;
    expect(rank[failed]).toBeGreaterThan(rank[recovered]);
  });

  test("both payloads name the job", () => {
    expect(text(FAILED)).toContain("reset-days");
    expect(text(RECOVERED)).toContain("reset-days");
  });

  test("the failure says how many runs failed in a row", () => {
    expect(text(FAILED)).toContain("3");
    expect(text(RESOLVE_FAILED)).toContain("4");
  });

  test("a resolve_failed notice says the run could not be resolved", () => {
    expect(text(RESOLVE_FAILED)).toMatch(/resolv/i);
  });

  test("a plain failed notice does not claim a resolve failure", () => {
    expect(text(FAILED)).not.toMatch(/resolv/i);
  });

  test("the two failure kinds read differently", () => {
    const failed = jobNotification(FAILED, JOB, CONSOLE);
    const resolve = jobNotification(
      { ...RESOLVE_FAILED, consecutiveFailures: 3 },
      JOB,
      CONSOLE,
    );
    expect(`${resolve.title}\n${resolve.message}`).not.toBe(
      `${failed.title}\n${failed.message}`,
    );
  });

  test("the link points into the console", () => {
    const payload = jobNotification(FAILED, JOB, CONSOLE);
    expect(payload.url?.startsWith(CONSOLE)).toBe(true);
  });

  test("the failure and the recovery share a subject key, so they pair up", () => {
    expect(jobNotification(FAILED, JOB, CONSOLE).subjectKey).toBe(
      jobNotification(RECOVERED, JOB, CONSOLE).subjectKey,
    );
  });

  test("different jobs have different subject keys", () => {
    const other = {
      group: "macros-prod",
      name: "other-job",
      resourceId:
        "/resourceGroups/macros-prod/providers/Deniz.Scheduler/jobs/other-job",
    };
    expect(jobNotification(FAILED, JOB, CONSOLE).subjectKey).not.toBe(
      jobNotification(FAILED, other, CONSOLE).subjectKey,
    );
  });
});
