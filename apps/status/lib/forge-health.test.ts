import { afterEach, describe, expect, test } from "bun:test";
import type {
  ForgeHealthSnapshot,
  ForgeHealthSnapshotCheck,
} from "@repo/schemas/cloud";

import { appOrigins, catalog } from "./catalog";
import {
  areaEvidence,
  fetchForgeHealthSnapshot,
  forgeHealthReaderFromEnv,
  SITE_SERVICE_OVERRIDES,
  serviceIdForSite,
  siteEvidence,
} from "./forge-health";

const AT = "2026-12-10T12:00:00.000Z";
const FALLBACK_AT = "2026-12-10T12:00:30.000Z";
const CONTAINER = "Application runtime · container";
const EDGE = "Application runtime · edge";

function check(
  status: ForgeHealthSnapshotCheck["status"],
  sampledAt: string | null = AT,
): ForgeHealthSnapshotCheck {
  return {
    status,
    latencyMs: status === "down" ? null : 40,
    consecutiveFailures: status === "down" ? 3 : status === "degraded" ? 1 : 0,
    lastOkAt: AT,
    message: status === "ok" || status === "slow" ? null : "HTTP 502",
    sampledAt,
  };
}

function snapshot(
  sites: Record<string, ForgeHealthSnapshotCheck>,
): ForgeHealthSnapshot {
  return {
    service: "forge-health",
    status: "ok",
    sampledAt: AT,
    ageMs: 1_000,
    overruns: 0,
    pressure: null,
    memory: null,
    load: null,
    areas: { sites },
  };
}

describe("forgeHealthReaderFromEnv", () => {
  test("is enabled when both the URL and the token are set", () => {
    expect(
      forgeHealthReaderFromEnv({
        STATUS_FORGE_HEALTH_URL: "http://100.100.1.2:4011/v1/snapshot",
        STATUS_FORGE_HEALTH_TOKEN: "t".repeat(40),
      }),
    ).toEqual({
      url: "http://100.100.1.2:4011/v1/snapshot",
      token: "t".repeat(40),
    });
  });

  test("is disabled with only the URL", () => {
    expect(
      forgeHealthReaderFromEnv({
        STATUS_FORGE_HEALTH_URL: "http://100.100.1.2:4011/v1/snapshot",
      }),
    ).toBeNull();
  });

  test("is disabled with only the token", () => {
    expect(
      forgeHealthReaderFromEnv({ STATUS_FORGE_HEALTH_TOKEN: "t".repeat(40) }),
    ).toBeNull();
  });

  test("is disabled with neither", () => {
    expect(forgeHealthReaderFromEnv({})).toBeNull();
  });

  test("treats empty values as unset", () => {
    expect(
      forgeHealthReaderFromEnv({
        STATUS_FORGE_HEALTH_URL: "",
        STATUS_FORGE_HEALTH_TOKEN: "",
      }),
    ).toBeNull();
  });
});

describe("serviceIdForSite", () => {
  afterEach(() => {
    Reflect.deleteProperty(SITE_SERVICE_OVERRIDES, "denizlg24.com");
    Reflect.deleteProperty(SITE_SERVICE_OVERRIDES, "status.denizlg24.com");
  });

  test("maps the apex domain to web", () => {
    expect(serviceIdForSite("denizlg24.com")).toBe("web");
  });

  test("maps a subdomain to its service", () => {
    expect(serviceIdForSite("auth.denizlg24.com")).toBe("auth");
    expect(serviceIdForSite("storage.denizlg24.com")).toBe("storage");
  });

  test("maps every catalog origin's hostname back to its service", () => {
    for (const [id, origin] of Object.entries(appOrigins)) {
      expect(serviceIdForSite(new URL(origin).hostname)).toBe(id);
    }
  });

  test("gives null for an unknown hostname", () => {
    expect(serviceIdForSite("unknown.example.com")).toBeNull();
    expect(serviceIdForSite("example.com")).toBeNull();
  });

  test("does not match a hostname that only contains a known one", () => {
    expect(serviceIdForSite("evil-denizlg24.com")).toBeNull();
    expect(serviceIdForSite("denizlg24.com.example.com")).toBeNull();
  });

  test("uses the origins it is given", () => {
    expect(
      serviceIdForSite("status.denizlg24.com", {
        status: "https://status.denizlg24.com",
      }),
    ).toBe("status");
  });

  test("lets an override win over appOrigins", () => {
    Object.assign(SITE_SERVICE_OVERRIDES, { "denizlg24.com": "portfolio" });
    expect(serviceIdForSite("denizlg24.com")).toBe("portfolio");
  });

  test("maps a hostname known only to the overrides", () => {
    Object.assign(SITE_SERVICE_OVERRIDES, { "status.denizlg24.com": "status" });
    expect(serviceIdForSite("status.denizlg24.com")).toBe("status");
  });
});

const ORIGINS = {
  web: "https://denizlg24.com",
  auth: "https://auth.denizlg24.com",
  storage: "https://storage.denizlg24.com",
};

function evidenceFor(
  result: ReturnType<typeof siteEvidence>,
  serviceId: string,
): ReturnType<typeof siteEvidence>["evidence"][number]["evidence"][] {
  return result.evidence
    .filter((item) => item.serviceId === serviceId)
    .map((item) => item.evidence);
}

describe("siteEvidence", () => {
  test("gives a container and an edge evidence item per mapped site", () => {
    const result = siteEvidence(
      snapshot({
        "denizlg24.com#container": check("ok"),
        "denizlg24.com#edge": check("ok"),
      }),
      FALLBACK_AT,
      ORIGINS,
    );
    const web = evidenceFor(result, "web");
    expect(web.map((item) => item.source).sort()).toEqual(
      [CONTAINER, EDGE].sort(),
    );
    for (const item of web) {
      expect(item.status).toBe("operational");
      expect(item.at).toBe(AT);
    }
  });

  test("carries the check's latency", () => {
    const result = siteEvidence(
      snapshot({ "denizlg24.com#container": check("ok") }),
      FALLBACK_AT,
      ORIGINS,
    );
    expect(
      evidenceFor(result, "web").find((item) => item.source === CONTAINER)
        ?.latencyMs,
    ).toBe(40);
  });

  test("counts a slow check as operational", () => {
    const result = siteEvidence(
      snapshot({
        "denizlg24.com#container": check("slow"),
        "denizlg24.com#edge": check("slow"),
      }),
      FALLBACK_AT,
      ORIGINS,
    );
    expect(evidenceFor(result, "web").map((item) => item.status)).toEqual([
      "operational",
      "operational",
    ]);
  });

  test("maps degraded and down checks to the same health", () => {
    const result = siteEvidence(
      snapshot({
        "auth.denizlg24.com#container": check("down"),
        "auth.denizlg24.com#edge": check("degraded"),
      }),
      FALLBACK_AT,
      ORIGINS,
    );
    const auth = evidenceFor(result, "auth");
    expect(auth.find((item) => item.source === CONTAINER)?.status).toBe("down");
    expect(auth.find((item) => item.source === EDGE)?.status).toBe("degraded");
  });

  test("gives a service with no site unknown", () => {
    const result = siteEvidence(
      snapshot({
        "denizlg24.com#container": check("ok"),
        "denizlg24.com#edge": check("ok"),
      }),
      FALLBACK_AT,
      ORIGINS,
    );
    for (const id of ["auth", "storage"]) {
      const items = evidenceFor(result, id);
      expect(items.length).toBeGreaterThanOrEqual(1);
      for (const item of items) expect(item.status).toBe("unknown");
    }
  });

  test("gives every service unknown when the snapshot has no sites", () => {
    const result = siteEvidence(snapshot({}), FALLBACK_AT, ORIGINS);
    for (const id of Object.keys(ORIGINS)) {
      const items = evidenceFor(result, id);
      expect(items.length).toBeGreaterThanOrEqual(1);
      for (const item of items) expect(item.status).toBe("unknown");
    }
  });

  test("returns a site that maps to no service as unmapped", () => {
    const result = siteEvidence(
      snapshot({
        "stockwatcher.denizlg24.com#container": check("ok"),
        "stockwatcher.denizlg24.com#edge": check("ok"),
      }),
      FALLBACK_AT,
      ORIGINS,
    );
    expect(result.unmapped).toContain("stockwatcher.denizlg24.com");
    expect(result.evidence.every((item) => item.serviceId in ORIGINS)).toBe(
      true,
    );
  });

  test("uses the fallback time for a check never sampled", () => {
    const result = siteEvidence(
      snapshot({ "denizlg24.com#container": check("ok", null) }),
      FALLBACK_AT,
      ORIGINS,
    );
    expect(
      evidenceFor(result, "web").find((item) => item.source === CONTAINER)?.at,
    ).toBe(FALLBACK_AT);
  });

  test("defaults to the catalog's origins", () => {
    const result = siteEvidence(
      snapshot({ "denizlg24.com#container": check("ok") }),
      FALLBACK_AT,
    );
    expect(
      evidenceFor(result, "web").some((item) => item.source === CONTAINER),
    ).toBe(true);
  });
});

describe("areaEvidence", () => {
  function areas(value: ForgeHealthSnapshot["areas"]): ForgeHealthSnapshot {
    return { ...snapshot({}), areas: value };
  }

  const mapping: [area: string, name: string, serviceId: string][] = [
    ["host", "docker", "deploy-agent"],
    ["host", "agent", "deploy-agent"],
    ["edge", "edge", "edge"],
    ["edge", "tunnel", "tunnel"],
    ["edge", "tunnel-platform", "tunnel"],
    ["postgres", "platform", "postgres"],
    ["postgres", "any-instance", "postgres"],
    ["mongo", "mongo", "mongodb"],
    ["mongo", "mongot", "mongot"],
    ["redis", "platform", "redis"],
    ["redis", "any-instance", "redis"],
    ["meili", "platform", "meilisearch"],
    ["meili", "any-instance", "meilisearch"],
    ["s3", "platform", "objectStorage"],
    ["s3", "any-check", "objectStorage"],
    ["storage", "metadata", "posix"],
    ["storage", "smb", "smb"],
    ["storage", "mount:/", "disk"],
    ["storage", "mount:/mnt/any/path", "disk"],
    ["scheduler", "picron", "scheduler"],
    ["scheduler", "any-check", "scheduler"],
    ["control", "api", "api"],
    ["control", "deep", "deep-health"],
  ];

  test.each(mapping)("maps %s/%s to %s", (area, name, serviceId) => {
    const result = areaEvidence(
      areas({ [area]: { [name]: check("ok") } }),
      FALLBACK_AT,
    );
    expect(result.evidence.map((item) => item.serviceId)).toEqual([serviceId]);
    expect(result.unmapped).toEqual([]);
    expect(catalog.map((service) => service.id)).toContain(serviceId);
  });

  test.each([
    ["ok", "operational"],
    ["slow", "operational"],
    ["degraded", "degraded"],
    ["down", "down"],
  ] as const)("reads a check that is %s as %s", (status, health) => {
    const result = areaEvidence(
      areas({ control: { api: check(status) } }),
      FALLBACK_AT,
    );
    expect(result.evidence.map((item) => item.evidence.status)).toEqual([
      health,
    ]);
  });

  test("carries the check's sample time, latency and message", () => {
    const result = areaEvidence(
      areas({
        mongo: {
          mongo: { ...check("degraded"), latencyMs: 812, message: "Lagging" },
        },
      }),
      FALLBACK_AT,
    );
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0]?.evidence).toMatchObject({
      status: "degraded",
      at: AT,
      latencyMs: 812,
      detail: "Lagging",
    });
  });

  test("keeps an absent latency and message null", () => {
    const result = areaEvidence(
      areas({
        control: { api: { ...check("ok"), latencyMs: null, message: null } },
      }),
      FALLBACK_AT,
    );
    expect(result.evidence[0]?.evidence).toMatchObject({
      latencyMs: null,
      detail: null,
    });
  });

  test("uses the fallback time for a check never sampled", () => {
    const result = areaEvidence(
      areas({ control: { api: check("ok", null) } }),
      FALLBACK_AT,
    );
    expect(result.evidence.map((item) => item.evidence.at)).toEqual([
      FALLBACK_AT,
    ]);
  });

  test("ignores the sites area", () => {
    expect(
      areaEvidence(
        snapshot({
          "denizlg24.com#container": check("down"),
          "unknown.example.com#edge": check("down"),
        }),
        FALLBACK_AT,
      ),
    ).toEqual({ evidence: [], unmapped: [] });
  });

  test("gives nothing for a snapshot with no areas", () => {
    expect(areaEvidence(areas({}), FALLBACK_AT)).toEqual({
      evidence: [],
      unmapped: [],
    });
  });

  test("returns a check in an unknown area as unmapped", () => {
    expect(
      areaEvidence(
        areas({ quantum: { flux: check("down"), core: check("ok") } }),
        FALLBACK_AT,
      ),
    ).toEqual({
      evidence: [],
      unmapped: ["quantum/flux", "quantum/core"],
    });
  });

  test("gives one item per check across a mixed snapshot", () => {
    const result = areaEvidence(
      areas({
        host: { docker: check("ok"), agent: check("down") },
        redis: { platform: check("ok"), shortn: check("degraded") },
        storage: { smb: check("slow"), "mount:/data": check("ok") },
        quantum: { flux: check("down") },
        sites: { "denizlg24.com#edge": check("down") },
      }),
      FALLBACK_AT,
    );
    expect(
      result.evidence
        .map((item) => `${item.serviceId} ${item.evidence.status}`)
        .sort(),
    ).toEqual([
      "deploy-agent down",
      "deploy-agent operational",
      "disk operational",
      "redis degraded",
      "redis operational",
      "smb operational",
    ]);
    expect(result.unmapped).toEqual(["quantum/flux"]);
  });
});

describe("fetchForgeHealthSnapshot", () => {
  const READER = {
    url: "http://100.100.1.2:4011/v1/snapshot",
    token: "t".repeat(40),
  };

  function fetcher(respond: () => Response): {
    fetch: typeof fetch;
    authorizations: (string | null)[];
  } {
    const authorizations: (string | null)[] = [];
    const handler = async (
      _input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      authorizations.push(new Headers(init?.headers).get("authorization"));
      return respond();
    };
    return {
      authorizations,
      fetch: Object.assign(handler, { preconnect: fetch.preconnect }),
    };
  }

  test("returns the snapshot and sends the bearer token", async () => {
    const body = snapshot({ "denizlg24.com#container": check("ok") });
    const fake = fetcher(() => Response.json(body));
    expect(await fetchForgeHealthSnapshot(READER, fake.fetch)).toEqual(body);
    expect(fake.authorizations).toEqual([`Bearer ${READER.token}`]);
  });

  test("rejects an unreadable body", async () => {
    const fake = fetcher(() => Response.json({ status: "ok" }));
    await expect(
      fetchForgeHealthSnapshot(READER, fake.fetch),
    ).rejects.toThrow();
  });

  test("rejects a non-2xx answer", async () => {
    const fake = fetcher(() => new Response("not found", { status: 404 }));
    await expect(
      fetchForgeHealthSnapshot(READER, fake.fetch),
    ).rejects.toThrow();
  });
});
