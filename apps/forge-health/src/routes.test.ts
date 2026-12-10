import { describe, expect, it } from "bun:test";
import {
  type ForgeHealth,
  type ForgeHealthCheck,
  type ForgeHealthStatus,
  forgeHealthSchema,
} from "@repo/schemas/cloud";

import { createHealthApp } from "./routes";

const SAMPLED_AT = "2026-12-10T12:00:00.000Z";

function check(status: ForgeHealthCheck["status"]): ForgeHealthCheck {
  return {
    status,
    latencyMs: status === "down" ? null : 25,
    consecutiveFailures: status === "down" ? 3 : 0,
    lastOkAt: SAMPLED_AT,
    message: status === "down" ? "connection refused" : null,
  };
}

function snapshot(status: ForgeHealthStatus): ForgeHealth {
  if (status === "starting") {
    return {
      service: "forge-health",
      status,
      sampledAt: null,
      ageMs: null,
      overruns: 0,
      pressure: null,
      memory: null,
      load: null,
      checks: { docker: check("ok"), agent: check("ok") },
    };
  }
  return {
    service: "forge-health",
    status,
    sampledAt: SAMPLED_AT,
    ageMs: 1500,
    overruns: 2,
    pressure: {
      cpu: { some: 3, full: null },
      memory: { some: 1, full: 0 },
      io: { some: 2, full: 1 },
    },
    memory: { totalMb: 16384, availableMb: 4096 },
    load: { one: 1.5, five: 1.2, fifteen: 1 },
    checks: {
      docker: check("ok"),
      agent: check(status === "down" ? "down" : "ok"),
      edge: check(status === "degraded" ? "slow" : "ok"),
    },
  };
}

function spy(value: ForgeHealth): {
  read: () => ForgeHealth;
  calls: () => number;
} {
  let count = 0;
  return {
    read: () => {
      count += 1;
      return value;
    },
    calls: () => count,
  };
}

describe("GET /healthz", () => {
  for (const [status, http] of [
    ["ok", 200],
    ["degraded", 200],
    ["starting", 200],
    ["down", 503],
  ] as const) {
    it(`answers ${http} for a ${status} snapshot`, async () => {
      const app = createHealthApp(spy(snapshot(status)).read);
      const response = await app.request("/healthz");
      expect(response.status).toBe(http);
    });
  }

  it("returns the snapshot as JSON", async () => {
    const value = snapshot("degraded");
    const app = createHealthApp(spy(value).read);
    const response = await app.request("/healthz");
    expect(response.headers.get("content-type") ?? "").toContain(
      "application/json",
    );
    expect(await response.json()).toEqual(value);
  });

  it("returns a body that validates against the wire schema", async () => {
    for (const status of ["ok", "degraded", "starting", "down"] as const) {
      const app = createHealthApp(spy(snapshot(status)).read);
      const body: unknown = await (await app.request("/healthz")).json();
      expect(forgeHealthSchema.safeParse(body).success).toBe(true);
    }
  });

  it("reads the snapshot once per request", async () => {
    const reader = spy(snapshot("ok"));
    const app = createHealthApp(reader.read);
    expect(reader.calls()).toBe(0);
    await app.request("/healthz");
    expect(reader.calls()).toBe(1);
    await app.request("/healthz");
    expect(reader.calls()).toBe(2);
  });

  it("answers from whatever the reader returns at request time", async () => {
    let current = snapshot("ok");
    const app = createHealthApp(() => current);
    expect((await app.request("/healthz")).status).toBe(200);
    current = snapshot("down");
    expect((await app.request("/healthz")).status).toBe(503);
  });
});
