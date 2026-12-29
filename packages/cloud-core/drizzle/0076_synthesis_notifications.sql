ALTER TYPE "public"."notification_type" ADD VALUE 'synthesis_finished' BEFORE 'test';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'synthesis_failed' BEFORE 'test';