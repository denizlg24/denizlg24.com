CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"hash" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"revoked_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"models" text[] DEFAULT '{}'::text[] NOT NULL,
	"capture" text DEFAULT 'full' NOT NULL,
	"priority" integer DEFAULT 50 NOT NULL,
	"requests_per_minute" integer,
	"tokens_per_minute" integer,
	"requests_per_day" integer,
	"tokens_per_day" bigint,
	"tokens_per_month" bigint,
	"max_concurrent" integer,
	"max_input_tokens" integer,
	"max_output_tokens" integer,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dataset_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dataset_id" uuid NOT NULL,
	"messages" jsonb NOT NULL,
	"variables" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expected" text,
	"source_trace_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "datasets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "datasets_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "eval_results" (
	"run_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"trace_id" text,
	"output" text DEFAULT '' NOT NULL,
	"scores" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"comments" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "eval_results_run_id_item_id_pk" PRIMARY KEY("run_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "eval_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"dataset_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"model_revision" integer,
	"prompt_id" uuid,
	"prompt_version" integer,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scorers" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"completed" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "model_revisions" (
	"model_id" text NOT NULL,
	"revision" integer NOT NULL,
	"config" jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"actor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_revisions_model_id_revision_pk" PRIMARY KEY("model_id","revision")
);
--> statement-breakpoint
CREATE TABLE "models" (
	"id" text PRIMARY KEY NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"upstream_url" text NOT NULL,
	"upstream_model" text NOT NULL,
	"upstream_key_env" text,
	"context_window" integer NOT NULL,
	"max_output_tokens" integer,
	"concurrency" integer DEFAULT 1 NOT NULL,
	"max_queue" integer DEFAULT 20 NOT NULL,
	"queue_timeout_ms" integer DEFAULT 600000 NOT NULL,
	"input_price" double precision DEFAULT 0 NOT NULL,
	"cached_input_price" double precision DEFAULT 0 NOT NULL,
	"output_price" double precision DEFAULT 0 NOT NULL,
	"default_params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prompt_versions" (
	"prompt_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"messages" jsonb NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"model_id" text,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_versions_prompt_id_version_pk" PRIMARY KEY("prompt_id","version")
);
--> statement-breakpoint
CREATE TABLE "prompts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"latest_version" integer DEFAULT 1 NOT NULL,
	"production_version" integer,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompts_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "samples" (
	"at" timestamp with time zone NOT NULL,
	"model_id" text NOT NULL,
	"healthy" boolean NOT NULL,
	"running" integer NOT NULL,
	"queued" integer NOT NULL,
	"prompt_tokens_total" bigint,
	"cached_tokens_total" bigint,
	"predicted_tokens_total" bigint,
	"draft_tokens_total" bigint,
	"draft_accepted_total" bigint,
	"gpu_utilization" double precision,
	"gpu_memory_used_mb" double precision,
	"gpu_memory_total_mb" double precision,
	"gpu_temperature" double precision,
	"gpu_power_watts" double precision,
	CONSTRAINT "samples_model_id_at_pk" PRIMARY KEY("model_id","at")
);
--> statement-breakpoint
CREATE TABLE "scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trace_id" text NOT NULL,
	"name" text NOT NULL,
	"value" double precision NOT NULL,
	"comment" text,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"payload_retention_days" integer DEFAULT 90 NOT NULL,
	"trace_retention_days" integer DEFAULT 730 NOT NULL,
	"sample_retention_days" integer DEFAULT 90 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spans" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"trace_id" text NOT NULL,
	"name" text NOT NULL,
	"offset_ms" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trace_payloads" (
	"trace_id" text PRIMARY KEY NOT NULL,
	"request" jsonb NOT NULL,
	"response" jsonb,
	"output_text" text DEFAULT '' NOT NULL,
	"reasoning_text" text DEFAULT '' NOT NULL,
	"tool_calls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "traces" (
	"id" text PRIMARY KEY NOT NULL,
	"key_id" uuid,
	"key_name" text NOT NULL,
	"model_id" text NOT NULL,
	"model_revision" integer,
	"endpoint" text NOT NULL,
	"source" text DEFAULT 'api' NOT NULL,
	"status" text NOT NULL,
	"http_status" integer,
	"error_type" text,
	"error_message" text,
	"stream" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"queue_ms" integer,
	"ttft_ms" integer,
	"duration_ms" integer,
	"prompt_tokens" integer,
	"cached_tokens" integer,
	"completion_tokens" integer,
	"prompt_ms" double precision,
	"predicted_ms" double precision,
	"draft_tokens" integer,
	"draft_accepted" integer,
	"cost" double precision,
	"finish_reason" text,
	"tool_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"params" jsonb,
	"session_id" text,
	"user_id" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"metadata" jsonb,
	"prompt_id" uuid,
	"prompt_version" integer,
	"eval_run_id" uuid,
	"user_agent" text,
	"client_ip" text,
	"input_preview" text DEFAULT '' NOT NULL,
	"output_preview" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_counters" (
	"key_id" uuid NOT NULL,
	"window" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	"tokens" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_counters_key_id_window_window_start_pk" PRIMARY KEY("key_id","window","window_start")
);
--> statement-breakpoint
ALTER TABLE "dataset_items" ADD CONSTRAINT "dataset_items_dataset_id_datasets_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."datasets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_results" ADD CONSTRAINT "eval_results_run_id_eval_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."eval_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_results" ADD CONSTRAINT "eval_results_item_id_dataset_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."dataset_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_dataset_id_datasets_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."datasets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_prompt_id_prompt_version_prompt_versions_prompt_id_version_fk" FOREIGN KEY ("prompt_id","prompt_version") REFERENCES "public"."prompt_versions"("prompt_id","version") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_revisions" ADD CONSTRAINT "model_revisions_model_id_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."models"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_versions" ADD CONSTRAINT "prompt_versions_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_trace_id_traces_id_fk" FOREIGN KEY ("trace_id") REFERENCES "public"."traces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spans" ADD CONSTRAINT "spans_trace_id_traces_id_fk" FOREIGN KEY ("trace_id") REFERENCES "public"."traces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_payloads" ADD CONSTRAINT "trace_payloads_trace_id_traces_id_fk" FOREIGN KEY ("trace_id") REFERENCES "public"."traces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "traces" ADD CONSTRAINT "traces_key_id_api_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_keys"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_key_id_api_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_at_idx" ON "audit_events" USING btree ("at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "dataset_items_dataset_idx" ON "dataset_items" USING btree ("dataset_id","created_at");--> statement-breakpoint
CREATE INDEX "eval_runs_status_idx" ON "eval_runs" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "scores_unique_idx" ON "scores" USING btree ("trace_id","name","source");--> statement-breakpoint
CREATE INDEX "spans_trace_idx" ON "spans" USING btree ("trace_id","offset_ms");--> statement-breakpoint
CREATE INDEX "traces_started_idx" ON "traces" USING btree ("started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "traces_key_idx" ON "traces" USING btree ("key_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "traces_model_idx" ON "traces" USING btree ("model_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "traces_status_idx" ON "traces" USING btree ("status","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "traces_session_idx" ON "traces" USING btree ("session_id","started_at");--> statement-breakpoint
CREATE INDEX "traces_run_idx" ON "traces" USING btree ("eval_run_id");--> statement-breakpoint
CREATE INDEX "usage_counters_window_idx" ON "usage_counters" USING btree ("window","window_start");