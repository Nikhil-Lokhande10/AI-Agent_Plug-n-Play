CREATE TABLE "wingman"."plan_cache" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "wingman"."tenants"("id"),
	"cache_key" char(64) NOT NULL,
	"source_id" text NOT NULL,
	"layer_version" text NOT NULL,
	"policy_version" text NOT NULL,
	"question" text,
	"planner_output" jsonb NOT NULL,
	"status" text NOT NULL CHECK ("status" IN ('pending', 'approved', 'rejected')),
	"from_run" uuid NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" text,
	UNIQUE ("tenant_id", "cache_key")
);
