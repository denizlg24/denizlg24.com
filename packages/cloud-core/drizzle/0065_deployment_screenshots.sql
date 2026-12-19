CREATE TABLE "deploy_deployment_screenshots" (
	"deployment_id" uuid PRIMARY KEY NOT NULL,
	"content_type" varchar(64) NOT NULL,
	"bytes" "bytea" NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deploy_deployment_screenshots" ADD CONSTRAINT "deploy_deployment_screenshots_deployment_id_deployments_id_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."deployments"("id") ON DELETE cascade ON UPDATE no action;