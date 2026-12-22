ALTER TYPE "public"."notification_type" ADD VALUE 'job_failed' BEFORE 'test';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'job_recovered' BEFORE 'test';--> statement-breakpoint
CREATE TABLE "rm_scheduler_job_states" (
	"resource_id" uuid PRIMARY KEY NOT NULL,
	"last_run_id" text,
	"last_run_at" timestamp with time zone,
	"last_run_status" text,
	"last_run_duration_ms" integer,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"alerting" boolean DEFAULT false NOT NULL,
	"notified_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rm_scheduler_job_states" ADD CONSTRAINT "rm_scheduler_job_states_resource_id_rm_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."rm_resources"("id") ON DELETE cascade ON UPDATE no action;