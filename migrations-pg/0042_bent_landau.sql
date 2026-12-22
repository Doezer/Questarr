ALTER TABLE "games" ADD COLUMN "system_requirements" jsonb;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "requirements_checked_at" bigint;