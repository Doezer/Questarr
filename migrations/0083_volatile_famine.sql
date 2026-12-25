CREATE TABLE `game_soundtrack_tracks` (
	`game_id` text NOT NULL,
	`path` text NOT NULL,
	`size` integer NOT NULL,
	`modified_at` integer NOT NULL,
	`title` text,
	`artist` text,
	`album` text,
	`disc_no` integer,
	`track_no` integer,
	FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `game_soundtrack_tracks_game_path_idx` ON `game_soundtrack_tracks` (`game_id`,`path`);