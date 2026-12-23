ALTER TABLE "deploy_targets" ADD COLUMN "production_trigger" varchar(16) DEFAULT 'push' NOT NULL;--> statement-breakpoint
UPDATE "rm_resources" SET "properties" = "properties" || '{"productionTrigger":"push"}'::jsonb WHERE "type" = 'Deniz.Web/sites' AND NOT "properties" ? 'productionTrigger';
