ALTER TABLE "deploy_targets" ADD COLUMN "health_timeout_ms" integer DEFAULT 90000 NOT NULL;--> statement-breakpoint
ALTER TABLE "deploy_targets" ADD COLUMN "build_memory_mb" integer;--> statement-breakpoint
ALTER TABLE "deploy_targets" ADD CONSTRAINT "deploy_targets_health_timeout_range" CHECK (health_timeout_ms BETWEEN 5000 AND 600000);--> statement-breakpoint
ALTER TABLE "deploy_targets" ADD CONSTRAINT "deploy_targets_build_memory_range" CHECK (build_memory_mb IS NULL OR build_memory_mb BETWEEN 512 AND 131072);
