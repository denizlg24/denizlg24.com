import { describe, expect, test } from "bun:test";

import {
  formatSiteReference,
  type JobProperties,
  jobProperties,
  parseSettingValue,
  parseSiteReference,
  RESOURCE_TYPES,
} from "./index";

const SCHEDULE = { expression: "0 9 * * 1" };
const URL_TARGET = { kind: "url", url: "https://example.com/cron" };

function parseJob(input: Record<string, unknown>): JobProperties {
  return jobProperties.parse({
    schedule: SCHEDULE,
    target: URL_TARGET,
    ...input,
  });
}

function accepts(input: Record<string, unknown>): boolean {
  return jobProperties.safeParse({
    schedule: SCHEDULE,
    target: URL_TARGET,
    ...input,
  }).success;
}

describe("Deniz.Scheduler resource types", () => {
  test("jobs and schedulers are registered resource types", () => {
    const types: readonly string[] = RESOURCE_TYPES;
    expect(types).toContain("Deniz.Scheduler/jobs");
    expect(types).toContain("Deniz.Scheduler/schedulers");
  });
});

describe("job property defaults", () => {
  test("a minimal job fills every default", () => {
    expect(parseJob({})).toEqual({
      schedule: { expression: "0 9 * * 1", timeZone: "Europe/Lisbon" },
      target: {
        kind: "url",
        url: "https://example.com/cron",
        method: "GET",
        headers: {},
        body: null,
      },
      timeoutMs: 30_000,
      retry: { attempts: 0, backoffMs: 30_000 },
      concurrency: "skip",
      enabled: true,
      notify: { afterConsecutiveFailures: 3, onRecovery: false },
      lastRun: null,
      nextRuns: [],
    });
  });

  test("a site target defaults slot, path and method", () => {
    const job = parseJob({
      target: { kind: "site", site: "@resource(acme-web)" },
    });
    expect(job.target).toEqual({
      kind: "site",
      site: "@resource(acme-web)",
      slot: "production",
      path: "/",
      method: "POST",
      headers: {},
      body: null,
    });
  });

  test("an exec target defaults slot and shell", () => {
    const job = parseJob({
      target: {
        kind: "exec",
        site: "@resource(acme-web)",
        command: ["bun", "run", "sweep"],
      },
    });
    expect(job.target).toEqual({
      kind: "exec",
      site: "@resource(acme-web)",
      slot: "production",
      command: ["bun", "run", "sweep"],
      shell: false,
    });
  });

  test("a partial retry keeps the other default", () => {
    expect(parseJob({ retry: { attempts: 2 } }).retry).toEqual({
      attempts: 2,
      backoffMs: 30_000,
    });
  });

  test("a partial notify keeps the other default", () => {
    expect(parseJob({ notify: { onRecovery: true } }).notify).toEqual({
      afterConsecutiveFailures: 3,
      onRecovery: true,
    });
  });

  test("an explicit time zone is kept", () => {
    expect(
      parseJob({ schedule: { expression: "0 9 * * 1", timeZone: "UTC" } })
        .schedule.timeZone,
    ).toBe("UTC");
  });
});

describe("job targets", () => {
  test("a url target keeps its method, headers and body", () => {
    const job = parseJob({
      target: {
        kind: "url",
        url: "https://example.com/hook",
        method: "POST",
        headers: {
          "Content-Type": { kind: "plain", value: "application/json" },
        },
        body: '{"ok":true}',
      },
    });
    expect(job.target).toEqual({
      kind: "url",
      url: "https://example.com/hook",
      method: "POST",
      headers: {
        "Content-Type": { kind: "plain", value: "application/json" },
      },
      body: '{"ok":true}',
    });
  });

  test("a header value may be a @vault reference", () => {
    expect(
      accepts({
        target: {
          ...URL_TARGET,
          headers: {
            Authorization: parseSettingValue("@vault(acme-kv/cron-token)"),
          },
        },
      }),
    ).toBe(true);
  });

  test("a @vault header reads as a vault reference", () => {
    expect(parseSettingValue("@vault(acme-kv/cron-token)")).toEqual({
      kind: "vault",
      vault: "acme-kv",
      secret: "cron-token",
    });
  });

  test("a bare string header value is refused: values are setting values", () => {
    expect(
      accepts({ target: { ...URL_TARGET, headers: { "X-Plain": "text" } } }),
    ).toBe(false);
  });

  test("a site target with a path and slot is kept", () => {
    const job = parseJob({
      target: {
        kind: "site",
        site: "@resource(acme-web)",
        slot: "staging",
        path: "/api/cron/sweep",
        method: "GET",
      },
    });
    expect(job.target).toMatchObject({
      slot: "staging",
      path: "/api/cron/sweep",
      method: "GET",
    });
  });

  test("an unknown target kind is refused", () => {
    expect(accepts({ target: { kind: "ftp", url: "ftp://x" } })).toBe(false);
  });

  test("a url target without a url is refused", () => {
    expect(accepts({ target: { kind: "url" } })).toBe(false);
  });

  test("a site target whose site is not @resource(...) is refused", () => {
    expect(accepts({ target: { kind: "site", site: "acme-web" } })).toBe(false);
  });

  test("an exec target with an empty command is refused", () => {
    expect(
      accepts({
        target: { kind: "exec", site: "@resource(acme-web)", command: [] },
      }),
    ).toBe(false);
  });

  test("an exec target whose command is a string is refused", () => {
    expect(
      accepts({
        target: {
          kind: "exec",
          site: "@resource(acme-web)",
          command: "bun run sweep",
        },
      }),
    ).toBe(false);
  });

  test("an exec target with shell true is kept", () => {
    const job = parseJob({
      target: {
        kind: "exec",
        site: "@resource(acme-web)",
        command: ["echo hi | wc -c"],
        shell: true,
      },
    });
    expect(job.target).toMatchObject({ kind: "exec", shell: true });
  });
});

describe("job validation", () => {
  test("an invalid cron expression is refused", () => {
    expect(accepts({ schedule: { expression: "0 9 * *" } })).toBe(false);
  });

  test("a cron expression with a CRON_TZ prefix is refused", () => {
    expect(accepts({ schedule: { expression: "CRON_TZ=UTC 0 9 * * 1" } })).toBe(
      false,
    );
  });

  test("an invalid time zone is refused", () => {
    expect(
      accepts({ schedule: { expression: "0 9 * * 1", timeZone: "Mars/Base" } }),
    ).toBe(false);
  });

  test("a missing schedule is refused", () => {
    expect(jobProperties.safeParse({ target: URL_TARGET }).success).toBe(false);
  });

  test("timeoutMs accepts its bounds 1000 and 900000", () => {
    expect(accepts({ timeoutMs: 1_000 })).toBe(true);
    expect(accepts({ timeoutMs: 900_000 })).toBe(true);
  });

  test("timeoutMs refuses 999 and 900001", () => {
    expect(accepts({ timeoutMs: 999 })).toBe(false);
    expect(accepts({ timeoutMs: 900_001 })).toBe(false);
  });

  test("retry attempts accept 0 to 3", () => {
    for (const attempts of [0, 1, 2, 3]) {
      expect(accepts({ retry: { attempts } })).toBe(true);
    }
  });

  test("retry attempts refuse -1 and 4", () => {
    expect(accepts({ retry: { attempts: -1 } })).toBe(false);
    expect(accepts({ retry: { attempts: 4 } })).toBe(false);
  });

  test("retry backoff accepts its bounds 1000 and 600000", () => {
    expect(accepts({ retry: { backoffMs: 1_000 } })).toBe(true);
    expect(accepts({ retry: { backoffMs: 600_000 } })).toBe(true);
  });

  test("retry backoff refuses 999 and 600001", () => {
    expect(accepts({ retry: { backoffMs: 999 } })).toBe(false);
    expect(accepts({ retry: { backoffMs: 600_001 } })).toBe(false);
  });

  test("concurrency accepts skip and allow only", () => {
    expect(accepts({ concurrency: "skip" })).toBe(true);
    expect(accepts({ concurrency: "allow" })).toBe(true);
    expect(accepts({ concurrency: "queue" })).toBe(false);
  });

  test("notify afterConsecutiveFailures accepts 1 and 10", () => {
    expect(accepts({ notify: { afterConsecutiveFailures: 1 } })).toBe(true);
    expect(accepts({ notify: { afterConsecutiveFailures: 10 } })).toBe(true);
  });

  test("notify afterConsecutiveFailures refuses 0 and 11", () => {
    expect(accepts({ notify: { afterConsecutiveFailures: 0 } })).toBe(false);
    expect(accepts({ notify: { afterConsecutiveFailures: 11 } })).toBe(false);
  });

  test("enabled false is kept", () => {
    expect(parseJob({ enabled: false }).enabled).toBe(false);
  });
});

describe("parseSiteReference", () => {
  test("reads @resource(site-name) as a site in the job's own group", () => {
    expect(parseSiteReference("@resource(site-name)")).toEqual({
      name: "site-name",
      group: null,
    });
  });

  test("round-trips a site name through format then parse", () => {
    for (const name of ["acme-web", "ab", "a1-b2-c3"]) {
      expect(parseSiteReference(formatSiteReference(name))?.name).toBe(name);
    }
  });

  test("formats a site name as @resource(name)", () => {
    expect(formatSiteReference("acme-web")).toBe("@resource(acme-web)");
  });

  const INVALID = [
    "acme-web",
    "",
    "@resource()",
    "@resource(acme-web",
    "resource(acme-web)",
    "@resource(acme-web).host",
    "@vault(acme-kv/token)",
    "@resource(Acme-Web)",
    " @resource(acme-web)",
    "${@resource(acme-web).host}",
  ];
  for (const value of INVALID) {
    test(`does not parse ${JSON.stringify(value)}`, () => {
      expect(parseSiteReference(value)).toBeNull();
    });
  }
});
