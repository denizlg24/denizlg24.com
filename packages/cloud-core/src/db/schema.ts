import {
  ACTIVITY_ACTOR_TYPES,
  ACTIVITY_CATEGORIES,
  ACTIVITY_SEVERITIES,
  type ActivityMetadata,
  CUSTOM_HOSTNAME_SSL_METHODS,
  DEPLOY_BRANCH_MATCH_TYPES,
  DEPLOY_BUILDERS,
  DEPLOY_DOMAIN_MODES,
  DEPLOY_DOMAIN_ORIGINS,
  DEPLOY_DOMAIN_STATUSES,
  DEPLOY_ENV_SCOPES,
  DEPLOY_ENV_SOURCES,
  DEPLOY_PRODUCTION_TRIGGERS,
  DEPLOY_RUNTIMES,
  DEPLOY_TRIGGERS,
  DEPLOYMENT_KINDS,
  DEPLOYMENT_PHASES,
  DEPLOYMENT_STATUSES,
  type DeployModuleGraph,
  type DeploymentBuildRecord,
  type DeploymentBuildSpec,
  type DomainVerificationRecords,
  FORGE_HARDWARE_COMPONENT_KINDS,
  FORGE_HARDWARE_EVENT_KINDS,
  type ForgeHardwareComponentValue,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationPayload,
  RESOURCE_CONNECTION_SCOPES,
  RESOURCE_KINDS,
  type TaskConfig,
  type TaskRunMetadata,
} from "@repo/schemas/cloud";
import { ACCESS_TOKEN_SCOPES, SETTINGS_SOURCES } from "@repo/schemas/platform";
import {
  type InferInsertModel,
  type InferSelectModel,
  relations,
  sql,
} from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  char,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export type { TaskConfig, TaskRunMetadata } from "@repo/schemas/cloud";

export const userRoleEnum = pgEnum("user_role", ["superuser", "user"]);
export type UserRole = (typeof userRoleEnum.enumValues)[number];

export const userStatusEnum = pgEnum("user_status", ["pending", "active"]);
export type UserStatus = (typeof userStatusEnum.enumValues)[number];

export const storageTierEnum = pgEnum("storage_tier", ["ssd", "hdd"]);
export const shareKindEnum = pgEnum("share_kind", ["file", "folder"]);
export type StorageTier = (typeof storageTierEnum.enumValues)[number];

export const uploadStatusEnum = pgEnum("upload_status", [
  "in_progress",
  "completed",
  "expired",
]);
export type UploadStatus = (typeof uploadStatusEnum.enumValues)[number];

export const taskTypeEnum = pgEnum("task_type", [
  "backup_postgres",
  "backup_mongodb",
  "backup_files",
  "backup_all",
  "restart_container",
  "reboot_server",
  "tiering_pass",
  "metrics_rollup",
  "run_command",
  "namespace_scan",
  "namespace_tiering",
  "namespace_checksum",
  "forge_gc",
  "domain_verification",
  "thumbnail_backfill",
  "thumbnail_gc",
  "forge_recovery_publish",
  "forge_reboot",
]);
export type TaskType = (typeof taskTypeEnum.enumValues)[number];

export const taskRunStatusEnum = pgEnum("task_run_status", [
  "pending",
  "running",
  "completed",
  "failed",
]);
export type TaskRunStatus = (typeof taskRunStatusEnum.enumValues)[number];

export const syncStatusEnum = pgEnum("sync_status", [
  "idle",
  "syncing",
  "error",
]);
export type SyncStatus = (typeof syncStatusEnum.enumValues)[number];

export const dbTypeEnum = pgEnum("db_type", ["postgres", "mongodb", "redis"]);
export type DbType = (typeof dbTypeEnum.enumValues)[number];

export const resourceKindEnum = pgEnum("resource_kind", RESOURCE_KINDS);
export const resourceConnectionScopeEnum = pgEnum(
  "resource_connection_scope",
  RESOURCE_CONNECTION_SCOPES,
);

export const collectionSourceTypeEnum = pgEnum("collection_source_type", [
  "mongodb",
  "postgres",
]);
export type CollectionSourceType =
  (typeof collectionSourceTypeEnum.enumValues)[number];

export const activityCategoryEnum = pgEnum(
  "activity_category",
  ACTIVITY_CATEGORIES,
);
export const activitySeverityEnum = pgEnum(
  "activity_severity",
  ACTIVITY_SEVERITIES,
);
export const activityActorTypeEnum = pgEnum(
  "activity_actor_type",
  ACTIVITY_ACTOR_TYPES,
);
export const notificationTypeEnum = pgEnum(
  "notification_type",
  NOTIFICATION_TYPES,
);

export const deployBuilderEnum = pgEnum("deploy_builder", DEPLOY_BUILDERS);
export const deployRuntimeEnum = pgEnum("deploy_runtime", DEPLOY_RUNTIMES);
export const deploymentKindEnum = pgEnum("deployment_kind", DEPLOYMENT_KINDS);
export const deploymentStatusEnum = pgEnum(
  "deployment_status",
  DEPLOYMENT_STATUSES,
);
export const deploymentPhaseEnum = pgEnum(
  "deployment_phase",
  DEPLOYMENT_PHASES,
);
export const deployTriggerEnum = pgEnum("deploy_trigger", DEPLOY_TRIGGERS);
export const deployEnvSourceEnum = pgEnum(
  "deploy_env_source",
  DEPLOY_ENV_SOURCES,
);
export const deployEnvScopeEnum = pgEnum("deploy_env_scope", DEPLOY_ENV_SCOPES);
export const deployBranchMatchTypeEnum = pgEnum(
  "deploy_branch_match_type",
  DEPLOY_BRANCH_MATCH_TYPES,
);
export const deployDomainModeEnum = pgEnum(
  "deploy_domain_mode",
  DEPLOY_DOMAIN_MODES,
);
export const deployDomainStatusEnum = pgEnum(
  "deploy_domain_status",
  DEPLOY_DOMAIN_STATUSES,
);
export const deployDomainOriginEnum = pgEnum(
  "deploy_domain_origin",
  DEPLOY_DOMAIN_ORIGINS,
);
export const customHostnameSslMethodEnum = pgEnum(
  "custom_hostname_ssl_method",
  CUSTOM_HOSTNAME_SSL_METHODS,
);

export interface FieldMapping {
  includeFields?: string[];
  excludeFields?: string[];
  searchableAttributes?: string[];
  filterableAttributes?: string[];
  sortableAttributes?: string[];
  primaryKey?: string;
}

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  username: varchar("username", { length: 255 }).notNull().unique(),
  email: varchar("email", { length: 255 }),
  passwordHash: text("password_hash"),
  role: userRoleEnum("role").notNull().default("user"),
  status: userStatusEnum("status").notNull().default("active"),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("sessions_user_id_idx").on(table.userId),
    index("sessions_expires_at_idx").on(table.expiresAt),
  ],
);

export const totpSecrets = pgTable("totp_secrets", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" })
    .unique(),
  encryptedSecret: text("encrypted_secret").notNull(),
  iv: text("iv").notNull(),
  authTag: text("auth_tag").notNull(),
  verified: boolean("verified").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const recoveryCodes = pgTable(
  "recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    used: boolean("used").notNull().default(false),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("recovery_codes_user_id_idx").on(table.userId)],
);

/**
 * One row per device that may mount the human shares. Samba holds the
 * credential material (NTLM needs it in its own passdb); this is the safe
 * metadata and the principal tying a device to one account.
 *
 * `revokedAt` is set before Samba is told, so a crash between the two leaves a
 * credential that reads as revoked and is finished by the reconcile sweep.
 * Deleting a user cascades the row away; the same sweep revokes a principal
 * with no row.
 */
export const smbCredentials = pgTable(
  "smb_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The non-login Unix/Samba principal, and the username typed on a device. */
    principal: varchar("principal", { length: 64 }).notNull().unique(),
    deviceName: varchar("device_name", { length: 255 }).notNull(),
    /** mac | windows | ios | linux | other, as the client reported it. */
    platform: varchar("platform", { length: 16 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastAuthenticatedAt: timestamp("last_authenticated_at", {
      withTimezone: true,
    }),
    lastAuthenticatedFrom: varchar("last_authenticated_from", { length: 64 }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: varchar("revoked_reason", { length: 255 }),
  },
  (table) => [
    index("smb_credentials_user_id_idx").on(table.userId),
    index("smb_credentials_revoked_at_idx").on(table.revokedAt),
  ],
);

export type SmbCredential = InferSelectModel<typeof smbCredentials>;
export type NewSmbCredential = InferInsertModel<typeof smbCredentials>;

export const folders = pgTable(
  "folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    parentId: uuid("parent_id"),
    path: text("path").notNull().unique(),
    name: varchar("name", { length: 255 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("folders_owner_id_idx").on(table.ownerId),
    index("folders_parent_id_idx").on(table.parentId),
  ],
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 255 }).notNull(),
    slug: varchar("slug", { length: 255 })
      .notNull()
      .unique("projects_slug_key"),
    description: text("description"),
    ownerId: uuid("owner_id").notNull(),
    storageFolderId: uuid("storage_folder_id"),
    meiliApiKeyUid: text("meili_api_key_uid"),
    meiliApiKey: text("meili_api_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("projects_owner_id_idx").on(table.ownerId),
    index("projects_slug_idx").on(table.slug),
    foreignKey({
      name: "projects_owner_id_fkey",
      columns: [table.ownerId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "projects_storage_folder_id_fkey",
      columns: [table.storageFolderId],
      foreignColumns: [folders.id],
    }).onDelete("set null"),
  ],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    keyHash: text("key_hash").notNull(),
    keyPrefix: varchar("key_prefix", { length: 12 }).notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("api_keys_user_id_idx").on(table.userId),
    index("api_keys_project_id_idx").on(table.projectId),
    index("api_keys_key_prefix_idx").on(table.keyPrefix),
    foreignKey({
      name: "api_keys_project_id_fkey",
      columns: [table.projectId],
      foreignColumns: [projects.id],
    }).onDelete("cascade"),
  ],
);

export const s3Credentials = pgTable(
  "s3_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id"),
    accessKeyId: varchar("access_key_id", { length: 64 })
      .notNull()
      .unique("s3_credentials_access_key_id_key"),
    secretAccessKeyHash: varchar("secret_access_key_hash", {
      length: 64,
    }).notNull(),
    encryptedSecretAccessKey: text("encrypted_secret_access_key").notNull(),
    secretIv: text("secret_iv").notNull(),
    secretAuthTag: text("secret_auth_tag").notNull(),
    label: varchar("label", { length: 255 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("s3_credentials_project_id_idx").on(table.projectId),
    foreignKey({
      name: "s3_credentials_project_id_fkey",
      columns: [table.projectId],
      foreignColumns: [projects.id],
    }).onDelete("cascade"),
  ],
);

export const projectCollections = pgTable(
  "project_collections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    sourceType: collectionSourceTypeEnum("source_type")
      .notNull()
      .default("mongodb"),
    mongoDatabase: varchar("mongo_database", { length: 255 }),
    mongoCollection: varchar("mongo_collection", { length: 255 }),
    pgDatabase: varchar("pg_database", { length: 255 }),
    pgSchema: varchar("pg_schema", { length: 255 }),
    pgTable: varchar("pg_table", { length: 255 }),
    pgIdColumn: varchar("pg_id_column", { length: 255 }),
    pgOutboxCursor: bigint("pg_outbox_cursor", { mode: "number" })
      .notNull()
      .default(0),
    meiliIndexUid: varchar("meili_index_uid", { length: 255 })
      .notNull()
      .unique("project_collections_meili_index_uid_key"),
    fieldMapping: jsonb("field_mapping")
      .$type<FieldMapping>()
      .notNull()
      .default({}),
    syncEnabled: boolean("sync_enabled").notNull().default(true),
    syncStatus: syncStatusEnum("sync_status").notNull().default("idle"),
    resumeToken: jsonb("resume_token").$type<Record<string, unknown>>(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    documentCount: integer("document_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("project_collections_project_id_idx").on(table.projectId),
    unique("project_collections_project_id_name_key").on(
      table.projectId,
      table.name,
    ),
    foreignKey({
      name: "project_collections_project_id_fkey",
      columns: [table.projectId],
      foreignColumns: [projects.id],
    }).onDelete("cascade"),
  ],
);

export const projectDatabases = pgTable(
  "project_databases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    type: dbTypeEnum("type").notNull(),
    dbName: varchar("db_name", { length: 255 }).notNull(),
    username: varchar("username", { length: 255 }).notNull(),
    encryptedPassword: text("encrypted_password").notNull(),
    iv: text("iv").notNull(),
    authTag: text("auth_tag").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("project_databases_project_id_idx").on(table.projectId),
    uniqueIndex("project_databases_project_id_type_unique").on(
      table.projectId,
      table.type,
    ),
    foreignKey({
      name: "project_databases_project_id_fkey",
      columns: [table.projectId],
      foreignColumns: [projects.id],
    }).onDelete("cascade"),
  ],
);

/**
 * A datastore that exists on its own, replacing `project_databases`.
 *
 * The table it replaces carried `unique(project_id, type)`, which allowed one
 * postgres database per project and so forced a second environment to be a
 * second *project*. Twelve of the twenty projects in production exist only
 * because of that constraint. There is deliberately no equivalent here: a
 * project reaches its databases through `resource_connections`, and connecting
 * four postgres resources to one project at different scopes is the normal
 * case rather than a workaround.
 *
 * Columns are per-kind and nullable, following `project_collections`, which
 * already keys `mongo*` and `pg*` off a `source_type` discriminator. Which
 * columns a row must fill is enforced by `resources_kind_shape` below.
 */
export const resources = pgTable(
  "resources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: resourceKindEnum("kind").notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    /**
     * Which daemon the resource lives on. Every kind has exactly one daemon
     * today and they all run on the Pi, so this is informational until Cloud's
     * `/engines` page can address more than one.
     */
    engine: varchar("engine", { length: 64 }).notNull().default("pi-cloud"),
    /**
     * The `projects` row that owns the on-disk namespace, kept because an S3
     * bucket is a directory named exactly the project slug and a Meilisearch
     * key is scoped to an index prefix derived the same way. Null for the three
     * database kinds, which name their database explicitly instead.
     */
    namespaceId: uuid("namespace_id"),
    /** Database kinds. `dbName` doubles as the Redis key prefix. */
    dbName: varchar("db_name", { length: 255 }),
    username: varchar("username", { length: 255 }),
    encryptedPassword: text("encrypted_password"),
    iv: text("iv"),
    authTag: text("auth_tag"),
    /**
     * Explicit rather than derived from the namespace slug. Deriving it is what
     * makes a project unrenameable — a rename would orphan the bucket
     * directory under `.s3-v2` while every read kept working.
     */
    bucket: varchar("bucket", { length: 255 }),
    /** Meilisearch. The key is the credential; the uid is what revokes it. */
    meiliApiKeyUid: text("meili_api_key_uid"),
    meiliApiKey: text("meili_api_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    /**
     * Partial, so a name is reusable once the resource it named is gone. A
     * plain unique index would make deleting `shortn-v2-staging` permanently
     * consume the name.
     */
    uniqueIndex("resources_kind_name_unique")
      .on(table.kind, table.name)
      .where(sql`${table.deletedAt} is null`),
    index("resources_kind_idx").on(table.kind),
    index("resources_namespace_id_idx").on(table.namespaceId),
    foreignKey({
      name: "resources_namespace_id_fkey",
      columns: [table.namespaceId],
      foreignColumns: [projects.id],
    }).onDelete("set null"),
    /**
     * A row with no credentials resolves every binding field to undefined and
     * hands the container a blank `DATABASE_URL` rather than failing, which is
     * the failure this constraint exists to make impossible.
     */
    check(
      "resources_kind_shape",
      sql`
        CASE ${table.kind}
          WHEN 's3' THEN ${table.bucket} IS NOT NULL
          WHEN 'meilisearch' THEN ${table.meiliApiKey} IS NOT NULL AND ${table.meiliApiKeyUid} IS NOT NULL
          ELSE ${table.dbName} IS NOT NULL
            AND ${table.username} IS NOT NULL
            AND ${table.encryptedPassword} IS NOT NULL
            AND ${table.iv} IS NOT NULL
            AND ${table.authTag} IS NOT NULL
        END
      `,
    ),
  ],
);

/**
 * Project ↔ resource, many-to-many. This is what injects env vars, exactly as
 * connecting a store to a project does on Vercel: a resource connected to
 * nothing is normal, and four applications sharing one postgres resource is a
 * connection each rather than four copies of a connection string.
 */
export const resourceConnections = pgTable(
  "resource_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    resourceId: uuid("resource_id").notNull(),
    projectId: uuid("project_id").notNull(),
    scopes: resourceConnectionScopeEnum("scopes").notNull().default("both"),
    /**
     * Set only on an `environment` connection. Declared as a thunk because
     * `deploy_environments` is defined further down this file; the reference is
     * resolved when the foreign key is built, not when the table is.
     */
    environmentId: uuid("environment_id").references(
      (): AnyPgColumn => deployEnvironments.id,
      { onDelete: "cascade" },
    ),
    /**
     * Empty is the default connection — what a bare `database.postgres.*`
     * binding resolves to. A non-empty prefix is how a second resource of the
     * same kind reaches the same project without colliding with the first.
     */
    envPrefix: varchar("env_prefix", { length: 48 }).notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    /**
     * Two partial indexes rather than one four-column unique: a NULL
     * `environment_id` is distinct from every other NULL in Postgres, so
     * including the column in a plain unique constraint would stop it
     * enforcing one default connection per prefix at all.
     */
    uniqueIndex("resource_connections_resource_project_prefix_key")
      .on(table.resourceId, table.projectId, table.envPrefix)
      .where(sql`${table.environmentId} IS NULL`),
    uniqueIndex("resource_connections_resource_project_prefix_env_key")
      .on(
        table.resourceId,
        table.projectId,
        table.envPrefix,
        table.environmentId,
      )
      .where(sql`${table.environmentId} IS NOT NULL`),
    index("resource_connections_project_id_idx").on(table.projectId),
    index("resource_connections_resource_id_idx").on(table.resourceId),
    index("resource_connections_environment_id_idx").on(table.environmentId),
    foreignKey({
      name: "resource_connections_resource_id_fkey",
      columns: [table.resourceId],
      foreignColumns: [resources.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "resource_connections_project_id_fkey",
      columns: [table.projectId],
      foreignColumns: [projects.id],
    }).onDelete("cascade"),
  ],
);

export const files = pgTable(
  "files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    folderId: uuid("folder_id")
      .notNull()
      .references(() => folders.id, { onDelete: "cascade" }),
    filename: varchar("filename", { length: 255 }).notNull(),
    path: text("path").notNull().unique(),
    mimeType: varchar("mime_type", { length: 255 }),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    checksum: varchar("checksum", { length: 64 }).notNull(),
    tier: storageTierEnum("tier").notNull().default("ssd"),
    diskPath: text("disk_path").notNull(),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    accessCount: integer("access_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("files_owner_id_idx").on(table.ownerId),
    index("files_folder_id_idx").on(table.folderId),
    index("files_tier_idx").on(table.tier),
    index("files_last_accessed_at_idx").on(table.lastAccessedAt),
    index("files_recent_idx").on(
      sql`greatest(${table.createdAt}, ${table.updatedAt}) DESC`,
    ),
  ],
);

export const tusUploads = pgTable(
  "tus_uploads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    filename: varchar("filename", { length: 255 }).notNull(),
    targetPath: text("target_path").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    bytesReceived: bigint("bytes_received", { mode: "number" })
      .notNull()
      .default(0),
    mimeType: varchar("mime_type", { length: 255 }),
    metadata: jsonb("metadata").$type<Record<string, string>>(),
    tempDiskPath: text("temp_disk_path").notNull(),
    status: uploadStatusEnum("status").notNull().default("in_progress"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("tus_uploads_owner_id_idx").on(table.ownerId),
    index("tus_uploads_status_idx").on(table.status),
    index("tus_uploads_expires_at_idx").on(table.expiresAt),
  ],
);

export const scheduledTasks = pgTable(
  "scheduled_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 255 }).notNull(),
    type: taskTypeEnum("type").notNull(),
    cronExpression: varchar("cron_expression", { length: 100 }),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    config: jsonb("config").$type<TaskConfig>().notNull().default({}),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("scheduled_tasks_type_idx").on(table.type),
    index("scheduled_tasks_next_run_at_idx").on(table.nextRunAt),
    index("scheduled_tasks_enabled_idx").on(table.enabled),
    foreignKey({
      name: "scheduled_tasks_created_by_fkey",
      columns: [table.createdBy],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
  ],
);

export const taskRuns = pgTable(
  "task_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id").notNull(),
    status: taskRunStatusEnum("status").notNull().default("pending"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    output: text("output"),
    error: text("error"),
    metadata: jsonb("metadata").$type<TaskRunMetadata>(),
    failureNotifiedAt: timestamp("failure_notified_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("task_runs_task_id_idx").on(table.taskId),
    index("task_runs_status_idx").on(table.status),
    index("task_runs_started_at_idx").on(table.startedAt),
    foreignKey({
      name: "task_runs_task_id_fkey",
      columns: [table.taskId],
      foreignColumns: [scheduledTasks.id],
    }).onDelete("cascade"),
  ],
);

export const metricsSamples = pgTable(
  "metrics_samples",
  {
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    kind: varchar("kind", { length: 64 }).notNull(),
    key: varchar("key", { length: 255 }).notNull(),
    value: doublePrecision("value").notNull(),
    intervalSeconds: smallint("interval_seconds").notNull().default(30),
  },
  (table) => [
    primaryKey({
      name: "metrics_samples_pkey",
      columns: [table.ts, table.kind, table.key, table.intervalSeconds],
    }),
    index("metrics_samples_ts_brin_idx").using("brin", table.ts),
    index("metrics_samples_series_ts_idx").on(
      table.kind,
      table.key,
      table.intervalSeconds,
      table.ts,
    ),
  ],
);

/**
 * Append-only. Rows are written from a buffer, never inside a request's critical
 * path, and pruned by the metrics_rollup task. `actorId` is deliberately not a
 * foreign key: an actor can be an API key, an S3 credential or a share token,
 * and deleting a user must not erase the record of what they did.
 */
export const activityLog = pgTable(
  "activity_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    category: activityCategoryEnum("category").notNull(),
    severity: activitySeverityEnum("severity").notNull().default("info"),
    action: varchar("action", { length: 128 }).notNull(),
    actorType: activityActorTypeEnum("actor_type").notNull().default("system"),
    actorId: varchar("actor_id", { length: 255 }),
    actorLabel: varchar("actor_label", { length: 255 }),
    method: varchar("method", { length: 10 }),
    path: varchar("path", { length: 2_048 }),
    statusCode: integer("status_code"),
    durationMs: integer("duration_ms"),
    ip: varchar("ip", { length: 64 }),
    userAgent: varchar("user_agent", { length: 512 }),
    targetType: varchar("target_type", { length: 64 }),
    targetId: varchar("target_id", { length: 255 }),
    message: text("message"),
    metadata: jsonb("metadata").$type<ActivityMetadata>(),
  },
  (table) => [
    index("activity_log_ts_brin_idx").using("brin", table.ts),
    index("activity_log_category_ts_idx").on(table.category, table.ts),
    index("activity_log_severity_ts_idx").on(table.severity, table.ts),
    index("activity_log_action_ts_idx").on(table.action, table.ts),
    index("activity_log_actor_ts_idx").on(table.actorId, table.ts),
    index("activity_log_status_ts_idx").on(table.statusCode, table.ts),
  ],
);

/**
 * One row per throttling key, upserted on every dispatch attempt. This is what
 * survives a container restart — the previous in-memory Map meant a redeploy
 * during an incident re-sent every alert.
 */
export const notificationEvents = pgTable(
  "notification_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventKey: varchar("event_key", { length: 512 }).notNull().unique(),
    type: notificationTypeEnum("type").notNull(),
    severity: activitySeverityEnum("severity").notNull().default("info"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    sendCount: integer("send_count").notNull().default(0),
    suppressedCount: integer("suppressed_count").notNull().default(0),
    lastPayload: jsonb("last_payload").$type<NotificationPayload>(),
  },
  (table) => [
    index("notification_events_type_idx").on(table.type),
    index("notification_events_last_seen_at_idx").on(table.lastSeenAt),
  ],
);

/**
 * type x channel -> enabled. A missing row means enabled, so a new type or
 * channel notifies until someone turns it off.
 */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    type: notificationTypeEnum("type").notNull(),
    channel: varchar("channel", {
      length: 16,
      enum: NOTIFICATION_CHANNELS,
    }).notNull(),
    enabled: boolean("enabled").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.type, table.channel] })],
);

/**
 * Personal access tokens for `/platform/v1`. Only the sha256 of the secret is
 * kept; `prefix` is the part shown in lists and the lookup key, since the hash
 * is compared in constant time against every row sharing it.
 */
export const platformAccessTokens = pgTable(
  "platform_access_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 64 }).notNull(),
    prefix: varchar("prefix", { length: 8 }).notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull(),
    scope: varchar("scope", { length: 8, enum: ACCESS_TOKEN_SCOPES }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("platform_access_tokens_prefix_idx").on(table.prefix),
    index("platform_access_tokens_owner_idx").on(table.ownerUserId),
  ],
);

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  recoveryCodes: many(recoveryCodes),
  apiKeys: many(apiKeys),
  projects: many(projects),
  folders: many(folders),
  files: many(files),
  tusUploads: many(tusUploads),
  scheduledTasks: many(scheduledTasks),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const totpSecretsRelations = relations(totpSecrets, ({ one }) => ({
  user: one(users, { fields: [totpSecrets.userId], references: [users.id] }),
}));

export const recoveryCodesRelations = relations(recoveryCodes, ({ one }) => ({
  user: one(users, { fields: [recoveryCodes.userId], references: [users.id] }),
}));

export const projectsRelations = relations(projects, ({ many, one }) => ({
  owner: one(users, { fields: [projects.ownerId], references: [users.id] }),
  storageFolder: one(folders, {
    fields: [projects.storageFolderId],
    references: [folders.id],
  }),
  apiKeys: many(apiKeys),
  s3Credentials: many(s3Credentials),
  collections: many(projectCollections),
  databases: many(projectDatabases),
  resourceConnections: many(resourceConnections),
}));

export const resourcesRelations = relations(resources, ({ many, one }) => ({
  namespace: one(projects, {
    fields: [resources.namespaceId],
    references: [projects.id],
  }),
  connections: many(resourceConnections),
}));

export const resourceConnectionsRelations = relations(
  resourceConnections,
  ({ one }) => ({
    resource: one(resources, {
      fields: [resourceConnections.resourceId],
      references: [resources.id],
    }),
    project: one(projects, {
      fields: [resourceConnections.projectId],
      references: [projects.id],
    }),
    environment: one(deployEnvironments, {
      fields: [resourceConnections.environmentId],
      references: [deployEnvironments.id],
    }),
  }),
);

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
  user: one(users, { fields: [apiKeys.userId], references: [users.id] }),
  project: one(projects, {
    fields: [apiKeys.projectId],
    references: [projects.id],
  }),
}));

export const s3CredentialsRelations = relations(s3Credentials, ({ one }) => ({
  project: one(projects, {
    fields: [s3Credentials.projectId],
    references: [projects.id],
  }),
}));

export const projectCollectionsRelations = relations(
  projectCollections,
  ({ one }) => ({
    project: one(projects, {
      fields: [projectCollections.projectId],
      references: [projects.id],
    }),
  }),
);

export const projectDatabasesRelations = relations(
  projectDatabases,
  ({ one }) => ({
    project: one(projects, {
      fields: [projectDatabases.projectId],
      references: [projects.id],
    }),
  }),
);

export const foldersRelations = relations(folders, ({ many, one }) => ({
  owner: one(users, { fields: [folders.ownerId], references: [users.id] }),
  parent: one(folders, {
    fields: [folders.parentId],
    references: [folders.id],
    relationName: "parentChild",
  }),
  children: many(folders, { relationName: "parentChild" }),
  files: many(files),
}));

export const filesRelations = relations(files, ({ one }) => ({
  owner: one(users, { fields: [files.ownerId], references: [users.id] }),
  folder: one(folders, { fields: [files.folderId], references: [folders.id] }),
}));

export const tusUploadsRelations = relations(tusUploads, ({ one }) => ({
  owner: one(users, { fields: [tusUploads.ownerId], references: [users.id] }),
}));

export const scheduledTasksRelations = relations(
  scheduledTasks,
  ({ many, one }) => ({
    creator: one(users, {
      fields: [scheduledTasks.createdBy],
      references: [users.id],
    }),
    runs: many(taskRuns),
  }),
);

export const taskRunsRelations = relations(taskRuns, ({ one }) => ({
  task: one(scheduledTasks, {
    fields: [taskRuns.taskId],
    references: [scheduledTasks.id],
  }),
}));

export type User = InferSelectModel<typeof users>;
export type NewUser = InferInsertModel<typeof users>;
export type Session = InferSelectModel<typeof sessions>;
export type NewSession = InferInsertModel<typeof sessions>;
export type TotpSecret = InferSelectModel<typeof totpSecrets>;
export type NewTotpSecret = InferInsertModel<typeof totpSecrets>;
export type RecoveryCode = InferSelectModel<typeof recoveryCodes>;
export type NewRecoveryCode = InferInsertModel<typeof recoveryCodes>;
export type Project = InferSelectModel<typeof projects>;
export type NewProject = InferInsertModel<typeof projects>;
export type ApiKey = InferSelectModel<typeof apiKeys>;
export type NewApiKey = InferInsertModel<typeof apiKeys>;
export type S3Credential = InferSelectModel<typeof s3Credentials>;
export type NewS3Credential = InferInsertModel<typeof s3Credentials>;
export type ProjectCollection = InferSelectModel<typeof projectCollections>;
export type NewProjectCollection = InferInsertModel<typeof projectCollections>;
export type ResourceRow = InferSelectModel<typeof resources>;
export type NewResourceRow = InferInsertModel<typeof resources>;
export type ResourceConnectionRow = InferSelectModel<
  typeof resourceConnections
>;
export type NewResourceConnectionRow = InferInsertModel<
  typeof resourceConnections
>;
/**
 * One row per namespace scan. `generation` increments per completed scan and is
 * what the two-generation reap rule counts against.
 *
 * `complete` is the load-bearing field: a scan that aborted, overflowed, or ran
 * against an unmounted branch must never contribute a generation, because every
 * safety property of reaping assumes a generation means "the whole namespace
 * was observed".
 */
export const namespaceScans = pgTable(
  "namespace_scans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    generation: bigint("generation", { mode: "number" }).notNull().unique(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    complete: boolean("complete").notNull().default(false),
    /** Branch markers observed at scan start, so a remount invalidates it. */
    branchMarkers: jsonb("branch_markers").$type<Record<string, string>>(),
    foldersSeen: integer("folders_seen").notNull().default(0),
    filesSeen: integer("files_seen").notNull().default(0),
    problemsSeen: integer("problems_seen").notNull().default(0),
    reapedRows: integer("reaped_rows").notNull().default(0),
    searchTaskUid: bigint("search_task_uid", { mode: "number" }),
    abortReason: text("abort_reason"),
  },
  (table) => [
    index("namespace_scans_generation_idx").on(table.generation),
    index("namespace_scans_started_at_idx").on(table.startedAt),
  ],
);

/**
 * Projector liveness, as a singleton row. Dirty means the incremental stream
 * cannot be trusted and a full scan is owed; it is set on watcher overflow,
 * projector restart and branch remount, and only ever cleared by a complete
 * scan.
 */
export const namespaceProjectionState = pgTable("namespace_projection_state", {
  id: boolean("id").primaryKey().default(true),
  dirty: boolean("dirty").notNull().default(true),
  dirtySince: timestamp("dirty_since", { withTimezone: true }),
  dirtyReason: text("dirty_reason"),
  lastCompleteGeneration: bigint("last_complete_generation", {
    mode: "number",
  }),
  lastCompleteAt: timestamp("last_complete_at", { withTimezone: true }),
  lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  watcherOverflows: integer("watcher_overflows").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * An entry the projector could not project, kept per path so repair can be
 * tracked rather than rediscovered every scan.
 *
 * These are never a reason to delete bytes: an unreadable entry is a repair
 * item, and treating it as absent is precisely the mistake that turns a
 * metadata fault into data loss.
 */
export const namespaceProjectionErrors = pgTable(
  "namespace_projection_errors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    relativePath: text("relative_path").notNull().unique(),
    entryId: uuid("entry_id"),
    code: varchar("code", { length: 64 }).notNull(),
    detail: text("detail"),
    firstSeenGeneration: bigint("first_seen_generation", { mode: "number" }),
    lastSeenGeneration: bigint("last_seen_generation", { mode: "number" }),
    repairedAt: timestamp("repaired_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("namespace_projection_errors_code_idx").on(table.code),
    index("namespace_projection_errors_repaired_at_idx").on(table.repairedAt),
  ],
);

export const deployTargets = pgTable(
  "deploy_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 128 }).notNull(),
    repoOwner: varchar("repo_owner", { length: 128 }).notNull(),
    repoName: varchar("repo_name", { length: 128 }).notNull(),
    productionBranch: varchar("production_branch", { length: 128 })
      .notNull()
      .default("main"),
    githubInstallationId: bigint("github_installation_id", { mode: "number" }),
    rootDirectory: text("root_directory"),
    /** Detection's label, for display and re-detect. Nothing branches on it. */
    framework: varchar("framework", { length: 64 }),
    builder: deployBuilderEnum("builder").notNull().default("auto"),
    /** Null defers to detection, which reads the lockfile. */
    runtime: deployRuntimeEnum("runtime"),
    /**
     * One column for both runtimes. A Node version is passed to nixpacks as
     * NIXPACKS_NODE_VERSION, which outranks the repository's `engines.node`;
     * a Bun version names the `oven/bun` tag copied into the image. Null
     * defers to the repository — see DEPLOY_NODE_VERSIONS for why that is the
     * riskier of the two for Node, and DEPLOY_BUN_VERSIONS for why deferring
     * on Bun means 1.3.0 forever.
     */
    runtimeVersion: varchar("runtime_version", { length: 16 }),
    dockerfilePath: text("dockerfile_path"),
    installCommand: text("install_command"),
    buildCommand: text("build_command"),
    startCommand: text("start_command"),
    healthPath: text("health_path").notNull().default("/"),
    /** How long a new container has to answer; the agent fails the deploy after it. */
    healthTimeoutMs: integer("health_timeout_ms").notNull().default(90_000),
    /** Null takes the agent's `BUILD_MEMORY_LIMIT_MB`. */
    buildMemoryMb: integer("build_memory_mb"),
    /**
     * The working set this target is planned around, and the only number
     * admission control adds up. Nullable ceiling below is the burst rope.
     */
    memoryReservationMb: integer("memory_reservation_mb")
      .notNull()
      .default(256),
    /** Null adopts `deriveMemoryCeilingMb(memoryReservationMb)`. */
    memoryLimitMb: integer("memory_limit_mb"),
    cpuLimit: numeric("cpu_limit", { precision: 4, scale: 2 })
      .notNull()
      .default("10.0"),
    autoDeploy: boolean("auto_deploy").notNull().default(true),
    previewDeploys: boolean("preview_deploys").notNull().default(true),
    /** `pipeline` stops a push to the production branch from deploying it. */
    productionTrigger: varchar("production_trigger", {
      length: 16,
      enum: DEPLOY_PRODUCTION_TRIGGERS,
    })
      .notNull()
      .default("push"),
    /**
     * Set means the target is off: nothing enqueues, its production container
     * has been torn down, and admission control stops charging the host for a
     * reservation nothing is running. A timestamp rather than a flag so the
     * settings page can say how long it has been down.
     *
     * Config, env, domains and previews are all left alone — pausing is not a
     * soft delete, and resuming has to put the site back exactly as it was.
     */
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    /**
     * Opt-in, and the opt-in is this column being set. Envoy env is never
     * pulled because a project happens to have an Envoy counterpart — the link
     * is made deliberately, per target, or nothing happens.
     *
     * The passphrase has to be stored because Envoy is client-side encrypted:
     * its server holds ciphertext and never the key, so a control plane that
     * resolves env from it necessarily holds the key too. That is a real
     * reduction in what Envoy's encryption buys for this one project, which is
     * exactly why it is opt-in rather than automatic.
     */
    envoyProjectId: uuid("envoy_project_id"),
    /** Which resolver builds this target's deploy environment (plan 039 P5). */
    settingsSource: varchar("settings_source", {
      length: 16,
      enum: SETTINGS_SOURCES,
    })
      .notNull()
      .default("legacy"),
    envoyPassphrase: text("envoy_passphrase"),
    envoyPassphraseIv: text("envoy_passphrase_iv"),
    envoyPassphraseAuthTag: text("envoy_passphrase_auth_tag"),
    /**
     * What the last build found this target imports, used by the webhook to
     * skip a push that only touched files it does not read. Null until a build
     * has reported one, and a null graph never skips anything.
     */
    moduleGraph: jsonb("module_graph").$type<DeployModuleGraph>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("deploy_targets_project_name_key").on(
      table.projectId,
      table.name,
    ),
    check(
      "deploy_targets_envoy_link_shape",
      sql`
    (envoy_project_id IS NULL AND envoy_passphrase IS NULL) OR
    (envoy_project_id IS NOT NULL AND envoy_passphrase IS NOT NULL
     AND envoy_passphrase_iv IS NOT NULL AND envoy_passphrase_auth_tag IS NOT NULL)
  `,
    ),
    check(
      "deploy_targets_health_timeout_range",
      sql`health_timeout_ms BETWEEN 5000 AND 600000`,
    ),
    check(
      "deploy_targets_build_memory_range",
      sql`build_memory_mb IS NULL OR build_memory_mb BETWEEN 512 AND 131072`,
    ),
    index("deploy_targets_repo_idx").on(table.repoOwner, table.repoName),
  ],
);

/**
 * A long-lived slot beside production: its own hostname, its own memory
 * reservation, its own env vars, fed by branch rules.
 *
 * It owns a hostname column rather than rows in `deploy_domains` because a
 * custom domain is a production-only concept — an environment is reachable at
 * one generated name and nowhere else, which is what keeps promoting to
 * production a real operation rather than a relabelling.
 */
export const deployEnvironments = pgTable(
  "deploy_environments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id")
      .notNull()
      .references(() => deployTargets.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 32 }).notNull(),
    /** Generated once at creation and stable for the environment's whole life. */
    hostname: varchar("hostname", { length: 255 }).notNull().unique(),
    dnsRecordId: varchar("dns_record_id", { length: 64 }),
    /** Null inherits the target's. A staging box rarely needs production's RAM. */
    memoryReservationMb: integer("memory_reservation_mb"),
    memoryLimitMb: integer("memory_limit_mb"),
    autoDeploy: boolean("auto_deploy").notNull().default(true),
    /**
     * Reads only settings and variables that name this environment, never the
     * ones every deployment shares: those can hold production's secrets.
     */
    isolated: boolean("isolated").notNull().default(false),
    /** Same semantics as a target's `pausedAt`, scoped to this slot. */
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("deploy_environments_target_name_key").on(
      table.targetId,
      table.name,
    ),
    index("deploy_environments_target_idx").on(table.targetId),
  ],
);

/**
 * Which branches land in which environment. Evaluated in `priority` order with
 * the lowest number winning, so an overlap between `release/*` and
 * `release/hotfix-*` is settled by a number the owner set rather than by
 * whichever row the planner happened to return first.
 *
 * `targetId` is denormalised off the environment so the webhook can read every
 * rule for a repository's target in one query without a join, and so a rule
 * cannot be pointed at another target's environment.
 */
export const deployBranchRules = pgTable(
  "deploy_branch_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id")
      .notNull()
      .references(() => deployTargets.id, { onDelete: "cascade" }),
    environmentId: uuid("environment_id")
      .notNull()
      .references(() => deployEnvironments.id, { onDelete: "cascade" }),
    matchType: deployBranchMatchTypeEnum("match_type")
      .notNull()
      .default("exact"),
    pattern: varchar("pattern", { length: 255 }).notNull(),
    priority: integer("priority").notNull().default(100),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // One pattern decides one thing. The same string pointing at two
    // environments is a configuration error however the priorities are set.
    uniqueIndex("deploy_branch_rules_target_pattern_key").on(
      table.targetId,
      table.matchType,
      table.pattern,
    ),
    index("deploy_branch_rules_target_priority_idx").on(
      table.targetId,
      table.priority,
    ),
    index("deploy_branch_rules_environment_idx").on(table.environmentId),
  ],
);

export const deployments = pgTable(
  "deployments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id")
      .notNull()
      .references(() => deployTargets.id, { onDelete: "cascade" }),
    kind: deploymentKindEnum("kind").notNull(),
    /**
     * Set exactly when `kind` is `environment`, enforced by the check below.
     * Cascading matches the target relationship: deleting an environment tears
     * its containers down, and history for a slot that no longer exists is not
     * worth the orphan rows whose `kind` would then be a lie.
     */
    environmentId: uuid("environment_id").references(
      () => deployEnvironments.id,
      { onDelete: "cascade" },
    ),
    status: deploymentStatusEnum("status").notNull().default("queued"),
    /**
     * Where a run got to inside `building`, which is four minutes long. The
     * status alone leaves a spinner that never changes, and that reads as a
     * hang rather than a build.
     */
    phase: deploymentPhaseEnum("phase"),
    gitRef: varchar("git_ref", { length: 255 }).notNull(),
    gitSha: varchar("git_sha", { length: 40 }).notNull(),
    gitMessage: text("git_message"),
    hostname: varchar("hostname", { length: 255 }).notNull().unique(),
    dnsRecordId: varchar("dns_record_id", { length: 64 }),
    port: integer("port"),
    imageTag: text("image_tag"),
    /** Digest of the private GHCR recovery artifact for this exact run. */
    imageDigest: text("image_digest"),
    resolvedBuilder: varchar("resolved_builder", { length: 16 }),
    containerId: varchar("container_id", { length: 64 }),
    imageSizeBytes: bigint("image_size_bytes", { mode: "number" }),
    /** The admitted working set, frozen when this row is enqueued. */
    memoryReservationMb: integer("memory_reservation_mb").notNull(),
    /** The derived (or explicitly stored) hard ceiling for this exact run. */
    memoryCeilingMb: integer("memory_ceiling_mb").notNull(),
    /**
     * What this run was told to build, resolved from the preset and the
     * target's overrides at enqueue.
     *
     * Frozen here rather than re-read from the target when the agent claims the
     * row, for three reasons: resolution needs GitHub and the claim is a poll
     * that must not depend on it; editing a target mid-queue would otherwise
     * change what an already-queued build does; and a finished deployment can
     * say exactly what it ran instead of what the target says today. Null for
     * rows queued before this column existed — `toAgentRequest` still derives
     * those from the target.
     */
    buildSpec: jsonb("build_spec").$type<DeploymentBuildSpec>(),
    buildDurationMs: integer("build_duration_ms"),
    error: text("error"),
    triggeredBy: deployTriggerEnum("triggered_by").notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    /**
     * Set only for a preview built from a pull request. It is what makes a
     * `closed` webhook able to find the previews to tear down, and which
     * comment to edit — a preview from a plain branch push has neither.
     */
    prNumber: integer("pr_number"),
    /** The ✓/✗ beside the commit, and the environment box in the timeline. */
    githubCheckRunId: bigint("github_check_run_id", { mode: "number" }),
    githubDeploymentId: bigint("github_deployment_id", { mode: "number" }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("deployments_target_idx").on(table.targetId),
    index("deployments_status_idx").on(table.status),
    index("deployments_created_at_idx").on(table.createdAt),
    index("deployments_pr_idx").on(table.targetId, table.prNumber),
    index("deployments_environment_idx").on(table.environmentId),
    check(
      "deployments_environment_shape",
      sql`(kind::text = 'environment') = (environment_id IS NOT NULL)`,
    ),
    check(
      "deployments_resolved_builder",
      sql`resolved_builder IS NULL OR resolved_builder IN ('dockerfile', 'nixpacks')`,
    ),
    check(
      "deployments_recovery_digest",
      sql`image_digest IS NULL OR (image_digest ~ '^sha256:[0-9a-f]{64}$' AND image_tag IS NOT NULL AND image_tag LIKE ('%@' || image_digest))`,
    ),
  ],
);

/**
 * The image a run built and what went into it, for a later promotion. Apart
 * from the run's row, which is listed and polled everywhere.
 */
export const deploymentImages = pgTable("deployment_images", {
  deploymentId: uuid("deployment_id")
    .primaryKey()
    .references(() => deployments.id, { onDelete: "cascade" }),
  record: jsonb("record").$type<DeploymentBuildRecord>().notNull(),
});

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
});

/** One capture of a deployment's public page, taken by apps/browser after it went healthy. */
export const deployDeploymentScreenshots = pgTable(
  "deploy_deployment_screenshots",
  {
    deploymentId: uuid("deployment_id")
      .primaryKey()
      .references(() => deployments.id, { onDelete: "cascade" }),
    contentType: varchar("content_type", { length: 64 }).notNull(),
    bytes: bytea("bytes").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

/** The favicon a site's production page links, one per target, replaced on every successful fetch. */
export const deploySiteIcons = pgTable("deploy_site_icons", {
  targetId: uuid("target_id")
    .primaryKey()
    .references(() => deployTargets.id, { onDelete: "cascade" }),
  contentType: varchar("content_type", { length: 64 }).notNull(),
  bytes: bytea("bytes").notNull(),
  sourceUrl: text("source_url").notNull(),
  hash: varchar("hash", { length: 64 }).notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Every part the Forge host has ever reported, one row per (kind, key).
 * `value` is the stable identity-bearing fields only, so a row changes when a
 * part is swapped or reflashed and not when a temperature moves.
 */
export const forgeHardwareInventory = pgTable(
  "forge_hardware_inventory",
  {
    kind: varchar("kind", {
      length: 8,
      enum: FORGE_HARDWARE_COMPONENT_KINDS,
    }).notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    value: jsonb("value")
      .$type<ForgeHardwareComponentValue>()
      .notNull()
      .default({}),
  },
  (table) => [primaryKey({ columns: [table.kind, table.key] })],
);

export const forgeHardwareEvents = pgTable(
  "forge_hardware_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    kind: varchar("kind", {
      length: 8,
      enum: FORGE_HARDWARE_EVENT_KINDS,
    }).notNull(),
    componentKind: varchar("component_kind", {
      length: 8,
      enum: FORGE_HARDWARE_COMPONENT_KINDS,
    }).notNull(),
    componentKey: text("component_key").notNull(),
    label: text("label").notNull(),
    detail: text("detail").notNull(),
  },
  (table) => [index("forge_hardware_events_at_idx").on(table.at)],
);

/**
 * Server-side authority for preview share links. The signed URL carries this
 * row's id, but possession is useful only while the grant still exists and has
 * not expired or been revoked.
 */
export const previewShareGrants = pgTable(
  "preview_share_grants",
  {
    id: uuid("id").primaryKey(),
    deploymentId: uuid("deployment_id")
      .notNull()
      .references(() => deployments.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("preview_share_grants_deployment_idx").on(table.deploymentId),
    index("preview_share_grants_expires_at_idx").on(table.expiresAt),
  ],
);

/**
 * One table, not two: a binding is an env var whose value the platform owns
 * rather than one that was typed. The check constraint is what keeps the three
 * shapes from drifting into each other, which is the failure this design would
 * otherwise invite.
 */
export const deployEnvVars = pgTable(
  "deploy_env_vars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id")
      .notNull()
      .references(() => deployTargets.id, { onDelete: "cascade" }),
    key: varchar("key", { length: 255 }).notNull(),
    source: deployEnvSourceEnum("source").notNull().default("literal"),
    encryptedValue: text("encrypted_value"),
    valueIv: text("value_iv"),
    valueAuthTag: text("value_auth_tag"),
    reference: varchar("reference", { length: 255 }),
    template: text("template"),
    scope: deployEnvScopeEnum("scope").notNull().default("all"),
    /** Which environment, for `scope = 'environment'`. Null for every other. */
    environmentId: uuid("environment_id").references(
      () => deployEnvironments.id,
      { onDelete: "cascade" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Coalesced rather than indexed raw, because a null environment id is the
    // normal case — every non-environment row has one — and Postgres treats
    // nulls as distinct in a unique index. Left bare, this would stop
    // constraining the very rows it existed for: two `production` copies of the
    // same key would both be accepted.
    uniqueIndex("deploy_env_vars_target_key_scope_key").on(
      table.targetId,
      table.key,
      table.scope,
      sql`coalesce(${table.environmentId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    check(
      "deploy_env_vars_source_shape",
      sql`
    (source = 'literal'  AND encrypted_value IS NOT NULL AND reference IS NULL AND template IS NULL) OR
    (source = 'binding'  AND reference       IS NOT NULL AND encrypted_value IS NULL AND template IS NULL) OR
    (source = 'template' AND template        IS NOT NULL AND encrypted_value IS NULL AND reference IS NULL)
  `,
    ),
    check(
      "deploy_env_vars_environment_shape",
      sql`(scope::text = 'environment') = (environment_id IS NOT NULL)`,
    ),
  ],
);

/**
 * The primary domain is the row with `isPrimary`, enforced one-per-target by
 * the partial unique index — there is no `productionHostname` column on the
 * target. Deployments keep their own ephemeral `hostname`; those are
 * per-deployment and never appear here.
 */
export const deployDomains = pgTable(
  "deploy_domains",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id")
      .notNull()
      .references(() => deployTargets.id, { onDelete: "cascade" }),
    hostname: varchar("hostname", { length: 255 }).notNull().unique(),
    mode: deployDomainModeEnum("mode").notNull(),
    /**
     * `manual` by default so anything this column does not know about is treated
     * as the owner's, which is the safe way to be wrong: a generated row misread
     * as manual survives, a manual row misread as generated gets retired.
     */
    origin: deployDomainOriginEnum("origin").notNull().default("manual"),
    isPrimary: boolean("is_primary").notNull().default(false),
    /**
     * Primary was asked for while the row could not serve yet. The role moves
     * to it, clearing the previous primary in the same transaction, the moment
     * it goes active.
     */
    promoteOnActive: boolean("promote_on_active").notNull().default(false),
    /**
     * Null serves the deployment. A hostname here is an explicit per-domain
     * redirect choice; `isPrimary` only selects the URL shown for the target
     * and no longer makes every sibling redirect implicitly.
     */
    redirectTo: varchar("redirect_to", { length: 255 }),
    zoneId: varchar("zone_id", { length: 64 }),
    dnsRecordId: varchar("dns_record_id", { length: 64 }),
    customHostnameId: varchar("custom_hostname_id", { length: 64 }),
    /** Null for managed-zone records; existing custom hostnames default to HTTP. */
    sslValidationMethod: customHostnameSslMethodEnum("ssl_validation_method"),
    status: deployDomainStatusEnum("status").notNull().default("pending"),
    verification: jsonb("verification").$type<DomainVerificationRecords>(),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    /**
     * Set when a rename supersedes this row. It keeps serving until the GC pass
     * finishes the job a grace period later, so links that already exist do not
     * break the moment the new name goes primary.
     */
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("deploy_domains_primary_per_target")
      .on(table.targetId)
      .where(sql`is_primary`),
    index("deploy_domains_target_idx").on(table.targetId),
  ],
);

/**
 * What the GitHub App is installed on. Written entirely from `installation` and
 * `installation_repositories` webhooks, so nobody configures a repository by
 * hand — installing the App is the setup step. A target references an
 * installation by id rather than by row so an uninstall cannot cascade a
 * deploy target away.
 */
export const deployGithubInstallations = pgTable(
  "deploy_github_installations",
  {
    installationId: bigint("installation_id", { mode: "number" }).primaryKey(),
    accountLogin: varchar("account_login", { length: 128 }).notNull(),
    accountType: varchar("account_type", { length: 32 }).notNull(),
    repositorySelection: varchar("repository_selection", {
      length: 16,
    }).notNull(),
    repositories: jsonb("repositories")
      .$type<{ owner: string; name: string }[]>()
      .notNull()
      .default([]),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

/**
 * Rows a scan did not observe. A row must be missed by two consecutive complete
 * generations before it is reaped, so a single bad scan cannot delete the
 * projection.
 */
export const namespaceReapCandidates = pgTable(
  "namespace_reap_candidates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entryId: uuid("entry_id").notNull().unique(),
    kind: varchar("kind", { length: 16 }).notNull(),
    relativePath: text("relative_path").notNull(),
    firstMissedGeneration: bigint("first_missed_generation", {
      mode: "number",
    }).notNull(),
    lastMissedGeneration: bigint("last_missed_generation", {
      mode: "number",
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("namespace_reap_candidates_entry_idx").on(table.entryId)],
);

export type ProjectDatabase = InferSelectModel<typeof projectDatabases>;
export type NewProjectDatabase = InferInsertModel<typeof projectDatabases>;
export type Folder = InferSelectModel<typeof folders>;
export type NewFolder = InferInsertModel<typeof folders>;
export type StorageFile = InferSelectModel<typeof files>;

/**
 * A share link with state: revocable, countable, optionally password-locked.
 *
 * The token itself is never stored — only its SHA-256 — so a database read
 * cannot mint a working link. Legacy HMAC tokens (`fileId.expiresAt.sig`)
 * keep verifying without a row here; they cannot be listed or revoked, and
 * the Shared links page says so.
 */
export const storageShares = pgTable(
  "storage_shares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: shareKindEnum("kind").notNull(),
    targetId: uuid("target_id").notNull(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    /** The target's name when the link was made; the list re-resolves it. */
    label: varchar("label", { length: 255 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    passwordHash: text("password_hash"),
    allowDownload: boolean("allow_download").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
    accessCount: integer("access_count").notNull().default(0),
  },
  (table) => [
    index("storage_shares_owner_id_idx").on(table.ownerId),
    index("storage_shares_target_idx").on(table.kind, table.targetId),
  ],
);

export type StorageShare = InferSelectModel<typeof storageShares>;
export type NewStorageShare = InferInsertModel<typeof storageShares>;
export type NewStorageFile = InferInsertModel<typeof files>;
export type TusUpload = InferSelectModel<typeof tusUploads>;
export type NewTusUpload = InferInsertModel<typeof tusUploads>;
export type ScheduledTask = InferSelectModel<typeof scheduledTasks>;
export type NewScheduledTask = InferInsertModel<typeof scheduledTasks>;
export type TaskRun = InferSelectModel<typeof taskRuns>;
export type NewTaskRun = InferInsertModel<typeof taskRuns>;
export type MetricsSample = InferSelectModel<typeof metricsSamples>;
export type NewMetricsSample = InferInsertModel<typeof metricsSamples>;
export type ActivityLogEntry = InferSelectModel<typeof activityLog>;
export type NewActivityLogEntry = InferInsertModel<typeof activityLog>;
export type NotificationEvent = InferSelectModel<typeof notificationEvents>;
export type NewNotificationEvent = InferInsertModel<typeof notificationEvents>;
export type NotificationPreferenceRow = InferSelectModel<
  typeof notificationPreferences
>;
export type PlatformAccessTokenRow = InferSelectModel<
  typeof platformAccessTokens
>;

export type NamespaceScan = InferSelectModel<typeof namespaceScans>;
export type NewNamespaceScan = InferInsertModel<typeof namespaceScans>;
export type NamespaceProjectionState = InferSelectModel<
  typeof namespaceProjectionState
>;
export type NamespaceProjectionError = InferSelectModel<
  typeof namespaceProjectionErrors
>;
export type NamespaceReapCandidate = InferSelectModel<
  typeof namespaceReapCandidates
>;

export const deployTargetsRelations = relations(
  deployTargets,
  ({ many, one }) => ({
    project: one(projects, {
      fields: [deployTargets.projectId],
      references: [projects.id],
    }),
    deployments: many(deployments),
    envVars: many(deployEnvVars),
    domains: many(deployDomains),
    environments: many(deployEnvironments),
    branchRules: many(deployBranchRules),
  }),
);

export const deployEnvironmentsRelations = relations(
  deployEnvironments,
  ({ many, one }) => ({
    target: one(deployTargets, {
      fields: [deployEnvironments.targetId],
      references: [deployTargets.id],
    }),
    deployments: many(deployments),
    branchRules: many(deployBranchRules),
    envVars: many(deployEnvVars),
    resourceConnections: many(resourceConnections),
  }),
);

export const deployBranchRulesRelations = relations(
  deployBranchRules,
  ({ one }) => ({
    target: one(deployTargets, {
      fields: [deployBranchRules.targetId],
      references: [deployTargets.id],
    }),
    environment: one(deployEnvironments, {
      fields: [deployBranchRules.environmentId],
      references: [deployEnvironments.id],
    }),
  }),
);

export const deploymentsRelations = relations(deployments, ({ one }) => ({
  target: one(deployTargets, {
    fields: [deployments.targetId],
    references: [deployTargets.id],
  }),
  environment: one(deployEnvironments, {
    fields: [deployments.environmentId],
    references: [deployEnvironments.id],
  }),
}));

export const deployEnvVarsRelations = relations(deployEnvVars, ({ one }) => ({
  target: one(deployTargets, {
    fields: [deployEnvVars.targetId],
    references: [deployTargets.id],
  }),
  environment: one(deployEnvironments, {
    fields: [deployEnvVars.environmentId],
    references: [deployEnvironments.id],
  }),
}));

export const deployDomainsRelations = relations(deployDomains, ({ one }) => ({
  target: one(deployTargets, {
    fields: [deployDomains.targetId],
    references: [deployTargets.id],
  }),
}));

export type DeployTargetRow = InferSelectModel<typeof deployTargets>;
export type NewDeployTargetRow = InferInsertModel<typeof deployTargets>;
export type DeployEnvironmentRow = InferSelectModel<typeof deployEnvironments>;
export type NewDeployEnvironmentRow = InferInsertModel<
  typeof deployEnvironments
>;
export type DeployBranchRuleRow = InferSelectModel<typeof deployBranchRules>;
export type NewDeployBranchRuleRow = InferInsertModel<typeof deployBranchRules>;
export type DeploymentRow = InferSelectModel<typeof deployments>;
export type NewDeploymentRow = InferInsertModel<typeof deployments>;
export type PreviewShareGrantRow = InferSelectModel<typeof previewShareGrants>;
export type DeployEnvVarRow = InferSelectModel<typeof deployEnvVars>;
export type NewDeployEnvVarRow = InferInsertModel<typeof deployEnvVars>;
export type DeployDomainRow = InferSelectModel<typeof deployDomains>;
export type NewDeployDomainRow = InferInsertModel<typeof deployDomains>;
export type DeployGithubInstallationRow = InferSelectModel<
  typeof deployGithubInstallations
>;
export type NewDeployGithubInstallationRow = InferInsertModel<
  typeof deployGithubInstallations
>;

export * from "./auth-schema";
export * from "./platform-schema";
export * from "./tenant-schema";
