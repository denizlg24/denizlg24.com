CREATE TABLE "platform_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"name" varchar(64) NOT NULL,
	"prefix" varchar(8) NOT NULL,
	"token_hash" char(64) NOT NULL,
	"scope" varchar(8) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "platform_access_tokens" ADD CONSTRAINT "platform_access_tokens_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_access_tokens_prefix_idx" ON "platform_access_tokens" USING btree ("prefix");--> statement-breakpoint
CREATE INDEX "platform_access_tokens_owner_idx" ON "platform_access_tokens" USING btree ("owner_user_id");