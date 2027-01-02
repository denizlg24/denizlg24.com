ALTER TYPE "public"."notification_type" ADD VALUE 'host_job_finished' BEFORE 'test';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'host_job_failed' BEFORE 'test';