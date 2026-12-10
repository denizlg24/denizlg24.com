import { describe, expect, test } from "bun:test";
import type { PicronJob } from "@repo/schemas/platform";

import { compareSchedulerDrift, type RegistryJob } from "../index";
import {
  jobIdString,
  picronJobFor,
  urlJob,
} from "./test-fixtures.test-support";

const CHECKED_AT = new Date("2026-12-10T12:00:00.000Z");
const SWEEP = jobIdString("acme", "sweep");
const RESET = jobIdString("macros-prod", "reset-days");

function registryJob(
  id: string,
  overrides: Record<string, unknown> = {},
): RegistryJob {
  return { id, properties: urlJob(overrides) };
}

function changedFor(overrides: Partial<PicronJob>): {
  fields: string[];
  count: number;
} {
  const job = registryJob(SWEEP);
  const drift = compareSchedulerDrift(
    [job],
    [{ ...picronJobFor(SWEEP, job.properties), ...overrides }],
    CHECKED_AT,
  );
  return {
    fields: drift.changed.find((entry) => entry.id === SWEEP)?.fields ?? [],
    count: drift.changed.length,
  };
}

describe("compareSchedulerDrift", () => {
  test("a registry that matches picron reports no drift", () => {
    const jobs = [registryJob(SWEEP), registryJob(RESET)];
    const drift = compareSchedulerDrift(
      jobs,
      jobs.map((job) => picronJobFor(job.id, job.properties)),
      CHECKED_AT,
    );
    expect(drift.missingInPicron).toEqual([]);
    expect(drift.orphanedInPicron).toEqual([]);
    expect(drift.changed).toEqual([]);
  });

  test("stamps the check time", () => {
    const drift = compareSchedulerDrift([], [], CHECKED_AT);
    expect(new Date(drift.checkedAt).getTime()).toBe(CHECKED_AT.getTime());
  });

  test("reports a registry job picron does not have", () => {
    const sweep = registryJob(SWEEP);
    const drift = compareSchedulerDrift(
      [sweep, registryJob(RESET)],
      [picronJobFor(SWEEP, sweep.properties)],
      CHECKED_AT,
    );
    expect(drift.missingInPicron).toEqual([RESET]);
    expect(drift.orphanedInPicron).toEqual([]);
  });

  test("a disabled registry job missing from picron is still reported", () => {
    const drift = compareSchedulerDrift(
      [registryJob(SWEEP, { enabled: false })],
      [],
      CHECKED_AT,
    );
    expect(drift.missingInPicron).toEqual([SWEEP]);
  });

  test("reports a picron resolver job whose external id names no registry job", () => {
    const orphan = registryJob(RESET);
    const drift = compareSchedulerDrift(
      [],
      [picronJobFor(RESET, orphan.properties)],
      CHECKED_AT,
    );
    expect(drift.orphanedInPicron).toEqual([RESET]);
    expect(drift.missingInPicron).toEqual([]);
  });

  test("a picron job without an external id is not an orphan", () => {
    const legacy: PicronJob = {
      name: "legacy",
      expression: "* * * * *",
      enabled: true,
      external_id: null,
    };
    const drift = compareSchedulerDrift([], [legacy], CHECKED_AT);
    expect(drift.orphanedInPicron).toEqual([]);
  });

  test("a changed expression is reported by name", () => {
    const { fields, count } = changedFor({ expression: "0 * * * *" });
    expect(count).toBe(1);
    expect(fields.length).toBe(1);
    expect(fields[0]).toMatch(/expression/i);
  });

  test("a changed timezone is reported by name", () => {
    const { fields } = changedFor({ timezone: "Europe/Lisbon" });
    expect(fields.length).toBe(1);
    expect(fields[0]).toMatch(/time.?zone/i);
  });

  test("a changed enabled switch is reported by name", () => {
    const { fields } = changedFor({ enabled: true });
    expect(fields.length).toBe(1);
    expect(fields[0]).toMatch(/enabled/i);
  });

  test("a changed concurrency is reported by name", () => {
    const { fields } = changedFor({ concurrency: "skip" });
    expect(fields.length).toBe(1);
    expect(fields[0]).toMatch(/concurrency/i);
  });

  test("a changed retry attempt count is reported as retry", () => {
    const { fields } = changedFor({
      retry: { attempts: 0, backoff_ms: 5_000 },
    });
    expect(fields.length).toBe(1);
    expect(fields[0]).toMatch(/retry/i);
  });

  test("a changed retry backoff is reported as retry", () => {
    const { fields } = changedFor({
      retry: { attempts: 2, backoff_ms: 60_000 },
    });
    expect(fields.length).toBe(1);
    expect(fields[0]).toMatch(/retry|backoff/i);
  });

  test("a changed timeout is reported by name", () => {
    const { fields } = changedFor({ timeout_ms: 30_000 });
    expect(fields.length).toBe(1);
    expect(fields[0]).toMatch(/timeout/i);
  });

  test("a resolver URL for another job is reported by name", () => {
    const { fields } = changedFor({
      resolver_url: `https://api.denizlg24.com/platform/v1/internal/scheduler/jobs/${encodeURIComponent(RESET)}/resolve`,
    });
    expect(fields.length).toBe(1);
    expect(fields[0]).toMatch(/resolver/i);
  });

  test("a resolver URL that is not the resolve route is reported", () => {
    const { fields } = changedFor({ resolver_url: "https://example.com/hook" });
    expect(fields.some((field) => /resolver/i.test(field))).toBe(true);
  });

  test("a missing resolver URL is reported", () => {
    const { fields } = changedFor({ resolver_url: null });
    expect(fields.some((field) => /resolver/i.test(field))).toBe(true);
  });

  test("several differences on one job are all named", () => {
    const { fields, count } = changedFor({
      expression: "0 * * * *",
      enabled: true,
      timeout_ms: 1_000,
    });
    expect(count).toBe(1);
    expect(fields.length).toBe(3);
    expect(fields.some((field) => /expression/i.test(field))).toBe(true);
    expect(fields.some((field) => /enabled/i.test(field))).toBe(true);
    expect(fields.some((field) => /timeout/i.test(field))).toBe(true);
  });

  test("a change to a field picron never holds (the target) is not drift", () => {
    const registry = registryJob(SWEEP);
    const picron = picronJobFor(SWEEP, registry.properties);
    const retargeted = registryJob(SWEEP, {
      target: { kind: "url", url: "https://other.example.com/cron" },
    });
    const drift = compareSchedulerDrift([retargeted], [picron], CHECKED_AT);
    expect(drift.changed).toEqual([]);
  });

  test("reports missing, orphaned and changed together", () => {
    const changed = registryJob(SWEEP);
    const missing = registryJob(jobIdString("acme", "missing-job"));
    const orphanId = jobIdString("acme", "orphan-job");
    const drift = compareSchedulerDrift(
      [changed, missing],
      [
        { ...picronJobFor(SWEEP, changed.properties), enabled: true },
        picronJobFor(orphanId, changed.properties),
      ],
      CHECKED_AT,
    );
    expect(drift.missingInPicron).toEqual([missing.id]);
    expect(drift.orphanedInPicron).toEqual([orphanId]);
    expect(drift.changed.map((entry) => entry.id)).toEqual([SWEEP]);
  });

  test("never mutates its inputs", () => {
    const registry = [registryJob(SWEEP), registryJob(RESET)];
    const picron: PicronJob[] = [
      { ...picronJobFor(SWEEP, urlJob()), expression: "1 * * * *" },
      picronJobFor(jobIdString("acme", "orphan-job"), urlJob()),
    ];
    const registryBefore = structuredClone(registry);
    const picronBefore = structuredClone(picron);
    const checkedBefore = CHECKED_AT.getTime();
    compareSchedulerDrift(registry, picron, CHECKED_AT);
    expect(registry).toEqual(registryBefore);
    expect(picron).toEqual(picronBefore);
    expect(CHECKED_AT.getTime()).toBe(checkedBefore);
  });
});
