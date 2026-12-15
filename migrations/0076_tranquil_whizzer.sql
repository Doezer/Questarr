ALTER TABLE `games` ADD `proton_tier` text;--> statement-breakpoint
ALTER TABLE `games` ADD `deck_status` text;--> statement-breakpoint
ALTER TABLE `games` ADD `linux_compat_checked_at` integer;--> statement-breakpoint
ALTER TABLE `user_settings` ADD `linux_auto_search_policy` text DEFAULT 'off' NOT NULL;