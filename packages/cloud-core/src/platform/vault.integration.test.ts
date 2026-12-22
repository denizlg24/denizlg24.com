import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import type { SettingValue } from "@repo/schemas/platform";
import { sql } from "drizzle-orm";

import { createDb } from "../db";
import type { DeployEnvVarRow } from "../db/schema";
import {
  deployEnvVars,
  kvSecrets,
  kvSecretVersions,
  kvVaults,
  rmOperations,
  rmReferences,
  rmResourceGroups,
  rmResources,
} from "../db/schema";
import type { DeployBindingResolvers } from "../deploy/env";
import { CloudCoreError } from "../errors";
import {
  applyVaultImport,
  createRootKeyRing,
  deleteSecret,
  type ImportPlan,
  listSecretVersions,
  PlatformSettingError,
  planVaultImport,
  putVault,
  type RootKeyRing,
  readSecretValue,
  resolvePlatformDeploymentEnv,
  revealSecret,
  rewrapVault,
  setSecret,
  setSecretVersionEnabled,
  shadowResolveDeploymentEnv,
  updateSecret,
  type VaultContext,
} from "./index";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the registry and vault tables are truncated between tests.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const ROOT_1 = randomBytes(32);
const ROOT_2 = randomBytes(32);

function ring(entries: [string, Buffer][]): RootKeyRing {
  return createRootKeyRing(new Map(entries));
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CloudCoreError) return error.code;
    throw error;
  }
  throw new Error("expected a CloudCoreError");
}

function sha256(value: string): string {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}

const HOUR = 60 * 60 * 1000;

describeDb("Key Vault store", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const context: VaultContext = { db, kms: ring([["root-1", ROOT_1]]) };

  async function vaultRow(name: string) {
    const rows = await db.execute<{
      wrapping_key_id: string;
      wrapped_key: string;
    }>(
      sql`SELECT wrapping_key_id, wrapped_key FROM ${kvVaults} WHERE name = ${name}`,
    );
    const [row] = rows;
    if (row === undefined) throw new Error(`no vault row ${name}`);
    return row;
  }

  async function kvDump(): Promise<string> {
    const rows = await db.execute<{ dump: string | null }>(sql`
      SELECT concat_ws(' ',
        (SELECT string_agg(row_to_json(v)::text, ' ') FROM ${kvVaults} v),
        (SELECT string_agg(row_to_json(s)::text, ' ') FROM ${kvSecrets} s),
        (SELECT string_agg(row_to_json(x)::text, ' ') FROM ${kvSecretVersions} x),
        (SELECT string_agg(row_to_json(r)::text, ' ') FROM ${rmResources} r),
        (SELECT string_agg(row_to_json(o)::text, ' ') FROM ${rmOperations} o)
      ) AS dump`);
    return rows[0]?.dump ?? "";
  }

  beforeEach(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups} CASCADE`,
    );
    await db.insert(rmResourceGroups).values(
      ["alpha", "bravo", "shortn-prod", "macros-prod"].map((group) => ({
        name: group,
        createdBy: "portal" as const,
        lastModifiedBy: "portal" as const,
      })),
    );
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("vaults", () => {
    test("first PUT creates and records the current root key id; the second updates", async () => {
      const first = await putVault(context, "alpha", "alpha-kv", {});
      expect(first.created).toBe(true);
      expect(first.resource.type).toBe("Deniz.KeyVault/vaults");
      expect(first.resource.id).toBe(
        "/resourceGroups/alpha/providers/Deniz.KeyVault/vaults/alpha-kv",
      );
      expect((await vaultRow("alpha-kv")).wrapping_key_id).toBe("root-1");

      const second = await putVault(context, "alpha", "alpha-kv", {
        tags: { stage: "prod" },
      });
      expect(second.created).toBe(false);
      expect(second.resource.tags).toEqual({ stage: "prod" });
      expect(second.resource.etag).not.toBe(first.resource.etag);
    });

    test("a vault name is global: the same name in another group is VAULT_NAME_TAKEN", async () => {
      await putVault(context, "alpha", "shared-kv", {});
      expect(await codeOf(putVault(context, "bravo", "shared-kv", {}))).toBe(
        "VAULT_NAME_TAKEN",
      );
    });

    test("a stale If-Match refuses the update with ETAG_MISMATCH", async () => {
      const { resource } = await putVault(context, "alpha", "alpha-kv", {});
      await putVault(context, "alpha", "alpha-kv", { tags: { a: "1" } });
      expect(
        await codeOf(
          putVault(
            context,
            "alpha",
            "alpha-kv",
            { tags: { a: "2" } },
            { ifMatch: resource.etag },
          ),
        ),
      ).toBe("ETAG_MISMATCH");
    });
  });

  describe("secrets", () => {
    test("first set creates version 1 and each later set adds a version", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      const first = await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "value-one",
      });
      expect(first.created).toBe(true);
      expect(first.resource.properties).toMatchObject({ currentVersion: 1 });
      const second = await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "value-two",
      });
      expect(second.created).toBe(false);
      expect(second.resource.properties).toMatchObject({ currentVersion: 2 });
      const versions = await listSecretVersions(
        db,
        "alpha",
        "alpha-kv",
        "api-key",
      );
      expect(versions.map((version) => version.version)).toEqual([2, 1]);
      expect(versions.map((version) => version.current)).toEqual([true, false]);
    });

    test("reveal defaults to the current version and can read an older one", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "v-one",
      });
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "v-two",
      });
      const current = await revealSecret(
        context,
        "alpha",
        "alpha-kv",
        "api-key",
        undefined,
      );
      expect(current.version).toBe(2);
      expect(current.value).toBe("v-two");
      const old = await revealSecret(
        context,
        "alpha",
        "alpha-kv",
        "api-key",
        1,
      );
      expect(old.version).toBe(1);
      expect(old.value).toBe("v-one");
    });

    test("disabling the newest version makes the highest enabled one current", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "v-one",
      });
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "v-two",
      });
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "v-three",
      });
      await setSecretVersionEnabled(
        context,
        "alpha",
        "alpha-kv",
        "api-key",
        3,
        false,
      );
      const revealed = await revealSecret(
        context,
        "alpha",
        "alpha-kv",
        "api-key",
        undefined,
      );
      expect(revealed.version).toBe(2);
      expect(revealed.value).toBe("v-two");
      expect(await readSecretValue(context, "alpha-kv", "api-key")).toBe(
        "v-two",
      );
    });

    test("a version created disabled does not become current", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "live",
      });
      const { resource } = await setSecret(
        context,
        "alpha",
        "alpha-kv",
        "api-key",
        {
          value: "staged",
          enabled: false,
        },
      );
      expect(resource.properties).toMatchObject({ currentVersion: 1 });
      expect(await readSecretValue(context, "alpha-kv", "api-key")).toBe(
        "live",
      );
    });

    test("with every version disabled there is no current version and reveal refuses", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "only",
      });
      await setSecretVersionEnabled(
        context,
        "alpha",
        "alpha-kv",
        "api-key",
        1,
        false,
      );
      expect(
        await codeOf(
          revealSecret(context, "alpha", "alpha-kv", "api-key", undefined),
        ),
      ).toBe("SECRET_NO_ENABLED_VERSION");
      expect(
        await codeOf(revealSecret(context, "alpha", "alpha-kv", "api-key", 1)),
      ).toBe("SECRET_VERSION_DISABLED");
    });

    test("reveal refuses a disabled secret, a not-yet-valid one and an expired one", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "off", { value: "x" });
      await updateSecret(context, "alpha", "alpha-kv", "off", {
        enabled: false,
      });
      await setSecret(context, "alpha", "alpha-kv", "later", {
        value: "x",
        notBefore: new Date(Date.now() + HOUR).toISOString(),
      });
      await setSecret(context, "alpha", "alpha-kv", "gone", {
        value: "x",
        expiresAt: new Date(Date.now() - HOUR).toISOString(),
      });
      expect(
        await codeOf(
          revealSecret(context, "alpha", "alpha-kv", "off", undefined),
        ),
      ).toBe("SECRET_DISABLED");
      expect(
        await codeOf(
          revealSecret(context, "alpha", "alpha-kv", "later", undefined),
        ),
      ).toBe("SECRET_NOT_YET_VALID");
      expect(
        await codeOf(
          revealSecret(context, "alpha", "alpha-kv", "gone", undefined),
        ),
      ).toBe("SECRET_EXPIRED");
    });

    test("a notBefore in the past and an expiresAt in the future still reveal", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "window", {
        value: "in-window",
        notBefore: new Date(Date.now() - HOUR).toISOString(),
        expiresAt: new Date(Date.now() + HOUR).toISOString(),
      });
      expect(
        (await revealSecret(context, "alpha", "alpha-kv", "window", undefined))
          .value,
      ).toBe("in-window");
    });

    test("Postgres never holds the plaintext, in clear, hex or base64", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      const value = "plaintext-canary-7f3a9c";
      await setSecret(context, "alpha", "alpha-kv", "canary", { value });
      await revealSecret(context, "alpha", "alpha-kv", "canary", undefined);
      const dump = await kvDump();
      expect(dump.length).toBeGreaterThan(0);
      for (const encoded of [
        value,
        Buffer.from(value).toString("hex"),
        Buffer.from(value).toString("base64").replace(/=+$/, ""),
      ]) {
        expect(dump.includes(encoded)).toBe(false);
      }
    });

    test("a version ciphertext copied onto another secret does not open there", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "source", {
        value: "source-value",
      });
      await setSecret(context, "alpha", "alpha-kv", "target", {
        value: "target-value",
      });
      await db.execute(sql`
        UPDATE ${kvSecretVersions} AS dst
        SET ciphertext = src.ciphertext, wrapped_data_key = src.wrapped_data_key
        FROM ${kvSecretVersions} AS src, ${kvSecrets} AS s_src, ${kvSecrets} AS s_dst
        WHERE src.secret_id = s_src.id AND s_src.name = 'source' AND src.version = 1
          AND dst.secret_id = s_dst.id AND s_dst.name = 'target' AND dst.version = 1`);
      expect(
        await codeOf(
          revealSecret(context, "alpha", "alpha-kv", "target", undefined),
        ),
      ).toBe("KMS_DECRYPT_FAILED");
    });

    test("a version ciphertext copied onto another version of the same secret does not open there", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "v-one",
      });
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "v-two",
      });
      await db.execute(sql`
        UPDATE ${kvSecretVersions} AS dst
        SET ciphertext = src.ciphertext, wrapped_data_key = src.wrapped_data_key
        FROM ${kvSecretVersions} AS src
        WHERE src.secret_id = dst.secret_id AND src.version = 1 AND dst.version = 2`);
      expect(
        await codeOf(revealSecret(context, "alpha", "alpha-kv", "api-key", 2)),
      ).toBe("KMS_DECRYPT_FAILED");
    });

    test("every reveal writes an audit row naming the version and caller; a refusal is Failed", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "audited", { value: "x" });
      await revealSecret(context, "alpha", "alpha-kv", "audited", undefined, {
        caller: "cli",
      });
      await setSecretVersionEnabled(
        context,
        "alpha",
        "alpha-kv",
        "audited",
        1,
        false,
      );
      await codeOf(revealSecret(context, "alpha", "alpha-kv", "audited", 1));
      const rows = await db.execute<{
        target: string;
        action: string;
        status: string;
        caller: string;
      }>(
        sql`SELECT target, action, status::text AS status, caller FROM ${rmOperations} ORDER BY started_at`,
      );
      const reveals = [...rows].filter((row) =>
        `${row.target} ${row.action}`.includes("secrets/reveal:v1"),
      );
      expect(
        reveals.map((row) => ({ status: row.status, caller: row.caller })),
      ).toEqual([
        { status: "Succeeded", caller: "cli" },
        { status: "Failed", caller: "portal" },
      ]);
      for (const row of reveals)
        expect(`${row.target} ${row.action}`.includes("audited")).toBe(true);
    });

    test("a deleted secret cannot be revealed or read", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "doomed", { value: "x" });
      await deleteSecret(context, "alpha", "alpha-kv", "doomed");
      const code = await codeOf(
        revealSecret(context, "alpha", "alpha-kv", "doomed", undefined),
      );
      expect(code.length).toBeGreaterThan(0);
      await expect(
        readSecretValue(context, "alpha-kv", "doomed"),
      ).rejects.toThrow();
    });
  });

  describe("root key rotation", () => {
    test("rewrap moves the vault onto the newest key, then reports rewrapped:false", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "api-key", {
        value: "survives",
      });
      const rotated: VaultContext = {
        db,
        kms: ring([
          ["root-1", ROOT_1],
          ["root-2", ROOT_2],
        ]),
      };
      const first = await rewrapVault(rotated, "alpha", "alpha-kv");
      expect(first.rewrapped).toBe(true);
      expect(first.wrappingKeyId).toBe("root-2");
      expect((await vaultRow("alpha-kv")).wrapping_key_id).toBe("root-2");
      const second = await rewrapVault(rotated, "alpha", "alpha-kv");
      expect(second.rewrapped).toBe(false);
      expect(second.wrappingKeyId).toBe("root-2");

      const onlyNew: VaultContext = { db, kms: ring([["root-2", ROOT_2]]) };
      expect(
        (await revealSecret(onlyNew, "alpha", "alpha-kv", "api-key", undefined))
          .value,
      ).toBe("survives");
    });

    test("rewrap on a vault already on the current key is a no-op", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      const before = await vaultRow("alpha-kv");
      const result = await rewrapVault(context, "alpha", "alpha-kv");
      expect(result.rewrapped).toBe(false);
      expect(result.wrappingKeyId).toBe("root-1");
      expect((await vaultRow("alpha-kv")).wrapped_key).toBe(before.wrapped_key);
    });

    test("a ring without the vault's root key answers KMS_KEY_MISSING", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "api-key", { value: "x" });
      const lost: VaultContext = { db, kms: ring([["root-2", ROOT_2]]) };
      expect(
        await codeOf(
          revealSecret(lost, "alpha", "alpha-kv", "api-key", undefined),
        ),
      ).toBe("KMS_KEY_MISSING");
    });

    test("a ring with different material under the same id answers KMS_DECRYPT_FAILED", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "api-key", { value: "x" });
      const wrong: VaultContext = {
        db,
        kms: ring([["root-1", randomBytes(32)]]),
      };
      expect(
        await codeOf(
          revealSecret(wrong, "alpha", "alpha-kv", "api-key", undefined),
        ),
      ).toBe("KMS_DECRYPT_FAILED");
    });
  });

  describe("@vault() resolution in the platform resolver", () => {
    const deployment = {
      id: "d1",
      sha: "a".repeat(40),
      ref: "main",
      hostname: "app.denizlg24.com",
      kind: "production" as const,
    };
    const resolvers: DeployBindingResolvers = {
      "database.postgres": async () => null,
      "database.mongodb": async () => null,
      "database.redis": async () => null,
      "search.meilisearch": async () => null,
      s3: async () => null,
    };
    const rows: DeployEnvVarRow[] = [
      {
        id: crypto.randomUUID(),
        targetId: "00000000-0000-0000-0000-000000000001",
        key: "STRIPE_KEY",
        source: "literal",
        encryptedValue: "sealed",
        valueIv: null,
        valueAuthTag: null,
        reference: null,
        template: null,
        scope: "all",
        environmentId: null,
        createdAt: new Date(),
      },
    ];

    function resolve(settings: Record<string, SettingValue>) {
      return {
        rows,
        deployment,
        project: { slug: "app", name: "App" },
        resolvers,
        decrypt: () => "legacy-stripe",
        settings,
        readSecret: (vault: string, secret: string) =>
          readSecretValue(context, vault, secret),
      };
    }

    const STRIPE: Record<string, SettingValue> = {
      STRIPE_KEY: { kind: "vault", vault: "alpha-kv", secret: "stripe" },
    };

    async function settingCode(settings: Record<string, SettingValue>) {
      try {
        await resolvePlatformDeploymentEnv(resolve(settings));
      } catch (error) {
        expect(error).toBeInstanceOf(PlatformSettingError);
        if (error instanceof PlatformSettingError)
          return { code: error.code, keys: [...error.keys] };
      }
      throw new Error("expected a PlatformSettingError");
    }

    test("resolves to the secret's current value and follows a new version", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "stripe", {
        value: "vault-stripe-1",
      });
      expect(
        (await resolvePlatformDeploymentEnv(resolve(STRIPE))).env.STRIPE_KEY,
      ).toBe("vault-stripe-1");
      await setSecret(context, "alpha", "alpha-kv", "stripe", {
        value: "vault-stripe-2",
      });
      expect(
        (await resolvePlatformDeploymentEnv(resolve(STRIPE))).env.STRIPE_KEY,
      ).toBe("vault-stripe-2");
    });

    test("a disabled secret is PLATFORM_SETTING_UNREADABLE naming the key", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "stripe", { value: "x" });
      await updateSecret(context, "alpha", "alpha-kv", "stripe", {
        enabled: false,
      });
      expect(await settingCode(STRIPE)).toEqual({
        code: "PLATFORM_SETTING_UNREADABLE",
        keys: ["STRIPE_KEY"],
      });
    });

    test("an expired secret is PLATFORM_SETTING_UNREADABLE", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "stripe", {
        value: "x",
        expiresAt: new Date(Date.now() - HOUR).toISOString(),
      });
      expect((await settingCode(STRIPE)).code).toBe(
        "PLATFORM_SETTING_UNREADABLE",
      );
    });

    test("a not-yet-valid secret is PLATFORM_SETTING_UNREADABLE", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "stripe", {
        value: "x",
        notBefore: new Date(Date.now() + HOUR).toISOString(),
      });
      expect((await settingCode(STRIPE)).code).toBe(
        "PLATFORM_SETTING_UNREADABLE",
      );
    });

    test("a secret with no enabled version is PLATFORM_SETTING_UNREADABLE", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "stripe", { value: "x" });
      await setSecretVersionEnabled(
        context,
        "alpha",
        "alpha-kv",
        "stripe",
        1,
        false,
      );
      expect((await settingCode(STRIPE)).code).toBe(
        "PLATFORM_SETTING_UNREADABLE",
      );
    });

    test("a missing secret is PLATFORM_SETTING_UNREADABLE", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      expect((await settingCode(STRIPE)).code).toBe(
        "PLATFORM_SETTING_UNREADABLE",
      );
    });

    test("the resolver's read is not an audited reveal", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "stripe", { value: "x" });
      await resolvePlatformDeploymentEnv(resolve(STRIPE));
      const rows = await db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM ${rmOperations} WHERE target LIKE '%reveal%' OR action LIKE '%reveal%'`,
      );
      expect(rows[0]?.n).toBe(0);
    });

    test("shadow: a vault secret equal to the legacy literal compares identical; a rotated one differs by name", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      await setSecret(context, "alpha", "alpha-kv", "stripe", {
        value: "legacy-stripe",
      });
      const same = await shadowResolveDeploymentEnv(resolve(STRIPE));
      expect(same.status).toBe("compared");
      if (same.status === "compared") expect(same.diff.identical).toBe(true);

      await setSecret(context, "alpha", "alpha-kv", "stripe", {
        value: "rotated-stripe",
      });
      const changed = await shadowResolveDeploymentEnv(resolve(STRIPE));
      expect(changed.status).toBe("compared");
      if (changed.status === "compared")
        expect(changed.diff.different).toEqual(["STRIPE_KEY"]);
      expect(JSON.stringify(changed).includes("rotated-stripe")).toBe(false);
    });

    test("shadow: an unreadable secret is platform-failed, not a throw", async () => {
      await putVault(context, "alpha", "alpha-kv", {});
      const result = await shadowResolveDeploymentEnv(resolve(STRIPE));
      expect(result.status).toBe("platform-failed");
    });
  });

  describe("applyVaultImport", () => {
    function fixedPlan(value: string): ImportPlan {
      return planVaultImport(
        [],
        [
          {
            group: "shortn-prod",
            name: "shortn-db-password",
            value,
            source: "resource-password",
            managedBy: null,
            label: "postgres shortn",
          },
        ],
      );
    }

    async function count(
      table: typeof kvSecrets | typeof kvSecretVersions | typeof deployEnvVars,
    ) {
      const rows = await db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM ${table}`,
      );
      return rows[0]?.n ?? -1;
    }

    test("a dry run writes nothing and reports would-create", async () => {
      const report = await applyVaultImport(context, fixedPlan("pw-1"), {
        execute: false,
        caller: "system",
      });
      expect(report.outcomes.map((outcome) => outcome.status)).toEqual([
        "would-create",
      ]);
      expect(await count(kvSecrets)).toBe(0);
    });

    test("an executed import creates the vault and secret, verified by round trip", async () => {
      const report = await applyVaultImport(context, fixedPlan("pw-1"), {
        execute: true,
        caller: "system",
      });
      expect(report.outcomes).toHaveLength(1);
      expect(report.outcomes[0]).toMatchObject({
        vault: "shortn-prod-kv",
        name: "shortn-db-password",
        status: "created",
        verified: true,
      });
      expect(report.mismatches).toEqual([]);
      expect(report.vaultsCreated).toContain("shortn-prod-kv");
      expect(
        await readSecretValue(context, "shortn-prod-kv", "shortn-db-password"),
      ).toBe("pw-1");
    });

    test("re-running with the same value is unchanged and adds no version", async () => {
      await applyVaultImport(context, fixedPlan("pw-1"), {
        execute: true,
        caller: "system",
      });
      const report = await applyVaultImport(context, fixedPlan("pw-1"), {
        execute: true,
        caller: "system",
      });
      expect(report.outcomes.map((outcome) => outcome.status)).toEqual([
        "unchanged",
      ]);
      expect(
        await listSecretVersions(
          db,
          "shortn-prod",
          "shortn-prod-kv",
          "shortn-db-password",
        ),
      ).toHaveLength(1);
    });

    test("an existing different value is a conflict that overwrites nothing", async () => {
      await applyVaultImport(context, fixedPlan("pw-original"), {
        execute: true,
        caller: "system",
      });
      const report = await applyVaultImport(
        context,
        fixedPlan("pw-different"),
        {
          execute: true,
          caller: "system",
        },
      );
      expect(report.outcomes.map((outcome) => outcome.status)).toEqual([
        "conflict",
      ]);
      expect(
        await readSecretValue(context, "shortn-prod-kv", "shortn-db-password"),
      ).toBe("pw-original");
      expect(
        await listSecretVersions(
          db,
          "shortn-prod",
          "shortn-prod-kv",
          "shortn-db-password",
        ),
      ).toHaveLength(1);
    });

    test("collapsed literals become one secret whose value round-trips", async () => {
      const plan = planVaultImport(
        [
          {
            targetId: "4c1d0000-0000-4000-8000-000000000001",
            group: "macros-prod",
            site: "macros-web",
            key: "AUTH_SECRET",
            value: "collapsed-value",
            class: "secret",
          },
          {
            targetId: "4c1d0000-0000-4000-8000-000000000002",
            group: "macros-prod",
            site: "macros-api",
            key: "AUTH_SECRET",
            value: "collapsed-value",
            class: "secret",
          },
        ],
        [],
      );
      const report = await applyVaultImport(context, plan, {
        execute: true,
        caller: "system",
      });
      const created = report.outcomes.filter(
        (outcome) => outcome.status === "created",
      );
      expect(created).toHaveLength(1);
      const name = created[0]?.name ?? "";
      expect(await readSecretValue(context, "macros-prod-kv", name)).toBe(
        "collapsed-value",
      );
      expect(
        sha256(await readSecretValue(context, "macros-prod-kv", name)),
      ).toBe(plan.secrets[0]?.sha256 ?? "");
    });

    test("never writes the legacy env table", async () => {
      const before = await count(deployEnvVars);
      await applyVaultImport(context, fixedPlan("pw-1"), {
        execute: true,
        caller: "system",
      });
      expect(await count(deployEnvVars)).toBe(before);
    });
  });
});
