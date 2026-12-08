CREATE TABLE "wingman"."oauth_states" (
	"state_hash" char(64) PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "wingman"."tenants"("id"),
	"user_ref" text NOT NULL,
	"connector" text NOT NULL,
	"verifier_sealed" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
