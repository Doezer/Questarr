ALTER TABLE "planned_sessions" ADD COLUMN "reminder_minutes" integer;--> statement-breakpoint
ALTER TABLE "planned_sessions" ADD COLUMN "reminder_sent_at" bigint;