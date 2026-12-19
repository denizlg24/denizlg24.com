import { describe, expect, test } from "bun:test";

import { createPicronClient, type PicronJobInput } from "../index";

const BASE = "http://picron.internal:8080";
const USER = "platform-admin";
const PASSWORD = "picron-admin-password-123";
const NOW = Date.parse("2026-12-10T12:00:00.000Z");

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function jwt(expSeconds: number, nonce: string): string {
  return [
    base64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    base64url(JSON.stringify({ sub: USER, exp: expSeconds, nonce })),
    base64url(`signature-${nonce}`),
  ].join(".");
}

interface Call {
  url: string;
  method: string;
  body: string;
  bearer: string | null;
  login: boolean;
}

interface FakePicron {
  implementation: typeof fetch;
  calls: Call[];
  logins: () => number;
  tokens: string[];
}

/**
 * A path-agnostic picron: a request carrying the admin password and no bearer
 * is a login; anything else must present a token the fake issued.
 */
function fakePicron(options: {
  /** Seconds from NOW each issued token expires. */
  ttlSeconds?: number;
  /** Answers an authorised call; return a status to override. */
  answer?: (call: Call, index: number) => { status: number; body: unknown };
}): FakePicron {
  const calls: Call[] = [];
  const tokens: string[] = [];
  let authorised = 0;
  const handler = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization");
    const bearer = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : null;
    const body = typeof init?.body === "string" ? init.body : "";
    const login = bearer === null && body.includes(PASSWORD);
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      body,
      bearer,
      login,
    };
    calls.push(call);
    if (login) {
      const token = jwt(
        Math.floor(NOW / 1_000) + (options.ttlSeconds ?? 3_600),
        `t${tokens.length + 1}`,
      );
      tokens.push(token);
      return Response.json({ token });
    }
    if (bearer === null || !tokens.includes(bearer)) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const index = authorised;
    authorised += 1;
    const { status, body: answer } = options.answer?.(call, index) ?? {
      status: 200,
      body: [],
    };
    if (status === 204) return new Response(null, { status });
    return Response.json(answer, { status });
  };
  return {
    implementation: Object.assign(handler, { preconnect: () => {} }),
    calls,
    logins: () => calls.filter((call) => call.login).length,
    tokens,
  };
}

function clientFor(fake: FakePicron, clock: { now: number } = { now: NOW }) {
  return createPicronClient({
    baseUrl: async () => BASE,
    username: USER,
    password: PASSWORD,
    fetchImplementation: fake.implementation,
    now: () => clock.now,
  });
}

describe("createPicronClient: login", () => {
  test("logs in before its first call", async () => {
    const fake = fakePicron({});
    await clientFor(fake).listExternalJobs();
    expect(fake.calls[0]?.login).toBe(true);
    expect(fake.calls[1]?.bearer).toBe(fake.tokens[0] ?? "missing");
  });

  test("the login carries the configured username", async () => {
    const fake = fakePicron({});
    await clientFor(fake).listExternalJobs();
    expect(fake.calls[0]?.body).toContain(USER);
  });

  test("caches the token across calls", async () => {
    const fake = fakePicron({});
    const client = clientFor(fake);
    await client.listExternalJobs();
    await client.listExternalJobs();
    await client.listExternalJobs();
    expect(fake.logins()).toBe(1);
  });

  test("keeps using a cached token well before it expires", async () => {
    const fake = fakePicron({ ttlSeconds: 3_600 });
    const clock = { now: NOW };
    const client = clientFor(fake, clock);
    await client.listExternalJobs();
    clock.now = NOW + 10 * 60_000;
    await client.listExternalJobs();
    expect(fake.logins()).toBe(1);
  });

  test("logs in again once the cached token has expired", async () => {
    const fake = fakePicron({ ttlSeconds: 3_600 });
    const clock = { now: NOW };
    const client = clientFor(fake, clock);
    await client.listExternalJobs();
    clock.now = NOW + 2 * 3_600_000;
    await client.listExternalJobs();
    expect(fake.logins()).toBe(2);
  });

  test("concurrent first calls do not crash and all succeed", async () => {
    const fake = fakePicron({});
    const client = clientFor(fake);
    const results = await Promise.all([
      client.listExternalJobs(),
      client.listExternalJobs(),
      client.listExternalJobs(),
    ]);
    expect(results).toEqual([[], [], []]);
  });
});

describe("createPicronClient: a 401 on a call", () => {
  test("logs in again once and retries once", async () => {
    const fake = fakePicron({
      answer: (_call, index) =>
        index === 0
          ? { status: 401, body: { error: "token revoked" } }
          : { status: 200, body: [] },
    });
    const result = await clientFor(fake).listExternalJobs();
    expect(result).toEqual([]);
    expect(fake.logins()).toBe(2);
    const authorised = fake.calls.filter((call) => !call.login);
    expect(authorised.length).toBe(2);
    expect(authorised[1]?.bearer).toBe(fake.tokens[1] ?? "missing");
  });

  test("a second 401 surfaces as an error", async () => {
    const fake = fakePicron({
      answer: () => ({ status: 401, body: { error: "nope" } }),
    });
    await expect(clientFor(fake).listExternalJobs()).rejects.toThrow();
  });

  test("a second 401 does not keep retrying", async () => {
    const fake = fakePicron({
      answer: () => ({ status: 401, body: { error: "nope" } }),
    });
    await clientFor(fake)
      .listExternalJobs()
      .catch(() => undefined);
    expect(fake.logins()).toBe(2);
    expect(fake.calls.filter((call) => !call.login).length).toBe(2);
  });
});

describe("createPicronClient: the admin API", () => {
  const ID =
    "/resourceGroups/macros-prod/providers/Deniz.Scheduler/jobs/reset-days";
  const INPUT: PicronJobInput = {
    name: "reset-days",
    expression: "0 0 * * *",
    timezone: "Europe/Lisbon",
    enabled: false,
    timeout_ms: 30_000,
    concurrency: "skip",
    retry: { attempts: 0, backoff_ms: 30_000 },
    resolver_url: `https://api.denizlg24.com/platform/v1/internal/scheduler/jobs/${encodeURIComponent(ID)}/resolve`,
  };

  test("upsertJob PUTs the input to the job's URL-encoded external id", async () => {
    const fake = fakePicron({
      answer: (call) => ({
        status: 200,
        body: { ...JSON.parse(call.body), external_id: ID },
      }),
    });
    const job = await clientFor(fake).upsertJob(ID, INPUT);
    const put = fake.calls.find((call) => !call.login);
    expect(put?.method).toBe("PUT");
    expect(put?.url).toBe(
      `${BASE}/api/jobs/by-external-id/${encodeURIComponent(ID)}`,
    );
    expect(JSON.parse(put?.body ?? "null")).toEqual(INPUT);
    expect(job.external_id).toBe(ID);
    expect(job.enabled).toBe(false);
  });

  test("deleteJob treats a 404 as already deleted", async () => {
    const fake = fakePicron({
      answer: () => ({ status: 404, body: { error: "not found" } }),
    });
    await expect(clientFor(fake).deleteJob(ID)).resolves.toBeUndefined();
  });

  test("deleteJob sends a DELETE to the job's external id", async () => {
    const fake = fakePicron({ answer: () => ({ status: 204, body: null }) });
    await clientFor(fake).deleteJob(ID);
    const call = fake.calls.find((entry) => !entry.login);
    expect(call?.method).toBe("DELETE");
    expect(call?.url).toBe(
      `${BASE}/api/jobs/by-external-id/${encodeURIComponent(ID)}`,
    );
  });

  test("a 5xx from picron surfaces as an error", async () => {
    const fake = fakePicron({
      answer: () => ({ status: 500, body: { error: "disk full" } }),
    });
    await expect(clientFor(fake).upsertJob(ID, INPUT)).rejects.toThrow();
  });
});
