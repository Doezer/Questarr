ALTER TABLE `planned_sessions` ADD `reminder_minutes` integer DEFAULT 60;--> statement-breakpoint
ALTER TABLE `planned_sessions` ADD `reminder_sent_at` integer;