import { describe, expect, test } from "bun:test";

import type { Resource, ResourceType } from "@repo/schemas/platform";

import { resourceFacts, serverLabel } from "./resource-facts";
import {
  bucket,
  endpoint,
  idOf,
  postgres,
  secret,
  site,
  slot,
  vault,
} from "./test-fixtures";

const GROUP = "shortn-prod";

function common(type: ResourceType, name: string) {
  const { type: _type, properties: _properties, ...rest } = bucket(GROUP, name);
  return { ...rest, id: idOf(GROUP, type, [name]) };
}

function pg(server: string, database: string): Resource {
  return {
    ...common("Deniz.Data/postgresDatabases", "shortn-db"),
    type: "Deniz.Data/postgresDatabases",
    properties: { server, placement: "platform", database, username: null },
  };
}

function mongo(database: string): Resource {
  return {
    ...common("Deniz.Data/mongoDatabases", "shortn-mongo"),
    type: "Deniz.Data/mongoDatabases",
    properties: {
      server: "shared",
      placement: "host",
      database,
      username: null,
    },
  };
}

function redis(keyPrefix: string | null): Resource {
  return {
    ...common("Deniz.Data/redisCaches", "shortn-cache"),
    type: "Deniz.Data/redisCaches",
    properties: {
      server: "shared",
      placement: "platform",
      keyPrefix,
      username: null,
    },
  };
}

function search(): Resource {
  return {
    ...common("Deniz.Search/meiliIndexes", "shortn-search"),
    type: "Deniz.Search/meiliIndexes",
    properties: { indexPrefix: "shortn", keyUid: null },
  };
}

function dns(proxied: boolean): Resource {
  return {
    ...common("Deniz.Network/dnsRecords", "www"),
    type: "Deniz.Network/dnsRecords",
    properties: { recordType: "CNAME", content: "target.example.com", proxied },
  };
}

const SAMPLES: [string, Resource][] = [
  ["site", site(GROUP, "shortn-api")],
  ["slot", slot(GROUP, "shortn-api", "staging")],
  ["postgres", postgres(GROUP, "shortn-db")],
  ["mongo", mongo("events")],
  ["redis without a prefix", redis(null)],
  ["redis with a prefix", redis("shortn")],
  ["bucket", bucket(GROUP, "shortn-files")],
  ["search index", search()],
  ["vault", vault(GROUP, "shortn-kv")],
  ["secret", secret(GROUP, "shortn-kv", "jwt", { enabled: false })],
  ["dns record (proxied)", dns(true)],
  ["dns record (not proxied)", dns(false)],
  ["endpoint", endpoint(GROUP, "relay")],
];

describe("serverLabel", () => {
  test("dedicated:<name> reads dedicated <name>", () => {
    expect(serverLabel("dedicated:x")).toBe("dedicated x");
    expect(serverLabel("dedicated:pg-main")).toBe("dedicated pg-main");
  });

  test("shared stays shared", () => {
    expect(serverLabel("shared")).toBe("shared");
  });
});

describe("resourceFacts", () => {
  test.each(SAMPLES)("a %s has one to four facts", (_label, resource) => {
    const facts = resourceFacts(resource);
    expect(facts.length).toBeGreaterThanOrEqual(1);
    expect(facts.length).toBeLessThanOrEqual(4);
    for (const fact of facts) expect(fact.label.length).toBeGreaterThan(0);
  });

  test.each(SAMPLES)(
    "a %s shows absent values as a muted dash",
    (_label, resource) => {
      for (const fact of resourceFacts(resource)) {
        if (fact.value === "—") {
          expect(fact.muted).toBe(true);
          expect(fact.mono).toBe(false);
        }
      }
    },
  );

  test.each(SAMPLES)("a %s shows off as muted", (_label, resource) => {
    for (const fact of resourceFacts(resource)) {
      if (fact.value === "off") expect(fact.muted).toBe(true);
    }
  });

  test("booleans render as on and off", () => {
    const values = [dns(true), dns(false)].flatMap((r) =>
      resourceFacts(r).map((f) => f.value),
    );
    expect(values.some((v) => v === "true" || v === "false")).toBe(false);
  });

  test("postgres shows Database, Server and Placement", () => {
    const facts = resourceFacts(pg("shared", "shortn"));
    expect(facts.map((f) => [f.label, f.value])).toEqual([
      ["Database", "shortn"],
      ["Server", "shared"],
      ["Placement", "platform"],
    ]);
  });

  test("a dedicated server reads as dedicated <name>", () => {
    const server = resourceFacts(pg("dedicated:pg-main", "shortn")).find(
      (f) => f.label === "Server",
    );
    expect(server?.value).toBe("dedicated pg-main");
  });

  test("mongo shows Database, Server and Placement", () => {
    expect(
      resourceFacts(mongo("events")).map((f) => [f.label, f.value]),
    ).toEqual([
      ["Database", "events"],
      ["Server", "shared"],
      ["Placement", "host"],
    ]);
  });

  test("redis shows Key prefix, Server and Placement", () => {
    expect(
      resourceFacts(redis("shortn")).map((f) => [f.label, f.value]),
    ).toEqual([
      ["Key prefix", "shortn"],
      ["Server", "shared"],
      ["Placement", "platform"],
    ]);
  });

  test("a missing redis key prefix is a muted, non-mono dash", () => {
    expect(resourceFacts(redis(null))[0]).toEqual({
      label: "Key prefix",
      value: "—",
      mono: false,
      muted: true,
    });
  });
});
