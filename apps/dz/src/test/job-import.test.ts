import { describe, expect, test } from "bun:test";
import type { SettingValue } from "@repo/schemas/platform";

import {
  avoidSecretCollisions,
  type ImportPlan,
  isSecretHeader,
  type LegacyJob,
  legacyJobSchema,
  type PlannedJob,
  parseGroupRule,
  planPicronImport,
  slugify,
} from "../job-import";

const SLUG = /^[a-z][a-z0-9-]{1,62}$/;

const RULES = [
  parseGroupRule("https://denizlg24.com/api/cron=denizlg24-prod"),
  parseGroupRule("https://macros.denizlg24.com/=macros-prod"),
];

function legacy(input: Record<string, unknown>): LegacyJob {
  return legacyJobSchema.parse(input);
}

function plan(jobs: readonly LegacyJob[]): ImportPlan {
  return planPicronImport(jobs, { rules: RULES, timeZone: "Europe/Lisbon" });
}

function headersOf(job: PlannedJob | undefined): Record<string, SettingValue> {
  if (!job) throw new Error("job not planned");
  const target = job.properties.target;
  if (target.kind === "exec") throw new Error("exec target has no headers");
  return target.headers;
}

const NEWSLETTER = legacy({
  name: "Send Newsletter",
  expression: "0 8 * * 1",
  url: "https://denizlg24.com/api/cron/newsletter",
  method: "POST",
  headers: {
    Authorization: "Bearer newsletter-token-abc",
    "Content-Type": "application/json",
  },
  body: '{"dry":false}',
  enabled: true,
});

const RESET = legacy({
  name: "reset days",
  expression: "0 0 * * *",
  url: "https://macros.denizlg24.com/api/reset",
  headers: { "x-api-key": "macros-key-123" },
});

const ALOJAMENTO = legacy({
  name: "alojamento sync",
  expression: "*/30 * * * *",
  url: "https://alojamentoideal.pt/api/sync",
});

describe("parseGroupRule", () => {
  test("splits a url prefix from its group", () => {
    expect(
      parseGroupRule("https://denizlg24.com/api/cron=denizlg24-prod"),
    ).toEqual({
      prefix: "https://denizlg24.com/api/cron",
      group: "denizlg24-prod",
    });
  });

  test("the group is after the last =, so a prefix may contain one", () => {
    expect(parseGroupRule("https://x.example.com/run?job=a=alpha")).toEqual({
      prefix: "https://x.example.com/run?job=a",
      group: "alpha",
    });
  });

  test("a rule without = is refused", () => {
    expect(() => parseGroupRule("https://denizlg24.com/api/cron")).toThrow();
  });

  test("a rule with an empty group is refused", () => {
    expect(() => parseGroupRule("https://denizlg24.com/api/cron=")).toThrow();
  });

  test("a rule with an empty prefix is refused", () => {
    expect(() => parseGroupRule("=denizlg24-prod")).toThrow();
  });
});

describe("isSecretHeader", () => {
  const SECRET = [
    "Authorization",
    "authorization",
    "AUTHORIZATION",
    "X-Api-Key",
    "x-api-key",
    "X-Auth-Token",
    "X-Cron-Secret",
    "Cookie",
    "cookie",
  ];
  for (const name of SECRET) {
    test(`treats ${name} as secret`, () => {
      expect(isSecretHeader(name, "some-value-123")).toBe(true);
    });
  }

  const PLAIN = ["Content-Type", "Accept", "User-Agent", "X-Request-Source"];
  for (const name of PLAIN) {
    test(`treats ${name} as plain`, () => {
      expect(isSecretHeader(name, "application/json")).toBe(false);
    });
  }
});

describe("slugify", () => {
  const INPUTS = [
    "Send Newsletter",
    "reset days",
    "UPPER_CASE_JOB",
    "123 starts with digits",
    "a",
    "",
    "!!!",
    "émoji 🚀 sync",
    "x".repeat(200),
    "trailing---dashes---",
    "  spaced  out  ",
  ];
  for (const input of INPUTS) {
    test(`slugifies ${JSON.stringify(input.slice(0, 30))} to a resource name`, () => {
      expect(slugify(input)).toMatch(SLUG);
    });
  }

  test("keeps a readable form of a simple name", () => {
    expect(slugify("Send Newsletter")).toBe("send-newsletter");
  });
});

describe("planPicronImport", () => {
  test("plans one job per matched legacy job, in the matching group", () => {
    const result = plan([NEWSLETTER, RESET]);
    expect(result.jobs.length).toBe(2);
    expect(result.jobs.map((job) => job.group).sort()).toEqual([
      "denizlg24-prod",
      "macros-prod",
    ]);
  });

  test("records the legacy job each planned job came from", () => {
    const result = plan([NEWSLETTER]);
    expect(result.jobs[0]?.source).toBe("Send Newsletter");
  });

  test("names every planned job as a valid resource name", () => {
    for (const job of plan([NEWSLETTER, RESET]).jobs) {
      expect(job.name).toMatch(SLUG);
    }
  });

  test("skips a job no rule matches, with a reason", () => {
    const result = plan([NEWSLETTER, ALOJAMENTO]);
    expect(result.jobs.length).toBe(1);
    expect(result.skipped.length).toBe(1);
    expect(result.skipped[0]?.source).toBe("alojamento sync");
    expect(result.skipped[0]?.url).toBe("https://alojamentoideal.pt/api/sync");
    expect(result.skipped[0]?.reason.length).toBeGreaterThan(0);
  });

  test("creates every job disabled, even one enabled in picron", () => {
    for (const job of plan([NEWSLETTER, RESET]).jobs) {
      expect(job.properties.enabled).toBe(false);
    }
  });

  test("keeps the schedule and uses the given time zone", () => {
    const job = plan([NEWSLETTER]).jobs[0];
    expect(job?.properties.schedule).toEqual({
      expression: "0 8 * * 1",
      timeZone: "Europe/Lisbon",
    });
  });

  test("targets the legacy URL with its method and body", () => {
    const target = plan([NEWSLETTER]).jobs[0]?.properties.target;
    expect(target?.kind).toBe("url");
    if (target?.kind === "url") {
      expect(target.url).toBe("https://denizlg24.com/api/cron/newsletter");
      expect(target.method).toBe("POST");
      expect(target.body).toBe('{"dry":false}');
    }
  });

  test("every planned job is valid job properties", () => {
    const { jobs } = plan([NEWSLETTER, RESET]);
    for (const job of jobs) {
      expect(job.properties.schedule.expression.length).toBeGreaterThan(0);
    }
  });

  test("moves a secret header into a secret in <group>-kv", () => {
    const result = plan([NEWSLETTER]);
    expect(result.secrets.length).toBe(1);
    const secret = result.secrets[0];
    expect(secret?.group).toBe("denizlg24-prod");
    expect(secret?.vault).toBe("denizlg24-prod-kv");
    expect(secret?.value).toBe("Bearer newsletter-token-abc");
    expect(secret?.header).toBe("Authorization");
    expect(secret?.name).toMatch(SLUG);
  });

  test("replaces the secret header with a @vault reference to that secret", () => {
    const result = plan([NEWSLETTER]);
    const secret = result.secrets[0];
    expect(headersOf(result.jobs[0]).Authorization).toEqual({
      kind: "vault",
      vault: "denizlg24-prod-kv",
      secret: secret?.name ?? "missing",
    });
  });

  test("keeps a non-secret header plain", () => {
    expect(headersOf(plan([NEWSLETTER]).jobs[0])["Content-Type"]).toEqual({
      kind: "plain",
      value: "application/json",
    });
  });

  test("a secret header is matched case-insensitively", () => {
    const result = plan([RESET]);
    expect(result.secrets.length).toBe(1);
    expect(result.secrets[0]?.vault).toBe("macros-prod-kv");
    const header = headersOf(result.jobs[0])["x-api-key"];
    expect(header?.kind).toBe("vault");
  });

  test("no secret value is left anywhere in a planned job", () => {
    const text = JSON.stringify(plan([NEWSLETTER, RESET]).jobs);
    expect(text).not.toContain("newsletter-token-abc");
    expect(text).not.toContain("macros-key-123");
  });

  test("identical secret values within a group share one secret", () => {
    const second = legacy({
      name: "Send Digest",
      expression: "0 9 * * *",
      url: "https://denizlg24.com/api/cron/digest",
      headers: { Authorization: "Bearer newsletter-token-abc" },
    });
    const result = plan([NEWSLETTER, second]);
    expect(result.secrets.length).toBe(1);
    const secret = result.secrets[0];
    expect(result.jobs.length).toBe(2);
    for (const job of result.jobs) {
      expect(headersOf(job).Authorization).toEqual({
        kind: "vault",
        vault: "denizlg24-prod-kv",
        secret: secret?.name ?? "missing",
      });
    }
  });

  test("different secret values within a group get different secrets", () => {
    const second = legacy({
      name: "Send Digest",
      expression: "0 9 * * *",
      url: "https://denizlg24.com/api/cron/digest",
      headers: { Authorization: "Bearer a-different-token" },
    });
    const result = plan([NEWSLETTER, second]);
    expect(result.secrets.length).toBe(2);
    expect(new Set(result.secrets.map((secret) => secret.name)).size).toBe(2);
  });

  test("the same value in two groups gives a secret in each group's vault", () => {
    const macros = legacy({
      name: "macros cron",
      expression: "0 9 * * *",
      url: "https://macros.denizlg24.com/api/cron",
      headers: { Authorization: "Bearer newsletter-token-abc" },
    });
    const result = plan([NEWSLETTER, macros]);
    expect(result.secrets.map((secret) => secret.vault).sort()).toEqual([
      "denizlg24-prod-kv",
      "macros-prod-kv",
    ]);
  });

  test("a job with no headers plans no secrets", () => {
    const bare = legacy({
      name: "bare",
      expression: "0 9 * * *",
      url: "https://denizlg24.com/api/cron/bare",
    });
    const result = plan([bare]);
    expect(result.secrets).toEqual([]);
    expect(headersOf(result.jobs[0])).toEqual({});
  });

  test("vaultFor overrides the vault name", () => {
    const result = planPicronImport([NEWSLETTER], {
      rules: RULES,
      timeZone: "UTC",
      vaultFor: (group) => `${group}-secrets`,
    });
    expect(result.secrets[0]?.vault).toBe("denizlg24-prod-secrets");
    expect(headersOf(result.jobs[0]).Authorization).toMatchObject({
      kind: "vault",
      vault: "denizlg24-prod-secrets",
    });
  });

  test("no legacy jobs plan nothing", () => {
    expect(plan([])).toEqual({
      jobs: [],
      secrets: [],
      skipped: [],
      warnings: [],
    });
  });

  test("a job with no credential material raises no warning", () => {
    expect(plan([NEWSLETTER]).warnings).toEqual([]);
  });
});

describe("planPicronImport: plaintext credential warnings", () => {
  function warningsFor(job: LegacyJob) {
    return planPicronImport([job], {
      rules: [
        ...RULES,
        parseGroupRule(
          "https://user:hunter2pass@denizlg24.com/=denizlg24-prod",
        ),
      ],
      timeZone: "Europe/Lisbon",
    }).warnings;
  }

  function job(url: string, body: string | null = null): LegacyJob {
    return legacy({ name: "leaky job", expression: "0 * * * *", url, body });
  }

  const URL_CASES: [string, string, string][] = [
    [
      "userinfo",
      "https://user:hunter2pass@denizlg24.com/api/cron/x",
      "hunter2pass",
    ],
    [
      "a token query param",
      "https://denizlg24.com/api/cron/x?token=tok-abc-123",
      "tok-abc-123",
    ],
    [
      "a key query param",
      "https://denizlg24.com/api/cron/x?key=key-abc-123",
      "key-abc-123",
    ],
    [
      "a secret query param",
      "https://denizlg24.com/api/cron/x?secret=sec-abc-123",
      "sec-abc-123",
    ],
    [
      "a signature query param",
      "https://denizlg24.com/api/cron/x?signature=sig-abc-123",
      "sig-abc-123",
    ],
    [
      "a password query param",
      "https://denizlg24.com/api/cron/x?password=pw-abc-123",
      "pw-abc-123",
    ],
    [
      "an auth query param",
      "https://denizlg24.com/api/cron/x?auth=auth-abc-123",
      "auth-abc-123",
    ],
  ];
  for (const [label, url, value] of URL_CASES) {
    test(`warns about ${label} in the URL`, () => {
      const warnings = warningsFor(job(url));
      expect(warnings.length).toBe(1);
      expect(warnings[0]?.job).toContain("leaky-job");
      expect(warnings[0]?.where.length).toBeGreaterThan(0);
    });

    test(`never puts the value of ${label} in the warning`, () => {
      expect(JSON.stringify(warningsFor(job(url)))).not.toContain(value);
    });
  }

  test("names the url as the location of a query credential", () => {
    const warnings = warningsFor(
      job("https://denizlg24.com/api/cron/x?token=tok-abc-123"),
    );
    expect(warnings[0]?.where.join(" ")).toMatch(/url|token/i);
  });

  test("names the parameter, not just the url", () => {
    const warnings = warningsFor(
      job("https://denizlg24.com/api/cron/x?page=2&api_key=key-abc-123"),
    );
    expect(warnings[0]?.where.join(" ")).toContain("api_key");
    expect(warnings[0]?.where.join(" ")).not.toContain("page");
  });

  test("warns about a credential in a JSON body and names the field", () => {
    const warnings = warningsFor(
      job(
        "https://denizlg24.com/api/cron/x",
        '{"mode":"full","password":"body-secret-999"}',
      ),
    );
    expect(warnings.length).toBe(1);
    const where = warnings[0]?.where.join(" ") ?? "";
    expect(where).toMatch(/body/i);
    expect(where).toContain("password");
    expect(JSON.stringify(warnings)).not.toContain("body-secret-999");
  });

  test("a URL and body without credentials raise no warning", () => {
    expect(
      warningsFor(
        job(
          "https://denizlg24.com/api/cron/x?page=2&limit=50",
          '{"mode":"full"}',
        ),
      ),
    ).toEqual([]);
  });
});

describe("avoidSecretCollisions", () => {
  function newsletterPlan(): ImportPlan {
    return plan([NEWSLETTER]);
  }

  test("keeps a free name and its reference", async () => {
    const before = newsletterPlan();
    const after = await avoidSecretCollisions(before, async () => false);
    expect(after.secrets.map((secret) => secret.name)).toEqual(
      before.secrets.map((secret) => secret.name),
    );
    expect(headersOf(after.jobs[0]).Authorization).toEqual(
      headersOf(before.jobs[0]).Authorization,
    );
  });

  test("a taken name gets -2 and the @vault reference follows it", async () => {
    const before = newsletterPlan();
    const original = before.secrets[0]?.name ?? "missing";
    const after = await avoidSecretCollisions(
      before,
      async (_group, _vault, name) => name === original,
    );
    expect(after.secrets[0]?.name).toBe(`${original}-2`);
    expect(headersOf(after.jobs[0]).Authorization).toEqual({
      kind: "vault",
      vault: "denizlg24-prod-kv",
      secret: `${original}-2`,
    });
  });

  test("a taken -2 moves on to -3", async () => {
    const before = newsletterPlan();
    const original = before.secrets[0]?.name ?? "missing";
    const taken = new Set([original, `${original}-2`]);
    const after = await avoidSecretCollisions(before, async (_g, _v, name) =>
      taken.has(name),
    );
    expect(after.secrets[0]?.name).toBe(`${original}-3`);
    expect(headersOf(after.jobs[0]).Authorization).toMatchObject({
      secret: `${original}-3`,
    });
  });

  test("asks about the secret's own group and vault", async () => {
    const asked: string[] = [];
    await avoidSecretCollisions(newsletterPlan(), async (group, vault) => {
      asked.push(`${group}/${vault}`);
      return false;
    });
    expect(asked.length).toBeGreaterThan(0);
    for (const entry of asked)
      expect(entry).toBe("denizlg24-prod/denizlg24-prod-kv");
  });

  test("a shared secret renamed for a collision is renamed in every job using it", async () => {
    const second = legacy({
      name: "Send Digest",
      expression: "0 9 * * *",
      url: "https://denizlg24.com/api/cron/digest",
      headers: { Authorization: "Bearer newsletter-token-abc" },
    });
    const before = plan([NEWSLETTER, second]);
    const original = before.secrets[0]?.name ?? "missing";
    const after = await avoidSecretCollisions(
      before,
      async (_g, _v, name) => name === original,
    );
    expect(after.secrets.length).toBe(1);
    for (const job of after.jobs) {
      expect(headersOf(job).Authorization).toMatchObject({
        secret: `${original}-2`,
      });
    }
  });

  test("two planned secrets never end up with the same name", async () => {
    const second = legacy({
      name: "Send Digest",
      expression: "0 9 * * *",
      url: "https://denizlg24.com/api/cron/digest",
      headers: { Authorization: "Bearer another-token" },
    });
    const before = plan([NEWSLETTER, second]);
    const names = before.secrets.map((secret) => secret.name);
    const after = await avoidSecretCollisions(before, async (_g, _v, name) =>
      names.includes(name),
    );
    const renamed = after.secrets.map((secret) => secret.name);
    expect(new Set(renamed).size).toBe(renamed.length);
    for (const name of renamed) expect(names).not.toContain(name);
  });
});
