CREATE TABLE "wingman"."assertion_ids" (
	"issuer" text NOT NULL,
	"jti" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	PRIMARY KEY ("issuer", "jti")
);--> statement-breakpoint
CREATE INDEX "assertion_ids_expires" ON "wingman"."assertion_ids" ("expires_at");--> statement-breakpoint
CREATE TABLE "wingman"."sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token_hash" char(64) NOT NULL UNIQUE,
	"tenant_id" uuid NOT NULL REFERENCES "wingman"."tenants"("id"),
	"user_ref" text NOT NULL,
	"roles" jsonb NOT NULL,
	"assertion_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
