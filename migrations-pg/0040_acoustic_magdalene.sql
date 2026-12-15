ALTER TABLE "games" ADD COLUMN "proton_tier" text;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "deck_status" text;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "linux_compat_checked_at" bigint;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "linux_auto_search_policy" text DEFAULT 'off' NOT NULL;