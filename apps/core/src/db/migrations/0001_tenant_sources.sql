ALTER TABLE "wingman"."tenants" ALTER COLUMN "data_tenant_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "wingman"."tenants" ADD COLUMN "source_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "wingman"."tenants" ADD COLUMN "locale" text DEFAULT '' NOT NULL;