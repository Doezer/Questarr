CREATE TABLE `file_integrity` (
	`game_file_id` text PRIMARY KEY NOT NULL,
	`game_id` text NOT NULL,
	`status` text NOT NULL,
	`source` text NOT NULL,
	`checksum` text,
	`size_bytes` integer,
	`mtime_ms` integer,
	`detail` text,
	`checked_at` integer NOT NULL,
	FOREIGN KEY (`game_file_id`) REFERENCES `game_files`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `file_integrity_game_id_idx` ON `file_integrity` (`game_id`);