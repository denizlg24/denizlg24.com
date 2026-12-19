import { RESOURCE_CONNECTION_SCOPES } from "@repo/schemas/cloud";
import {
  KEY_ALGORITHMS,
  LOCK_LEVELS,
  OPERATION_STATUSES,
  PLATFORM_CALLERS,
  PLATFORM_LOCATION,
  PRINCIPAL_TYPES,
  PROVISIONING_STATES,
  REFERENCE_KINDS,
  ROLES,
} from "@repo/schemas/platform";
import { type InferInsertModel, type InferSelectModel, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

/**
 * Resource Manager registry (plan 038). Identity, tags and envelope fields live
 * here; the typed tables (`deploy_targets`, `resources`, ...) stay the backing
 * stores and are joined through `backing_type` + `backing_id`.
 *
 * Nothing here is read by the legacy paths, so the migration is expand-only.
 */

export const rmProvisioningStateEnum = pgEnum(
  "rm_provisioning_state",
  PROVISIONING_STATES,
);
export const rmOperationStatusEnum = pgEnum(
  "rm_operation_status",
  OPERATION_STATUSES,
);
export const rmLockLevelEnum = pgEnum("rm_lock_level", LOCK_LEVELS);
export const rmRoleEnum = pgEnum("rm_role", ROLES);
export const rmPrincipalTypeEnum = pgEnum("rm_principal_type", PRINCIPAL_TYPES);
export const rmReferenceKindEnum = pgEnum("rm_reference_kind", REFERENCE_KINDS);
export const rmReferenceScopeEnum = pgEnum(
  "rm_reference_scope",
  RESOURCE_CONNECTION_SCOPES,
);

const NAME_SHAPE = "^[a-z][a-z0-9-]{1,62}$";

function systemColumns() {
  return {
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: varchar("created_by", { length: 16, enum: PLATFORM_CALLERS })
      .notNull()
      .default("system"),
    lastModifiedAt: timestamp("last_modified_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastModifiedBy: varchar("last_modified_by", {
      length: 16,
      enum: PLATFORM_CALLERS,
    })
      .notNull()
      .default("system"),
  };
}

export const rmResourceGroups = pgTable(
  "rm_resource_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 63 }).notNull(),
    /** Always `forge` today; present so a second machine is not a schema change. */
    location: varchar("location", { length: 32 })
      .notNull()
      .default(PLATFORM_LOCATION),
    tags: jsonb("tags").$type<Record<string, string>>().notNull().default({}),
    provisioningState: rmProvisioningStateEnum("provisioning_state")
      .notNull()
      .default("Succeeded"),
    etag: integer("etag").notNull().default(1),
    managedBy: text("managed_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...systemColumns(),
  },
  (table) => [
    uniqueIndex("rm_resource_groups_name_key")
      .on(table.name)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "rm_resource_groups_name_shape",
      sql`${table.name} ~ ${sql.raw(`'${NAME_SHAPE}'`)}`,
    ),
  ],
);

export const rmResources = pgTable(
  "rm_resources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => rmResourceGroups.id),
    /** `Deniz.Web/sites`, `Deniz.Web/sites/domains`, ... */
    type: varchar("type", { length: 96 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    /** Set exactly on child resources. */
    parentId: uuid("parent_id").references((): AnyPgColumn => rmResources.id, {
      onDelete: "cascade",
    }),
    /** Immutable: `proj_macros` keeps its name whatever the resource is called. */
    physicalName: varchar("physical_name", { length: 255 }),
    properties: jsonb("properties")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    tags: jsonb("tags").$type<Record<string, string>>().notNull().default({}),
    provisioningState: rmProvisioningStateEnum("provisioning_state")
      .notNull()
      .default("Succeeded"),
    provisioningError: jsonb("provisioning_error").$type<{
      code: string;
      message: string;
    }>(),
    etag: integer("etag").notNull().default(1),
    /** Resource id of the resource whose lifecycle owns this one. */
    managedBy: text("managed_by"),
    /** The typed table row this one describes: `deploy_targets`, `resources`, ... */
    backingType: varchar("backing_type", { length: 48 }),
    backingId: text("backing_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    scheduledPurgeAt: timestamp("scheduled_purge_at", { withTimezone: true }),
    ...systemColumns(),
  },
  (table) => [
    uniqueIndex("rm_resources_group_type_name_key")
      .on(table.groupId, table.type, table.name)
      .where(sql`${table.parentId} IS NULL AND ${table.deletedAt} IS NULL`),
    uniqueIndex("rm_resources_parent_type_name_key")
      .on(table.parentId, table.type, table.name)
      .where(sql`${table.parentId} IS NOT NULL AND ${table.deletedAt} IS NULL`),
    uniqueIndex("rm_resources_backing_key")
      .on(table.backingType, table.backingId)
      .where(
        sql`${table.backingType} IS NOT NULL AND ${table.deletedAt} IS NULL`,
      ),
    index("rm_resources_group_id_idx").on(table.groupId),
    index("rm_resources_type_idx").on(table.type),
    index("rm_resources_parent_id_idx").on(table.parentId),
    check(
      "rm_resources_top_level_name_shape",
      sql`${table.parentId} IS NOT NULL OR ${table.name} ~ ${sql.raw(`'${NAME_SHAPE}'`)}`,
    ),
    check(
      "rm_resources_backing_shape",
      sql`(${table.backingType} IS NULL) = (${table.backingId} IS NULL)`,
    ),
  ],
);

/**
 * Derived edge table: `from_resource_id` consumes `to_resource_id`. Rebuilt from
 * settings and connections, so a row here is never the source of truth.
 */
export const rmReferences = pgTable(
  "rm_references",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fromResourceId: uuid("from_resource_id")
      .notNull()
      .references(() => rmResources.id, { onDelete: "cascade" }),
    toResourceId: uuid("to_resource_id")
      .notNull()
      .references(() => rmResources.id, { onDelete: "cascade" }),
    kind: rmReferenceKindEnum("kind").notNull(),
    envPrefix: varchar("env_prefix", { length: 48 }).notNull().default(""),
    scope: rmReferenceScopeEnum("scope").notNull().default("both"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: varchar("created_by", { length: 16, enum: PLATFORM_CALLERS })
      .notNull()
      .default("system"),
  },
  (table) => [
    uniqueIndex("rm_references_edge_key").on(
      table.fromResourceId,
      table.toResourceId,
      table.kind,
      table.envPrefix,
      table.scope,
    ),
    index("rm_references_to_idx").on(table.toResourceId),
  ],
);

export const rmOperations = pgTable(
  "rm_operations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** No foreign key: an operation outlives the resource it deleted. */
    target: text("target").notNull(),
    /** The group the target sat in, kept by name for the same reason as `target`. */
    groupName: varchar("group_name", { length: 63 }),
    action: varchar("action", { length: 64 }).notNull(),
    status: rmOperationStatusEnum("status").notNull().default("Running"),
    caller: varchar("caller", { length: 16, enum: PLATFORM_CALLERS })
      .notNull()
      .default("system"),
    error: jsonb("error").$type<{ code: string; message: string }>(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    index("rm_operations_status_started_idx").on(table.status, table.startedAt),
    index("rm_operations_target_idx").on(table.target),
    index("rm_operations_group_started_idx").on(
      table.groupName,
      table.startedAt,
    ),
  ],
);

/**
 * One row per settled write: who, what, and the etags either side. No foreign
 * keys: the log outlives the groups and resources it describes.
 */
export const rmActivity = pgTable(
  "rm_activity",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    caller: varchar("caller", { length: 16, enum: PLATFORM_CALLERS })
      .notNull()
      .default("system"),
    action: varchar("action", { length: 96 }).notNull(),
    /** Null for a group-scope event; `group_name` then carries the subject. */
    resourceId: text("resource_id"),
    groupName: varchar("group_name", { length: 63 }),
    beforeEtag: integer("before_etag"),
    afterEtag: integer("after_etag"),
    operationId: uuid("operation_id"),
  },
  (table) => [
    index("rm_activity_group_ts_idx").on(table.groupName, table.ts),
    index("rm_activity_resource_ts_idx").on(table.resourceId, table.ts),
  ],
);

export const rmLocks = pgTable(
  "rm_locks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scopeGroupId: uuid("scope_group_id").references(() => rmResourceGroups.id, {
      onDelete: "cascade",
    }),
    scopeResourceId: uuid("scope_resource_id").references(
      () => rmResources.id,
      { onDelete: "cascade" },
    ),
    level: rmLockLevelEnum("level").notNull(),
    notes: text("notes"),
    ...systemColumns(),
  },
  (table) => [
    check(
      "rm_locks_one_scope",
      sql`(${table.scopeGroupId} IS NULL) <> (${table.scopeResourceId} IS NULL)`,
    ),
    uniqueIndex("rm_locks_group_level_key")
      .on(table.scopeGroupId, table.level)
      .where(sql`${table.scopeGroupId} IS NOT NULL`),
    uniqueIndex("rm_locks_resource_level_key")
      .on(table.scopeResourceId, table.level)
      .where(sql`${table.scopeResourceId} IS NOT NULL`),
  ],
);

export const rmRoleAssignments = pgTable(
  "rm_role_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scopeGroupId: uuid("scope_group_id").references(() => rmResourceGroups.id, {
      onDelete: "cascade",
    }),
    scopeResourceId: uuid("scope_resource_id").references(
      () => rmResources.id,
      { onDelete: "cascade" },
    ),
    role: rmRoleEnum("role").notNull(),
    principalType: rmPrincipalTypeEnum("principal_type").notNull(),
    principalId: text("principal_id").notNull(),
    ...systemColumns(),
  },
  (table) => [
    check(
      "rm_role_assignments_one_scope",
      sql`(${table.scopeGroupId} IS NULL) <> (${table.scopeResourceId} IS NULL)`,
    ),
    uniqueIndex("rm_role_assignments_group_key")
      .on(
        table.scopeGroupId,
        table.role,
        table.principalType,
        table.principalId,
      )
      .where(sql`${table.scopeGroupId} IS NOT NULL`),
    uniqueIndex("rm_role_assignments_resource_key")
      .on(
        table.scopeResourceId,
        table.role,
        table.principalType,
        table.principalId,
      )
      .where(sql`${table.scopeResourceId} IS NOT NULL`),
    index("rm_role_assignments_principal_idx").on(
      table.principalType,
      table.principalId,
    ),
  ],
);

/**
 * Key Vault (plan 038). Identity, tags and etag stay on the `rm_resources` row
 * a vault, secret or key joins to through `resource_id`; these tables hold the
 * cryptographic material and the state the resolver and reveal path read.
 *
 * Nothing is stored in the clear: a vault key is wrapped by a KMS root key that
 * lives outside Postgres, and each secret version is encrypted under its own
 * data key wrapped by the vault key. Ciphertexts are `v1.`-prefixed base64.
 */
export const kvVaults = pgTable(
  "kv_vaults",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    resourceId: uuid("resource_id")
      .notNull()
      .unique("kv_vaults_resource_id_key")
      .references(() => rmResources.id, { onDelete: "cascade" }),
    /** `@vault(name/secret)` carries no group, so a vault name is global. */
    name: varchar("name", { length: 63 }).notNull(),
    /** The KMS root key version that wraps `wrapped_key`, e.g. `root-1`. */
    wrappingKeyId: varchar("wrapping_key_id", { length: 32 }).notNull(),
    wrappedKey: text("wrapped_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    rewrappedAt: timestamp("rewrapped_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("kv_vaults_name_key").on(table.name),
    index("kv_vaults_wrapping_key_id_idx").on(table.wrappingKeyId),
  ],
);

export const kvSecrets = pgTable(
  "kv_secrets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    vaultId: uuid("vault_id")
      .notNull()
      .references(() => kvVaults.id, { onDelete: "cascade" }),
    resourceId: uuid("resource_id")
      .notNull()
      .unique("kv_secrets_resource_id_key")
      .references(() => rmResources.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 127 }).notNull(),
    enabled: boolean("enabled").notNull().default(true),
    contentType: varchar("content_type", { length: 255 }),
    notBefore: timestamp("not_before", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Highest enabled version, or null when none is. */
    currentVersion: integer("current_version"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("kv_secrets_vault_name_key")
      .on(table.vaultId, table.name)
      .where(sql`${table.deletedAt} IS NULL`),
    index("kv_secrets_vault_id_idx").on(table.vaultId),
  ],
);

export const kvSecretVersions = pgTable(
  "kv_secret_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    secretId: uuid("secret_id")
      .notNull()
      .references(() => kvSecrets.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** AES-256-GCM under the version's data key; AAD binds resource id and version. */
    ciphertext: text("ciphertext").notNull(),
    /** The data key, wrapped by the vault key with the same AAD. */
    wrappedDataKey: text("wrapped_data_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: varchar("created_by", { length: 16, enum: PLATFORM_CALLERS })
      .notNull()
      .default("system"),
  },
  (table) => [
    uniqueIndex("kv_secret_versions_secret_version_key").on(
      table.secretId,
      table.version,
    ),
    check("kv_secret_versions_version_positive", sql`${table.version} >= 1`),
  ],
);

/** Sign, verify, wrap and unwrap without export. Rows only; no operations yet. */
export const kvKeys = pgTable(
  "kv_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    vaultId: uuid("vault_id")
      .notNull()
      .references(() => kvVaults.id, { onDelete: "cascade" }),
    resourceId: uuid("resource_id")
      .notNull()
      .unique("kv_keys_resource_id_key")
      .references(() => rmResources.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 127 }).notNull(),
    algorithm: varchar("algorithm", {
      length: 16,
      enum: KEY_ALGORITHMS,
    }).notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** Private or symmetric key material, sealed under the vault key. */
    sealedKey: text("sealed_key").notNull(),
    publicKey: text("public_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("kv_keys_vault_name_key").on(table.vaultId, table.name),
    index("kv_keys_vault_id_idx").on(table.vaultId),
  ],
);

/**
 * Terraform HTTP backend (plan 038). A workspace is a group name; the group
 * need not exist. `ciphertext` is the state sealed under the platform-kv vault
 * key with the workspace and version in the AAD.
 */
export const tfStateVersions = pgTable(
  "tf_state_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspace: varchar("workspace", { length: 63 }).notNull(),
    /** Monotonic per workspace; independent of the `serial` inside the state. */
    version: integer("version").notNull(),
    ciphertext: text("ciphertext").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: varchar("created_by", { length: 16, enum: PLATFORM_CALLERS })
      .notNull()
      .default("terraform"),
  },
  (table) => [
    uniqueIndex("tf_state_versions_workspace_version_key").on(
      table.workspace,
      table.version,
    ),
    check("tf_state_versions_version_positive", sql`${table.version} >= 1`),
  ],
);

export const tfStateLocks = pgTable("tf_state_locks", {
  workspace: varchar("workspace", { length: 63 }).primaryKey(),
  lockId: text("lock_id").notNull(),
  /** The lock info document Terraform sent, returned verbatim on a conflict. */
  info: jsonb("info")
    .$type<Record<string, string | number | boolean | null>>()
    .notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * What the failure poller has already told the owner about a scheduler job:
 * the run it last looked at, the failure streak since the last success and
 * whether that streak has been announced. Picron's history stays the source of
 * truth; this is only the high-water mark that keeps a streak from being
 * announced twice.
 */
export const rmSchedulerJobStates = pgTable("rm_scheduler_job_states", {
  resourceId: uuid("resource_id")
    .primaryKey()
    .references(() => rmResources.id, { onDelete: "cascade" }),
  lastRunId: text("last_run_id"),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastRunStatus: text("last_run_status"),
  lastRunDurationMs: integer("last_run_duration_ms"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  alerting: boolean("alerting").notNull().default(false),
  notifiedAt: timestamp("notified_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type TfStateVersionRow = InferSelectModel<typeof tfStateVersions>;
export type TfStateLockRow = InferSelectModel<typeof tfStateLocks>;

export type KvVaultRow = InferSelectModel<typeof kvVaults>;
export type KvSecretRow = InferSelectModel<typeof kvSecrets>;
export type KvSecretVersionRow = InferSelectModel<typeof kvSecretVersions>;

export type RmResourceGroupRow = InferSelectModel<typeof rmResourceGroups>;
export type NewRmResourceGroupRow = InferInsertModel<typeof rmResourceGroups>;
export type RmResourceRow = InferSelectModel<typeof rmResources>;
export type NewRmResourceRow = InferInsertModel<typeof rmResources>;
export type RmReferenceRow = InferSelectModel<typeof rmReferences>;
export type NewRmReferenceRow = InferInsertModel<typeof rmReferences>;
export type RmOperationRow = InferSelectModel<typeof rmOperations>;
export type RmLockRow = InferSelectModel<typeof rmLocks>;
export type RmActivityRow = InferSelectModel<typeof rmActivity>;
export type RmSchedulerJobStateRow = InferSelectModel<
  typeof rmSchedulerJobStates
>;
