ALTER TABLE "wingman"."conversations" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "wingman"."conversations" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wingman"."runs" ADD COLUMN "blocks" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "wingman"."runs" ADD COLUMN "context_before" jsonb;--> statement-breakpoint
ALTER TABLE "wingman"."runs" ADD COLUMN "replaced_by" uuid;--> statement-breakpoint
CREATE TABLE "wingman"."run_feedback" (
	"run_id" uuid PRIMARY KEY NOT NULL REFERENCES "wingman"."runs"("id"),
	"tenant_id" uuid NOT NULL REFERENCES "wingman"."tenants"("id"),
	"user_ref" text NOT NULL,
	"rating" text NOT NULL CHECK ("rating" IN ('up', 'down')),
	"comment" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE INDEX "conversations_owner_updated" ON "wingman"."conversations" ("tenant_id", "user_ref", "updated_at" DESC, "id" DESC) WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "runs_conversation_created" ON "wingman"."runs" ("conversation_id", "created_at");
