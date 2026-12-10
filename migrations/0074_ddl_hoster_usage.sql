CREATE TABLE `ddl_hoster_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`downloader_id` text NOT NULL,
	`hoster` text NOT NULL,
	`day` text NOT NULL,
	`bytes` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`downloader_id`) REFERENCES `downloaders`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ddl_hoster_usage_downloader_idx` ON `ddl_hoster_usage` (`downloader_id`);