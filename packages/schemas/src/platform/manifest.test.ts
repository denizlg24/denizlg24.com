import { describe, expect, test } from "bun:test";

import { groupsManifestSchema } from "./index";

const EXPECTED = {
  projects: 1,
  databaseOnlyProjects: 0,
  targets: 2,
  pausedTargets: 0,
  resources: 1,
  activeDomains: 0,
};

function manifest(groups: Record<string, unknown>): unknown {
  return { version: 1, expected: EXPECTED, groups };
}

const REDIS_PROPERTIES = {
  server: "dedicated:acme-cache",
  placement: "host",
  keyPrefix: null,
  username: null,
};

describe("groupsManifestSchema", () => {
  test("accepts a minimal manifest and normalises site and resource shorthands", () => {
    const parsed = groupsManifestSchema.parse(
      manifest({
        acme: {
          sites: [
            "acme-web",
            { target: "acme-api", project: "acme", as: "api" },
          ],
          resources: [{ kind: "postgres", name: "acme", as: "acme-db" }],
        },
      }),
    );
    const group = parsed.groups.acme;
    expect(group).toBeDefined();
    expect(group?.sites).toEqual([
      { target: "acme-web", project: null, as: null },
      { target: "acme-api", project: "acme", as: "api" },
    ]);
    expect(group?.resources).toEqual([
      { kind: "postgres", name: "acme", as: "acme-db" },
    ]);
    expect(group?.declared).toEqual([]);
    expect(group?.tags).toEqual({});
  });

  test("accepts the same site name in two different groups", () => {
    const result = groupsManifestSchema.safeParse(
      manifest({
        alpha: { sites: [{ target: "a-web", as: "web" }] },
        bravo: { sites: [{ target: "b-web", as: "web" }] },
      }),
    );
    expect(result.success).toBe(true);
  });

  test("rejects a site name repeated within one group", () => {
    const result = groupsManifestSchema.safeParse(
      manifest({
        acme: { sites: ["acme-web", { target: "acme-api", as: "acme-web" }] },
      }),
    );
    expect(result.success).toBe(false);
  });

  test("rejects the same target listed twice in one group", () => {
    const result = groupsManifestSchema.safeParse(
      manifest({ acme: { sites: ["acme-web", "acme-web"] } }),
    );
    expect(result.success).toBe(false);
  });

  test("rejects a resource name repeated within one group", () => {
    const result = groupsManifestSchema.safeParse(
      manifest({
        acme: {
          resources: [
            { kind: "postgres", name: "acme", as: "acme-db" },
            { kind: "postgres", name: "acme-two", as: "acme-db" },
          ],
        },
      }),
    );
    expect(result.success).toBe(false);
  });

  test("rejects a declared resource reusing a legacy resource's name in the same group", () => {
    const result = groupsManifestSchema.safeParse(
      manifest({
        acme: {
          resources: [{ kind: "redis", name: "acme", as: "acme-cache" }],
          declared: [
            {
              type: "Deniz.Data/redisCaches",
              name: "acme-cache",
              properties: REDIS_PROPERTIES,
            },
          ],
        },
      }),
    );
    expect(result.success).toBe(false);
  });

  test("accepts a valid top-level declared resource", () => {
    const parsed = groupsManifestSchema.parse(
      manifest({
        acme: {
          declared: [
            {
              type: "Deniz.Data/redisCaches",
              name: "acme-cache",
              physicalName: "acme-cache",
              properties: REDIS_PROPERTIES,
            },
          ],
        },
      }),
    );
    expect(parsed.groups.acme?.declared).toHaveLength(1);
    expect(parsed.groups.acme?.declared[0]?.name).toBe("acme-cache");
    expect(parsed.groups.acme?.declared[0]?.physicalName).toBe("acme-cache");
  });

  test("rejects a child type under declared", () => {
    const result = groupsManifestSchema.safeParse(
      manifest({
        acme: {
          declared: [
            {
              type: "Deniz.Web/sites/domains",
              name: "acme.example.com",
              properties: {
                hostname: "acme.example.com",
                mode: "zone_record",
                origin: "manual",
                isPrimary: true,
                redirectTo: null,
                status: "active",
              },
            },
          ],
        },
      }),
    );
    expect(result.success).toBe(false);
  });

  test("rejects declared properties that fail the type's schema", () => {
    const result = groupsManifestSchema.safeParse(
      manifest({
        acme: {
          declared: [
            {
              type: "Deniz.Data/redisCaches",
              name: "acme-cache",
              properties: { server: 5, keyPrefix: null, username: null },
            },
          ],
        },
      }),
    );
    expect(result.success).toBe(false);
  });

  test("rejects declared properties missing a required field", () => {
    const result = groupsManifestSchema.safeParse(
      manifest({
        acme: {
          declared: [
            {
              type: "Deniz.External/endpoints",
              name: "relay",
              properties: { projectSlug: null },
            },
          ],
        },
      }),
    );
    expect(result.success).toBe(false);
  });

  test("rejects a manifest version other than 1", () => {
    const result = groupsManifestSchema.safeParse({
      version: 2,
      expected: EXPECTED,
      groups: {},
    });
    expect(result.success).toBe(false);
  });
});
