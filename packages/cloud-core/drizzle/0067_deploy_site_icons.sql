CREATE TABLE "deploy_site_icons" (
	"target_id" uuid PRIMARY KEY NOT NULL,
	"content_type" varchar(64) NOT NULL,
	"bytes" "bytea" NOT NULL,
	"source_url" text NOT NULL,
	"hash" varchar(64) NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deploy_site_icons" ADD CONSTRAINT "deploy_site_icons_target_id_deploy_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."deploy_targets"("id") ON DELETE cascade ON UPDATE no action;
