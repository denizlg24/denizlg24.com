import { describe, expect, test } from "bun:test";
import type { Health } from "./model";
import { probeApp } from "./probe";

type Fetcher = NonNullable<Parameters<typeof probeApp>[2]>;
type Answer = () => Response;

const ORIGIN = "https://app.example.com";

function fakeOrigin(routes: Record<string, Answer>): {
  fetcher: Fetcher;
  requested: string[];
} {
  const requested: string[] = [];
  return {
    requested,
    fetcher: async (input) => {
      requested.push(input.href);
      const answer = routes[input.pathname];
      if (!answer) throw new Error(`unexpected request to ${input.href}`);
      return answer();
    },
  };
}

const json =
  (body: unknown): Answer =>
  () =>
    Response.json(body);
const http =
  (status: number): Answer =>
  () =>
    new Response("", { status });
const refused: Answer = () => {
  throw new TypeError("connection refused");
};

async function statusOf(routes: Record<string, Answer>): Promise<Health> {
  return (await probeApp("app", ORIGIN, fakeOrigin(routes).fetcher)).status;
}

describe("health route", () => {
  test("requests /healthz on the origin by default", async () => {
    const { fetcher, requested } = fakeOrigin({
      "/healthz": json({ status: "ok" }),
    });
    await probeApp("app", ORIGIN, fetcher);
    expect(requested).toEqual([`${ORIGIN}/healthz`]);
  });

  test("requests the given path instead of /healthz", async () => {
    const { fetcher, requested } = fakeOrigin({
      "/api/health": json({ status: "ok" }),
    });
    const result = await probeApp("app", ORIGIN, fetcher, "/api/health");
    expect(requested).toEqual([`${ORIGIN}/api/health`]);
    expect(result.status).toBe("operational");
  });

  test("reports a finite, non-negative latency", async () => {
    const { fetcher } = fakeOrigin({ "/healthz": json({ ok: true }) });
    const { latencyMs } = await probeApp("app", ORIGIN, fetcher);
    expect(Number.isFinite(latencyMs)).toBe(true);
    expect(latencyMs).toBeGreaterThanOrEqual(0);
  });
});

describe("recognised health answers", () => {
  // Only /healthz is routed, so falling back to / would come out as down.
  const cases: [string, unknown, Health][] = [
    ["status ok", { status: "ok" }, "operational"],
    ["status ready", { status: "ready" }, "operational"],
    ["ok true", { ok: true }, "operational"],
    ["ok false", { ok: false }, "down"],
    ["an enveloped status ok", { data: { status: "ok" } }, "operational"],
    [
      "extra fields beside the health",
      { status: "ok", version: "1.2.3", uptime: 12, checks: { db: [1, null] } },
      "operational",
    ],
    [
      "a wrongly typed status beside a valid ok",
      { status: 5, ok: true },
      "operational",
    ],
    [
      "a wrongly typed status beside ok false",
      { status: 5, ok: false },
      "down",
    ],
    [
      "a wrongly typed ok beside a valid status",
      { status: "ok", ok: "yes" },
      "operational",
    ],
    [
      "a wrongly typed status beside a valid envelope",
      { status: 5, data: { status: "ok" } },
      "operational",
    ],
    [
      "a wrongly typed service beside a valid status",
      { status: "ok", service: 42 },
      "operational",
    ],
    [
      "a wrongly typed envelope beside a valid status",
      { status: "ok", data: "none" },
      "operational",
    ],
  ];
  for (const [name, body, expected] of cases) {
    test(`reads ${name} as ${expected}`, async () => {
      expect(await statusOf({ "/healthz": json(body) })).toBe(expected);
    });
  }

  test("a top-level status wins over ok", async () => {
    expect(
      await statusOf({ "/healthz": json({ status: "ok", ok: false }) }),
    ).toBe("operational");
    expect(
      await statusOf({ "/healthz": json({ status: "down", ok: true }) }),
    ).toBe("down");
  });

  test("a top-level status wins over the envelope", async () => {
    expect(
      await statusOf({
        "/healthz": json({ status: "ok", data: { status: "down" } }),
      }),
    ).toBe("operational");
    expect(
      await statusOf({
        "/healthz": json({ status: "down", data: { status: "ok" } }),
      }),
    ).toBe("down");
  });
});

describe("fallback to the root", () => {
  const unrecognisable: [string, Answer][] = [
    ["a wrongly typed ok", json({ ok: "yes" })],
    ["a wrongly typed status", json({ status: 5 })],
    ["a null status", json({ status: null })],
    ["a wrongly typed enveloped status", json({ data: { status: 5 } })],
    ["a null envelope", json({ data: null })],
    ["an empty object", json({})],
    ["unrelated fields only", json({ version: "1.2.3" })],
    ["a JSON null", json(null)],
    ["a JSON array", json([{ status: "ok" }])],
    ["a JSON string", json("ok")],
    ["a page that is not JSON", () => new Response("<html></html>")],
    ["an empty body", http(200)],
  ];
  for (const [name, answer] of unrecognisable) {
    test(`asks the root after ${name}`, async () => {
      const { fetcher, requested } = fakeOrigin({
        "/healthz": answer,
        "/": http(200),
      });
      const result = await probeApp("app", ORIGIN, fetcher);
      expect(requested).toEqual([`${ORIGIN}/healthz`, `${ORIGIN}/`]);
      expect(result.status).toBe("operational");
    });
  }

  test("falls back to the root from a custom path too", async () => {
    const { fetcher, requested } = fakeOrigin({
      "/api/health": json({}),
      "/": http(200),
    });
    await probeApp("app", ORIGIN, fetcher, "/api/health");
    expect(requested).toEqual([`${ORIGIN}/api/health`, `${ORIGIN}/`]);
  });

  const roots: [string, Answer, Health][] = [
    ["a 401 root", http(401), "unknown"],
    ["a 403 root", http(403), "unknown"],
    ["a 407 root", http(407), "unknown"],
    ["a 429 root", http(429), "unknown"],
    ["a 404 root", http(404), "degraded"],
    ["a 410 root", http(410), "degraded"],
    ["a 500 root", http(500), "down"],
    ["a 503 root", http(503), "down"],
    ["an unreachable root", refused, "down"],
  ];
  for (const [name, root, expected] of roots) {
    test(`reads ${name} as ${expected}`, async () => {
      expect(await statusOf({ "/healthz": json({}), "/": root })).toBe(
        expected,
      );
    });
  }
});

describe("reported service name", () => {
  test("mentions a different service in the detail and stays operational", async () => {
    const { fetcher } = fakeOrigin({
      "/healthz": json({ status: "ok", service: "other-app" }),
    });
    const result = await probeApp("app", ORIGIN, fetcher);
    expect(result.status).toBe("operational");
    expect(result.detail).toContain("other-app");
  });

  test("mentions a different service in the detail and stays down", async () => {
    const { fetcher } = fakeOrigin({
      "/healthz": json({ ok: false, service: "other-app" }),
    });
    const result = await probeApp("app", ORIGIN, fetcher);
    expect(result.status).toBe("down");
    expect(result.detail).toContain("other-app");
  });

  test("a matching service name leaves the status alone", async () => {
    expect(
      await statusOf({ "/healthz": json({ status: "ok", service: "app" }) }),
    ).toBe("operational");
  });
});
