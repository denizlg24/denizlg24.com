import { describe, expect, test } from "bun:test";

import type { DeployDomainStatus } from "@repo/schemas/cloud";
import type { DeploymentFeedItem, Resource } from "@repo/schemas/platform";

import {
  commitTitle,
  type SiteSummary,
  siteActions,
  summarizeSite,
  visitUrl,
} from "./site-summary";
import {
  DAY,
  deploymentOutcome,
  HOUR,
  idOf,
  iso,
  MINUTE,
  NOW,
  site,
} from "./test-fixtures";

const GROUP = "shortn-prod";
const SITE = "shortn-web";
const SITE_ID = idOf(GROUP, "Deniz.Web/sites", [SITE]);

let deploymentCounter = 0;

function deployment(
  label: string,
  kind: DeploymentFeedItem["kind"],
  status: DeploymentFeedItem["status"],
  createdAt: number,
  hostname = `${label}.forge.example.com`,
): DeploymentFeedItem {
  deploymentCounter += 1;
  return {
    id: `00000000-0000-4000-8000-${deploymentCounter.toString(16).padStart(12, "0")}`,
    siteId: SITE_ID,
    site: SITE,
    group: GROUP,
    kind,
    status,
    ...deploymentOutcome(status),
    gitRef: "main",
    gitSha: label,
    gitMessage: `commit ${label}`,
    hostname,
    createdAt: iso(createdAt),
    startedAt: null,
    readyAt: null,
    buildDurationMs: null,
    screenshot: false,
  };
}

function domain(
  hostname: string,
  status: DeployDomainStatus,
  isPrimary = false,
  redirectTo: string | null = null,
): Resource {
  const { type: _type, properties: _properties, ...rest } = site(GROUP, SITE);
  return {
    ...rest,
    id: idOf(GROUP, "Deniz.Web/sites/domains", [SITE, hostname]),
    name: hostname,
    type: "Deniz.Web/sites/domains",
    properties: {
      hostname,
      mode: "custom_hostname",
      origin: "manual",
      isPrimary,
      redirectTo,
      status,
    },
  };
}

function shas(
  items: readonly (DeploymentFeedItem | null)[],
): (string | null)[] {
  return items.map((item) => item?.gitSha ?? null);
}

describe("summarizeSite deployments", () => {
  const d1 = deployment("d1", "production", "superseded", NOW - 5 * DAY);
  const d2 = deployment("d2", "production", "superseded", NOW - 4 * DAY);
  const d8 = deployment("d8", "preview", "ready", NOW - 3.5 * DAY);
  const d3 = deployment(
    "d3",
    "production",
    "ready",
    NOW - 3 * DAY,
    "prod.forge.example.com",
  );
  const d9 = deployment("d9", "production", "superseded", NOW - 2.5 * DAY);
  const d4 = deployment("d4", "preview", "ready", NOW - 2 * DAY);
  const d5 = deployment("d5", "preview", "failed", NOW - DAY);
  const d6 = deployment("d6", "preview", "building", NOW - HOUR);
  const d7 = deployment("d7", "production", "queued", NOW - 30 * MINUTE);
  const ordered = [d1, d2, d8, d3, d9, d4, d5, d6, d7];
  const shuffled = [d5, d1, d7, d3, d9, d8, d2, d6, d4];

  test("production is the newest ready production deployment", () => {
    expect(summarizeSite(shuffled, []).production?.gitSha).toBe("d3");
  });

  test("latest is the newest deployment of any kind or status", () => {
    expect(summarizeSite(shuffled, []).latest?.gitSha).toBe("d7");
  });

  test("inFlight is the newest queued, building or deploying deployment", () => {
    expect(summarizeSite(shuffled, []).inFlight?.gitSha).toBe("d7");
    expect(summarizeSite([d5, d6, d3], []).inFlight?.gitSha).toBe("d6");
    const deploying = deployment("dx", "preview", "deploying", NOW - 2 * HOUR);
    expect(summarizeSite([d5, deploying, d3], []).inFlight?.gitSha).toBe("dx");
  });

  test("previous is the newest superseded production older than production", () => {
    expect(summarizeSite(shuffled, []).previous?.gitSha).toBe("d2");
  });

  test("promotable is the newest ready non-production deployment newer than production", () => {
    expect(summarizeSite(shuffled, []).promotable?.gitSha).toBe("d4");
  });

  test("input order does not matter", () => {
    const a = summarizeSite(ordered, []);
    const b = summarizeSite(shuffled, []);
    const c = summarizeSite([...ordered].reverse(), []);
    for (const s of [b, c]) {
      expect(
        shas([s.production, s.latest, s.inFlight, s.previous, s.promotable]),
      ).toEqual(
        shas([a.production, a.latest, a.inFlight, a.previous, a.promotable]),
      );
    }
  });

  test("nothing in flight is null", () => {
    expect(summarizeSite([d1, d3, d4], []).inFlight).toBeNull();
  });

  test("a preview older than production is not promotable", () => {
    expect(summarizeSite([d3, d8], []).promotable).toBeNull();
  });

  test("previous is never production itself", () => {
    expect(summarizeSite([d3], []).previous).toBeNull();
  });

  test("with no production, any superseded production is previous and any ready preview promotable", () => {
    const p1 = deployment("p1", "production", "superseded", NOW - 3 * DAY);
    const p2 = deployment("p2", "production", "superseded", NOW - 2 * DAY);
    const v1 = deployment("v1", "preview", "ready", NOW - 4 * DAY);
    const v2 = deployment("v2", "preview", "ready", NOW - DAY);
    const f = deployment("f", "production", "failed", NOW - HOUR);
    const summary = summarizeSite([v2, f, p1, v1, p2], []);
    expect(summary.production).toBeNull();
    expect(summary.previous?.gitSha).toBe("p2");
    expect(summary.promotable?.gitSha).toBe("v2");
    expect(summary.latest?.gitSha).toBe("f");
  });

  test("no deployments and no domains summarise to nothing", () => {
    expect(summarizeSite([], [])).toEqual({
      production: null,
      latest: null,
      inFlight: null,
      previous: null,
      promotable: null,
      primaryHost: null,
      hosts: [],
    });
  });
});

describe("summarizeSite hosts", () => {
  const production = deployment(
    "prod",
    "production",
    "ready",
    NOW - DAY,
    "prod.forge.example.com",
  );
  const domains = [
    domain("zeta.example.com", "active"),
    domain("www.example.com", "pending", false, "example.com"),
    domain("example.com", "active", true),
    domain("alpha.example.com", "failed"),
    domain("beta.example.com", "verifying"),
    domain("aaa.example.com", "active"),
  ];

  test("the primary domain is the primary host", () => {
    expect(summarizeSite([production], domains).primaryHost).toBe(
      "example.com",
    );
  });

  test("other hosts go active, verifying, pending, failed, by hostname, then production's own", () => {
    const hosts = summarizeSite([production], domains).hosts;
    expect(hosts.map((h) => [h.hostname, h.status])).toEqual([
      ["aaa.example.com", "active"],
      ["zeta.example.com", "active"],
      ["beta.example.com", "verifying"],
      ["www.example.com", "pending"],
      ["alpha.example.com", "failed"],
      ["prod.forge.example.com", null],
    ]);
  });

  test("a host carries its redirect and is not primary", () => {
    const hosts = summarizeSite([production], domains).hosts;
    expect(hosts.find((h) => h.hostname === "www.example.com")).toEqual({
      hostname: "www.example.com",
      primary: false,
      status: "pending",
      redirectTo: "example.com",
    });
  });

  test("production's own hostname has no status, redirect or primary flag", () => {
    const hosts = summarizeSite([production], domains).hosts;
    expect(hosts.at(-1)).toEqual({
      hostname: "prod.forge.example.com",
      primary: false,
      status: null,
      redirectTo: null,
    });
  });

  test("domain order does not matter", () => {
    const a = summarizeSite([production], domains);
    const b = summarizeSite([production], [...domains].reverse());
    expect(b.primaryHost).toBe(a.primaryHost);
    expect(b.hosts).toEqual(a.hosts);
  });

  test("without a primary domain the first active domain is the primary host", () => {
    const summary = summarizeSite(
      [production],
      [
        domain("zeta.example.com", "active"),
        domain("www.example.com", "pending"),
        domain("aaa.example.com", "active"),
      ],
    );
    expect(summary.primaryHost).toBe("aaa.example.com");
    expect(summary.hosts.map((h) => h.hostname)).toEqual([
      "zeta.example.com",
      "www.example.com",
      "prod.forge.example.com",
    ]);
  });

  test("without an active domain production's hostname is the primary host", () => {
    const summary = summarizeSite(
      [production],
      [domain("www.example.com", "pending")],
    );
    expect(summary.primaryHost).toBe("prod.forge.example.com");
    expect(summary.hosts.map((h) => h.hostname)).toEqual(["www.example.com"]);
  });

  test("production's hostname is not repeated when a domain has it", () => {
    const summary = summarizeSite(
      [production],
      [
        domain("example.com", "active", true),
        domain("prod.forge.example.com", "active"),
      ],
    );
    expect(summary.hosts.map((h) => [h.hostname, h.status])).toEqual([
      ["prod.forge.example.com", "active"],
    ]);
  });

  test("no production and no active domain leaves no primary host", () => {
    const summary = summarizeSite([], [domain("www.example.com", "pending")]);
    expect(summary.primaryHost).toBeNull();
    expect(summary.hosts.map((h) => h.hostname)).toEqual(["www.example.com"]);
  });
});

function summary(overrides: Partial<SiteSummary>): SiteSummary {
  return {
    production: null,
    latest: null,
    inFlight: null,
    previous: null,
    promotable: null,
    primaryHost: null,
    hosts: [],
    ...overrides,
  };
}

describe("siteActions", () => {
  const prod = deployment("a", "production", "ready", NOW - DAY);
  const preview = deployment("b", "preview", "ready", NOW - HOUR);
  const old = deployment("c", "production", "superseded", NOW - 2 * DAY);
  const full = summary({
    production: prod,
    latest: preview,
    promotable: preview,
    previous: old,
    primaryHost: "example.com",
  });

  test("offers visit, deploy, redeploy, promote and rollback in that order", () => {
    expect(siteActions(full, false)).toEqual([
      "visit",
      "deploy",
      "redeploy",
      "promote",
      "rollback",
    ]);
  });

  test("a paused site offers only visit", () => {
    expect(siteActions(full, true)).toEqual(["visit"]);
  });

  test("a paused site without a host offers nothing", () => {
    expect(siteActions(summary({ production: prod }), true)).toEqual([]);
  });

  test("a site that never deployed offers only deploy", () => {
    expect(siteActions(summary({}), false)).toEqual(["deploy"]);
  });

  test("redeploy needs production, promote a promotable run, rollback a previous one", () => {
    expect(siteActions(summary({ production: prod }), false)).toEqual([
      "deploy",
      "redeploy",
    ]);
    expect(siteActions(summary({ promotable: preview }), false)).toEqual([
      "deploy",
      "promote",
    ]);
    expect(siteActions(summary({ previous: old }), false)).toEqual([
      "deploy",
      "rollback",
    ]);
  });
});

describe("commitTitle", () => {
  test("is the first line, trimmed", () => {
    expect(commitTitle("Fix the bug\n\nLonger body")).toBe("Fix the bug");
    expect(commitTitle("  padded title  \nmore")).toBe("padded title");
    expect(commitTitle("one line")).toBe("one line");
  });

  test.each([
    ["null", null],
    ["undefined", undefined],
    ["empty", ""],
    ["whitespace", "   \n  "],
  ])("is null for %s", (_label, message) => {
    expect(commitTitle(message)).toBeNull();
  });
});

describe("visitUrl", () => {
  test("prefixes https:// to a bare host", () => {
    expect(visitUrl("example.com")).toBe("https://example.com");
  });

  test("keeps an explicit scheme", () => {
    expect(visitUrl("http://x.dev")).toBe("http://x.dev");
    expect(visitUrl("https://x.dev")).toBe("https://x.dev");
  });
});
