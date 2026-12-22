import { describe, expect, test } from "bun:test";
import {
  type Lock,
  type LockLevel,
  RESOURCE_TYPES,
  type ResourceType,
} from "@repo/schemas/platform";

import {
  blockingLocks,
  isDeletable,
  lockScopes,
  retentionDays,
} from "./delete-model";
import { DAY, iso, NOW } from "./test-fixtures";

const GROUP_ID = "/resourceGroups/shortn-prod";
const SITE_ID = `${GROUP_ID}/providers/Deniz.Web/sites/shortn-web`;
const DOMAIN_ID = `${SITE_ID}/domains/shortn.dev`;
const OTHER_SITE_ID = `${GROUP_ID}/providers/Deniz.Web/sites/shortn-api`;
const OTHER_GROUP_ID = "/resourceGroups/other";

let lockCounter = 0;

function lock(scope: string, level: LockLevel): Lock {
  lockCounter += 1;
  const suffix = lockCounter.toString(16).padStart(12, "0");
  return {
    id: `00000000-0000-4000-a000-${suffix}`,
    scope,
    level,
    notes: null,
    systemData: {
      createdAt: iso(NOW - DAY),
      createdBy: "portal",
      lastModifiedAt: iso(NOW - DAY),
      lastModifiedBy: "portal",
    },
  };
}

describe("lockScopes", () => {
  test("a top-level resource is itself, then its group", () => {
    expect(lockScopes(SITE_ID)).toEqual([SITE_ID, GROUP_ID]);
  });

  test("a child resource is itself, its parent, then its group", () => {
    expect(lockScopes(DOMAIN_ID)).toEqual([DOMAIN_ID, SITE_ID, GROUP_ID]);
  });

  test.each([
    ["an empty string", ""],
    ["free text", "not an id"],
    ["an unknown type", `${GROUP_ID}/providers/Deniz.Web/apps/x`],
    ["a console path", "/g/shortn-prod/Deniz.Web/sites/shortn-web"],
  ])("is empty for %s", (_label, id) => {
    expect(lockScopes(id)).toEqual([]);
  });
});

describe("blockingLocks", () => {
  const onDomainReadOnly = lock(DOMAIN_ID, "ReadOnly");
  const onDomainNoDelete = lock(DOMAIN_ID, "CanNotDelete");
  const onSite = lock(SITE_ID, "ReadOnly");
  const onGroup = lock(GROUP_ID, "CanNotDelete");
  const onOtherSite = lock(OTHER_SITE_ID, "CanNotDelete");
  const onOtherGroup = lock(OTHER_GROUP_ID, "ReadOnly");
  const ALL = [
    onOtherGroup,
    onGroup,
    onDomainReadOnly,
    onOtherSite,
    onSite,
    onDomainNoDelete,
  ];

  test("returns the locks on the resource, its ancestors and its group, nearest first, then by level", () => {
    expect(blockingLocks(ALL, DOMAIN_ID)).toEqual([
      onDomainNoDelete,
      onDomainReadOnly,
      onSite,
      onGroup,
    ]);
  });

  test("a lock on a child does not block its parent", () => {
    expect(blockingLocks(ALL, SITE_ID)).toEqual([onSite, onGroup]);
  });

  test("both levels block", () => {
    const readOnly = lock(SITE_ID, "ReadOnly");
    const noDelete = lock(SITE_ID, "CanNotDelete");
    expect(blockingLocks([readOnly], SITE_ID)).toEqual([readOnly]);
    expect(blockingLocks([noDelete], SITE_ID)).toEqual([noDelete]);
  });

  test("is empty with no locks", () => {
    expect(blockingLocks([], SITE_ID)).toEqual([]);
  });

  test("is empty for a malformed id", () => {
    expect(blockingLocks(ALL, "not an id")).toEqual([]);
  });
});

const DELETABLE: ResourceType[] = [
  "Deniz.Web/sites",
  "Deniz.Web/sites/domains",
  "Deniz.Web/sites/settings",
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
  "Deniz.Storage/buckets",
  "Deniz.Search/meiliIndexes",
  "Deniz.KeyVault/vaults/secrets",
  "Deniz.Scheduler/jobs",
];

describe("isDeletable", () => {
  test.each([...RESOURCE_TYPES])("%s", (type) => {
    expect(isDeletable(type)).toBe(DELETABLE.includes(type));
  });

  test("a vault itself is not deletable", () => {
    expect(isDeletable("Deniz.KeyVault/vaults")).toBe(false);
  });

  test("a scheduler job is deletable", () => {
    expect(isDeletable("Deniz.Scheduler/jobs")).toBe(true);
  });

  test("the scheduler system resource is not deletable", () => {
    expect(isDeletable("Deniz.Scheduler/schedulers")).toBe(false);
  });
});

describe("retentionDays", () => {
  test.each([
    "Deniz.Data/postgresDatabases",
    "Deniz.Data/mongoDatabases",
    "Deniz.Data/redisCaches",
  ] as const)("%s keeps 14 days", (type) => {
    expect(retentionDays(type)).toBe(14);
  });

  test("a data type ignores a vault's retention", () => {
    expect(retentionDays("Deniz.Data/postgresDatabases", 30)).toBe(14);
  });

  test("a secret keeps its vault's retention", () => {
    expect(retentionDays("Deniz.KeyVault/vaults/secrets", 30)).toBe(30);
    expect(retentionDays("Deniz.KeyVault/vaults/secrets", 90)).toBe(90);
  });

  test("a secret without a known vault retention is null", () => {
    expect(retentionDays("Deniz.KeyVault/vaults/secrets")).toBeNull();
    expect(retentionDays("Deniz.KeyVault/vaults/secrets", null)).toBeNull();
  });

  test.each([
    "Deniz.Web/sites",
    "Deniz.Web/sites/domains",
    "Deniz.Web/sites/settings",
    "Deniz.Storage/buckets",
    "Deniz.Search/meiliIndexes",
    "Deniz.KeyVault/vaults",
    "Deniz.Scheduler/jobs",
  ] as const)("%s is deleted outright", (type) => {
    expect(retentionDays(type)).toBeNull();
    expect(retentionDays(type, 30)).toBeNull();
  });
});
