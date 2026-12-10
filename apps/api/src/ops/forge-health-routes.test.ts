import { describe, expect, it } from "bun:test";
import {
  type ForgeHealthSite,
  forgeHealthSiteListSchema,
} from "@repo/schemas/cloud";

import { forgeHealthRoutes } from "./forge-health-routes";
import type { SyntheticResult } from "./synthetic";

const TOKEN = "f".repeat(40);
const AT = "2026-12-10T12:00:00.000Z";

const SITES: ForgeHealthSite[] = [
  {
    hostname: "denizlg24.com",
    healthPath: "/api/health",
    containerUrl: "http://127.0.0.1:4301/api/health",
  },
];

function result(status: SyntheticResult["status"]): SyntheticResult {
  const dependency = (
    value: "ok" | "down",
  ): SyntheticResult["checks"]["postgres"] => ({
    status: value,
    latencyMs: 5,
    error: value === "down" ? "connection refused" : null,
  });
  return {
    status,
    timestamp: AT,
    checks: {
      postgres: dependency(status === "down" ? "down" : "ok"),
      mongodb: dependency("ok"),
      redis: dependency("ok"),
      posix: dependency("ok"),
      objectStorage: dependency("ok"),
      search: dependency("ok"),
      storageProtocol: dependency("ok"),
    },
  };
}

function routes(
  options: { token?: string; status?: SyntheticResult["status"] } = {},
): {
  app: ReturnType<typeof forgeHealthRoutes>;
  deepRuns: () => number;
  siteReads: () => number;
} {
  let deep = 0;
  let sites = 0;
  const app = forgeHealthRoutes({
    token: "token" in options ? options.token : TOKEN,
    synthetic: {
      check: async () => {
        deep += 1;
        return result(options.status ?? "ok");
      },
    },
    listSites: async () => {
      sites += 1;
      return SITES;
    },
  });
  return { app, deepRuns: () => deep, siteReads: () => sites };
}

const AUTHORIZED = { headers: { Authorization: `Bearer ${TOKEN}` } };

describe("GET /deep", () => {
  it("answers 200 when the deep transaction passes", async () => {
    const { app, deepRuns } = routes();
    const response = await app.request("/deep", AUTHORIZED);
    expect(response.status).toBe(200);
    expect(deepRuns()).toBe(1);
  });

  it("answers 503 when the deep transaction is down", async () => {
    const response = await routes({ status: "down" }).app.request(
      "/deep",
      AUTHORIZED,
    );
    expect(response.status).toBe(503);
  });

  it("returns the transaction's result as the body", async () => {
    const response = await routes({ status: "down" }).app.request(
      "/deep",
      AUTHORIZED,
    );
    expect(await response.json()).toEqual(result("down"));
  });

  it("answers 404 without a token and runs nothing", async () => {
    const { app, deepRuns } = routes();
    expect((await app.request("/deep")).status).toBe(404);
    expect(deepRuns()).toBe(0);
  });

  it("answers 404 for a wrong token", async () => {
    const { app, deepRuns } = routes();
    const response = await app.request("/deep", {
      headers: { Authorization: `Bearer ${"g".repeat(40)}` },
    });
    expect(response.status).toBe(404);
    expect(deepRuns()).toBe(0);
  });
});

describe("GET /sites", () => {
  it("returns the site list", async () => {
    const { app } = routes();
    const response = await app.request("/sites", AUTHORIZED);
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(forgeHealthSiteListSchema.parse(body)).toEqual({ sites: SITES });
  });

  it("answers 404 without a token and reads nothing", async () => {
    const { app, siteReads } = routes();
    expect((await app.request("/sites")).status).toBe(404);
    expect(siteReads()).toBe(0);
  });

  it("answers 404 for a wrong token", async () => {
    const response = await routes().app.request("/sites", {
      headers: { Authorization: "Bearer nope" },
    });
    expect(response.status).toBe(404);
  });
});

describe("forge-health route token", () => {
  it("closes both routes when no token is configured", async () => {
    const { app } = routes({ token: undefined });
    for (const path of ["/deep", "/sites"]) {
      expect(
        (
          await app.request(path, {
            headers: { Authorization: "Bearer undefined" },
          })
        ).status,
      ).toBe(404);
      expect(
        (await app.request(path, { headers: { Authorization: "Bearer " } }))
          .status,
      ).toBe(404);
    }
  });

  it("closes both routes when the configured token is shorter than 32 characters", async () => {
    const short = "h".repeat(31);
    const { app } = routes({ token: short });
    for (const path of ["/deep", "/sites"]) {
      const response = await app.request(path, {
        headers: { Authorization: `Bearer ${short}` },
      });
      expect(response.status).toBe(404);
    }
  });

  it("opens both routes for a configured token of exactly 32 characters", async () => {
    const exact = "h".repeat(32);
    const { app } = routes({ token: exact });
    for (const path of ["/deep", "/sites"]) {
      const response = await app.request(path, {
        headers: { Authorization: `Bearer ${exact}` },
      });
      expect(response.status).toBe(200);
    }
  });

  it("refuses a same-length multibyte token", async () => {
    const response = await routes().app.request("/sites", {
      headers: { Authorization: `Bearer ${"é".repeat(TOKEN.length)}` },
    });
    expect(response.status).toBe(404);
  });
});
