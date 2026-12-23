import { describe, expect, test } from "bun:test";

import {
  RESOURCE_TYPES,
  type ResourceType,
  resourcePropertySchemas,
  siteCreateProperties,
  siteProperties,
} from "./index";

/** A valid properties object per type, written from the published shapes. */
const VALID_PROPERTIES: Record<ResourceType, Record<string, unknown>> = {
  "Deniz.Web/sites": {
    projectSlug: "acme",
    repository: { owner: "denizlg24", name: "acme", productionBranch: "main" },
    rootDirectory: null,
    framework: null,
    builder: "auto",
    runtime: null,
    runtimeVersion: null,
    installCommand: null,
    buildCommand: null,
    startCommand: null,
    dockerfilePath: null,
    healthPath: "/",
    healthTimeoutMs: 90_000,
    memoryReservationMb: 256,
    memoryLimitMb: null,
    cpuLimit: 1,
    autoDeploy: true,
    previewDeploys: false,
    pausedAt: null,
  },
  "Deniz.Web/sites/slots": { kind: "preview", gitRef: null },
  "Deniz.Web/sites/deployments": {
    kind: "production",
    status: "ready",
    gitRef: "main",
    gitSha: "0123456789abcdef0123456789abcdef01234567",
    hostname: "acme.denizlg24.com",
  },
  "Deniz.Web/sites/settings": { values: {} },
  "Deniz.Web/sites/domains": {
    hostname: "acme.example.com",
    mode: "zone_record",
    origin: "manual",
    isPrimary: true,
    redirectTo: null,
    status: "active",
  },
  "Deniz.Data/postgresDatabases": {
    server: "shared",
    database: "acme",
    username: null,
  },
  "Deniz.Data/mongoDatabases": {
    server: "shared",
    database: "acme",
    username: null,
  },
  "Deniz.Data/redisCaches": {
    server: "shared",
    keyPrefix: null,
    username: null,
  },
  "Deniz.Storage/buckets": { bucket: "acme" },
  "Deniz.Search/meiliIndexes": { indexPrefix: "acme", keyUid: null },
  "Deniz.Search/meiliIndexes/sources": {
    sourceType: "mongodb",
    indexUid: "acme_docs",
    syncEnabled: true,
  },
  "Deniz.KeyVault/vaults": {},
  "Deniz.KeyVault/vaults/secrets": {
    contentType: null,
    enabled: true,
    notBefore: null,
    expiresAt: null,
    currentVersion: null,
  },
  "Deniz.KeyVault/vaults/keys": { algorithm: "Ed25519", enabled: true },
  "Deniz.Identity/managedIdentities": { clientId: null },
  "Deniz.Identity/servicePrincipals": { clientId: null, description: null },
  "Deniz.Network/dnsRecords": {
    recordType: "A",
    content: "192.0.2.1",
    proxied: false,
  },
  "Deniz.External/endpoints": { consumer: "external", projectSlug: null },
  "Deniz.Scheduler/jobs": {
    schedule: { expression: "0 9 * * 1", timeZone: "Europe/Lisbon" },
    target: {
      kind: "url",
      url: "https://example.com/cron",
      method: "GET",
      headers: {},
      body: null,
    },
    timeoutMs: 30_000,
    retry: { attempts: 0, backoffMs: 30_000 },
    concurrency: "skip",
    enabled: true,
    notify: { afterConsecutiveFailures: 3, onRecovery: false },
    lastRun: null,
    nextRuns: [],
  },
  "Deniz.Scheduler/schedulers": {
    baseUrl: "https://picron.example.com",
    health: "unknown",
  },
};

const CREDENTIAL_KEYS = [
  "password",
  "secret",
  "secretValue",
  "apiKey",
  "accessKey",
  "secretAccessKey",
  "privateKey",
  "token",
  "masterKey",
] as const;

const CREDENTIAL_PATTERN =
  /password|secret|token|api_?key|private_?key|access_?key|master_?key|credential/i;

describe("resourcePropertySchemas", () => {
  test("has a properties schema for every resource type", () => {
    for (const type of RESOURCE_TYPES) {
      expect(resourcePropertySchemas[type]).toBeDefined();
    }
  });

  for (const type of RESOURCE_TYPES) {
    test(`accepts a valid ${type} properties object`, () => {
      expect(
        resourcePropertySchemas[type].safeParse(VALID_PROPERTIES[type]).success,
      ).toBe(true);
    });

    test(`declares no credential-shaped field on ${type}`, () => {
      const keys = Object.keys(resourcePropertySchemas[type].shape);
      expect(keys.filter((key) => CREDENTIAL_PATTERN.test(key))).toEqual([]);
    });

    test(`never lets a credential field through on ${type}`, () => {
      for (const key of CREDENTIAL_KEYS) {
        const result = resourcePropertySchemas[type].safeParse({
          ...VALID_PROPERTIES[type],
          [key]: "hunter2",
        });
        if (result.success) {
          expect(Object.keys(result.data)).not.toContain(key);
        }
      }
    });
  }
});

const BUILD_COMMAND_KEYS = [
  "installCommand",
  "buildCommand",
  "startCommand",
  "dockerfilePath",
] as const;

describe("site build command properties", () => {
  const stored = {
    projectSlug: "acme",
    repository: { owner: "denizlg24", name: "acme", productionBranch: "main" },
    rootDirectory: null,
    framework: null,
    builder: "auto",
    runtime: null,
    runtimeVersion: null,
    healthPath: "/",
    healthTimeoutMs: 90_000,
    memoryReservationMb: 256,
    memoryLimitMb: null,
    cpuLimit: 1,
    autoDeploy: true,
    previewDeploys: false,
    pausedAt: null,
  };

  test("a stored site without the build command keys reads them as null", () => {
    const parsed = siteProperties.parse(stored);
    for (const key of BUILD_COMMAND_KEYS) expect(parsed[key]).toBeNull();
  });

  test("a stored site keeps the build commands it carries", () => {
    const parsed = siteProperties.parse({
      ...stored,
      installCommand: "bun install",
      buildCommand: "bun run build",
      startCommand: "bun run start",
      dockerfilePath: "apps/acme/Dockerfile",
    });
    expect({
      installCommand: parsed.installCommand,
      buildCommand: parsed.buildCommand,
      startCommand: parsed.startCommand,
      dockerfilePath: parsed.dockerfilePath,
    }).toEqual({
      installCommand: "bun install",
      buildCommand: "bun run build",
      startCommand: "bun run start",
      dockerfilePath: "apps/acme/Dockerfile",
    });
  });

  test("a create that names only the project and repository defaults the build commands to null", () => {
    const parsed = siteCreateProperties.parse({
      projectSlug: "acme",
      repository: { owner: "denizlg24", name: "acme" },
    });
    for (const key of BUILD_COMMAND_KEYS) expect(parsed[key]).toBeNull();
  });

  test("a create carries the build commands it is given", () => {
    const parsed = siteCreateProperties.parse({
      projectSlug: "acme",
      repository: { owner: "denizlg24", name: "acme" },
      installCommand: "bun install --frozen-lockfile",
      buildCommand: "bun run build",
    });
    expect(parsed.installCommand).toBe("bun install --frozen-lockfile");
    expect(parsed.buildCommand).toBe("bun run build");
    expect(parsed.startCommand).toBeNull();
    expect(parsed.dockerfilePath).toBeNull();
  });

  test("an explicit null clears a build command", () => {
    const parsed = siteProperties.parse({
      ...stored,
      buildCommand: null,
      dockerfilePath: null,
    });
    expect(parsed.buildCommand).toBeNull();
    expect(parsed.dockerfilePath).toBeNull();
  });

  test("a non-string build command is refused", () => {
    for (const key of BUILD_COMMAND_KEYS) {
      expect(siteProperties.safeParse({ ...stored, [key]: 42 }).success).toBe(
        false,
      );
    }
  });
});

describe("site health timeout property", () => {
  const minimalCreate = {
    projectSlug: "acme",
    repository: { owner: "denizlg24", name: "acme" },
  };

  test("a create that leaves it out defaults it to 90000", () => {
    expect(siteCreateProperties.parse(minimalCreate).healthTimeoutMs).toBe(
      90_000,
    );
  });

  test("a create keeps an in-range value", () => {
    expect(
      siteCreateProperties.parse({ ...minimalCreate, healthTimeoutMs: 240_000 })
        .healthTimeoutMs,
    ).toBe(240_000);
  });

  test("accepts both bounds, 5000 and 600000", () => {
    for (const healthTimeoutMs of [5_000, 600_000]) {
      expect(
        siteCreateProperties.safeParse({ ...minimalCreate, healthTimeoutMs })
          .success,
      ).toBe(true);
    }
  });

  test("refuses a value just outside either bound", () => {
    for (const healthTimeoutMs of [4_999, 600_001]) {
      expect(
        siteCreateProperties.safeParse({ ...minimalCreate, healthTimeoutMs })
          .success,
      ).toBe(false);
    }
  });

  test("refuses a fractional millisecond count", () => {
    expect(
      siteCreateProperties.safeParse({
        ...minimalCreate,
        healthTimeoutMs: 90_000.5,
      }).success,
    ).toBe(false);
  });

  test("the stored site schema refuses an out-of-range value", () => {
    const valid = VALID_PROPERTIES["Deniz.Web/sites"];
    expect(
      siteProperties.safeParse({ ...valid, healthTimeoutMs: 0 }).success,
    ).toBe(false);
    expect(
      siteProperties.safeParse({ ...valid, healthTimeoutMs: 700_000 }).success,
    ).toBe(false);
  });
});

describe("site production trigger", () => {
  const named = {
    projectSlug: "acme",
    repository: { owner: "denizlg24", name: "acme" },
  };
  const { productionTrigger: _, ...stored } = {
    ...VALID_PROPERTIES["Deniz.Web/sites"],
    productionTrigger: "push",
  };

  test("a stored site without it reads as push", () => {
    expect(siteProperties.parse(stored).productionTrigger).toBe("push");
  });

  test("a create without it is push", () => {
    expect(siteCreateProperties.parse(named).productionTrigger).toBe("push");
  });

  test.each(["push", "pipeline"] as const)("%s is kept", (value) => {
    const fields = { productionTrigger: value };
    expect(
      siteProperties.parse({ ...stored, ...fields }).productionTrigger,
    ).toBe(value);
    expect(
      siteCreateProperties.parse({ ...named, ...fields }).productionTrigger,
    ).toBe(value);
  });

  test.each(["manual", "PUSH", "", null, true])("%p is refused", (value) => {
    const fields = { productionTrigger: value };
    expect(siteProperties.safeParse({ ...stored, ...fields }).success).toBe(
      false,
    );
    expect(
      siteCreateProperties.safeParse({ ...named, ...fields }).success,
    ).toBe(false);
  });
});
