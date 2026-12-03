CREATE TYPE "public"."rm_lock_level" AS ENUM('CanNotDelete', 'ReadOnly');--> statement-breakpoint
CREATE TYPE "public"."rm_operation_status" AS ENUM('Running', 'Succeeded', 'Failed', 'Canceled');--> statement-breakpoint
CREATE TYPE "public"."rm_principal_type" AS ENUM('user', 'servicePrincipal', 'managedIdentity');--> statement-breakpoint
CREATE TYPE "public"."rm_provisioning_state" AS ENUM('Creating', 'Updating', 'Deleting', 'Succeeded', 'Failed');--> statement-breakpoint
CREATE TYPE "public"."rm_reference_kind" AS ENUM('connection', 'setting');--> statement-breakpoint
CREATE TYPE "public"."rm_reference_scope" AS ENUM('production', 'preview', 'both', 'environment');--> statement-breakpoint
CREATE TYPE "public"."rm_role" AS ENUM('Owner', 'Contributor', 'Reader', 'Vault Secrets User');--> statement-breakpoint
CREATE TABLE "rm_locks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_group_id" uuid,
	"scope_resource_id" uuid,
	"level" "rm_lock_level" NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" varchar(16) DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" varchar(16) DEFAULT 'system' NOT NULL,
	CONSTRAINT "rm_locks_one_scope" CHECK (("rm_locks"."scope_group_id" IS NULL) <> ("rm_locks"."scope_resource_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "rm_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target" text NOT NULL,
	"action" varchar(64) NOT NULL,
	"status" "rm_operation_status" DEFAULT 'Running' NOT NULL,
	"caller" varchar(16) DEFAULT 'system' NOT NULL,
	"error" jsonb,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "rm_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_resource_id" uuid NOT NULL,
	"to_resource_id" uuid NOT NULL,
	"kind" "rm_reference_kind" NOT NULL,
	"env_prefix" varchar(48) DEFAULT '' NOT NULL,
	"scope" "rm_reference_scope" DEFAULT 'both' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" varchar(16) DEFAULT 'system' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rm_resource_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(63) NOT NULL,
	"location" varchar(32) DEFAULT 'forge' NOT NULL,
	"tags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"provisioning_state" "rm_provisioning_state" DEFAULT 'Succeeded' NOT NULL,
	"etag" integer DEFAULT 1 NOT NULL,
	"managed_by" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" varchar(16) DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" varchar(16) DEFAULT 'system' NOT NULL,
	CONSTRAINT "rm_resource_groups_name_shape" CHECK ("rm_resource_groups"."name" ~ '^[a-z][a-z0-9-]{1,62}$')
);
--> statement-breakpoint
CREATE TABLE "rm_resources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"type" varchar(96) NOT NULL,
	"name" varchar(255) NOT NULL,
	"parent_id" uuid,
	"physical_name" varchar(255),
	"properties" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"provisioning_state" "rm_provisioning_state" DEFAULT 'Succeeded' NOT NULL,
	"provisioning_error" jsonb,
	"etag" integer DEFAULT 1 NOT NULL,
	"managed_by" text,
	"backing_type" varchar(48),
	"backing_id" text,
	"deleted_at" timestamp with time zone,
	"scheduled_purge_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" varchar(16) DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" varchar(16) DEFAULT 'system' NOT NULL,
	CONSTRAINT "rm_resources_top_level_name_shape" CHECK ("rm_resources"."parent_id" IS NOT NULL OR "rm_resources"."name" ~ '^[a-z][a-z0-9-]{1,62}$'),
	CONSTRAINT "rm_resources_backing_shape" CHECK (("rm_resources"."backing_type" IS NULL) = ("rm_resources"."backing_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "rm_role_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_group_id" uuid,
	"scope_resource_id" uuid,
	"role" "rm_role" NOT NULL,
	"principal_type" "rm_principal_type" NOT NULL,
	"principal_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" varchar(16) DEFAULT 'system' NOT NULL,
	"last_modified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_modified_by" varchar(16) DEFAULT 'system' NOT NULL,
	CONSTRAINT "rm_role_assignments_one_scope" CHECK (("rm_role_assignments"."scope_group_id" IS NULL) <> ("rm_role_assignments"."scope_resource_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "rm_locks" ADD CONSTRAINT "rm_locks_scope_group_id_rm_resource_groups_id_fk" FOREIGN KEY ("scope_group_id") REFERENCES "public"."rm_resource_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rm_locks" ADD CONSTRAINT "rm_locks_scope_resource_id_rm_resources_id_fk" FOREIGN KEY ("scope_resource_id") REFERENCES "public"."rm_resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rm_references" ADD CONSTRAINT "rm_references_from_resource_id_rm_resources_id_fk" FOREIGN KEY ("from_resource_id") REFERENCES "public"."rm_resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rm_references" ADD CONSTRAINT "rm_references_to_resource_id_rm_resources_id_fk" FOREIGN KEY ("to_resource_id") REFERENCES "public"."rm_resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rm_resources" ADD CONSTRAINT "rm_resources_group_id_rm_resource_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."rm_resource_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rm_resources" ADD CONSTRAINT "rm_resources_parent_id_rm_resources_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."rm_resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rm_role_assignments" ADD CONSTRAINT "rm_role_assignments_scope_group_id_rm_resource_groups_id_fk" FOREIGN KEY ("scope_group_id") REFERENCES "public"."rm_resource_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rm_role_assignments" ADD CONSTRAINT "rm_role_assignments_scope_resource_id_rm_resources_id_fk" FOREIGN KEY ("scope_resource_id") REFERENCES "public"."rm_resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rm_locks_group_level_key" ON "rm_locks" USING btree ("scope_group_id","level") WHERE "rm_locks"."scope_group_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rm_locks_resource_level_key" ON "rm_locks" USING btree ("scope_resource_id","level") WHERE "rm_locks"."scope_resource_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "rm_operations_status_started_idx" ON "rm_operations" USING btree ("status","started_at");--> statement-breakpoint
CREATE INDEX "rm_operations_target_idx" ON "rm_operations" USING btree ("target");--> statement-breakpoint
CREATE UNIQUE INDEX "rm_references_edge_key" ON "rm_references" USING btree ("from_resource_id","to_resource_id","kind","env_prefix","scope");--> statement-breakpoint
CREATE INDEX "rm_references_to_idx" ON "rm_references" USING btree ("to_resource_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rm_resource_groups_name_key" ON "rm_resource_groups" USING btree ("name") WHERE "rm_resource_groups"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rm_resources_group_type_name_key" ON "rm_resources" USING btree ("group_id","type","name") WHERE "rm_resources"."parent_id" IS NULL AND "rm_resources"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rm_resources_parent_type_name_key" ON "rm_resources" USING btree ("parent_id","type","name") WHERE "rm_resources"."parent_id" IS NOT NULL AND "rm_resources"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rm_resources_backing_key" ON "rm_resources" USING btree ("backing_type","backing_id") WHERE "rm_resources"."backing_type" IS NOT NULL AND "rm_resources"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "rm_resources_group_id_idx" ON "rm_resources" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "rm_resources_type_idx" ON "rm_resources" USING btree ("type");--> statement-breakpoint
CREATE INDEX "rm_resources_parent_id_idx" ON "rm_resources" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rm_role_assignments_group_key" ON "rm_role_assignments" USING btree ("scope_group_id","role","principal_type","principal_id") WHERE "rm_role_assignments"."scope_group_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rm_role_assignments_resource_key" ON "rm_role_assignments" USING btree ("scope_resource_id","role","principal_type","principal_id") WHERE "rm_role_assignments"."scope_resource_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "rm_role_assignments_principal_idx" ON "rm_role_assignments" USING btree ("principal_type","principal_id");