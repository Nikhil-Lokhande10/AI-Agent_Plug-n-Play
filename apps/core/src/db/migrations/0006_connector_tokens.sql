CREATE TABLE "wingman"."connector_tokens" (
	"tenant_id" uuid NOT NULL REFERENCES "wingman"."tenants"("id"),
	"user_ref" text NOT NULL,
	"connector" text NOT NULL,
	"sealed" text NOT NULL,
	"key_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	PRIMARY KEY ("tenant_id", "user_ref", "connector")
);
