ALTER TABLE "planned_sessions" ADD COLUMN "reminder_minutes" integer DEFAULT 60;--> statement-breakpoint
ALTER TABLE "planned_sessions" ADD COLUMN "reminder_sent_at" bigint;