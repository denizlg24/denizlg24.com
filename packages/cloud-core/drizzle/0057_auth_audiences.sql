CREATE TABLE "auth_audience" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"access" text NOT NULL,
	"emails" text[] NOT NULL,
	"mfa" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "auth_audience_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "auth_audience_invite" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"audience_id" text NOT NULL,
	"email" text NOT NULL,
	"client_id" text NOT NULL,
	"destination" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_audience_invite_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "auth_audience_invite_client_id_email_unique" UNIQUE("client_id","email")
);
--> statement-breakpoint
ALTER TABLE "auth_tenant" ADD COLUMN "audience_id" text;--> statement-breakpoint
ALTER TABLE "auth_audience_invite" ADD CONSTRAINT "auth_audience_invite_tenant_id_auth_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."auth_tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_audience_invite" ADD CONSTRAINT "auth_audience_invite_audience_id_auth_audience_id_fk" FOREIGN KEY ("audience_id") REFERENCES "public"."auth_audience"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_audience_invite" ADD CONSTRAINT "auth_audience_invite_client_id_auth_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."auth_oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_tenant" ADD CONSTRAINT "auth_tenant_audience_id_auth_audience_id_fk" FOREIGN KEY ("audience_id") REFERENCES "public"."auth_audience"("id") ON DELETE restrict ON UPDATE no action;