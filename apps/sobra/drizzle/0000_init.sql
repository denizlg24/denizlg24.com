CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"connection_id" uuid,
	"provider_ref" text,
	"identity" text,
	"name" text NOT NULL,
	"currency" text NOT NULL,
	"balance_minor" bigint,
	"balance_at" timestamp with time zone,
	"shared" boolean DEFAULT false NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"backfilled_at" timestamp with time zone,
	"synced_through" date,
	"fetch_day" date,
	"fetches" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"severity" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"href" text NOT NULL,
	"read_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"pushed_severity" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_access" (
	"subject" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"shared_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "budget_categories" (
	"category_id" uuid PRIMARY KEY NOT NULL,
	"budget_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"name" text NOT NULL,
	"limit_minor" bigint NOT NULL,
	"rollover" text DEFAULT 'none' NOT NULL,
	"start_date" date NOT NULL,
	"opening_minor" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'spending' NOT NULL,
	"origin" text DEFAULT 'user' NOT NULL,
	"hint" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"bank" text NOT NULL,
	"country" text NOT NULL,
	"logo_url" text,
	"session" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"access_until" timestamp with time zone,
	"synced_at" timestamp with time zone,
	"next_sync_at" timestamp with time zone DEFAULT now() NOT NULL,
	"syncing_since" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "links" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"bank" text NOT NULL,
	"country" text NOT NULL,
	"logo_url" text,
	"access_until" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "members" (
	"subject" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"timezone" text DEFAULT 'Europe/Lisbon' NOT NULL,
	"month_start" jsonb DEFAULT '{"kind":"day","day":1}'::jsonb NOT NULL,
	"share_left" boolean DEFAULT true NOT NULL,
	"push_budgets" boolean DEFAULT true NOT NULL,
	"push_bills" boolean DEFAULT true NOT NULL,
	"push_banks" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"account_id" uuid NOT NULL,
	"origin" text NOT NULL,
	"state" text NOT NULL,
	"date" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"base_minor" bigint,
	"shop" text NOT NULL,
	"shop_key" text NOT NULL,
	"renamed" boolean DEFAULT false NOT NULL,
	"detail" text NOT NULL,
	"provider_id" text,
	"content_key" text NOT NULL,
	"category_id" uuid,
	"category_source" text,
	"to_check" boolean DEFAULT false NOT NULL,
	"excluded" boolean DEFAULT false NOT NULL,
	"transfer_id" uuid,
	"recurring_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alert_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"severity" integer NOT NULL,
	"outcome" text NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"platform" text NOT NULL,
	"address" text NOT NULL,
	"environment" text,
	"keys" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rates" (
	"date" date NOT NULL,
	"currency" text NOT NULL,
	"per_euro" numeric NOT NULL,
	CONSTRAINT "rates_date_currency_pk" PRIMARY KEY("date","currency")
);
--> statement-breakpoint
CREATE TABLE "recurring" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"name" text NOT NULL,
	"direction" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"priced_on" date,
	"currency" text NOT NULL,
	"cadence" text NOT NULL,
	"anchor_date" date NOT NULL,
	"end_date" date,
	"category_id" uuid,
	"account_id" uuid,
	"shop_key" text,
	"status" text NOT NULL,
	"found" boolean DEFAULT false NOT NULL,
	"salary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shops" (
	"subject" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"category_id" uuid,
	"source" text NOT NULL,
	"confidence" real,
	"unsure" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shops_subject_key_pk" PRIMARY KEY("subject","key")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_access" ADD CONSTRAINT "bank_access_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_categories" ADD CONSTRAINT "budget_categories_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_categories" ADD CONSTRAINT "budget_categories_budget_id_budgets_id_fk" FOREIGN KEY ("budget_id") REFERENCES "public"."budgets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recurring_id_recurring_id_fk" FOREIGN KEY ("recurring_id") REFERENCES "public"."recurring"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring" ADD CONSTRAINT "recurring_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring" ADD CONSTRAINT "recurring_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring" ADD CONSTRAINT "recurring_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_subject_members_subject_fk" FOREIGN KEY ("subject") REFERENCES "public"."members"("subject") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_subject" ON "accounts" USING btree ("subject");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_identity" ON "accounts" USING btree ("subject","identity");--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_key" ON "alerts" USING btree ("subject","key");--> statement-breakpoint
CREATE INDEX "budgets_subject" ON "budgets" USING btree ("subject");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_name" ON "categories" USING btree ("subject",lower("name"));--> statement-breakpoint
CREATE INDEX "connections_subject" ON "connections" USING btree ("subject");--> statement-breakpoint
CREATE INDEX "connections_due" ON "connections" USING btree ("next_sync_at");--> statement-breakpoint
CREATE INDEX "payments_subject_date" ON "payments" USING btree ("subject","date");--> statement-breakpoint
CREATE INDEX "payments_account_date" ON "payments" USING btree ("account_id","date");--> statement-breakpoint
CREATE INDEX "payments_shop" ON "payments" USING btree ("subject","shop_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_content" ON "payments" USING btree ("account_id","content_key");--> statement-breakpoint
CREATE UNIQUE INDEX "push_devices_address" ON "push_devices" USING btree ("address");--> statement-breakpoint
CREATE INDEX "push_devices_subject" ON "push_devices" USING btree ("subject");--> statement-breakpoint
CREATE INDEX "recurring_subject" ON "recurring" USING btree ("subject");