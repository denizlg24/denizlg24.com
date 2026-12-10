import { describe, expect, it } from "bun:test";
import {
  type ForgeHealth,
  type ForgeHealthSnapshot,
  forgeHealthSnapshotSchema,
} from "@repo/schemas/cloud";

import { acceptsBearer, createHealthApp, MIN_TOKEN_LENGTH } from "./routes";

const AT = "2026-12-10T12:00:00.000Z";
const TOKEN = "r".repeat(40);

const HOST: ForgeHealth = {
  service: "forge-health",
  status: "ok",
  sampledAt: AT,
  ageMs: 500,
  overruns: 0,
  pressure: {
    cpu: { some: 1, full: null },
    memory: { some: 0, full: 0 },
    io: { some: 0.5, full: 0.1 },
  },
  memory: { totalMb: 16384, availableMb: 8192 },
  load: { one: 0.5, five: 0.4, fifteen: 0.3 },
  checks: {
    docker: {
      status: "ok",
      latencyMs: 3,
      consecutiveFailures: 0,
      lastOkAt: AT,
      message: null,
    },
    agent: {
      status: "ok",
      latencyMs: 9,
      consecutiveFailures: 0,
      lastOkAt: AT,
      message: null,
    },
  },
};

const FULL: ForgeHealthSnapshot = {
  service: "forge-health",
  status: "ok",
  sampledAt: AT,
  ageMs: 500,
  overruns: 0,
  pressure: HOST.pressure,
  memory: HOST.memory,
  load: HOST.load,
  areas: {
    postgres: {
      postgres: {
        status: "ok",
        latencyMs: 4,
        consecutiveFailures: 0,
        lastOkAt: AT,
        message: null,
        sampledAt: AT,
      },
    },
  },
};

function app(
  readToken: () => Promise<string | null>,
): ReturnType<typeof createHealthApp> {
  return createHealthApp(() => HOST, {
    readFullSnapshot: () => FULL,
    readToken,
  });
}

describe("acceptsBearer", () => {
  it("accepts the configured token", () => {
    expect(acceptsBearer(TOKEN, `Bearer ${TOKEN}`)).toBe(true);
  });

  it("refuses a wrong token of the same length", () => {
    expect(acceptsBearer(TOKEN, `Bearer ${"x".repeat(TOKEN.length)}`)).toBe(
      false,
    );
  });

  it("refuses a wrong token of a different length", () => {
    expect(acceptsBearer(TOKEN, `Bearer ${TOKEN}extra`)).toBe(false);
    expect(acceptsBearer(TOKEN, "Bearer short")).toBe(false);
  });

  it("refuses a missing header", () => {
    expect(acceptsBearer(TOKEN, undefined)).toBe(false);
  });

  it("refuses the bare token without the Bearer scheme", () => {
    expect(acceptsBearer(TOKEN, TOKEN)).toBe(false);
  });

  it("refuses everything when no token is configured", () => {
    expect(acceptsBearer(null, "Bearer ")).toBe(false);
    expect(acceptsBearer(undefined, "Bearer undefined")).toBe(false);
    expect(acceptsBearer("", "Bearer ")).toBe(false);
  });

  it("requires a configured token of at least 32 characters", () => {
    expect(MIN_TOKEN_LENGTH).toBe(32);
    const short = "k".repeat(31);
    expect(acceptsBearer(short, `Bearer ${short}`)).toBe(false);
    const exact = "k".repeat(32);
    expect(acceptsBearer(exact, `Bearer ${exact}`)).toBe(true);
  });

  it("refuses a same-length multibyte token", () => {
    expect(acceptsBearer(TOKEN, `Bearer ${"é".repeat(TOKEN.length)}`)).toBe(
      false,
    );
  });
});

describe("GET /v1/snapshot", () => {
  it("returns the full snapshot with the read token", async () => {
    const response = await app(async () => TOKEN).request("/v1/snapshot", {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(forgeHealthSnapshotSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual(FULL);
  });

  it("answers 404 without a token", async () => {
    const response = await app(async () => TOKEN).request("/v1/snapshot");
    expect(response.status).toBe(404);
  });

  it("answers 404 for a wrong token", async () => {
    const response = await app(async () => TOKEN).request("/v1/snapshot", {
      headers: { Authorization: `Bearer ${"w".repeat(40)}` },
    });
    expect(response.status).toBe(404);
  });

  it("does not leak the snapshot in a refused response", async () => {
    const response = await app(async () => TOKEN).request("/v1/snapshot", {
      headers: { Authorization: "Bearer nope" },
    });
    expect(await response.text()).not.toContain("postgres");
  });

  it("answers 404 when no read token is configured", async () => {
    const response = await app(async () => null).request("/v1/snapshot", {
      headers: { Authorization: "Bearer null" },
    });
    expect(response.status).toBe(404);
  });

  it("answers 404 when the configured read token is too short", async () => {
    const short = "q".repeat(31);
    const response = await app(async () => short).request("/v1/snapshot", {
      headers: { Authorization: `Bearer ${short}` },
    });
    expect(response.status).toBe(404);
  });
});

describe("GET /metrics", () => {
  it("serves Prometheus text without auth", async () => {
    const response = await app(async () => TOKEN).request("/metrics");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type") ?? "").toContain("text/plain");
    expect(await response.text()).toContain("forge_health_check_up");
  });

  it("is served even when no read token is configured", async () => {
    const response = await app(async () => null).request("/metrics");
    expect(response.status).toBe(200);
  });
});

describe("GET /healthz with the snapshot options", () => {
  it("still answers the host summary without auth", async () => {
    const response = await app(async () => TOKEN).request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(HOST);
  });
});
