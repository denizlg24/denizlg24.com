import { describe, expect, test } from "bun:test";

import {
  RESOURCE_TYPES,
  type ResourceType,
  resourcePropertySchemas,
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
    healthPath: "/",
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
