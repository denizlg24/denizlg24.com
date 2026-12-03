import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { join } from "node:path";
import type {
  RevealedSecret,
  RewrapResult,
  SecretVersion,
} from "@repo/schemas/platform";

import {
  groupFixture,
  postgresFixture,
  secretFixture,
  vaultFixture,
} from "./fixtures";
import {
  bodyOf,
  FakeApi,
  json,
  only,
  PREFIX,
  parseJson,
  type RecordedRequest,
  Sandbox,
} from "./harness";

setDefaultTimeout(30_000);

const VAULT = "/resourceGroups/prod/providers/Deniz.KeyVault/vaults/prod-kv";
const SECRET = `${VAULT}/secrets/api-key`;
const VALUE = "sk_live_9f8e7d6c5b4a";

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("prod"));
  api.addResource(vaultFixture("prod", "prod-kv"));
  api.addResource(vaultFixture("prod", "ops-kv"));
  api.addResource(postgresFixture("prod", "app-db"));
  api.addResource(secretFixture("prod", "prod-kv", "api-key"));
  api.addResource(secretFixture("prod", "prod-kv", "db-password"));
  const secret = secretFixture("prod", "prod-kv", "api-key");
  api.on("PUT", `${PREFIX}${SECRET}`, () =>
    json(200, secret, { ETag: secret.etag }),
  );
  api.on("PATCH", `${PREFIX}${SECRET}`, () =>
    json(200, secret, { ETag: secret.etag }),
  );
  api.on("GET", `${PREFIX}${VAULT}/secrets`, () =>
    json(200, {
      value: [secret, secretFixture("prod", "prod-kv", "db-password")],
      nextCursor: null,
    }),
  );
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

function setRequest(): RecordedRequest {
  return only(api.platform("PUT", SECRET));
}

describe("vaults", () => {
  test("list names the group's vaults only", async () => {
    const result = await sandbox.run(api, ["vault", "list", "-g", "prod"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("prod-kv");
    expect(result.stdout).toContain("ops-kv");
    expect(result.stdout).not.toContain("app-db");
  });

  test("create PUTs the vault with retention, purge protection and tags", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "create",
      "new-kv",
      "-g",
      "prod",
      "--retention-days",
      "30",
      "--purge-protection",
      "--tag",
      "env=prod",
    ]);
    expect(result.exitCode).toBe(0);
    const put = only(
      api.platform(
        "PUT",
        "/resourceGroups/prod/providers/Deniz.KeyVault/vaults/new-kv",
      ),
    );
    expect(bodyOf(put)).toEqual({
      tags: { env: "prod" },
      properties: { softDeleteRetentionDays: 30, purgeProtection: true },
    });
  });

  test("rewrap POSTs to the vault's rewrap action", async () => {
    const rewrap: RewrapResult = {
      id: VAULT,
      wrappingKeyId: "kms-root-v3",
      rewrapped: true,
      etag: 'W/"2"',
    };
    api.on("POST", `${PREFIX}${VAULT}/rewrap`, () => json(200, rewrap));
    const result = await sandbox.run(api, [
      "vault",
      "rewrap",
      "prod-kv",
      "-g",
      "prod",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("POST", `${VAULT}/rewrap`)).toHaveLength(1);
    expect(parseJson(result.stdout)).toEqual(rewrap);
  });
});

describe("vault secret set", () => {
  test("--value sends the value", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "set",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "--value",
      VALUE,
    ]);
    expect(result.exitCode).toBe(0);
    expect(bodyOf(setRequest())).toMatchObject({ value: VALUE });
  });

  test("--file reads the value from a file", async () => {
    const file = join(sandbox.root, "secret.txt");
    await Bun.write(file, VALUE);
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "set",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "--file",
      file,
    ]);
    expect(result.exitCode).toBe(0);
    expect(bodyOf(setRequest())).toMatchObject({ value: VALUE });
  });

  test("--stdin reads the value from stdin", async () => {
    const result = await sandbox.run(
      api,
      ["vault", "secret", "set", "prod-kv", "api-key", "-g", "prod", "--stdin"],
      { stdin: VALUE },
    );
    expect(result.exitCode).toBe(0);
    expect(bodyOf(setRequest())).toMatchObject({ value: VALUE });
  });

  test("--disabled, --content-type, dates and tags are sent with the value", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "set",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "--value",
      VALUE,
      "--disabled",
      "--content-type",
      "text/plain",
      "--not-before",
      "2026-12-01T00:00:00Z",
      "--expires-at",
      "2027-12-01T00:00:00Z",
      "--tag",
      "rotated=manual",
    ]);
    expect(result.exitCode).toBe(0);
    expect(bodyOf(setRequest())).toMatchObject({
      value: VALUE,
      enabled: false,
      contentType: "text/plain",
      notBefore: "2026-12-01T00:00:00Z",
      expiresAt: "2027-12-01T00:00:00Z",
      tags: { rotated: "manual" },
    });
  });

  test("without a value source off a terminal is a usage error", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "set",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });
});

describe("vault secret reads", () => {
  test("list reads the vault's secrets", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "list",
      "prod-kv",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", `${VAULT}/secrets`)).toHaveLength(1);
    expect(result.stdout).toContain("api-key");
    expect(result.stdout).toContain("db-password");
  });

  test("show -o json prints the secret's metadata", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "show",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET", SECRET)).toHaveLength(1);
    expect(parseJson(result.stdout)).toEqual(
      secretFixture("prod", "prod-kv", "api-key"),
    );
  });

  test("versions lists the secret's versions", async () => {
    const versions: SecretVersion[] = [
      {
        version: 2,
        enabled: true,
        current: true,
        createdAt: "2026-11-20T10:00:00.000Z",
        createdBy: "cli",
      },
      {
        version: 1,
        enabled: false,
        current: false,
        createdAt: "2026-11-01T10:00:00.000Z",
        createdBy: "portal",
      },
    ];
    api.on("GET", `${PREFIX}${SECRET}/versions`, () =>
      json(200, { value: versions }),
    );
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "versions",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(JSON.stringify(parseJson(result.stdout))).toContain(
      "2026-11-20T10:00:00.000Z",
    );
    expect(JSON.stringify(parseJson(result.stdout))).toContain(
      "2026-11-01T10:00:00.000Z",
    );
  });
});

describe("vault secret reveal", () => {
  const revealed: RevealedSecret = {
    id: SECRET,
    version: 2,
    value: VALUE,
    contentType: null,
    revealedAt: "2026-12-03T10:00:00.000Z",
  };

  beforeEach(() => {
    api.on("POST", `${PREFIX}${SECRET}/reveal`, () => json(200, revealed));
  });

  test("table mode prints only the value", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "reveal",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.replace(/\n$/, "")).toBe(VALUE);
  });

  test("-o json prints the whole revealed secret", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "reveal",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "-o",
      "json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(parseJson(result.stdout)).toEqual(revealed);
  });

  test("--version asks for that version", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "reveal",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "--version",
      "1",
    ]);
    expect(result.exitCode).toBe(0);
    expect(bodyOf(only(api.platform("POST", `${SECRET}/reveal`)))).toEqual({
      version: 1,
    });
  });
});

describe("vault secret enable, disable, delete", () => {
  test("disable without --version disables the secret", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "disable",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(0);
    expect(bodyOf(only(api.platform("PATCH", SECRET)))).toMatchObject({
      enabled: false,
    });
  });

  test("enable without --version enables the secret", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "enable",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
    ]);
    expect(result.exitCode).toBe(0);
    expect(bodyOf(only(api.platform("PATCH", SECRET)))).toMatchObject({
      enabled: true,
    });
  });

  test("disable --version N disables only that version", async () => {
    const version: SecretVersion = {
      version: 1,
      enabled: false,
      current: false,
      createdAt: "2026-11-01T10:00:00.000Z",
      createdBy: "portal",
    };
    api.on("PATCH", `${PREFIX}${SECRET}/versions/1`, () => json(200, version));
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "disable",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "--version",
      "1",
    ]);
    expect(result.exitCode).toBe(0);
    expect(bodyOf(only(api.platform("PATCH", `${SECRET}/versions/1`)))).toEqual(
      {
        enabled: false,
      },
    );
    expect(api.platform("PATCH", SECRET)).toHaveLength(0);
  });

  test("enable --version N enables only that version", async () => {
    const version: SecretVersion = {
      version: 3,
      enabled: true,
      current: false,
      createdAt: "2026-11-01T10:00:00.000Z",
      createdBy: "portal",
    };
    api.on("PATCH", `${PREFIX}${SECRET}/versions/3`, () => json(200, version));
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "enable",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "--version",
      "3",
    ]);
    expect(result.exitCode).toBe(0);
    expect(bodyOf(only(api.platform("PATCH", `${SECRET}/versions/3`)))).toEqual(
      {
        enabled: true,
      },
    );
  });

  test("delete with --confirm <secret> deletes the secret", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "delete",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "--confirm",
      "api-key",
    ]);
    expect(result.exitCode).toBe(0);
    expect(api.platform("DELETE", SECRET)).toHaveLength(1);
  });

  test("delete with a mismatched --confirm is a usage error", async () => {
    const result = await sandbox.run(api, [
      "vault",
      "secret",
      "delete",
      "prod-kv",
      "api-key",
      "-g",
      "prod",
      "--confirm",
      "db-password",
    ]);
    expect(result.exitCode).toBe(2);
    expect(api.writes()).toHaveLength(0);
  });
});
