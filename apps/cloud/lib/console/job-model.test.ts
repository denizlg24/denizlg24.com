import { describe, expect, test } from "bun:test";
import { type JobProperties, jobProperties } from "@repo/schemas/platform";

import {
  changedKeys,
  draftFromProperties,
  headerRow,
  type JobDraft,
  jobIssues,
  newJobDraft,
  propertiesFromDraft,
  targetLine,
  targetSite,
} from "./job-model";

const SITES = ["acme-web"];

function job(input: Record<string, unknown>): JobProperties {
  return jobProperties.parse(input);
}

const URL_JOB = job({
  schedule: { expression: "*/5 * * * *", timeZone: "UTC" },
  target: {
    kind: "url",
    url: "https://example.com/cron",
    method: "POST",
    headers: {
      Authorization: { kind: "vault", vault: "acme-kv", secret: "cron-token" },
      "Content-Type": { kind: "plain", value: "application/json" },
    },
    body: '{"ok":true}',
  },
  timeoutMs: 45_000,
  retry: { attempts: 2, backoffMs: 5_000 },
  concurrency: "allow",
  enabled: false,
  notify: { afterConsecutiveFailures: 5, onRecovery: true },
});

const SITE_JOB = job({
  schedule: { expression: "0 3 * * *" },
  target: {
    kind: "site",
    site: "@resource(acme-web)",
    slot: "staging",
    path: "/api/cron/sweep",
  },
});

const EXEC_JOB = job({
  schedule: { expression: "0 4 * * *" },
  target: {
    kind: "exec",
    site: "@resource(acme-web)",
    command: ["bun", "run", "sweep"],
    shell: true,
  },
});

/** The writable part of a job, as the API would store it. */
function writable(properties: JobProperties) {
  const { lastRun: _lastRun, nextRuns: _nextRuns, ...rest } = properties;
  return rest;
}

function roundTrip(properties: JobProperties) {
  return writable(
    jobProperties.parse(propertiesFromDraft(draftFromProperties(properties))),
  );
}

function validDraft(): JobDraft {
  return draftFromProperties(URL_JOB);
}

describe("draft and properties", () => {
  test("a url job round-trips through the draft", () => {
    expect(roundTrip(URL_JOB)).toEqual(writable(URL_JOB));
  });

  test("a site job round-trips through the draft", () => {
    expect(roundTrip(SITE_JOB)).toEqual(writable(SITE_JOB));
  });

  test("an exec job round-trips through the draft", () => {
    expect(roundTrip(EXEC_JOB)).toEqual(writable(EXEC_JOB));
  });

  test("properties from a draft never carry the read-only keys", () => {
    const properties = propertiesFromDraft(draftFromProperties(URL_JOB));
    expect(Object.keys(properties)).not.toContain("lastRun");
    expect(Object.keys(properties)).not.toContain("nextRuns");
  });

  test("a draft shows a vault header as its @vault string", () => {
    const draft = draftFromProperties(URL_JOB);
    const authorization = draft.headers.find(
      (row) => row.name === "Authorization",
    );
    expect(authorization?.raw).toBe("@vault(acme-kv/cron-token)");
  });

  test("a draft shows a site target's site by name", () => {
    expect(draftFromProperties(SITE_JOB).site).toBe("acme-web");
  });

  test("a @vault header string becomes a vault reference", () => {
    const draft: JobDraft = {
      ...validDraft(),
      headers: [headerRow("X-Token", "@vault(acme-kv/second-token)")],
    };
    const target = jobProperties.parse(propertiesFromDraft(draft)).target;
    if (target.kind !== "url") throw new Error("expected a url target");
    expect(target.headers["X-Token"]).toEqual({
      kind: "vault",
      vault: "acme-kv",
      secret: "second-token",
    });
  });

  test("a plain header string stays plain", () => {
    const draft: JobDraft = {
      ...validDraft(),
      headers: [headerRow("X-Source", "console")],
    };
    const target = jobProperties.parse(propertiesFromDraft(draft)).target;
    if (target.kind !== "url") throw new Error("expected a url target");
    expect(target.headers["X-Source"]).toEqual({
      kind: "plain",
      value: "console",
    });
  });

  test("an empty body sends null", () => {
    const draft: JobDraft = { ...validDraft(), body: "" };
    const target = jobProperties.parse(propertiesFromDraft(draft)).target;
    if (target.kind !== "url") throw new Error("expected a url target");
    expect(target.body).toBeNull();
  });

  test("a site draft sends the site as @resource(name)", () => {
    const draft = draftFromProperties(SITE_JOB);
    const target = jobProperties.parse(propertiesFromDraft(draft)).target;
    expect(target).toMatchObject({ kind: "site", site: "@resource(acme-web)" });
  });
});

describe("newJobDraft", () => {
  test("defaults match the job schema's defaults", () => {
    const draft = newJobDraft("acme-web");
    expect({
      timeZone: draft.timeZone,
      slot: draft.slot,
      path: draft.path,
      shell: draft.shell,
      timeoutMs: draft.timeoutMs,
      retryAttempts: draft.retryAttempts,
      retryBackoffMs: draft.retryBackoffMs,
      concurrency: draft.concurrency,
      enabled: draft.enabled,
      notifyAfter: draft.notifyAfter,
      notifyOnRecovery: draft.notifyOnRecovery,
    }).toEqual({
      timeZone: "Europe/Lisbon",
      slot: "production",
      path: "/",
      shell: false,
      timeoutMs: "30000",
      retryAttempts: "0",
      retryBackoffMs: "30000",
      concurrency: "skip",
      enabled: true,
      notifyAfter: "3",
      notifyOnRecovery: false,
    });
  });

  test("starts on the given site", () => {
    expect(newJobDraft("acme-web").site).toBe("acme-web");
  });

  test("a new draft with a valid expression has no issues", () => {
    const draft = { ...newJobDraft("acme-web"), expression: "0 3 * * *" };
    if (draft.kind === "url") draft.url = "https://example.com/cron";
    if (draft.kind === "exec") draft.command = ["true"];
    expect(jobIssues(draft, SITES)).toEqual({});
  });
});

describe("jobIssues", () => {
  test("a valid draft has no issues", () => {
    expect(jobIssues(validDraft(), SITES)).toEqual({});
  });

  test("an invalid cron expression is named on expression", () => {
    const issues = jobIssues({ ...validDraft(), expression: "0 9 * *" }, SITES);
    expect(Object.keys(issues)).toContain("expression");
  });

  test("an invalid time zone is named on timeZone", () => {
    const issues = jobIssues({ ...validDraft(), timeZone: "Mars/Base" }, SITES);
    expect(Object.keys(issues)).toContain("timeZone");
  });

  test("a non-http url is named on url", () => {
    const issues = jobIssues(
      { ...validDraft(), url: "ftp://example.com" },
      SITES,
    );
    expect(Object.keys(issues)).toContain("url");
  });

  test("an unparseable timeout is named on timeoutMs", () => {
    const issues = jobIssues({ ...validDraft(), timeoutMs: "soon" }, SITES);
    expect(Object.keys(issues)).toContain("timeoutMs");
  });

  test("an out-of-range timeout is named on timeoutMs", () => {
    expect(
      Object.keys(jobIssues({ ...validDraft(), timeoutMs: "999" }, SITES)),
    ).toContain("timeoutMs");
    expect(
      Object.keys(jobIssues({ ...validDraft(), timeoutMs: "900001" }, SITES)),
    ).toContain("timeoutMs");
  });

  test("retry attempts above 3 are named on retryAttempts", () => {
    const issues = jobIssues({ ...validDraft(), retryAttempts: "4" }, SITES);
    expect(Object.keys(issues)).toContain("retryAttempts");
  });

  test("a backoff below 1000 is named on retryBackoffMs", () => {
    const issues = jobIssues({ ...validDraft(), retryBackoffMs: "10" }, SITES);
    expect(Object.keys(issues)).toContain("retryBackoffMs");
  });

  test("a notify threshold of 0 is named on notifyAfter", () => {
    const issues = jobIssues({ ...validDraft(), notifyAfter: "0" }, SITES);
    expect(Object.keys(issues)).toContain("notifyAfter");
  });

  test("an invalid header name is named on that row's name", () => {
    const row = headerRow("bad name", "x");
    const issues = jobIssues({ ...validDraft(), headers: [row] }, SITES);
    expect(Object.keys(issues)).toContain(`header:${row.key}:name`);
  });

  test("a duplicate header name is an issue on a row's name", () => {
    const first = headerRow("X-Token", "a");
    const second = headerRow("x-token", "b");
    const issues = jobIssues(
      { ...validDraft(), headers: [first, second] },
      SITES,
    );
    const keys = Object.keys(issues);
    expect(
      keys.includes(`header:${first.key}:name`) ||
        keys.includes(`header:${second.key}:name`),
    ).toBe(true);
  });

  test("a @resource header value is an issue on that row", () => {
    const row = headerRow("X-Db", "@resource(acme-db).host");
    const issues = jobIssues({ ...validDraft(), headers: [row] }, SITES);
    expect(
      Object.keys(issues).some((key) => key.startsWith(`header:${row.key}`)),
    ).toBe(true);
  });

  test("a site outside the group's sites is named on site", () => {
    const draft: JobDraft = { ...draftFromProperties(SITE_JOB), site: "nope" };
    expect(Object.keys(jobIssues(draft, SITES))).toContain("site");
  });

  test("a site among the group's sites is fine", () => {
    expect(jobIssues(draftFromProperties(SITE_JOB), SITES)).toEqual({});
  });

  test("an empty exec command element is named on command.0", () => {
    const draft: JobDraft = { ...draftFromProperties(EXEC_JOB), command: [""] };
    expect(Object.keys(jobIssues(draft, SITES))).toContain("command.0");
  });

  test("each issue carries a message", () => {
    const issues = jobIssues(
      { ...validDraft(), expression: "nope", timeoutMs: "x" },
      SITES,
    );
    for (const message of Object.values(issues)) {
      expect(message.length).toBeGreaterThan(0);
    }
  });
});

describe("changedKeys", () => {
  const saved = propertiesFromDraft(draftFromProperties(URL_JOB));

  test("nothing changed sends nothing", () => {
    expect(changedKeys(saved, saved)).toEqual({});
  });

  test("a changed top-level value is sent alone", () => {
    const next = propertiesFromDraft({
      ...draftFromProperties(URL_JOB),
      enabled: true,
    });
    expect(changedKeys(saved, next)).toEqual({ enabled: true });
  });

  test("a nested change sends its whole parent", () => {
    const next = propertiesFromDraft({
      ...draftFromProperties(URL_JOB),
      path: "/",
      url: "https://example.com/other",
    });
    const patch = changedKeys(saved, next);
    expect(Object.keys(patch)).toEqual(["target"]);
    expect(patch.target).toEqual(next.target);
  });
});

describe("targetLine and targetSite", () => {
  test("a url target's line shows the url", () => {
    expect(targetLine(URL_JOB)).toContain("https://example.com/cron");
  });

  test("a site target's line shows the method and path", () => {
    const line = targetLine(SITE_JOB);
    expect(line).toContain("POST");
    expect(line).toContain("/api/cron/sweep");
  });

  test("an exec target's line shows the command", () => {
    expect(targetLine(EXEC_JOB)).toContain("bun run sweep");
  });

  test("a site or exec target names its site", () => {
    expect(targetSite(SITE_JOB)).toBe("acme-web");
    expect(targetSite(EXEC_JOB)).toBe("acme-web");
  });

  test("a url target names no site", () => {
    expect(targetSite(URL_JOB)).toBeNull();
  });
});
