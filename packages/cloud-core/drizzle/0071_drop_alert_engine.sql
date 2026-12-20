DELETE FROM "scheduled_tasks" WHERE "type"::text = 'alert_evaluation';--> statement-breakpoint
DROP TABLE "alert_rules" CASCADE;--> statement-breakpoint
ALTER TABLE "scheduled_tasks" ALTER COLUMN "type" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."task_type";--> statement-breakpoint
CREATE TYPE "public"."task_type" AS ENUM('backup_postgres', 'backup_mongodb', 'backup_files', 'backup_all', 'restart_container', 'reboot_server', 'tiering_pass', 'metrics_rollup', 'run_command', 'namespace_scan', 'namespace_tiering', 'namespace_checksum', 'forge_gc', 'domain_verification', 'thumbnail_backfill', 'thumbnail_gc', 'forge_recovery_publish', 'forge_reboot');--> statement-breakpoint
ALTER TABLE "scheduled_tasks" ALTER COLUMN "type" SET DATA TYPE "public"."task_type" USING "type"::"public"."task_type";--> statement-breakpoint
DROP TYPE "public"."alert_aggregate";--> statement-breakpoint
DROP TYPE "public"."alert_comparison";--> statement-breakpoint
DROP TYPE "public"."alert_rule_state";--> statement-breakpoint
DROP TYPE "public"."alert_rule_unit";