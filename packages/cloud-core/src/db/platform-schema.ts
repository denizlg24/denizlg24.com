import { RESOURCE_CONNECTION_SCOPES } from "@repo/schemas/cloud";
import {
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

export type RmResourceGroupRow = InferSelectModel<typeof rmResourceGroups>;
export type NewRmResourceGroupRow = InferInsertModel<typeof rmResourceGroups>;
export type RmResourceRow = InferSelectModel<typeof rmResources>;
export type NewRmResourceRow = InferInsertModel<typeof rmResources>;
export type RmReferenceRow = InferSelectModel<typeof rmReferences>;
export type NewRmReferenceRow = InferInsertModel<typeof rmReferences>;
