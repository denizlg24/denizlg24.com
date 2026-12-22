CREATE TABLE "forge_hardware_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" varchar(8) NOT NULL,
	"component_kind" varchar(8) NOT NULL,
	"component_key" text NOT NULL,
	"label" text NOT NULL,
	"detail" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forge_hardware_inventory" (
	"kind" varchar(8) NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"value" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "forge_hardware_inventory_kind_key_pk" PRIMARY KEY("kind","key")
);
--> statement-breakpoint
CREATE INDEX "forge_hardware_events_at_idx" ON "forge_hardware_events" USING btree ("at");