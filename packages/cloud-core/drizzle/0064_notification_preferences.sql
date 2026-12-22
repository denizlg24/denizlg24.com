ALTER TYPE "public"."notification_type" ADD VALUE 'deployment_failed' BEFORE 'test';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'production_deployed' BEFORE 'test';--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"type" "notification_type" NOT NULL,
	"channel" varchar(16) NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_type_channel_pk" PRIMARY KEY("type","channel")
);
