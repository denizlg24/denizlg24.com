CREATE TABLE "kv_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vault_id" uuid NOT NULL,
	"resource_id" uuid NOT NULL,
	"name" varchar(127) NOT NULL,
	"algorithm" varchar(16) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"sealed_key" text NOT NULL,
	"public_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kv_keys_resource_id_key" UNIQUE("resource_id")
);
--> statement-breakpoint
CREATE TABLE "kv_secret_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"secret_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"ciphertext" text NOT NULL,
	"wrapped_data_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" varchar(16) DEFAULT 'system' NOT NULL,
	CONSTRAINT "kv_secret_versions_version_positive" CHECK ("kv_secret_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "kv_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vault_id" uuid NOT NULL,
	"resource_id" uuid NOT NULL,
	"name" varchar(127) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"content_type" varchar(255),
	"not_before" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"current_version" integer,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kv_secrets_resource_id_key" UNIQUE("resource_id")
);
--> statement-breakpoint
CREATE TABLE "kv_vaults" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"name" varchar(63) NOT NULL,
	"wrapping_key_id" varchar(32) NOT NULL,
	"wrapped_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rewrapped_at" timestamp with time zone,
	CONSTRAINT "kv_vaults_resource_id_key" UNIQUE("resource_id")
);
--> statement-breakpoint
ALTER TABLE "deploy_targets" ADD COLUMN "settings_source" varchar(16) DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE "kv_keys" ADD CONSTRAINT "kv_keys_vault_id_kv_vaults_id_fk" FOREIGN KEY ("vault_id") REFERENCES "public"."kv_vaults"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kv_keys" ADD CONSTRAINT "kv_keys_resource_id_rm_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."rm_resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kv_secret_versions" ADD CONSTRAINT "kv_secret_versions_secret_id_kv_secrets_id_fk" FOREIGN KEY ("secret_id") REFERENCES "public"."kv_secrets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kv_secrets" ADD CONSTRAINT "kv_secrets_vault_id_kv_vaults_id_fk" FOREIGN KEY ("vault_id") REFERENCES "public"."kv_vaults"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kv_secrets" ADD CONSTRAINT "kv_secrets_resource_id_rm_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."rm_resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kv_vaults" ADD CONSTRAINT "kv_vaults_resource_id_rm_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."rm_resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kv_keys_vault_name_key" ON "kv_keys" USING btree ("vault_id","name");--> statement-breakpoint
CREATE INDEX "kv_keys_vault_id_idx" ON "kv_keys" USING btree ("vault_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kv_secret_versions_secret_version_key" ON "kv_secret_versions" USING btree ("secret_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "kv_secrets_vault_name_key" ON "kv_secrets" USING btree ("vault_id","name") WHERE "kv_secrets"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "kv_secrets_vault_id_idx" ON "kv_secrets" USING btree ("vault_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kv_vaults_name_key" ON "kv_vaults" USING btree ("name");--> statement-breakpoint
CREATE INDEX "kv_vaults_wrapping_key_id_idx" ON "kv_vaults" USING btree ("wrapping_key_id");