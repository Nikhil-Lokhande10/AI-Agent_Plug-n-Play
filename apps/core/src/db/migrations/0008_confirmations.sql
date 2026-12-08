CREATE TABLE "wingman"."confirmations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "wingman"."tenants"("id"),
	"user_ref" text NOT NULL,
	"conversation_id" uuid NOT NULL REFERENCES "wingman"."conversations"("id"),
	"run_id" uuid NOT NULL,
	"pack" text NOT NULL,
	"tool" text NOT NULL,
	"args" jsonb NOT NULL,
	"args_digest" char(64) NOT NULL,
	"status" text NOT NULL CHECK ("status" IN ('pending', 'approved', 'denied', 'expired')),
	"tainted" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone
);
