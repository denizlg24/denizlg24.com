import { randomUUID } from "node:crypto";

import {
  DEFAULT_PLATFORM_CALLER,
  formatResourceId,
  type ListQuery,
  type ParsedResourceId,
  type PlatformCaller,
  type PutVaultRequest,
  parseEtag,
  parseResourceId,
  type Resource,
  type RevealedSecret,
  type RewrapResult,
  type SecretVersion,
  type SetSecretRequest,
  type UpdateSecretRequest,
  vaultProperties,
} from "@repo/schemas/platform";
import { and, desc, eq, isNull, max } from "drizzle-orm";

import type { Database } from "../db";
import {
  type KvSecretRow,
  type KvVaultRow,
  kvSecrets,
  kvSecretVersions,
  kvVaults,
  type RmResourceRow,
  rmOperations,
  rmResourceGroups,
  rmResources,
} from "../db/platform-schema";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { newKeyMaterial, type RootKeyRing, seal, unseal } from "./kms";
import { getResource, listChildResources, type Page } from "./registry";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Executor = Database | Transaction;

const VAULT_TYPE = "Deniz.KeyVault/vaults";
const SECRET_TYPE = "Deniz.KeyVault/vaults/secrets";

export interface VaultContext {
  db: Database;
  kms: RootKeyRing;
}

export interface WriteOptions {
  caller?: PlatformCaller;
  /** The `If-Match` header value; a stale etag refuses the write. */
  ifMatch?: string | null;
}

function vaultKeyContext(vaultResourceId: string, wrappingKeyId: string) {
  return `deniz-kv/vault-key/v1|${vaultResourceId}|${wrappingKeyId}`;
}

function dataKeyContext(secretResourceId: string, version: number) {
  return `deniz-kv/data-key/v1|${secretResourceId}|${version}`;
}

function valueContext(secretResourceId: string, version: number) {
  return `deniz-kv/value/v1|${secretResourceId}|${version}`;
}

interface LoadedVault {
  vault: KvVaultRow;
  resource: RmResourceRow;
}

async function findVault(
  db: Executor,
  group: string,
  name: string,
): Promise<LoadedVault> {
  const [row] = await db
    .select({ vault: kvVaults, resource: rmResources })
    .from(kvVaults)
    .innerJoin(rmResources, eq(kvVaults.resourceId, rmResources.id))
    .innerJoin(rmResourceGroups, eq(rmResources.groupId, rmResourceGroups.id))
    .where(
      and(
        eq(rmResourceGroups.name, group),
        eq(kvVaults.name, name),
        isNull(rmResources.deletedAt),
        isNull(rmResourceGroups.deletedAt),
      ),
    )
    .limit(1);
  if (!row) {
    throw new NotFoundError(
      `Vault ${name} not found in group ${group}`,
      "VAULT_NOT_FOUND",
    );
  }
  return row;
}

function openVaultKey(kms: RootKeyRing, loaded: LoadedVault): Buffer {
  return kms.unwrap(
    loaded.vault.wrappingKeyId,
    loaded.vault.wrappedKey,
    vaultKeyContext(loaded.resource.id, loaded.vault.wrappingKeyId),
  );
}

function assertEtag(row: { etag: number }, ifMatch: string | null | undefined) {
  if (ifMatch === undefined || ifMatch === null || ifMatch === "*") return;
  if (parseEtag(ifMatch) !== row.etag) {
    throw new ConflictError("The resource changed", "ETAG_MISMATCH");
  }
}

function checkedManagedBy(
  value: string | null | undefined,
): string | null | undefined {
  if (
    value !== undefined &&
    value !== null &&
    parseResourceId(value) === null
  ) {
    throw new ValidationError(
      "managedBy is not a resource id",
      "INVALID_RESOURCE_ID",
    );
  }
  return value;
}

/** Seals data under a vault's own key, for platform features that are not secrets. */
export async function sealUnderVault(
  context: VaultContext,
  group: string,
  vault: string,
  plaintext: Buffer,
  aad: string,
): Promise<string> {
  const loaded = await findVault(context.db, group, vault);
  return seal(openVaultKey(context.kms, loaded), plaintext, aad);
}

/** Throws exactly as seal/unseal would when the vault or its root key is missing. */
export async function assertVaultUsable(
  context: VaultContext,
  group: string,
  vault: string,
): Promise<void> {
  const loaded = await findVault(context.db, group, vault);
  openVaultKey(context.kms, loaded);
}

export async function unsealUnderVault(
  context: VaultContext,
  group: string,
  vault: string,
  sealed: string,
  aad: string,
): Promise<Buffer> {
  const loaded = await findVault(context.db, group, vault);
  return unseal(openVaultKey(context.kms, loaded), sealed, aad);
}

function secretResourceId(
  group: string,
  vault: string,
  name: string,
): ParsedResourceId {
  return { group, type: SECRET_TYPE, names: [vault, name] };
}

function toDate(value: string | null | undefined): Date | null | undefined {
  return value === undefined || value === null ? value : new Date(value);
}

export async function putVault(
  context: VaultContext,
  group: string,
  name: string,
  body: PutVaultRequest,
  options: WriteOptions = {},
): Promise<{ resource: Resource; created: boolean }> {
  const { db, kms } = context;
  const caller = options.caller ?? DEFAULT_PLATFORM_CALLER;
  const created = await db.transaction(async (tx) => {
    const [groupRow] = await tx
      .select()
      .from(rmResourceGroups)
      .where(
        and(
          eq(rmResourceGroups.name, group),
          isNull(rmResourceGroups.deletedAt),
        ),
      )
      .limit(1);
    if (!groupRow) {
      throw new NotFoundError(
        `Resource group ${group} not found`,
        "GROUP_NOT_FOUND",
      );
    }

    const [existing] = await tx
      .select({ vault: kvVaults, resource: rmResources })
      .from(kvVaults)
      .innerJoin(rmResources, eq(kvVaults.resourceId, rmResources.id))
      .where(eq(kvVaults.name, name))
      .limit(1);
    if (existing) {
      if (
        existing.resource.groupId !== groupRow.id ||
        existing.resource.deletedAt !== null
      ) {
        throw new ConflictError(
          `Vault name ${name} is taken: vault names are global`,
          "VAULT_NAME_TAKEN",
        );
      }
      assertEtag(existing.resource, options.ifMatch);
      await tx
        .update(rmResources)
        .set({
          properties: vaultProperties.parse({
            ...existing.resource.properties,
            ...body.properties,
          }),
          tags: body.tags ?? existing.resource.tags,
          etag: existing.resource.etag + 1,
          lastModifiedAt: new Date(),
          lastModifiedBy: caller,
        })
        .where(eq(rmResources.id, existing.resource.id));
      return false;
    }

    const resourceId = randomUUID();
    const wrappingKeyId = kms.currentKeyId;
    const wrapped = kms.wrap(
      newKeyMaterial(),
      vaultKeyContext(resourceId, wrappingKeyId),
    );
    await tx.insert(rmResources).values({
      id: resourceId,
      groupId: groupRow.id,
      type: VAULT_TYPE,
      name,
      properties: vaultProperties.parse(body.properties ?? {}),
      tags: body.tags ?? {},
      createdBy: caller,
      lastModifiedBy: caller,
    });
    await tx.insert(kvVaults).values({
      resourceId,
      name,
      wrappingKeyId: wrapped.keyId,
      wrappedKey: wrapped.sealed,
    });
    return true;
  });
  return {
    resource: await getResource(db, {
      group,
      type: VAULT_TYPE,
      names: [name],
    }),
    created,
  };
}

/**
 * Wraps the vault key under the newest root key. Data is never touched: this
 * is the whole of root key rotation.
 */
export async function rewrapVault(
  context: VaultContext,
  group: string,
  name: string,
): Promise<RewrapResult> {
  const { db, kms } = context;
  const outcome = await db.transaction(async (tx) => {
    const loaded = await findVault(tx, group, name);
    if (loaded.vault.wrappingKeyId === kms.currentKeyId) {
      return { wrappingKeyId: loaded.vault.wrappingKeyId, rewrapped: false };
    }
    const wrapped = kms.wrap(
      openVaultKey(kms, loaded),
      vaultKeyContext(loaded.resource.id, kms.currentKeyId),
    );
    await tx
      .update(kvVaults)
      .set({
        wrappingKeyId: wrapped.keyId,
        wrappedKey: wrapped.sealed,
        rewrappedAt: new Date(),
      })
      .where(eq(kvVaults.id, loaded.vault.id));
    return { wrappingKeyId: wrapped.keyId, rewrapped: true };
  });
  const resource = await getResource(db, {
    group,
    type: VAULT_TYPE,
    names: [name],
  });
  return { id: resource.id, etag: resource.etag, ...outcome };
}

export async function listSecrets(
  db: Database,
  group: string,
  vault: string,
  query: ListQuery,
): Promise<Page<Resource>> {
  const loaded = await findVault(db, group, vault);
  return listChildResources(db, loaded.resource.id, SECRET_TYPE, query);
}

interface LoadedSecret {
  secret: KvSecretRow;
  resource: RmResourceRow;
  vault: LoadedVault;
}

async function findSecret(
  db: Executor,
  group: string,
  vault: string,
  name: string,
  forUpdate = false,
): Promise<LoadedSecret> {
  const loadedVault = await findVault(db, group, vault);
  const query = db
    .select({ secret: kvSecrets, resource: rmResources })
    .from(kvSecrets)
    .innerJoin(rmResources, eq(kvSecrets.resourceId, rmResources.id))
    .where(
      and(
        eq(kvSecrets.vaultId, loadedVault.vault.id),
        eq(kvSecrets.name, name),
        isNull(kvSecrets.deletedAt),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  const [row] = await (forUpdate ? query.for("update") : query);
  if (!row) {
    throw new NotFoundError(
      `Secret ${name} not found in vault ${vault}`,
      "SECRET_NOT_FOUND",
    );
  }
  return { ...row, vault: loadedVault };
}

async function highestEnabledVersion(
  tx: Transaction,
  secretId: string,
): Promise<number | null> {
  const [row] = await tx
    .select({ version: max(kvSecretVersions.version) })
    .from(kvSecretVersions)
    .where(
      and(
        eq(kvSecretVersions.secretId, secretId),
        eq(kvSecretVersions.enabled, true),
      ),
    );
  return row?.version ?? null;
}

/**
 * The registry row mirrors the secret's metadata so generic reads
 * (`GET .../secrets/{name}`) return the same envelope as every other resource.
 */
async function syncSecretResource(
  tx: Transaction,
  secret: KvSecretRow,
  resource: RmResourceRow,
  caller: PlatformCaller,
  changes: { tags?: Record<string, string>; managedBy?: string | null },
): Promise<void> {
  await tx
    .update(rmResources)
    .set({
      properties: {
        contentType: secret.contentType,
        enabled: secret.enabled,
        notBefore: secret.notBefore?.toISOString() ?? null,
        expiresAt: secret.expiresAt?.toISOString() ?? null,
        currentVersion: secret.currentVersion,
      },
      tags: changes.tags ?? resource.tags,
      managedBy:
        changes.managedBy === undefined
          ? resource.managedBy
          : changes.managedBy,
      etag: resource.etag + 1,
      lastModifiedAt: new Date(),
      lastModifiedBy: caller,
    })
    .where(eq(rmResources.id, resource.id));
}

/** Creates the secret on first write and adds a version on every later one. */
export async function setSecret(
  context: VaultContext,
  group: string,
  vault: string,
  name: string,
  body: SetSecretRequest,
  options: WriteOptions = {},
): Promise<{ resource: Resource; created: boolean }> {
  const { db, kms } = context;
  const caller = options.caller ?? DEFAULT_PLATFORM_CALLER;
  const managedBy = checkedManagedBy(body.managedBy);

  const created = await db.transaction(async (tx) => {
    const loadedVault = await findVault(tx, group, vault);
    const vaultKey = openVaultKey(kms, loadedVault);

    const [existing] = await tx
      .select({ secret: kvSecrets, resource: rmResources })
      .from(kvSecrets)
      .innerJoin(rmResources, eq(kvSecrets.resourceId, rmResources.id))
      .where(
        and(
          eq(kvSecrets.vaultId, loadedVault.vault.id),
          eq(kvSecrets.name, name),
          isNull(kvSecrets.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (existing) assertEtag(existing.resource, options.ifMatch);

    const resourceId = existing?.resource.id ?? randomUUID();
    if (!existing) {
      await tx.insert(rmResources).values({
        id: resourceId,
        groupId: loadedVault.resource.groupId,
        type: SECRET_TYPE,
        name,
        parentId: loadedVault.resource.id,
        properties: {},
        tags: body.tags ?? {},
        managedBy: managedBy ?? null,
        createdBy: caller,
        lastModifiedBy: caller,
      });
    }

    const secretValues = {
      contentType: body.contentType,
      notBefore: toDate(body.notBefore),
      expiresAt: toDate(body.expiresAt),
      updatedAt: new Date(),
    };
    const [secretRow] = existing
      ? await tx
          .update(kvSecrets)
          .set(secretValues)
          .where(eq(kvSecrets.id, existing.secret.id))
          .returning()
      : await tx
          .insert(kvSecrets)
          .values({
            vaultId: loadedVault.vault.id,
            resourceId,
            name,
            ...secretValues,
          })
          .returning();
    if (!secretRow) throw new Error("kv_secrets write returned no row");

    const [latest] = await tx
      .select({ version: max(kvSecretVersions.version) })
      .from(kvSecretVersions)
      .where(eq(kvSecretVersions.secretId, secretRow.id));
    const version = (latest?.version ?? 0) + 1;
    const dataKey = newKeyMaterial();
    await tx.insert(kvSecretVersions).values({
      secretId: secretRow.id,
      version,
      enabled: body.enabled ?? true,
      ciphertext: seal(
        dataKey,
        Buffer.from(body.value, "utf8"),
        valueContext(resourceId, version),
      ),
      wrappedDataKey: seal(
        vaultKey,
        dataKey,
        dataKeyContext(resourceId, version),
      ),
      createdBy: caller,
    });

    const current = await highestEnabledVersion(tx, secretRow.id);
    const [updated] = await tx
      .update(kvSecrets)
      .set({ currentVersion: current })
      .where(eq(kvSecrets.id, secretRow.id))
      .returning();
    if (!updated) throw new Error("kv_secrets update returned no row");

    const resource = existing?.resource ?? {
      ...(await loadResourceRow(tx, resourceId)),
    };
    await syncSecretResource(tx, updated, resource, caller, {
      tags: body.tags,
      managedBy,
    });
    return !existing;
  });

  return {
    resource: await getResource(db, secretResourceId(group, vault, name)),
    created,
  };
}

async function loadResourceRow(
  tx: Transaction,
  id: string,
): Promise<RmResourceRow> {
  const [row] = await tx
    .select()
    .from(rmResources)
    .where(eq(rmResources.id, id))
    .limit(1);
  if (!row) throw new Error("rm_resources row vanished inside its transaction");
  return row;
}

export async function updateSecret(
  context: VaultContext,
  group: string,
  vault: string,
  name: string,
  body: UpdateSecretRequest,
  options: WriteOptions = {},
): Promise<Resource> {
  const { db } = context;
  const caller = options.caller ?? DEFAULT_PLATFORM_CALLER;
  const managedBy = checkedManagedBy(body.managedBy);
  await db.transaction(async (tx) => {
    const loaded = await findSecret(tx, group, vault, name, true);
    assertEtag(loaded.resource, options.ifMatch);
    const [updated] = await tx
      .update(kvSecrets)
      .set({
        enabled: body.enabled,
        contentType: body.contentType,
        notBefore: toDate(body.notBefore),
        expiresAt: toDate(body.expiresAt),
        updatedAt: new Date(),
      })
      .where(eq(kvSecrets.id, loaded.secret.id))
      .returning();
    if (!updated) throw new Error("kv_secrets update returned no row");
    await syncSecretResource(tx, updated, loaded.resource, caller, {
      tags: body.tags,
      managedBy,
    });
  });
  return getResource(db, secretResourceId(group, vault, name));
}

export async function deleteSecret(
  context: VaultContext,
  group: string,
  vault: string,
  name: string,
  options: WriteOptions = {},
): Promise<void> {
  const caller = options.caller ?? DEFAULT_PLATFORM_CALLER;
  await context.db.transaction(async (tx) => {
    const loaded = await findSecret(tx, group, vault, name, true);
    assertEtag(loaded.resource, options.ifMatch);
    const now = new Date();
    await tx
      .update(kvSecrets)
      .set({ deletedAt: now, enabled: false, updatedAt: now })
      .where(eq(kvSecrets.id, loaded.secret.id));
    await tx
      .update(rmResources)
      .set({
        deletedAt: now,
        etag: loaded.resource.etag + 1,
        lastModifiedAt: now,
        lastModifiedBy: caller,
      })
      .where(eq(rmResources.id, loaded.resource.id));
  });
}

export async function listSecretVersions(
  db: Database,
  group: string,
  vault: string,
  name: string,
): Promise<SecretVersion[]> {
  const loaded = await findSecret(db, group, vault, name);
  const rows = await db
    .select()
    .from(kvSecretVersions)
    .where(eq(kvSecretVersions.secretId, loaded.secret.id))
    .orderBy(desc(kvSecretVersions.version));
  return rows.map((row) => ({
    version: row.version,
    enabled: row.enabled,
    current: row.version === loaded.secret.currentVersion,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
  }));
}

export async function setSecretVersionEnabled(
  context: VaultContext,
  group: string,
  vault: string,
  name: string,
  version: number,
  enabled: boolean,
  options: WriteOptions = {},
): Promise<SecretVersion> {
  const caller = options.caller ?? DEFAULT_PLATFORM_CALLER;
  await context.db.transaction(async (tx) => {
    const loaded = await findSecret(tx, group, vault, name, true);
    assertEtag(loaded.resource, options.ifMatch);
    const [row] = await tx
      .update(kvSecretVersions)
      .set({ enabled })
      .where(
        and(
          eq(kvSecretVersions.secretId, loaded.secret.id),
          eq(kvSecretVersions.version, version),
        ),
      )
      .returning({ version: kvSecretVersions.version });
    if (!row) {
      throw new NotFoundError(
        `Version ${version} of ${name} not found`,
        "SECRET_VERSION_NOT_FOUND",
      );
    }
    const current = await highestEnabledVersion(tx, loaded.secret.id);
    const [updated] = await tx
      .update(kvSecrets)
      .set({ currentVersion: current, updatedAt: new Date() })
      .where(eq(kvSecrets.id, loaded.secret.id))
      .returning();
    if (!updated) throw new Error("kv_secrets update returned no row");
    await syncSecretResource(tx, updated, loaded.resource, caller, {});
  });
  const found = (await listSecretVersions(context.db, group, vault, name)).find(
    (entry) => entry.version === version,
  );
  if (!found) throw new Error("version vanished after update");
  return found;
}

function assertReadable(secret: KvSecretRow, now: Date): void {
  if (!secret.enabled) {
    throw new ConflictError("The secret is disabled", "SECRET_DISABLED");
  }
  if (secret.notBefore && secret.notBefore > now) {
    throw new ConflictError(
      "The secret is not valid yet",
      "SECRET_NOT_YET_VALID",
    );
  }
  if (secret.expiresAt && secret.expiresAt <= now) {
    throw new ConflictError("The secret has expired", "SECRET_EXPIRED");
  }
}

interface OpenedSecret {
  value: string;
  version: number;
  contentType: string | null;
}

async function openSecretVersion(
  db: Executor,
  kms: RootKeyRing,
  loaded: LoadedSecret,
  requestedVersion: number | undefined,
): Promise<OpenedSecret> {
  assertReadable(loaded.secret, new Date());
  const version = requestedVersion ?? loaded.secret.currentVersion;
  if (version === null) {
    throw new ConflictError(
      "The secret has no enabled version",
      "SECRET_NO_ENABLED_VERSION",
    );
  }
  const [row] = await db
    .select()
    .from(kvSecretVersions)
    .where(
      and(
        eq(kvSecretVersions.secretId, loaded.secret.id),
        eq(kvSecretVersions.version, version),
      ),
    )
    .limit(1);
  if (!row) {
    throw new NotFoundError(
      `Version ${version} of ${loaded.secret.name} not found`,
      "SECRET_VERSION_NOT_FOUND",
    );
  }
  if (!row.enabled) {
    throw new ConflictError(
      `Version ${version} is disabled`,
      "SECRET_VERSION_DISABLED",
    );
  }
  const vaultKey = openVaultKey(kms, loaded.vault);
  const dataKey = unseal(
    vaultKey,
    row.wrappedDataKey,
    dataKeyContext(loaded.resource.id, version),
  );
  const value = unseal(
    dataKey,
    row.ciphertext,
    valueContext(loaded.resource.id, version),
  ).toString("utf8");
  return { value, version, contentType: loaded.secret.contentType };
}

/**
 * The audited read. The audit row is written before the value is returned, so
 * a failed audit write means the caller never sees the secret. Refusals are
 * audited too.
 */
export async function revealSecret(
  context: VaultContext,
  group: string,
  vault: string,
  name: string,
  requestedVersion: number | undefined,
  options: WriteOptions = {},
): Promise<RevealedSecret> {
  const { db, kms } = context;
  const caller = options.caller ?? DEFAULT_PLATFORM_CALLER;
  const loaded = await findSecret(db, group, vault, name);
  const target = formatResourceId(secretResourceId(group, vault, name));

  let opened: OpenedSecret;
  try {
    opened = await openSecretVersion(db, kms, loaded, requestedVersion);
  } catch (error) {
    await db.insert(rmOperations).values({
      target,
      action:
        requestedVersion === undefined
          ? "secrets/reveal"
          : `secrets/reveal:v${requestedVersion}`,
      status: "Failed",
      caller,
      error: {
        code:
          error instanceof Error && "code" in error
            ? String(error.code)
            : "ERROR",
        message: error instanceof Error ? error.message : "Reveal failed",
      },
      endedAt: new Date(),
    });
    throw error;
  }
  const revealedAt = new Date();
  await db.insert(rmOperations).values({
    target,
    action: `secrets/reveal:v${opened.version}`,
    status: "Succeeded",
    caller,
    startedAt: revealedAt,
    endedAt: revealedAt,
  });
  return {
    id: target,
    version: opened.version,
    value: opened.value,
    contentType: opened.contentType,
    revealedAt: revealedAt.toISOString(),
  };
}

/**
 * Unaudited read of the current version by vault name, for the deploy
 * resolver: a deploy resolves dozens of secrets and the audit trail for those
 * is the deployment itself. Honours enabled, `notBefore` and `expiresAt`.
 */
export async function readSecretValue(
  context: VaultContext,
  vaultName: string,
  secretName: string,
): Promise<string> {
  const { db, kms } = context;
  const [vaultRow] = await db
    .select({ vault: kvVaults, resource: rmResources })
    .from(kvVaults)
    .innerJoin(rmResources, eq(kvVaults.resourceId, rmResources.id))
    .where(and(eq(kvVaults.name, vaultName), isNull(rmResources.deletedAt)))
    .limit(1);
  if (!vaultRow) {
    throw new NotFoundError(`Vault ${vaultName} not found`, "VAULT_NOT_FOUND");
  }
  const [row] = await db
    .select({ secret: kvSecrets, resource: rmResources })
    .from(kvSecrets)
    .innerJoin(rmResources, eq(kvSecrets.resourceId, rmResources.id))
    .where(
      and(
        eq(kvSecrets.vaultId, vaultRow.vault.id),
        eq(kvSecrets.name, secretName),
        isNull(kvSecrets.deletedAt),
      ),
    )
    .limit(1);
  if (!row) {
    throw new NotFoundError(
      `Secret ${secretName} not found in vault ${vaultName}`,
      "SECRET_NOT_FOUND",
    );
  }
  const opened = await openSecretVersion(
    db,
    kms,
    { ...row, vault: vaultRow },
    undefined,
  );
  return opened.value;
}
