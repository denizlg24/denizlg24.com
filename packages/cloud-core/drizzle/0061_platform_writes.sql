ALTER TYPE "public"."rm_operation_status" ADD VALUE 'Accepted' BEFORE 'Running';--> statement-breakpoint
CREATE TABLE "rm_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"caller" varchar(16) DEFAULT 'system' NOT NULL,
	"action" varchar(96) NOT NULL,
	"resource_id" text,
	"group_name" varchar(63),
	"before_etag" integer,
	"after_etag" integer,
	"operation_id" uuid
);
--> statement-breakpoint
ALTER TABLE "rm_operations" ADD COLUMN "group_name" varchar(63);--> statement-breakpoint
CREATE INDEX "rm_activity_group_ts_idx" ON "rm_activity" USING btree ("group_name","ts");--> statement-breakpoint
CREATE INDEX "rm_activity_resource_ts_idx" ON "rm_activity" USING btree ("resource_id","ts");--> statement-breakpoint
CREATE INDEX "rm_operations_group_started_idx" ON "rm_operations" USING btree ("group_name","started_at");