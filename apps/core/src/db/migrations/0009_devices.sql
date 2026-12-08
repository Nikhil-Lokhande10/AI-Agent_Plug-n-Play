CREATE TABLE "wingman"."devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "wingman"."tenants"("id"),
	"user_ref" text NOT NULL,
	"name" text NOT NULL,
	"public_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE "wingman"."pairing_codes" (
	"code_hash" char(64) PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "wingman"."tenants"("id"),
	"user_ref" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
