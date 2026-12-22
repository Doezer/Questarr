CREATE TABLE `hardware_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'custom' NOT NULL,
	`preset_key` text,
	`cpu_name` text,
	`gpu_name` text,
	`ram_mb` integer,
	`vram_mb` integer,
	`disk_free_mb` integer,
	`os` text,
	`is_default_filter` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (strftime('%s', 'now') * 1000),
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `hardware_profiles_user_idx` ON `hardware_profiles` (`user_id`);