PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_user_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`auto_search_enabled` integer DEFAULT true NOT NULL,
	`auto_download_enabled` integer DEFAULT false NOT NULL,
	`notification_preferences` text,
	`search_interval_hours` integer DEFAULT 6 NOT NULL,
	`igdb_rate_limit_per_second` integer DEFAULT 3 NOT NULL,
	`download_rules` text,
	`last_auto_search` integer,
	`xrel_scene_releases` integer DEFAULT true NOT NULL,
	`xrel_p2p_releases` integer DEFAULT false NOT NULL,
	`auto_search_unreleased` integer DEFAULT false NOT NULL,
	`upgrade_policy` text DEFAULT 'notify' NOT NULL,
	`steam_sync_failures` integer DEFAULT 0 NOT NULL,
	`steam_sync_enabled` integer DEFAULT false NOT NULL,
	`steam_sync_interval_hours` integer DEFAULT 24 NOT NULL,
	`last_steam_sync` integer,
	`preferred_release_groups` text,
	`filter_by_preferred_groups` integer DEFAULT false NOT NULL,
	`release_name_blacklist` text,
	`preferred_platform` text,
	`hide_adult_content` integer DEFAULT true NOT NULL,
	`hide_age_restricted_content` integer DEFAULT true NOT NULL,
	`hide_shelved_by_default` integer DEFAULT true NOT NULL,
	`hide_owned_in_has_results` integer DEFAULT true NOT NULL,
	`enable_post_processing` integer DEFAULT false NOT NULL,
	`auto_unpack` integer DEFAULT false NOT NULL,
	`rename_pattern` text DEFAULT '{Platform}/{Title} ({Region})' NOT NULL,
	`overwrite_existing` integer DEFAULT false NOT NULL,
	`transfer_mode` text DEFAULT 'hardlink' NOT NULL,
	`import_platform_ids` text DEFAULT '[]',
	`ignored_extensions` text DEFAULT '[]',
	`min_file_size` integer DEFAULT 0 NOT NULL,
	`library_root` text DEFAULT '/data' NOT NULL,
	`auto_delete_after_import` integer DEFAULT false NOT NULL,
	`sort_extras` integer DEFAULT false NOT NULL,
	`upgrade_replace_mode` text DEFAULT 'off' NOT NULL,
	`folder_for_single_files` integer DEFAULT true NOT NULL,
	`addon_subfolders` integer DEFAULT false NOT NULL,
	`telemetry_enabled` integer DEFAULT false NOT NULL,
	`quests_enabled` integer DEFAULT true NOT NULL,
	`updated_at` integer DEFAULT (strftime('%s', 'now') * 1000),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_user_settings`("id", "user_id", "auto_search_enabled", "auto_download_enabled", "notification_preferences", "search_interval_hours", "igdb_rate_limit_per_second", "download_rules", "last_auto_search", "xrel_scene_releases", "xrel_p2p_releases", "auto_search_unreleased", "upgrade_policy", "steam_sync_failures", "steam_sync_enabled", "steam_sync_interval_hours", "last_steam_sync", "preferred_release_groups", "filter_by_preferred_groups", "release_name_blacklist", "preferred_platform", "hide_adult_content", "hide_age_restricted_content", "hide_shelved_by_default", "hide_owned_in_has_results", "enable_post_processing", "auto_unpack", "rename_pattern", "overwrite_existing", "transfer_mode", "import_platform_ids", "ignored_extensions", "min_file_size", "library_root", "auto_delete_after_import", "sort_extras", "upgrade_replace_mode", "folder_for_single_files", "addon_subfolders", "telemetry_enabled", "quests_enabled", "updated_at") SELECT "id", "user_id", "auto_search_enabled", "auto_download_enabled", "notification_preferences", "search_interval_hours", "igdb_rate_limit_per_second", "download_rules", "last_auto_search", "xrel_scene_releases", "xrel_p2p_releases", "auto_search_unreleased", "upgrade_policy", "steam_sync_failures", "steam_sync_enabled", "steam_sync_interval_hours", "last_steam_sync", "preferred_release_groups", "filter_by_preferred_groups", "release_name_blacklist", "preferred_platform", "hide_adult_content", "hide_age_restricted_content", "hide_shelved_by_default", "hide_owned_in_has_results", "enable_post_processing", "auto_unpack", "rename_pattern", "overwrite_existing", "transfer_mode", "import_platform_ids", "ignored_extensions", "min_file_size", "library_root", "auto_delete_after_import", "sort_extras", "upgrade_replace_mode", "folder_for_single_files", "addon_subfolders", "telemetry_enabled", "quests_enabled", "updated_at" FROM `user_settings`;--> statement-breakpoint
DROP TABLE `user_settings`;--> statement-breakpoint
ALTER TABLE `__new_user_settings` RENAME TO `user_settings`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `user_settings_user_id_unique` ON `user_settings` (`user_id`);
--> statement-breakpoint
-- Existing installs relied on the implicit platform folder: make it explicit so their paths do not change.
-- A pattern the old rules rejected (empty, or with a slash) was rendered as the title in the platform folder: that is the new default.
-- Rows that already start with {Platform}/ are left alone, so running this again changes nothing.
UPDATE `user_settings` SET `rename_pattern` = CASE
  WHEN trim(`rename_pattern`) = '' OR instr(`rename_pattern`, '/') > 0 OR instr(`rename_pattern`, '\') > 0 THEN '{Platform}/{Title} ({Region})'
  ELSE '{Platform}/' || `rename_pattern`
END
WHERE lower(substr(`rename_pattern`, 1, 11)) <> '{platform}/';
