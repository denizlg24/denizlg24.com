import { describe, expect, test } from "bun:test";
import {
  PLATFORM_API_PREFIX,
  SCHEDULER_INTERNAL_PREFIX,
} from "@repo/schemas/platform";

import { jobExternalId, jobResolverUrl, picronJobInput } from "../index";
import {
  API_BASE,
  expectedResolverUrl,
  jobId,
  jobIdString,
  urlJob,
} from "./test-fixtures.test-support";

describe("jobExternalId", () => {
  test("is the job's resource id", () => {
    expect(jobExternalId(jobId("macros-prod", "reset-days"))).toBe(
      "/resourceGroups/macros-prod/providers/Deniz.Scheduler/jobs/reset-days",
    );
  });
});

describe("jobResolverUrl", () => {
  test("is <base>/platform/v1/internal/scheduler/jobs/<encoded id>/resolve", () => {
    const id = jobIdString("macros-prod", "reset-days");
    expect(jobResolverUrl(API_BASE, id)).toBe(
      "https://api.denizlg24.com/platform/v1/internal/scheduler/jobs/%2FresourceGroups%2Fmacros-prod%2Fproviders%2FDeniz.Scheduler%2Fjobs%2Freset-days/resolve",
    );
  });

  test("is built from the exported prefixes", () => {
    const id = jobIdString("acme", "sweep");
    expect(jobResolverUrl(API_BASE, id)).toBe(
      `${API_BASE}${PLATFORM_API_PREFIX}${SCHEDULER_INTERNAL_PREFIX}/jobs/${encodeURIComponent(id)}/resolve`,
    );
  });

  test("the encoded id carries no raw slash", () => {
    const id = jobIdString("acme", "sweep");
    const url = new URL(jobResolverUrl(API_BASE, id));
    const segments = url.pathname.split("/");
    expect(segments.at(-1)).toBe("resolve");
    expect(decodeURIComponent(segments.at(-2) ?? "")).toBe(id);
  });
});

describe("picronJobInput", () => {
  const id = jobId("acme", "sweep");
  const idString = jobIdString("acme", "sweep");
  const resolverUrl = expectedResolverUrl(API_BASE, idString);

  test("carries exactly the contract's fields", () => {
    const input = picronJobInput(id, urlJob(), resolverUrl);
    expect(Object.keys(input).sort()).toEqual(
      [
        "concurrency",
        "enabled",
        "expression",
        "name",
        "resolver_url",
        "retry",
        "timeout_ms",
        "timezone",
      ].sort(),
    );
  });

  test("maps schedule, switch and limits onto picron's snake_case", () => {
    const input = picronJobInput(id, urlJob(), resolverUrl);
    expect({
      expression: input.expression,
      timezone: input.timezone,
      enabled: input.enabled,
      timeout_ms: input.timeout_ms,
      concurrency: input.concurrency,
      retry: input.retry,
      resolver_url: input.resolver_url,
    }).toEqual({
      expression: "*/5 * * * *",
      timezone: "UTC",
      enabled: false,
      timeout_ms: 45_000,
      concurrency: "allow",
      retry: { attempts: 2, backoff_ms: 5_000 },
      resolver_url: resolverUrl,
    });
  });

  test("names the job", () => {
    const input = picronJobInput(id, urlJob(), resolverUrl);
    expect(input.name.length).toBeGreaterThan(0);
    expect(input.name).toContain("sweep");
  });

  test("sends no target URL, header value, secret reference or body", () => {
    const text = JSON.stringify(picronJobInput(id, urlJob(), resolverUrl));
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("plain-header-value");
    expect(text).not.toContain("cron-token");
    expect(text).not.toContain("acme-kv");
    expect(text).not.toContain("payload-body");
  });
});
