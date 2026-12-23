import { describe, expect, test } from "bun:test";

import type { DeploymentFeedItem, Resource } from "@repo/schemas/platform";

import { serviceResources, siteCards } from "./group-dashboard";
import { KINDS, kindOf } from "./kinds";
import {
  bucket,
  DAY,
  deploymentOutcome,
  endpoint,
  HOUR,
  idOf,
  iso,
  NOW,
  postgres,
  site,
  vault,
} from "./test-fixtures";

const GROUP = "shortn-prod";

let deploymentCounter = 0;

function deployment(
  siteName: string,
  createdAt: number,
  status: DeploymentFeedItem["status"] = "ready",
  kind: DeploymentFeedItem["kind"] = "production",
): DeploymentFeedItem {
  deploymentCounter += 1;
  return {
    id: `00000000-0000-4000-8000-${deploymentCounter.toString(16).padStart(12, "0")}`,
    siteId: idOf(GROUP, "Deniz.Web/sites", [siteName]),
    site: siteName,
    group: GROUP,
    kind,
    status,
    ...deploymentOutcome(status),
    gitRef: "main",
    gitSha: `${siteName}-${deploymentCounter}`,
    gitMessage: null,
    hostname: `${siteName}.forge.example.com`,
    createdAt: iso(createdAt),
    startedAt: null,
    readyAt: null,
    buildDurationMs: null,
    screenshot: false,
  };
}

function domain(siteName: string, hostname: string): Resource {
  const {
    type: _type,
    properties: _properties,
    ...rest
  } = site(GROUP, siteName);
  return {
    ...rest,
    id: idOf(GROUP, "Deniz.Web/sites/domains", [siteName, hostname]),
    name: hostname,
    type: "Deniz.Web/sites/domains",
    properties: {
      hostname,
      mode: "custom_hostname",
      origin: "manual",
      isPrimary: true,
      redirectTo: null,
      status: "active",
    },
  };
}

function redis(name: string): Resource {
  const { type: _type, properties: _properties, ...rest } = bucket(GROUP, name);
  return {
    ...rest,
    id: idOf(GROUP, "Deniz.Data/redisCaches", [name]),
    type: "Deniz.Data/redisCaches",
    properties: {
      server: "shared",
      placement: "platform",
      keyPrefix: null,
      username: null,
    },
  };
}

describe("siteCards", () => {
  const resources: Resource[] = [
    site(GROUP, "zeta-docs"),
    postgres(GROUP, "shortn-db"),
    site(GROUP, "web"),
    site(GROUP, "api"),
    site(GROUP, "alpha-docs"),
    site(GROUP, "api-v2"),
  ];
  const deployments = [
    deployment("web", NOW - 2 * DAY),
    deployment("api", NOW - 3 * DAY),
    deployment("api", NOW - HOUR, "building", "preview"),
    deployment("api-v2", NOW - DAY),
  ];
  const domains = [
    domain("api", "api.example.com"),
    domain("api-v2", "v2.example.com"),
  ];

  test("gives one card per site, newest deployment first, never-deployed last by name", () => {
    expect(
      siteCards(resources, deployments, domains).map((card) => card.site.name),
    ).toEqual(["api", "api-v2", "web", "alpha-docs", "zeta-docs"]);
  });

  test("each card is summarised from its own site's deployments", () => {
    const cards = siteCards(resources, deployments, domains);
    for (const card of cards) {
      const latest = card.summary.latest;
      if (latest !== null) expect(latest.site).toBe(card.site.name);
    }
    const api = cards.find((card) => card.site.name === "api");
    expect(api?.summary.inFlight?.site).toBe("api");
    expect(api?.summary.production?.site).toBe("api");
  });

  test("each card sees only domains under its own site id", () => {
    const cards = siteCards(resources, deployments, domains);
    const hostnames = (name: string) => {
      const card = cards.find((c) => c.site.name === name);
      if (card === undefined) throw new Error(`no card for ${name}`);
      return [
        card.summary.primaryHost,
        ...card.summary.hosts.map((h) => h.hostname),
      ];
    };
    expect(hostnames("api")).toContain("api.example.com");
    expect(hostnames("api")).not.toContain("v2.example.com");
    expect(hostnames("api-v2")).toContain("v2.example.com");
    expect(hostnames("api-v2")).not.toContain("api.example.com");
    expect(hostnames("web")).not.toContain("api.example.com");
  });

  test("a site never deployed gets an empty summary", () => {
    const card = siteCards(resources, deployments, domains).find(
      (c) => c.site.name === "alpha-docs",
    );
    expect(card?.summary.latest).toBeNull();
    expect(card?.summary.production).toBeNull();
  });

  test("no sites give no cards", () => {
    expect(siteCards([postgres(GROUP, "db")], deployments, domains)).toEqual(
      [],
    );
  });
});

describe("serviceResources", () => {
  const resources: Resource[] = [
    endpoint(GROUP, "ext"),
    vault(GROUP, "kv"),
    bucket(GROUP, "files"),
    postgres(GROUP, "db-b"),
    site(GROUP, "web"),
    postgres(GROUP, "db-a"),
    redis("cache"),
  ];

  test("leaves sites out", () => {
    expect(
      serviceResources(resources).some((r) => r.type === "Deniz.Web/sites"),
    ).toBe(false);
  });

  test("orders by the kind order, then by name", () => {
    const rank = (r: Resource) => KINDS.indexOf(kindOf(r.type));
    const expected = resources
      .filter((r) => r.type !== "Deniz.Web/sites")
      .sort(
        (a, b) =>
          rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      )
      .map((r) => r.name);
    expect(serviceResources(resources).map((r) => r.name)).toEqual(expected);
  });

  test("puts data before storage, vaults and external endpoints", () => {
    expect(serviceResources(resources).map((r) => r.name)).toEqual([
      "cache",
      "db-a",
      "db-b",
      "files",
      "kv",
      "ext",
    ]);
  });
});
