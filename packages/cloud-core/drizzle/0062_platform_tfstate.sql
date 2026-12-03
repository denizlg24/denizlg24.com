CREATE TABLE "tf_state_locks" (
	"workspace" varchar(63) PRIMARY KEY NOT NULL,
	"lock_id" text NOT NULL,
	"info" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tf_state_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace" varchar(63) NOT NULL,
	"version" integer NOT NULL,
	"ciphertext" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" varchar(16) DEFAULT 'terraform' NOT NULL,
	CONSTRAINT "tf_state_versions_version_positive" CHECK ("tf_state_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "tf_state_versions_workspace_version_key" ON "tf_state_versions" USING btree ("workspace","version");