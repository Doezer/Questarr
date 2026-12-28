import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, real, uniqueIndex, index } from "drizzle-orm/sqlite-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import type { FormatSpec, ReleaseProfile } from "./release-scoring.js";
import { resolveTargetPlatform } from "./title-utils.js";
import { isValidFinishByDate } from "./play-goal.js";
import { getTorBoxFetchMode } from "./downloader-types.js";
import { isLinuxAutoSearchPolicy } from "./linux-support.js";
import type { SystemRequirements } from "./system-requirements.js";
import { hasReversedYearRange, isEmptyCollectionRules } from "./collection-rules.js";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  steamId64: text("steam_id_64"),
});

export const pathMappings = sqliteTable("path_mappings", {
  id: text("id").primaryKey(),
  remotePath: text("remote_path").notNull(),
  localPath: text("local_path").notNull(),
  remoteHost: text("remote_host"),
});

export const platformMappings = sqliteTable("platform_mappings", {
  id: text("id").primaryKey(),
  igdbPlatformId: integer("igdb_platform_id").notNull(),
  sourcePlatformName: text("source_platform_name").notNull(),
});

export const userSettings = sqliteTable("user_settings", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .references(() => users.id, { onDelete: "cascade" })
    .notNull()
    .unique(),
  autoSearchEnabled: integer("auto_search_enabled", { mode: "boolean" }).notNull().default(true),
  autoDownloadEnabled: integer("auto_download_enabled", { mode: "boolean" })
    .notNull()
    .default(false),
  notificationPreferences: text("notification_preferences"),
  searchIntervalHours: integer("search_interval_hours").notNull().default(6),
  igdbRateLimitPerSecond: integer("igdb_rate_limit_per_second").notNull().default(3),
  downloadRules: text("download_rules"),
  lastAutoSearch: integer("last_auto_search", { mode: "timestamp_ms" }),
  xrelSceneReleases: integer("xrel_scene_releases", { mode: "boolean" }).notNull().default(true),
  xrelP2pReleases: integer("xrel_p2p_releases", { mode: "boolean" }).notNull().default(false),
  autoSearchUnreleased: integer("auto_search_unreleased", { mode: "boolean" })
    .notNull()
    .default(false),
  // Account-wide default for what to do when a newer version of an owned game turns up.
  upgradePolicy: text("upgrade_policy").notNull().default("notify"), // UPGRADE_POLICIES
  steamSyncFailures: integer("steam_sync_failures").notNull().default(0),
  steamSyncEnabled: integer("steam_sync_enabled", { mode: "boolean" }).notNull().default(false),
  steamSyncIntervalHours: integer("steam_sync_interval_hours").notNull().default(24),
  lastSteamSync: integer("last_steam_sync", { mode: "timestamp_ms" }),
  preferredReleaseGroups: text("preferred_release_groups"),
  filterByPreferredGroups: integer("filter_by_preferred_groups", { mode: "boolean" })
    .notNull()
    .default(false),
  // Global, case-insensitive substring blacklist for release names (e.g. "HYPERVISOR"),
  // stored as a JSON string array. Unlike releaseBlacklist (per-game, exact title match,
  // added from a specific search result), this applies across every game and every search
  // flow -- manual search, auto-search, and AI (Jev) enrichment/auto-download analysis --
  // so a matching release never reaches the user or the AI in the first place.
  releaseNameBlacklist: text("release_name_blacklist"),
  preferredPlatform: text("preferred_platform"),
  // What auto-search does with games that are not playable on Linux (LINUX_AUTO_SEARCH_POLICIES).
  linuxAutoSearchPolicy: text("linux_auto_search_policy").notNull().default("off"),
  hideAdultContent: integer("hide_adult_content", { mode: "boolean" }).notNull().default(true),
  hideAgeRestrictedContent: integer("hide_age_restricted_content", { mode: "boolean" })
    .notNull()
    .default(true),
  hideShelvedByDefault: integer("hide_shelved_by_default", { mode: "boolean" })
    .notNull()
    .default(true),
  hideOwnedInHasResults: integer("hide_owned_in_has_results", { mode: "boolean" })
    .notNull()
    .default(true),
  // Import Engine Settings
  enablePostProcessing: integer("enable_post_processing", { mode: "boolean" })
    .notNull()
    .default(false),
  autoUnpack: integer("auto_unpack", { mode: "boolean" }).notNull().default(false),
  renamePattern: text("rename_pattern").notNull().default("{Platform}/{Title} ({Region})"),
  overwriteExisting: integer("overwrite_existing", { mode: "boolean" }).notNull().default(false),
  transferMode: text("transfer_mode").notNull().default("hardlink"),
  importPlatformIds: text("import_platform_ids", { mode: "json" }).$type<number[]>().default([]),
  ignoredExtensions: text("ignored_extensions", { mode: "json" }).$type<string[]>().default([]),
  minFileSize: integer("min_file_size").notNull().default(0),
  libraryRoot: text("library_root").notNull().default("/data"),
  autoDeleteAfterImport: integer("auto_delete_after_import", { mode: "boolean" })
    .notNull()
    .default(false),
  sortExtras: integer("sort_extras", { mode: "boolean" }).notNull().default(false),
  // What happens to the version already in the library when a new one is imported:
  // "off" (kept), "archive" (moved to .questarr-replaced) or "delete".
  upgradeReplaceMode: text("upgrade_replace_mode").notNull().default("off"),
  // A release that is a single file lands in a folder named like the game, as multi-file
  // releases do, instead of directly in the platform folder.
  folderForSingleFiles: integer("folder_for_single_files", { mode: "boolean" })
    .notNull()
    .default(true),
  // A release categorized as an update or DLC goes into `update/` or `dlc/` inside the game's
  // folder instead of next to the base game (the layout RomM reads).
  addonSubfolders: integer("addon_subfolders", { mode: "boolean" }).notNull().default(false),
  // With the Hardlink transfer mode: a file that cannot be linked fails the import (and the links
  // it made are removed) instead of being copied.
  hardlinkOnly: integer("hardlink_only", { mode: "boolean" }).notNull().default(false),
  // Telemetry: opt-in, off by default. When enabled, automatically-detected server
  // errors are sent as a diagnostic report without prompting (see server/error-telemetry.ts).
  telemetryEnabled: integer("telemetry_enabled", { mode: "boolean" }).notNull().default(false),
  // Backlog quests and their medals; players who find them noisy can switch them off.
  questsEnabled: integer("quests_enabled", { mode: "boolean" }).notNull().default(true),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

// ... existing code ...

export const insertPathMappingSchema = z.object({
  remotePath: z.string().min(1),
  localPath: z.string().min(1),
  remoteHost: z.string().nullable().optional(),
});

export const updatePathMappingSchema = z.object({
  remotePath: z.string().min(1),
  localPath: z.string().min(1),
  remoteHost: z.string().min(1).nullable().optional(),
});

export const insertPlatformMappingSchema = z.object({
  igdbPlatformId: z.number().int(),
  sourcePlatformName: z.string().min(1),
});

export type PathMapping = typeof pathMappings.$inferSelect;
export type InsertPathMapping = (typeof insertPathMappingSchema)["_output"];
export type UpdatePathMapping = (typeof updatePathMappingSchema)["_output"];

export type PlatformMapping = typeof platformMappings.$inferSelect;
export type InsertPlatformMapping = (typeof insertPlatformMappingSchema)["_output"];

// ... existing code ...

export interface ImportConfig {
  enablePostProcessing: boolean;
  autoUnpack: boolean;
  renamePattern: string;
  overwriteExisting: boolean;
  transferMode: ImportTransferMode;
  importPlatformIds: number[];
  ignoredExtensions: string[];
  minFileSize: number;
  libraryRoot: string;
  autoDeleteAfterImport: boolean;
  sortExtras: boolean;
  upgradeReplaceMode: UpgradeReplaceMode;
  folderForSingleFiles: boolean;
  addonSubfolders: boolean;
  hardlinkOnly: boolean;
}

// gameDownloads.status value for a download whose linked game record can't be
// found. Kept as a shared constant (rather than the literal repeated across
// server and client) since it's the join key between ImportManager, the
// storage layer's getUnlinkedImportReviews/relinkGameDownload, the /link
// route, and the pending-imports UI that decides whether to open
// LinkGameModal or the regular ImportReviewModal.
export const GAME_LINK_REQUIRED_STATUS = "game_link_required";

// gameDownloads.status value set when a pre-import security scan (VirusTotal
// and/or ClamAV) flags the download. The file is moved to a quarantine
// directory rather than the library, and the reason is recorded in errorMessage.
export const QUARANTINED_STATUS = "quarantined";

export const IMPORT_TRANSFER_MODES = ["move", "copy", "hardlink", "symlink"] as const;

export type ImportTransferMode = (typeof IMPORT_TRANSFER_MODES)[number];

export const importTransferModeSchema = z.enum(IMPORT_TRANSFER_MODES);

// What happens to the version a game already has in the library once a new one is imported.
// "off" keeps it (and the import asks for review when both would share a folder), "archive"
// moves it to .questarr-replaced under the library root, "delete" removes it.
export const UPGRADE_REPLACE_MODES = ["off", "archive", "delete"] as const;

export type UpgradeReplaceMode = (typeof UPGRADE_REPLACE_MODES)[number];

export const upgradeReplaceModeSchema = z.enum(UPGRADE_REPLACE_MODES);

export const importConfigSchema = z.object({
  enablePostProcessing: z.boolean(),
  autoUnpack: z.boolean(),
  renamePattern: z.string().min(1),
  overwriteExisting: z.boolean(),
  transferMode: importTransferModeSchema,
  importPlatformIds: z.array(z.number().int().min(1)),
  ignoredExtensions: z.array(z.string()),
  minFileSize: z.number().int().min(0),
  libraryRoot: z.string().min(1),
  autoDeleteAfterImport: z.boolean(),
  sortExtras: z.boolean(),
  upgradeReplaceMode: upgradeReplaceModeSchema,
  folderForSingleFiles: z.boolean(),
  addonSubfolders: z.boolean(),
  hardlinkOnly: z.boolean(),
});

// A DLC/expansion IGDB reports as related to a game, carried through from
// IGDBClient.formatGameData for display; not a separately tracked entity.
export type CollectionType = "manual" | "smart";

/** Filter rules of a smart collection. Every set field must match (AND); the list fields match
 * when the game has at least one of the listed values (OR). */
export type CollectionRules = {
  statuses?: string[] | undefined;
  platforms?: string[] | undefined;
  genres?: string[] | undefined;
  gameModes?: string[] | undefined;
  /** Minimum IGDB rating (0-10, as stored on games). */
  minRating?: number | undefined;
  /** Minimum personal rating (0.5-10). */
  minUserRating?: number | undefined;
  releaseYearFrom?: number | undefined;
  releaseYearTo?: number | undefined;
  /** Case-insensitive substring of the title. */
  titleContains?: string | undefined;
};

export type GameExpansion = {
  id: number;
  name: string;
  coverUrl: string;
  releaseDate: string;
  category: "main" | "update" | "dlc" | "extra" | "packs";
  gameType?: number | undefined;
  igdbUrl?: string | undefined;
};

export const systemConfig = sqliteTable("system_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

export const games = sqliteTable("games", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  igdbId: integer("igdb_id"),
  steamAppId: integer("steam_appid"),
  title: text("title").notNull(),
  summary: text("summary"),
  coverUrl: text("cover_url"),
  releaseDate: text("release_date"),
  rating: real("rating"),
  platforms: text("platforms", { mode: "json" }).$type<string[]>(),
  targetPlatformId: integer("target_platform_id"),
  targetPlatformName: text("target_platform_name"),
  genres: text("genres", { mode: "json" }).$type<string[]>(),
  themes: text("themes", { mode: "json" }).$type<string[]>(),
  publishers: text("publishers", { mode: "json" }).$type<string[]>(),
  developers: text("developers", { mode: "json" }).$type<string[]>(),
  gameModes: text("game_modes", { mode: "json" }).$type<string[]>(),
  // Age classification labels from IGDB, e.g. "PEGI 18" or "ESRB M". Null until first synced.
  ageRatings: text("age_ratings", { mode: "json" }).$type<string[]>(),
  screenshots: text("screenshots", { mode: "json" }).$type<string[]>(),
  // IGDB trailers/gameplay clips: `videoId` is the YouTube video id
  videos: text("videos", { mode: "json" }).$type<Array<{ name: string; videoId: string }>>(),
  source: text("source").default("manual"), // "manual" | "steam" | "api" | "gog" | "epic" | "itch"
  // Set only while the current status was written by a library sync (Playnite push), and holds
  // the platform it came from. Null means the user (or the app itself) set it: such a status is
  // never overwritten by a sync.
  statusSyncSource: text("status_sync_source"),
  igdbWebsites: text("igdb_websites", { mode: "json" }).$type<
    Array<{ category: number; url: string }>
  >(),
  expansions: text("expansions", { mode: "json" }).$type<GameExpansion[]>(),
  aggregatedRating: real("aggregated_rating"),
  timeToBeatHastily: real("time_to_beat_hastily"),
  timeToBeatNormally: real("time_to_beat_normally"),
  timeToBeatCompletely: real("time_to_beat_completely"),
  status: text("status").notNull().default("wanted"), // Enum validation handled by Zod
  originalReleaseDate: text("original_release_date"),
  releaseStatus: text("release_status").default("upcoming"), // Enum validation handled by Zod
  earlyAccess: integer("early_access", { mode: "boolean" }).notNull().default(false),
  hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
  isAdultContent: integer("is_adult_content", { mode: "boolean" }).notNull().default(false),
  isAgeRestricted: integer("is_age_restricted", { mode: "boolean" }).notNull().default(false),
  userRating: real("user_rating"),
  libraryPath: text("library_path"),
  installedVersion: text("installed_version"),
  // Where installedVersion came from (INSTALLED_VERSION_SOURCES); null while it is unset.
  installedVersionSource: text("installed_version_source"),
  // ProtonDB tier ("platinum".."borked") and Steam Deck status ("verified" | "playable" |
  // "unsupported" | "unknown"), looked up from the Steam app id. Null until first checked.
  protonTier: text("proton_tier"),
  deckStatus: text("deck_status"),
  linuxCompatCheckedAt: integer("linux_compat_checked_at", { mode: "timestamp_ms" }),
  // Steam's minimum/recommended PC requirements, parsed. Null until first checked.
  systemRequirements: text("system_requirements", { mode: "json" }).$type<SystemRequirements>(),
  requirementsCheckedAt: integer("requirements_checked_at", { mode: "timestamp_ms" }),
  // Per-game override of the account default upgrade policy; null = use the default.
  upgradePolicy: text("upgrade_policy"), // UPGRADE_POLICIES
  // Personal target day ("finish by"), `YYYY-MM-DD` in the user's local calendar; null = no goal.
  finishBy: text("finish_by"),
  searchResultsAvailable: integer("search_results_available", { mode: "boolean" })
    .default(false)
    .notNull(),
  searchResultsAvailableAt: integer("search_results_available_at", { mode: "timestamp_ms" }),
  updateSearchResultsAvailable: integer("update_search_results_available", { mode: "boolean" })
    .default(false)
    .notNull(),
  packsSearchResultsAvailable: integer("packs_search_results_available", { mode: "boolean" })
    .default(false)
    .notNull(),
  addedAt: integer("added_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
});

export const indexers = sqliteTable("indexers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  apiKey: text("api_key").notNull(),
  protocol: text("protocol").notNull().default("torznab"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  priority: integer("priority").notNull().default(1),
  categories: text("categories", { mode: "json" }).$type<string[]>().default([]),
  rssEnabled: integer("rss_enabled", { mode: "boolean" }).notNull().default(true),
  autoSearchEnabled: integer("auto_search_enabled", { mode: "boolean" }).notNull().default(true),
  // Opt-in per-indexer bypass allowing API keys to be sent over plain HTTP.
  // Off by default: API keys must not travel in clear text unless the user
  // explicitly acknowledges the risk (e.g. an indexer on a trusted LAN that
  // does not support TLS). When this flag is false and the indexer URL uses
  // HTTP, API keys are omitted from every outbound request.
  allowInsecureLan: integer("allow_insecure_lan", { mode: "boolean" }).notNull().default(false),
  // Per-indexer request timeout in seconds. Null = use the global default
  // (SEARCH_INDEXER_TIMEOUT_MS, 30 s).
  timeoutSeconds: integer("timeout_seconds"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

export const downloaders = sqliteTable("downloaders", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type").notNull(), // Enum validation handled by Zod
  url: text("url").notNull(),
  port: integer("port"),
  useSsl: integer("use_ssl", { mode: "boolean" }).default(false),
  urlPath: text("url_path"),
  // Opt-in per-downloader bypass for TLS certificate validation. Left off by
  // default: a hung/failed TLS handshake should surface as an error, not
  // silently fall back to an insecure connection unless the user explicitly
  // trusts this downloader's self-signed certificate.
  allowSelfSignedCertificate: integer("allow_self_signed_certificate", { mode: "boolean" })
    .notNull()
    .default(false),
  // Opt-in per-downloader bypass allowing credentials to be sent over plain
  // HTTP. Off by default: passwords and API keys must not travel in clear text
  // unless the user explicitly acknowledges the risk (e.g. a download client on
  // a trusted LAN that does not support TLS). Requires `useSsl` to be false
  // (otherwise the connection is already encrypted and this flag is irrelevant).
  allowInsecureLan: integer("allow_insecure_lan", { mode: "boolean" }).notNull().default(false),
  username: text("username"),
  password: text("password"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  priority: integer("priority").notNull().default(1),
  downloadPath: text("download_path"),
  category: text("category").default("games"),
  label: text("label").default("Questarr"),
  addStopped: integer("add_stopped", { mode: "boolean" }).default(false),
  removeCompleted: integer("remove_completed", { mode: "boolean" }).default(false),
  postImportCategory: text("post_import_category"),
  settings: text("settings"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

// Track downloads associated with games for completion monitoring
export const gameDownloads = sqliteTable(
  "game_downloads",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    downloaderId: text("downloader_id")
      .notNull()
      .references(() => downloaders.id, { onDelete: "cascade" }),
    downloadType: text("download_type").notNull().default("torrent"),
    downloadHash: text("download_hash").notNull(),
    downloadTitle: text("download_title").notNull(),
    status: text("status").notNull().default("downloading"),
    errorMessage: text("error_message"),
    fileSize: integer("file_size"),
    // The category the user picked when claiming the download (main, update, dlc...); null when
    // it was only ever inferred from the title.
    category: text("category"),
    // How a completed row was delivered: true when nothing was fetched (the files stay at the
    // provider, e.g. TorBox link mode), false when they were copied locally. Null for rows that
    // never completed or completed before this was recorded; those fall back to the downloader's
    // current mode.
    linkOnly: integer("link_only", { mode: "boolean" }),
    addedAt: integer("added_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (t) => [uniqueIndex("game_downloads_downloader_hash_idx").on(t.downloaderId, t.downloadHash)]
);

// Legacy table name for backward compatibility during migration
export const legacy_gameDownloads = gameDownloads;

// Track xREL.to release notifications so we notify once per (game, release) and know which games have xREL listings
export const xrelNotifiedReleases = sqliteTable("xrel_notified_releases", {
  id: text("id").primaryKey(),
  gameId: text("game_id")
    .notNull()
    .references(() => games.id, { onDelete: "cascade" }),
  xrelReleaseId: text("xrel_release_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

// Track releases blacklisted by users to hide them from per-game search results
export const releaseBlacklist = sqliteTable(
  "release_blacklist",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    releaseTitle: text("release_title").notNull(),
    indexerName: text("indexer_name"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [uniqueIndex("release_blacklist_game_title_idx").on(t.gameId, t.releaseTitle)]
);

// Release scoring (Questarr-mgmt #12). One profile per user holds the thresholds, the
// built-in rule overrides and the per-format scores; custom formats are rows of their own so
// they can be created, edited and deleted one at a time. The built-in rules themselves are
// code constants (shared/release-scoring.ts), not rows.
export const releaseProfiles = sqliteTable("release_profiles", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  minScore: integer("min_score").notNull().default(0),
  protocolPreference: text("protocol_preference").notNull().default("either"),
  requiredTerms: text("required_terms", { mode: "json" }).$type<string[]>().notNull().default([]),
  ignoredTerms: text("ignored_terms", { mode: "json" }).$type<string[]>().notNull().default([]),
  minSeeders: integer("min_seeders").notNull().default(0),
  maxSizeBytes: integer("max_size_bytes"),
  builtInOverrides: text("built_in_overrides", { mode: "json" })
    .$type<ReleaseProfile["builtInOverrides"]>()
    .notNull()
    .default({}),
  formatScores: text("format_scores", { mode: "json" })
    .$type<Record<string, number>>()
    .notNull()
    .default({}),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

export const customFormats = sqliteTable(
  "custom_formats",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    specs: text("specs", { mode: "json" }).$type<FormatSpec[]>().notNull().default([]),
    score: integer("score").notNull().default(0),
    hardReject: integer("hard_reject", { mode: "boolean" }).notNull().default(false),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("custom_formats_user_idx").on(t.userId)]
);

// Local-only journaling entries for a game (e.g. while playing it). Never
// synced externally — a personal log, replacing the old single-field notes.
export const gameJournalEntries = sqliteTable(
  "game_journal_entries",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    note: text("note").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("game_journal_entries_game_user_idx").on(t.gameId, t.userId)]
);

// Play sessions: time the user spent in a game. A session with no `endedAt` is a running
// timer (at most one per user). Sources: "manual" (entered by hand), "timer" (start/stop),
// "steam" (reserved for playtime deltas between syncs) and "playnite" (Playnite extension).
export const gamePlaySessions = sqliteTable(
  "game_play_sessions",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
    source: text("source").notNull().default("manual"), // "manual" | "timer" | "steam" | "steam_import" | "playnite" | "playnite_import"
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [
    index("game_play_sessions_game_user_idx").on(t.gameId, t.userId),
    index("game_play_sessions_user_started_idx").on(t.userId, t.startedAt),
    // A user has at most one running timer; the start route races without this.
    uniqueIndex("game_play_sessions_one_running_idx")
      .on(t.userId)
      .where(sql`${t.endedAt} is null`),
  ]
);

// Status history of a game, one row each time its status changes (and one when it is added). It
// feeds the backlog burn-down on the Stats page. Games that existed before the table did get one
// row each, backfilled from the date they were added, so older history is approximate.
export const gameStatusEvents = sqliteTable(
  "game_status_events",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    index("game_status_events_game_idx").on(t.gameId),
    index("game_status_events_user_created_idx").on(t.userId, t.createdAt),
  ]
);

// Backlog quests: optional weekly and monthly challenges picked from the user's library (see
// shared/quests.ts). A row is one quest of one period; `periodStart` is the first local day of
// that week or month (`YYYY-MM-DD`), which with the kind makes it unique. History is these rows.
export const quests = sqliteTable(
  "quests",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    period: text("period").notNull(), // QUEST_PERIODS
    periodStart: text("period_start").notNull(),
    kind: text("kind").notNull(), // QUEST_KINDS
    gameId: text("game_id").references(() => games.id, { onDelete: "set null" }),
    target: integer("target").notNull(),
    progress: integer("progress").notNull().default(0),
    status: text("status").notNull().default("active"), // QUEST_STATUSES
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    uniqueIndex("quests_user_period_kind_idx").on(t.userId, t.period, t.periodStart, t.kind),
    index("quests_user_start_idx").on(t.userId, t.periodStart),
  ]
);

// Achievement progress of a game for one user and provider (Steam today), refreshed by the
// achievements sync. Only the totals and the rarest unlock are kept, not every achievement.
export const gameAchievementProgress = sqliteTable(
  "game_achievement_progress",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    unlocked: integer("unlocked").notNull().default(0),
    total: integer("total").notNull().default(0),
    rarestName: text("rarest_name"),
    // Share of players (0-100) who unlocked the rarest achievement this user has.
    rarestPercent: real("rarest_percent"),
    lastUnlockedAt: integer("last_unlocked_at", { mode: "timestamp_ms" }),
    syncedAt: integer("synced_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [
    uniqueIndex("game_achievement_progress_unique_idx").on(t.gameId, t.userId, t.provider),
    index("game_achievement_progress_user_idx").on(t.userId),
  ]
);

// Audio files found in a game's folder, with their embedded tags, so a file is only read again when
// its size or modification time changes.
export const gameSoundtrackTracks = sqliteTable(
  "game_soundtrack_tracks",
  {
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    path: text("path").notNull(), // relative to the game folder
    size: integer("size").notNull(),
    modifiedAt: integer("modified_at", { mode: "timestamp_ms" }).notNull(),
    title: text("title"),
    artist: text("artist"),
    album: text("album"),
    discNo: integer("disc_no"),
    trackNo: integer("track_no"),
  },
  (t) => [uniqueIndex("game_soundtrack_tracks_game_path_idx").on(t.gameId, t.path)]
);

// Direct-download (DDL) jobs: a list of file-hoster links a debrid downloader fetches into local
// staging. Progress lives on disk and in memory; this row only keeps what a restart needs to
// resume (the links and the archive password).
export const ddlJobs = sqliteTable(
  "ddl_jobs",
  {
    id: text("id").primaryKey(),
    downloaderId: text("downloader_id")
      .notNull()
      .references(() => downloaders.id, { onDelete: "cascade" }),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    links: text("links", { mode: "json" }).$type<string[]>().notNull(),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(strftime('%s', 'now') * 1000)`),
  },
  (t) => [index("ddl_jobs_downloader_idx").on(t.downloaderId)]
);

// Bytes a debrid downloader has fetched from one file hoster on one UTC day, so a per-hoster daily
// traffic cap can be enforced. The id is "<downloader id>|<hoster>|<YYYY-MM-DD>".
export const ddlHosterUsage = sqliteTable(
  "ddl_hoster_usage",
  {
    id: text("id").primaryKey(),
    downloaderId: text("downloader_id")
      .notNull()
      .references(() => downloaders.id, { onDelete: "cascade" }),
    hoster: text("hoster").notNull(),
    day: text("day").notNull(),
    bytes: integer("bytes").notNull().default(0),
  },
  (t) => [index("ddl_hoster_usage_downloader_idx").on(t.downloaderId)]
);

// Outbound webhooks: external automation (n8n, Home Assistant, deployment scripts) subscribes to
// Questarr events. Every request is signed with the subscription secret (HMAC-SHA256).
export const WEBHOOK_EVENT_TYPES = [
  "download.completed",
  "download.failed",
  "import.failed",
  "game.released",
  "game.delayed",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];
/** Sent only by the test operation; never selectable in a subscription. */
export const WEBHOOK_TEST_EVENT = "webhook.test" as const;

export const webhookSubscriptions = sqliteTable(
  "webhook_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    // Encrypted at rest (credential-crypto): the signature needs the raw value.
    secret: text("secret").notNull(),
    events: text("events", { mode: "json" }).$type<WebhookEventType[]>().notNull().default([]),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("webhook_subscriptions_user_id_idx").on(t.userId)]
);

// Recent delivery attempts per subscription, capped and purged by the "webhook-deliveries-purge"
// System Task. One row per attempt; retries of the same event share `eventId`.
export const webhookDeliveries = sqliteTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => webhookSubscriptions.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    attempt: integer("attempt").notNull().default(1),
    // HTTP status of the response, null when the request never got one.
    statusCode: integer("status_code"),
    error: text("error"),
    durationMs: integer("duration_ms"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("webhook_deliveries_sub_created_idx").on(t.subscriptionId, t.createdAt)]
);

// User-defined "successes" checklist per game. Kept separate from any
// Steam-sourced achievements, which are fetched live rather than stored here.
export const gameMilestones = sqliteTable(
  "game_milestones",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("game_milestones_game_user_idx").on(t.gameId, t.userId)]
);

// User-uploaded screenshots for a game, stored on disk with the path recorded here.
export const gameScreenshots = sqliteTable(
  "game_screenshots",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    filePath: text("file_path").notNull(),
    caption: text("caption"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("game_screenshots_game_user_idx").on(t.gameId, t.userId)]
);

// PDF manuals a user attached to a game. The PDF lives on disk next to the game's screenshots
// (in a manuals subfolder, so backups and game deletion already cover it); only the path is here.
export const gameManuals = sqliteTable(
  "game_manuals",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    filePath: text("file_path").notNull(),
    title: text("title").notNull(),
    // Byte count: bigint on Postgres (see shared/schema.pg.ts).
    fileSize: integer("file_size").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("game_manuals_game_user_idx").on(t.gameId, t.userId)]
);

// A user's own notes for a game, shown as the last page of the generated booklet. One row per
// user and game; the text is plain.
export const gameNotes = sqliteTable(
  "game_notes",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [uniqueIndex("game_notes_game_user_idx").on(t.gameId, t.userId)]
);

// Tracks releases the TypeSafe AI auto-download check flagged for human review, so a
// later cron cycle can't silently auto-download one before anyone looked. Distinct from
// releaseBlacklist: a held release must stay visible in manual per-game search so the
// user can still choose to download it themselves.
export const aiAutoDownloadHolds = sqliteTable(
  "ai_auto_download_holds",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    releaseTitle: text("release_title").notNull(),
    reason: text("reason").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [uniqueIndex("ai_auto_download_holds_game_title_idx").on(t.gameId, t.releaseTitle)]
);

// User-defined collections of games. "manual" collections hold an explicit list of games
// (collection_games); "smart" ones store filter rules and are evaluated against the library
// on read, so they never go stale.
export const collections = sqliteTable(
  "collections",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    type: text("type").notNull().default("manual"), // "manual" | "smart" — validated by Zod
    rules: text("rules", { mode: "json" }).$type<CollectionRules>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("collections_user_idx").on(t.userId)]
);

export const collectionGames = sqliteTable(
  "collection_games",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    addedAt: integer("added_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [uniqueIndex("collection_games_collection_game_idx").on(t.collectionId, t.gameId)]
);

export const tags = sqliteTable(
  "tags",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("tags_user_idx").on(t.userId)]
);

// A solo-organizer gaming session planned on a game; shown in the Calendar and exportable as .ics.
// Invitees are free-text names: Questarr is single-tenant, nobody else has an account.
export const plannedSessions = sqliteTable(
  "planned_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    startsAt: integer("starts_at", { mode: "timestamp_ms" }).notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(120),
    invitees: text("invitees", { mode: "json" }).$type<string[]>().notNull().default([]),
    notes: text("notes"),
    // Minutes before startsAt to send a reminder through the notification channels; null = none.
    reminderMinutes: integer("reminder_minutes"),
    reminderSentAt: integer("reminder_sent_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [
    index("planned_sessions_user_starts_idx").on(t.userId, t.startsAt),
    index("planned_sessions_game_idx").on(t.gameId),
  ]
);

export const hardwareProfiles = sqliteTable(
  "hardware_profiles",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // "custom" (typed in by the user) or "preset" (copied from shared/hardware-presets.ts).
    kind: text("kind").notNull().default("custom"),
    presetKey: text("preset_key"),
    cpuName: text("cpu_name"),
    gpuName: text("gpu_name"),
    ramMb: integer("ram_mb"),
    vramMb: integer("vram_mb"),
    // Free disk space is typed in by the user: the server cannot see the player's PC.
    diskFreeMb: integer("disk_free_mb"),
    os: text("os"),
    isDefaultFilter: integer("is_default_filter", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("hardware_profiles_user_idx").on(t.userId)]
);

export const gameTags = sqliteTable(
  "game_tags",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    addedAt: integer("added_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [uniqueIndex("game_tags_game_tag_idx").on(t.gameId, t.tagId)]
);

export const notifications = sqliteTable("notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  title: text("title").notNull(),
  message: text("message").notNull(),
  link: text("link"),
  read: integer("read", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

// Validation schemas using drizzle-zod for runtime validation
export const insertUserSchema = createInsertSchema(users).pick({
  username: true,
  passwordHash: true,
});

export const insertGameSchema = createInsertSchema(games, {
  targetPlatformId: (schema) => schema.int().positive().nullable().optional(),
  targetPlatformName: (schema) => schema.trim().min(1).max(100).nullable().optional(),
  videos: () =>
    z
      .array(z.object({ name: z.string(), videoId: z.string().regex(/^[\w-]{11}$/) }))
      .nullable()
      .optional(),
  gameModes: () => z.array(z.string().trim().min(1).max(100)).max(50).nullable().optional(),
  ageRatings: () => z.array(z.string().trim().min(1).max(30)).max(10).nullable().optional(),
  status: (schema) =>
    schema
      .nullable()
      .optional()
      .transform((val) => val ?? "wanted"),
  hidden: (schema) =>
    schema
      .nullable()
      .optional()
      .transform((val) => val ?? false),
  isAdultContent: (schema) =>
    schema
      .nullable()
      .optional()
      .transform((val) => val ?? false),
  isAgeRestricted: (schema) =>
    schema
      .nullable()
      .optional()
      .transform((val) => val ?? false),
  // Same 0.5-10 half-step scale the rating endpoint enforces, so a game cannot be created with a
  // rating the update schema would reject.
  userRating: () =>
    z
      .number()
      .min(0.5, "userRating must be at least 0.5")
      .max(10, "userRating must be at most 10")
      .refine((v) => v * 2 === Math.round(v * 2), {
        message: "userRating must be in 0.5 increments",
      })
      .nullable()
      .optional(),
})
  .omit({
    id: true,
    addedAt: true,
    completedAt: true,
  })
  .superRefine((game, ctx) => {
    const hasTargetId = game.targetPlatformId != null;
    const hasTargetName = game.targetPlatformName != null;
    if (hasTargetId !== hasTargetName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasTargetId ? "targetPlatformName" : "targetPlatformId"],
        message: "Target platform ID and name must be provided together",
      });
    } else if (
      hasTargetId &&
      !resolveTargetPlatform(game.targetPlatformId, game.targetPlatformName)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetPlatformName"],
        message: "Target platform ID and name must match a supported platform",
      });
    }
  });

export const updateGameTargetPlatformSchema = z
  .object({
    targetPlatformId: z.number().int().positive().nullable(),
    targetPlatformName: z.string().trim().min(1).max(100).nullable(),
    // Also move the game's files to the folder of the new platform.
    relocateFiles: z.boolean().optional(),
  })
  .superRefine((target, ctx) => {
    const hasTargetId = target.targetPlatformId != null;
    const hasTargetName = target.targetPlatformName != null;
    if (hasTargetId !== hasTargetName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasTargetId ? "targetPlatformName" : "targetPlatformId"],
        message: "Target platform ID and name must be provided together",
      });
    } else if (
      hasTargetId &&
      !resolveTargetPlatform(target.targetPlatformId, target.targetPlatformName)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetPlatformName"],
        message: "Target platform ID and name must match a supported platform",
      });
    }
  });

export const GAME_STATUSES = [
  "wanted",
  "owned",
  "playing",
  "shelved",
  "completed",
  "downloading",
] as const;
export type GameStatus = (typeof GAME_STATUSES)[number];

/**
 * Statuses only the user sets: they describe where the user is with a game
 * they already have, not where its download is. The download/import pipeline
 * must never overwrite them (e.g. an update download finishing must not turn
 * a "playing" game back into "owned").
 */
export const USER_CURATED_GAME_STATUSES = ["playing", "shelved", "completed"] as const;

export function isUserCuratedGameStatus(status: string | null | undefined): boolean {
  return (USER_CURATED_GAME_STATUSES as readonly string[]).includes(status ?? "");
}

/** Statuses meaning the user already has the game (as opposed to wanting it). */
export const ACQUIRED_GAME_STATUSES = ["owned", ...USER_CURATED_GAME_STATUSES] as const;
// Every status where the user already has the game (also while it is being downloaded), i.e. the
// games whose update/pack availability is tracked.
export const OWNED_GAME_STATUSES: ReadonlySet<string> = new Set<string>([
  ...ACQUIRED_GAME_STATUSES,
  "downloading",
]);

export const updateGameStatusSchema = z.object({
  status: z.enum(GAME_STATUSES),
  completedAt: z.date().optional(),
});

export const updateGameHiddenSchema = z.object({
  hidden: z.boolean(),
});

export const updateGameUserRatingSchema = z.object({
  userRating: z
    .number()
    .min(0.5, "userRating must be at least 0.5")
    .max(10, "userRating must be at most 10")
    .refine((v) => v * 2 === Math.round(v * 2), {
      message: "userRating must be in 0.5 increments",
    })
    .nullable(),
});

// What to do when a newer version of an owned game turns up. Later steps of the upgrade loop add
// "auto" (grab it); for now: "off" ignores updates, "notify" flags them and tells the user.
/**
 * Where a game's installed version came from. "manual" (typed by the user) always wins;
 * "install" (read from files in the game folder) beats "release" (taken from the title of
 * the release that was downloaded).
 */
export const INSTALLED_VERSION_SOURCES = ["manual", "release", "install"] as const;
export type InstalledVersionSource = (typeof INSTALLED_VERSION_SOURCES)[number];
/** The sources a version can be detected from, i.e. every one but the user typing it. */
export type DetectedVersionSource = Exclude<InstalledVersionSource, "manual">;

/**
 * "notify" flags newer versions and packs. "auto" also downloads a provably newer version by
 * itself (see shared/upgrade-decision.ts) and still flags the rest. Opt-in: never the default.
 */
export const UPGRADE_POLICIES = ["off", "notify", "auto"] as const;
export type UpgradePolicy = (typeof UPGRADE_POLICIES)[number];
export const DEFAULT_UPGRADE_POLICY: UpgradePolicy = "notify";

/** Policy that applies to a game: its own override, else the account default. */
export function resolveUpgradePolicy(
  gamePolicy: string | null | undefined,
  defaultPolicy: string | null | undefined
): UpgradePolicy {
  for (const candidate of [gamePolicy, defaultPolicy]) {
    if (UPGRADE_POLICIES.includes(candidate as UpgradePolicy)) return candidate as UpgradePolicy;
  }
  return DEFAULT_UPGRADE_POLICY;
}

export const updateGameInstalledVersionSchema = z.object({
  // Free text ("v1.2.3", "Build 12345", "1.05 hotfix"...); blank clears it.
  installedVersion: z
    .string()
    .trim()
    .max(64, "installedVersion must be at most 64 characters")
    .nullable()
    .transform((v) => v || null),
});

export const updateGameFinishBySchema = z.object({
  // null clears the goal.
  finishBy: z
    .string()
    .refine(isValidFinishByDate, "finishBy must be a date written YYYY-MM-DD")
    .nullable(),
});

export const updateGameUpgradePolicySchema = z.object({
  // null clears the override so the game follows the account default.
  upgradePolicy: z.enum(UPGRADE_POLICIES).nullable(),
});

const trimmedList = z.array(z.string().trim().min(1).max(100)).max(50);

export const collectionRulesSchema = z
  .object({
    statuses: z.array(z.enum(GAME_STATUSES)).max(GAME_STATUSES.length).optional(),
    platforms: trimmedList.optional(),
    genres: trimmedList.optional(),
    gameModes: trimmedList.optional(),
    minRating: z.number().min(0).max(10).optional(),
    minUserRating: z.number().min(0).max(10).optional(),
    releaseYearFrom: z.number().int().min(1950).max(2100).optional(),
    releaseYearTo: z.number().int().min(1950).max(2100).optional(),
    titleContains: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

const collectionBaseSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100),
  description: z
    .string()
    .max(500)
    .nullish()
    .transform((v) => v?.trim() || null),
  type: z.enum(["manual", "smart"]),
  rules: collectionRulesSchema.nullish(),
});

type CollectionRulesInput = {
  type?: "manual" | "smart" | undefined;
  rules?: CollectionRules | null | undefined;
};

/** A smart collection needs at least one rule; a manual one never stores rules. */
function refineCollectionRules(value: CollectionRulesInput, ctx: z.RefinementCtx) {
  if (value.type === "smart" && isEmptyCollectionRules(value.rules)) {
    ctx.addIssue({
      code: "custom",
      path: ["rules"],
      message: "A smart collection needs at least one rule",
    });
  }
  refineReversedYears(value, ctx);
}

function refineReversedYears(value: CollectionRulesInput, ctx: z.RefinementCtx) {
  if (hasReversedYearRange(value.rules)) {
    ctx.addIssue({
      code: "custom",
      path: ["rules", "releaseYearTo"],
      message: "releaseYearTo must not be before releaseYearFrom",
    });
  }
}

export const insertCollectionSchema = collectionBaseSchema
  .superRefine(refineCollectionRules)
  .transform((v) => ({ ...v, rules: v.type === "smart" ? (v.rules ?? null) : null }));

export const updateCollectionSchema = collectionBaseSchema
  .partial()
  // The "smart needs a rule" check runs in the PATCH route, on the patch merged with the stored
  // collection, so a patch may omit rules that are already stored.
  .superRefine(refineReversedYears)
  .transform((v) => (v.type === "manual" ? { ...v, rules: null } : v));

export const addCollectionGameSchema = z.object({
  gameId: z.string().trim().min(1),
});

export const insertTagSchema = createInsertSchema(tags, {
  name: (schema) => schema.trim().min(1, "Tag name cannot be empty").max(100),
  color: (schema) => schema.trim().max(20).nullable(),
}).omit({
  id: true,
  userId: true,
  createdAt: true,
  updatedAt: true,
});

export const updateTagSchema = insertTagSchema.partial();

export const insertPlannedSessionSchema = z.object({
  gameId: z.string().uuid(),
  startsAt: z.string().datetime({ offset: true }).pipe(z.coerce.date()),
  durationMinutes: z.number().int().min(5).max(1440).default(120),
  invitees: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  notes: z.string().trim().max(2000).nullable().default(null),
  reminderMinutes: z.number().int().min(5).max(10080).nullable().default(60),
});

export const updatePlannedSessionSchema = z.object({
  startsAt: z.string().datetime({ offset: true }).pipe(z.coerce.date()).optional(),
  durationMinutes: z.number().int().min(5).max(1440).optional(),
  invitees: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  reminderMinutes: z.number().int().min(5).max(10080).nullable().optional(),
});

export const insertHardwareProfileSchema = createInsertSchema(hardwareProfiles, {
  name: (schema) => schema.trim().min(1, "Profile name cannot be empty").max(100),
  kind: z.enum(["custom", "preset"]),
  presetKey: (schema) => schema.trim().max(60).nullable(),
  cpuName: (schema) => schema.trim().max(200).nullable(),
  gpuName: (schema) => schema.trim().max(200).nullable(),
  os: (schema) => schema.trim().max(100).nullable(),
  ramMb: z.number().int().min(0).max(4_194_304).nullable(),
  vramMb: z.number().int().min(0).max(1_048_576).nullable(),
  diskFreeMb: z.number().int().min(0).max(1_073_741_824).nullable(),
}).omit({
  id: true,
  userId: true,
  createdAt: true,
  updatedAt: true,
});

export const updateHardwareProfileSchema = insertHardwareProfileSchema.partial();

export const insertGameTagSchema = createInsertSchema(gameTags, {
  gameId: (schema) => schema.trim().min(1),
  tagId: (schema) => schema.trim().min(1),
}).omit({
  id: true,
  addedAt: true,
});

export const insertGameJournalEntrySchema = createInsertSchema(gameJournalEntries, {
  note: (schema) => schema.trim().min(1, "Note cannot be empty").max(10000),
}).omit({
  id: true,
  createdAt: true,
});

/** A session entered by hand: when it started and how long it lasted. */
export const insertManualPlaySessionSchema = z.object({
  startedAt: z.coerce.date().optional(),
  durationMinutes: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 60),
});

/** Sessions the user can edit, merge and split: imported or estimated ones stay as recorded. */
export const EDITABLE_PLAY_SESSION_SOURCES = ["manual", "timer"] as const;

/** True for a finished session whose source the user may edit, merge or split. */
export function isEditablePlaySession(session: {
  source: string | null;
  endedAt: Date | null;
}): boolean {
  return (
    session.endedAt !== null &&
    (EDITABLE_PLAY_SESSION_SOURCES as readonly string[]).includes(session.source ?? "")
  );
}

/** Change a finished session: a new start, and a new end or duration (not both). */
export const updatePlaySessionSchema = z
  .object({
    startedAt: z.coerce.date().optional(),
    endedAt: z.coerce.date().optional(),
    // JSON only: coercion would turn `true` into 1.
    durationMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .optional(),
  })
  .refine((v) => v.startedAt || v.endedAt || v.durationMinutes, {
    message: "Provide startedAt, endedAt or durationMinutes",
  })
  .refine((v) => !(v.endedAt && v.durationMinutes), {
    message: "Provide endedAt or durationMinutes, not both",
  });

/** Merge several finished sessions of one game into one. */
export const mergePlaySessionsSchema = z.object({
  sessionIds: z.array(z.string().uuid()).min(2).max(20),
});

/** Cut a finished session in two at `splitAt`. */
export const splitPlaySessionSchema = z.object({
  splitAt: z.coerce.date(),
});

export const insertGameMilestoneSchema = createInsertSchema(gameMilestones, {
  label: (schema) => schema.trim().min(1, "Label is required").max(200),
}).omit({
  id: true,
  createdAt: true,
  completedAt: true,
});

export const updateGameMilestoneSchema = z.object({
  completed: z.boolean(),
});

export const updateGameScreenshotSchema = z.object({
  caption: z
    .string()
    .max(300)
    .nullable()
    .transform((val) => val?.trim() || null),
});

export const updateGameManualSchema = z.object({
  title: z.string().trim().min(1).max(200),
});
/**
 * What makes an indexer's protocol, URL and key inconsistent, if anything: a Hydra catalog is a
 * public file that must be served over HTTPS, every other protocol needs an API key. Used by
 * the create schema and by the update route on the merged record.
 */
export function indexerProtocolProblem(indexer: {
  protocol?: string | null | undefined;
  url?: string | null | undefined;
  apiKey?: string | null | undefined;
}): { path: ["url"] | ["apiKey"]; message: string } | null {
  if (indexer.protocol === "hydra") {
    return /^https:\/\//i.test((indexer.url ?? "").trim())
      ? null
      : { path: ["url"], message: "A Hydra catalog must be served over HTTPS" };
  }
  return (indexer.apiKey ?? "").trim()
    ? null
    : { path: ["apiKey"], message: "API key is required" };
}

export const insertIndexerSchema = createInsertSchema(indexers, {
  name: (schema) => schema.trim().min(1, "Name is required"),
  url: (schema) => schema.trim().min(1, "URL is required"),
  // A Hydra catalog is a public file: only the other protocols need a key (checked below)
  apiKey: (schema) => schema.trim().default(""),
  timeoutSeconds: (schema) => schema.int().min(1).max(300),
})
  .omit({
    id: true,
    createdAt: true,
    updatedAt: true,
  })
  .superRefine((indexer, ctx) => {
    const problem = indexerProtocolProblem(indexer);
    if (problem) ctx.addIssue({ code: "custom", ...problem });
  });

// Trim helper for nullable/optional string fields in Zod schemas.
const trimIfString = <T>(v: T): T => (typeof v === "string" ? (v.trim() as T) : v);

export const insertDownloaderSchema = createInsertSchema(downloaders, {
  name: (schema) => schema.trim().min(1, "Name is required"),
  type: (schema) => schema.trim().min(1, "Type is required"),
  url: (schema) => schema.trim().min(1, "Host is required"),
  username: (schema) => schema.transform(trimIfString),
  password: (schema) => schema.transform(trimIfString),
  urlPath: (schema) => schema.transform(trimIfString),
  downloadPath: (schema) => schema.transform(trimIfString),
})
  .omit({
    id: true,
    createdAt: true,
    updatedAt: true,
  })
  .refine((data) => !(data.type === "sabnzbd" && !data.username), {
    message: "API key is required for SABnzbd",
    path: ["username"],
  })
  .refine((data) => !(data.type === "realdebrid" && !data.downloadPath), {
    message: "A staging path is required for Real-Debrid",
    path: ["downloadPath"],
  })
  .refine(
    (data) =>
      !(
        data.type === "torbox" &&
        getTorBoxFetchMode(data.settings) === "local" &&
        !data.downloadPath
      ),
    {
      message: "A staging path is required for TorBox",
      path: ["downloadPath"],
    }
  )
  .refine((data) => !(data.type === "torbox" && !data.password), {
    message: "An API key is required for TorBox",
    path: ["password"],
  })
  .refine((data) => !(data.type === "alldebrid" && !data.downloadPath), {
    message: "A staging path is required for AllDebrid",
    path: ["downloadPath"],
  })
  .refine((data) => !(data.type === "alldebrid" && !data.password), {
    message: "An API key is required for AllDebrid",
    path: ["password"],
  });

export const insertGameDownloadSchema = createInsertSchema(gameDownloads).omit({
  id: true,
  addedAt: true,
  completedAt: true,
});

// Legacy schema name for backward compatibility
export const insertGameDownloadLegacySchema = insertGameDownloadSchema;

// Request body schema for the claim-download endpoint
export const claimDownloadRequestSchema = z.object({
  downloaderId: z.string().min(1),
  downloadHash: z.string().min(1),
  downloadTitle: z.string().min(1),
  currentStatus: z.string().min(1),
  category: z.enum(["main", "update", "dlc", "extra", "packs"]),
  gameId: z.string().optional(),
  newGame: z
    .object({
      igdbId: z.number().int().optional(),
      title: z.string().min(1),
      coverUrl: z.string().optional(),
      summary: z.string().optional(),
      releaseDate: z.string().optional(),
      platforms: z.array(z.string()).optional(),
      genres: z.array(z.string()).optional(),
      rating: z.number().optional(),
      aggregatedRating: z.number().optional(),
      screenshots: z.array(z.string()).optional(),
      videos: z.array(z.object({ name: z.string(), videoId: z.string() })).optional(),
      igdbWebsites: z.array(z.object({ category: z.number(), url: z.string() })).optional(),
    })
    .optional(),
});
export type ClaimDownloadRequest = z.infer<typeof claimDownloadRequestSchema>;

export const insertNotificationSchema = createInsertSchema(notifications).omit({
  id: true,
  createdAt: true,
  read: true,
});

// Download rules schema for auto-download filtering
export const downloadRulesSchema = z.object({
  minSeeders: z.number().int().min(0).default(0),
  sortBy: z.enum(["score", "seeders", "date", "size", "priority"]).default("seeders"),
  visibleCategories: z
    .array(z.enum(["main", "update", "dlc", "extra", "packs"]))
    .default(["main", "update", "dlc", "extra", "packs"]),
  // releases the scoring profile rejects (wrong title, nuked, below the minimum score) stay out
  // of the manual download dialog unless the user turns this off
  hideRejected: z.boolean().default(true),
  // when auto-download is on and several releases remain for a wanted game, take the
  // best-scored one instead of asking the user to choose. Off: only a single remaining
  // release is downloaded.
  autoPickBest: z.boolean().default(false),
  // "auto" upgrade policy, same version: while the installed release scores below this cutoff,
  // a better-scored release of the installed version replaces it. null (default) turns these
  // swaps off; newer versions are taken either way.
  upgradeCutoffScore: z.number().int().min(-10000).max(10000).nullable().default(null),
  // how many points better a same-version release must score to be worth the swap
  upgradeMinScoreGain: z.number().int().min(1).max(10000).default(10),
  // "auto" upgrade policy: take an update-only patch (one that names the installed version as
  // its starting point) over a full release of the same version. Off: full releases first.
  upgradePreferPatches: z.boolean().default(false),
  // auto-download of a wanted game: also take the newest update patch that provably starts from
  // the version of the release just grabbed (the "bundle" of the manual dialog, without the
  // extras). Off by default.
  autoIncludeUpdates: z.boolean().default(false),
  // manual download dialog: a DLC or extra is offered with the main release only when its size
  // is at most this percentage of the main release's (unknown sizes are never offered)
  bundleExtraMaxPercent: z.number().int().min(1).max(100).default(25),
});

export type DownloadRules = z.infer<typeof downloadRulesSchema>;

export const insertXrelNotifiedReleaseSchema = createInsertSchema(xrelNotifiedReleases).omit({
  id: true,
  createdAt: true,
});

function validateLinuxAutoSearchPolicy(
  value: Record<string, unknown>,
  ctx: { addIssue: (issue: { code: "custom"; path: string[]; message: string }) => void }
) {
  if (
    value.linuxAutoSearchPolicy !== undefined &&
    !isLinuxAutoSearchPolicy(value.linuxAutoSearchPolicy)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["linuxAutoSearchPolicy"],
      message: "Invalid Linux auto-search policy",
    });
  }
}

function validateUserSettingsEnums(
  value: Record<string, unknown>,
  ctx: {
    addIssue: (issue: { code: "custom"; path: string[]; message: string }) => void;
  }
) {
  if (
    value.transferMode &&
    !IMPORT_TRANSFER_MODES.includes(value.transferMode as ImportTransferMode)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["transferMode"],
      message: "Invalid transfer mode",
    });
  }

  if (
    value.upgradePolicy !== undefined &&
    !UPGRADE_POLICIES.includes(value.upgradePolicy as UpgradePolicy)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["upgradePolicy"],
      message: "Invalid upgrade policy",
    });
  }

  validateLinuxAutoSearchPolicy(value, ctx);

  // JSON array columns round-trip through the client, so a malformed payload
  // (
  // "oops", 42, {...}) would be persisted verbatim and later crash consumers
  // that iterate or spread it. Reject anything that is not an array of the
  // declared element type.
  const arrayFields: Array<{ key: string; element: "string" | "number" }> = [
    { key: "importPlatformIds", element: "number" },
    { key: "ignoredExtensions", element: "string" },
  ];
  for (const { key, element } of arrayFields) {
    const raw = value[key];
    if (raw === undefined || raw === null) continue;
    const typeOk =
      Array.isArray(raw) &&
      raw.every((item) =>
        element === "number"
          ? typeof item === "number" && Number.isSafeInteger(item) && item > 0
          : typeof item === "string"
      );
    if (!typeOk) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} must be an array of ${element}s`,
      });
    }
  }

  // Text columns holding a JSON-encoded string array are parsed on every search, so a
  // non-array or non-string element must be rejected at write time rather than at read.
  const jsonStringArrayTextFields = ["releaseNameBlacklist"];
  for (const key of jsonStringArrayTextFields) {
    const raw = value[key];
    if (raw === undefined || raw === null) continue;
    if (!isJsonStringArray(raw)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} must be a JSON-encoded array of strings`,
      });
    }
  }
}

/** Returns true when `raw` is a string containing a JSON array whose elements are all strings. */
function isJsonStringArray(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string");
  } catch {
    return false;
  }
}

export type ReleaseProfileRow = typeof releaseProfiles.$inferSelect;
export type CustomFormatRow = typeof customFormats.$inferSelect;

const formatSpecInputSchema = z.object({
  field: z.enum(["title", "group", "uploader", "category", "protocol", "indexer"]),
  mode: z.enum(["contains", "exact", "regex"]),
  value: z.string().trim().min(1).max(200),
  negate: z.boolean().optional(),
  required: z.boolean().optional(),
});

/** Body of POST /api/custom-formats and PATCH (every field optional there). */
export const customFormatInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  specs: z.array(formatSpecInputSchema).min(1).max(20),
  score: z.number().int().min(-10000).max(10000),
  hardReject: z.boolean().default(false),
  enabled: z.boolean().default(true),
});
export type ParsedCustomFormatInput = z.infer<typeof customFormatInputSchema>;
export type CustomFormatInput = Omit<ParsedCustomFormatInput, "specs"> & { specs: FormatSpec[] };

export type CustomFormatUpdate = {
  [K in keyof CustomFormatInput]?: CustomFormatInput[K] | undefined;
};

/** Drops the undefined flags zod leaves on optional keys (exactOptionalPropertyTypes). */
export function toFormatSpecs(specs: ParsedCustomFormatInput["specs"]): FormatSpec[] {
  return specs.map(({ negate, required, ...spec }) => ({
    ...spec,
    ...(negate !== undefined ? { negate } : {}),
    ...(required !== undefined ? { required } : {}),
  }));
}

const builtInOverrideSchema = z.object({
  points: z.number().int().min(-10000).max(10000).optional(),
  enabled: z.boolean().optional(),
});

/** Body of PUT /api/release-profile. */
export const releaseProfileInputSchema = z.object({
  minScore: z.number().int().min(-10000).max(10000),
  protocolPreference: z.enum(["torrent", "usenet", "either"]),
  requiredTerms: z.array(z.string().trim().min(1).max(200)).max(50),
  ignoredTerms: z.array(z.string().trim().min(1).max(200)).max(50),
  minSeeders: z.number().int().min(0).max(100000),
  maxSizeBytes: z.number().int().positive().nullable(),
  builtInOverrides: z.record(z.string().max(64), builtInOverrideSchema),
  formatScores: z.record(z.string().max(64), z.number().int().min(-10000).max(10000)),
});
export type ReleaseProfileInput = z.infer<typeof releaseProfileInputSchema>;

export const insertReleaseBlacklistSchema = createInsertSchema(releaseBlacklist).omit({
  id: true,
  createdAt: true,
});
export type InsertReleaseBlacklist = (typeof insertReleaseBlacklistSchema)["_output"];
export type ReleaseBlacklist = typeof releaseBlacklist.$inferSelect;

export const insertAiAutoDownloadHoldSchema = createInsertSchema(aiAutoDownloadHolds).omit({
  id: true,
  createdAt: true,
});
export type InsertAiAutoDownloadHold = (typeof insertAiAutoDownloadHoldSchema)["_output"];
export type AiAutoDownloadHold = typeof aiAutoDownloadHolds.$inferSelect;

export const insertUserSettingsSchema = createInsertSchema(userSettings)
  .omit({
    id: true,
    updatedAt: true,
  })
  .superRefine(validateUserSettingsEnums);

export const updateUserSettingsSchema = createInsertSchema(userSettings)
  .omit({
    id: true,
    userId: true,
    updatedAt: true,
  })
  .partial()
  .extend({
    igdbRateLimitPerSecond: z.number().int().min(1).max(4).optional(),
  })
  .superRefine(validateUserSettingsEnums);

// Shared password policy: minimum length plus a mix of letters and digits,
// used for both account setup and password changes (client and server).
export const PASSWORD_MIN_LENGTH = 8;

export const passwordPolicySchema = z
  .string()
  .trim()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .regex(/[A-Za-z]/, "Password must contain at least one letter")
  .regex(/[0-9]/, "Password must contain at least one number");

export const updatePasswordSchema = z
  .object({
    currentPassword: z.string().trim().min(1, "Current password is required"),
    newPassword: passwordPolicySchema,
    confirmPassword: z.string().trim().min(1, "Confirm password is required"),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

export type UpdatePassword = z.infer<typeof updatePasswordSchema>;

// Type definitions - using Drizzle's table inference for select types
export type User = typeof users.$inferSelect;
export type InsertUser = (typeof insertUserSchema)["_output"];

export type Game = typeof games.$inferSelect & {
  // Additional fields for Discovery games
  isReleased?: boolean;
  releaseYear?: number | null;
};

export type InsertGame = (typeof insertGameSchema)["_output"];

export type UpdateGameStatus = z.infer<typeof updateGameStatusSchema>;

export type Indexer = typeof indexers.$inferSelect;
export type InsertIndexer = (typeof insertIndexerSchema)["_output"];

export type Downloader = typeof downloaders.$inferSelect;
export type InsertDownloader = (typeof insertDownloaderSchema)["_output"];

export type GameDownload = typeof gameDownloads.$inferSelect;
export type InsertGameDownload = (typeof insertGameDownloadSchema)["_output"];

export type Collection = typeof collections.$inferSelect;
export type InsertCollection = {
  userId: string;
  name: string;
  description: string | null;
  type: CollectionType;
  rules: CollectionRules | null;
};
export type CollectionGame = typeof collectionGames.$inferSelect;
export type WebhookSubscription = typeof webhookSubscriptions.$inferSelect;
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
/** A subscription as returned to clients: the secret never leaves the server after creation. */
export type WebhookSubscriptionPublic = Omit<WebhookSubscription, "secret">;
export type NewWebhookSubscriptionInput = {
  userId: string;
  name: string;
  url: string;
  /** Already encrypted. */
  secret: string;
  events: WebhookEventType[];
  enabled?: boolean;
};
export type UpdateWebhookSubscriptionInput = Partial<
  Pick<WebhookSubscription, "name" | "url" | "secret" | "events" | "enabled">
>;
export type NewWebhookDeliveryInput = Omit<WebhookDelivery, "id" | "createdAt">;

export type Tag = typeof tags.$inferSelect;
export type InsertTag = z.infer<typeof insertTagSchema>;
export type UpdateTag = z.infer<typeof updateTagSchema>;

export type PlannedSession = typeof plannedSessions.$inferSelect;
export type InsertPlannedSession = z.infer<typeof insertPlannedSessionSchema>;
export type UpdatePlannedSession = z.infer<typeof updatePlannedSessionSchema>;

export type HardwareProfile = typeof hardwareProfiles.$inferSelect;
export type InsertHardwareProfile = z.infer<typeof insertHardwareProfileSchema>;
export type UpdateHardwareProfile = z.infer<typeof updateHardwareProfileSchema>;

export type GameTag = typeof gameTags.$inferSelect;
export type InsertGameTag = z.infer<typeof insertGameTagSchema>;
export type DdlHosterUsage = typeof ddlHosterUsage.$inferSelect;
export type DdlJob = typeof ddlJobs.$inferSelect;
export type InsertDdlJob = typeof ddlJobs.$inferInsert;
export type Quest = typeof quests.$inferSelect;
export type InsertQuest = typeof quests.$inferInsert;
export type GameAchievementProgress = typeof gameAchievementProgress.$inferSelect;
export type InsertGameAchievementProgress = typeof gameAchievementProgress.$inferInsert;
export type GameStatusEvent = typeof gameStatusEvents.$inferSelect;
export type InsertGameStatusEvent = typeof gameStatusEvents.$inferInsert;
export type GamePlaySession = typeof gamePlaySessions.$inferSelect;
export type InsertGamePlaySession = typeof gamePlaySessions.$inferInsert;
export type GameJournalEntry = typeof gameJournalEntries.$inferSelect;
export type InsertGameJournalEntry = (typeof insertGameJournalEntrySchema)["_output"];

export type GameMilestone = typeof gameMilestones.$inferSelect;
export type InsertGameMilestone = (typeof insertGameMilestoneSchema)["_output"];

export type GameScreenshot = typeof gameScreenshots.$inferSelect;
export type GameManual = typeof gameManuals.$inferSelect;
export type GameNote = typeof gameNotes.$inferSelect;

/** Longest player note we keep per game. */
export const MAX_GAME_NOTE_LENGTH = 10_000;

export const updateGameNoteSchema = z.object({
  body: z.string().max(MAX_GAME_NOTE_LENGTH),
  /**
   * The revision the editor last saw (`null`: no note yet). When given, the save is refused with
   * 409 if the note changed since, so a stale tab cannot overwrite newer text.
   */
  baseRevision: z.number().int().nonnegative().nullable().optional(),
});

export type XrelNotifiedRelease = typeof xrelNotifiedReleases.$inferSelect;
export type InsertXrelNotifiedRelease = (typeof insertXrelNotifiedReleaseSchema)["_output"];

export type Notification = typeof notifications.$inferSelect;
export type InsertNotification = (typeof insertNotificationSchema)["_output"];

export type UserSettings = typeof userSettings.$inferSelect;
export type InsertUserSettings = (typeof insertUserSettingsSchema)["_output"];
export type UpdateUserSettings = (typeof updateUserSettingsSchema)["_output"];

export type NotificationEvent =
  | "gameReleased"
  | "gameDelayed"
  | "downloadCompleted"
  | "downloadFailed"
  | "autoDownload"
  | "gameAvailable"
  | "multipleResults"
  | "gameUpdates"
  | "xrelRelease"
  | "steamSync"
  | "achievementUnlocked"
  | "errorDetected"
  | "securityAlert"
  | "libraryIntegrity"
  | "sessionReminder";

export type NotificationPreferences = Record<
  NotificationEvent,
  { inApp: boolean; apprise: boolean }
> & {
  gameUpdates: {
    inApp: boolean;
    apprise: boolean;
    // Optional so preferences saved before these controls retain notifications.
    includeShelved?: boolean;
    includeCompleted?: boolean;
  };
};

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  gameReleased: { inApp: true, apprise: true },
  gameDelayed: { inApp: true, apprise: true },
  downloadCompleted: { inApp: true, apprise: true },
  downloadFailed: { inApp: true, apprise: true },
  autoDownload: { inApp: true, apprise: true },
  gameAvailable: { inApp: true, apprise: true },
  multipleResults: { inApp: true, apprise: true },
  gameUpdates: { inApp: true, apprise: true, includeShelved: true, includeCompleted: true },
  xrelRelease: { inApp: true, apprise: true },
  steamSync: { inApp: true, apprise: false },
  achievementUnlocked: { inApp: true, apprise: false },
  errorDetected: { inApp: true, apprise: false },
  securityAlert: { inApp: true, apprise: true },
  libraryIntegrity: { inApp: true, apprise: true },
  // Apprise is opt-in: reminders disclose the game, invitees and time to an external service.
  sessionReminder: { inApp: true, apprise: false },
};

export interface DownloadSummary {
  topStatus: "downloading" | "paused" | "failed" | "completed";
  count: number;
  downloadTypes: ("torrent" | "usenet")[];
  hasUpdateDownload: boolean;
}

// Lightweight stats surfaced via /api/status for external dashboards (Homepage, Homarr, etc.)
export interface DashboardStatus {
  totalGames: number;
  pendingWishlist: number;
  activeDownloads: number;
  recentImports: {
    count: number;
    items: Array<{
      gameId: string;
      title: string;
      completedAt: string | null;
    }>;
  };
}

// Application configuration type
export interface Config {
  igdb: {
    configured: boolean;
    source?: "env" | "database" | undefined;
    clientId?: string;
  };
  xrel?: {
    apiBase: string;
  };
  discord?: {
    webhookConfigured: boolean;
  };
}

// Download-related types shared between frontend and backend
export interface DownloadFile {
  name: string;
  size: number;
  progress: number; // 0-100
  priority: "off" | "low" | "normal" | "high";
  wanted: boolean;
}

export interface DownloadTracker {
  url: string;
  tier: number;
  status: "working" | "updating" | "error" | "inactive";
  seeders?: number | undefined;
  leechers?: number | undefined;
  lastAnnounce?: string | undefined;
  nextAnnounce?: string | undefined;
  error?: string | undefined;
}

export interface DownloadStatus {
  id: string;
  name: string;
  downloadType?: "torrent" | "usenet"; // Type of download
  status:
    | "downloading"
    | "seeding"
    | "completed"
    | "paused"
    | "error"
    | "repairing"
    | "unpacking"
    | "completed_pending_import"
    | "manual_review_required"
    | "imported";
  progress: number; // 0-100
  downloadSpeed?: number | undefined; // bytes per second
  uploadSpeed?: number | undefined; // bytes per second (torrents only)
  eta?: number | undefined; // seconds
  size?: number | undefined; // total bytes
  downloaded?: number | undefined; // bytes downloaded
  // Protocol-specific fields
  seeders?: number | undefined;
  leechers?: number | undefined;
  ratio?: number | undefined;
  // Usenet-specific fields
  repairStatus?: "good" | "repairing" | "failed" | undefined; // Par2 repair status
  unpackStatus?: "unpacking" | "completed" | "failed" | undefined; // Extract/unpack status
  age?: number | undefined; // Age in days
  // Common fields
  error?: string | undefined;
  category?: string | undefined;
  // Questarr tracking fields
  /**
   * True for a finished download that stays on a cloud client: nothing is copied or imported,
   * the user fetches it through a link requested on demand (TorBox "link only" mode).
   */
  linkOnly?: boolean;
  trackedByQuestarr?: boolean; // True if the download was initiated through Questarr
  downloaderCategory?: string; // The category configured on the downloader (for display purposes)
}

export interface DownloadDetails extends DownloadStatus {
  hash?: string | undefined;
  addedDate?: string | undefined;
  completedDate?: string | undefined;
  downloadDir?: string | undefined;
  /**
   * Full path of the download's content root, set only when the client reports it
   * unambiguously (rTorrent multi-file torrents, whose file paths are relative to it).
   */
  contentPath?: string | undefined;
  comment?: string | undefined;
  creator?: string | undefined;
  files: DownloadFile[];
  filesSupport?: "supported" | "unsupported";
  filesSupportReason?: string;
  trackers: DownloadTracker[];
  totalPeers?: number | undefined;
  connectedPeers?: number | undefined;
}

export interface SearchResultItem {
  title: string;
  link: string;
  pubDate: string;
  description?: string;
  category?: string;
  size?: number;
  seeders?: number;
  leechers?: number;
  downloadVolumeFactor?: number;
  uploadVolumeFactor?: number;
  guid?: string;
  comments?: string;
  attributes?: { [key: string]: string };
  indexerId?: string;
  indexerName?: string;
}

export interface SearchResult {
  items: SearchResultItem[];
  total?: number;
  offset?: number;
  errors?: string[];
}

/** Field names of a feed item, as the parser exposes them (e.g. "title", "content:encoded"). */
export type RssFeedMapping = {
  titleField?: string | undefined;
  linkField?: string | undefined;
  /** The field scanned for file-hoster links; empty means every text field of the item. */
  linksField?: string | undefined;
};

export const rssFeedMappingSchema = z
  .object({
    titleField: z.string().trim().max(100).optional(),
    linkField: z.string().trim().max(100).optional(),
    linksField: z.string().trim().max(100).optional(),
  })
  .strict();

export const rssFeeds = sqliteTable("rss_feeds", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  type: text("type").notNull().default("custom"), // 'preset' or 'custom'
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  // Which item fields hold the title, the link and (direct-download feeds) the hoster links.
  mapping: text("mapping", { mode: "json" }).$type<RssFeedMapping>(),
  // Direct-download feed: pull file-hoster links out of each item's content.
  extractLinks: integer("extract_links", { mode: "boolean" }).notNull().default(false),
  lastCheck: integer("last_check", { mode: "timestamp_ms" }),
  status: text("status").default("ok"), // 'ok' or 'error'
  errorMessage: text("error_message"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

export const rssFeedItems = sqliteTable("rss_feed_items", {
  id: text("id").primaryKey(),
  feedId: text("feed_id")
    .notNull()
    .references(() => rssFeeds.id, { onDelete: "cascade" }),
  guid: text("guid").notNull(),
  title: text("title").notNull(),
  link: text("link").notNull(),
  pubDate: integer("pub_date", { mode: "timestamp_ms" }),
  sourceName: text("source_name"),
  igdbGameId: integer("igdb_game_id"),
  igdbGameName: text("igdb_game_name"),
  coverUrl: text("cover_url"),
  // Hoster links found in the item content (direct-download feeds only).
  links: text("links", { mode: "json" }).$type<string[]>(),
  // First magnet link found in the item content (e.g. FitGirl's torrent mirrors).
  magnetLink: text("magnet_link"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

export const insertRssFeedSchema = createInsertSchema(rssFeeds, {
  mapping: () => rssFeedMappingSchema.nullable().optional(),
}).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  lastCheck: true,
  status: true,
  errorMessage: true,
});

export const insertRssFeedItemSchema = createInsertSchema(rssFeedItems).omit({
  id: true,
  createdAt: true,
});

export type RssFeed = typeof rssFeeds.$inferSelect;
export type InsertRssFeed = (typeof insertRssFeedSchema)["_output"];

export type RssFeedItem = typeof rssFeedItems.$inferSelect;
export type InsertRssFeedItem = (typeof insertRssFeedItemSchema)["_output"];

// Import task history
export const IMPORT_TASK_TYPES = [
  "steam_wishlist",
  "file_import",
  "bulk_add",
  "library_transfer",
] as const;
export type ImportTaskType = (typeof IMPORT_TASK_TYPES)[number];

export const IMPORT_TASK_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "completed_with_errors",
  "failed",
] as const;
export type ImportTaskStatus = (typeof IMPORT_TASK_STATUSES)[number];

export const IMPORT_TASK_ITEM_RESULTS = ["added", "skipped", "failed", "fuzzy_match"] as const;
export type ImportTaskItemResult = (typeof IMPORT_TASK_ITEM_RESULTS)[number];

export const importTasks = sqliteTable("import_tasks", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  taskType: text("task_type").notNull().$type<ImportTaskType>(),
  triggeredBy: text("triggered_by").notNull(), // "manual" | "system"
  status: text("status").notNull().default("pending").$type<ImportTaskStatus>(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  totalItems: integer("total_items").notNull().default(0),
  addedItems: integer("added_items").notNull().default(0),
  skippedItems: integer("skipped_items").notNull().default(0),
  failedItems: integer("failed_items").notNull().default(0),
  errorMessage: text("error_message"),
});

export const importTaskItems = sqliteTable(
  "import_task_items",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => importTasks.id, { onDelete: "cascade" }),
    itemName: text("item_name").notNull(),
    result: text("result").notNull().$type<ImportTaskItemResult>(),
    gameId: text("game_id"),
    gameTitle: text("game_title"),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("import_task_items_task_id_idx").on(t.taskId)]
);

export const insertImportTaskSchema = createInsertSchema(importTasks).omit({
  id: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
});

export const insertImportTaskItemSchema = createInsertSchema(importTaskItems).omit({
  id: true,
  createdAt: true,
});

export type ImportTask = typeof importTasks.$inferSelect;
export type InsertImportTask = (typeof insertImportTaskSchema)["_output"];

export type ImportTaskItem = typeof importTaskItems.$inferSelect;
export type InsertImportTaskItem = (typeof insertImportTaskItemSchema)["_output"];

export const DOWNLOAD_EVENT_TYPES = [
  "grabbed",
  "completed",
  "imported",
  "failed",
  "needs_review",
  "removed",
  "blocklisted",
  // A newer version of an owned game taken by the "auto" upgrade policy; the message says why.
  "upgrade",
] as const;
export type DownloadEventType = (typeof DOWNLOAD_EVENT_TYPES)[number];

// Append-only log of what happened to a game's downloads. gameId survives the game being
// deleted as null; gameTitle is a snapshot so the entry still reads sensibly afterwards.
export const downloadEvents = sqliteTable(
  "download_events",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gameId: text("game_id").references(() => games.id, { onDelete: "set null" }),
    gameTitle: text("game_title").notNull(),
    eventType: text("event_type").notNull().$type<DownloadEventType>(),
    releaseTitle: text("release_title").notNull(),
    downloaderName: text("downloader_name"),
    message: text("message"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [index("download_events_user_created_idx").on(t.userId, t.createdAt)]
);

export type DownloadEvent = typeof downloadEvents.$inferSelect;
export type InsertDownloadEvent = Omit<typeof downloadEvents.$inferInsert, "id" | "createdAt">;

export const gameFileCategorySchema = z.enum(["main", "dlc", "update", "extra"]);
export type GameFileCategory = z.infer<typeof gameFileCategorySchema>;

export const gameFiles = sqliteTable(
  "game_files",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    downloadId: text("download_id").references(() => gameDownloads.id, { onDelete: "set null" }),
    originalName: text("original_name").notNull(),
    storedName: text("stored_name").notNull(),
    category: text("category").notNull().$type<GameFileCategory>(),
    // True once the user picked the category by hand; a library scan then keeps it
    // instead of re-deriving it from the folder or file name.
    categoryOverridden: integer("category_overridden", { mode: "boolean" })
      .notNull()
      .default(false),
    filePath: text("file_path").notNull(),
    fileSize: integer("file_size"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [
    index("game_files_game_id_idx").on(t.gameId),
    index("game_files_download_id_idx").on(t.downloadId),
  ]
);

export const insertGameFileSchema = createInsertSchema(gameFiles, {
  category: gameFileCategorySchema,
}).omit({
  id: true,
  // Only set through PATCH /api/games/:gameId/files/category.
  categoryOverridden: true,
  createdAt: true,
});

export type GameFile = typeof gameFiles.$inferSelect;
export type InsertGameFile = (typeof insertGameFileSchema)["_output"];

export const fileIntegrityStatusSchema = z.enum([
  "ok",
  "corrupt",
  "missing",
  "incomplete",
  "unverifiable",
]);
export type FileIntegrityStatus = z.infer<typeof fileIntegrityStatusSchema>;
export const fileIntegritySourceSchema = z.enum(["sidecar", "baseline", "archive"]);
export type FileIntegritySource = z.infer<typeof fileIntegritySourceSchema>;

// Result of the last integrity check of one game file. The primary key is the game file id, so a
// file has at most one row. `checksum` is the SHA-256 recorded the first time the file was seen
// (the baseline later scans compare against) when no SFV/MD5/SHA256 file shipped with the release.
export const fileIntegrity = sqliteTable(
  "file_integrity",
  {
    gameFileId: text("game_file_id")
      .primaryKey()
      .references(() => gameFiles.id, { onDelete: "cascade" }),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    status: text("status").notNull().$type<FileIntegrityStatus>(),
    source: text("source").notNull().$type<FileIntegritySource>(),
    checksum: text("checksum"),
    sizeBytes: integer("size_bytes"),
    mtimeMs: integer("mtime_ms"),
    detail: text("detail"),
    checkedAt: integer("checked_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("file_integrity_game_id_idx").on(t.gameId)]
);

export type FileIntegrity = typeof fileIntegrity.$inferSelect;
export type InsertFileIntegrity = typeof fileIntegrity.$inferInsert;

// Additional folders scanned for games already present on disk outside the
// configured library root (e.g. an older library, a secondary drive). Purely
// a discovery source — importing still goes through the normal library root.
export const rootFolders = sqliteTable("root_folders", {
  id: text("id").primaryKey(),
  path: text("path").notNull().unique(),
  name: text("name"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  // Opt-in, off by default: whether Questarr's normal "delete game + files"
  // flow is allowed to remove files under this folder. Discovery on its own
  // never touches disk; this only affects the explicit delete flow, and only
  // for games whose libraryPath resolves inside this specific folder.
  allowDelete: integer("allow_delete", { mode: "boolean" }).notNull().default(false),
  accessible: integer("accessible", { mode: "boolean" }),
  diskFreeBytes: integer("disk_free_bytes"),
  diskTotalBytes: integer("disk_total_bytes"),
  lastScannedAt: integer("last_scanned_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
    sql`(strftime('%s', 'now') * 1000)`
  ),
});

export const insertRootFolderSchema = createInsertSchema(rootFolders, {
  path: (schema) => schema.trim().min(1, "Path is required"),
  name: (schema) => schema.trim().max(200).optional(),
}).omit({
  id: true,
  accessible: true,
  diskFreeBytes: true,
  diskTotalBytes: true,
  lastScannedAt: true,
  createdAt: true,
});

export const updateRootFolderSchema = z.object({
  path: z.string().trim().min(1).optional(),
  name: z.string().trim().max(200).nullable().optional(),
  enabled: z.boolean().optional(),
  allowDelete: z.boolean().optional(),
});

// Folders the user told the library scan to skip for good (e.g. Proton builds
// next to games in a Steam folder). Matched by folder name within a root
// folder, so they stay ignored across rescans and path edits of the root.
export const libraryScanIgnored = sqliteTable(
  "library_scan_ignored",
  {
    id: text("id").primaryKey(),
    rootFolderId: text("root_folder_id")
      .notNull()
      .references(() => rootFolders.id, { onDelete: "cascade" }),
    folderName: text("folder_name").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [uniqueIndex("library_scan_ignored_root_name_idx").on(t.rootFolderId, t.folderName)]
);

export type LibraryScanIgnored = typeof libraryScanIgnored.$inferSelect;

// Releases the classification pipeline was unsure about, kept for labeling when active
// learning is enabled (docs/RELEASE_CLASSIFICATION.md). Nothing here is ground truth: only a
// row a person verified (status "verified", humanLabel) can be exported as a training example.
export const classificationCandidates = sqliteTable(
  "classification_candidates",
  {
    id: text("id").primaryKey(),
    dedupeKey: text("dedupe_key").notNull(),
    releaseName: text("release_name").notNull(),
    gameTitle: text("game_title"),
    platform: text("platform"),
    sizeBytes: integer("size_bytes"),
    // JSON: why it was collected (low_confidence, disagreement, ...) and what each layer said
    reasons: text("reasons").notNull(),
    signals: text("signals").notNull(),
    priority: integer("priority").notNull().default(0),
    seenCount: integer("seen_count").notNull().default(1),
    // pending | verified | ambiguous | rejected
    status: text("status").notNull().default("pending"),
    humanLabel: text("human_label"),
    notes: text("notes"),
    reviewedAt: integer("reviewed_at", { mode: "timestamp_ms" }),
    suggestedLabel: text("suggested_label"),
    suggestedConfidence: real("suggested_confidence"),
    suggestedModel: text("suggested_model"),
    suggestedAt: integer("suggested_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [uniqueIndex("classification_candidates_dedupe_idx").on(t.dedupeKey)]
);

// Persistent second level behind the in-memory classification caches (docs/RELEASE_CLASSIFICATION.md).
// `id` is "<namespace>:<sha256 of the cache key>": the key carries the pipeline version, mode, model
// versions and provider, so a changed version simply never matches and ages out. `verdict` is JSON.
// Rows are pruned by age and by count; none of this is ground truth.
export const classificationCache = sqliteTable(
  "classification_cache",
  {
    id: text("id").primaryKey(),
    namespace: text("namespace").notNull(),
    verdict: text("verdict").notNull(),
    storedAt: integer("stored_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("classification_cache_stored_at_idx").on(t.storedAt)]
);

export type ClassificationCacheRow = typeof classificationCache.$inferSelect;

export type ClassificationCandidate = typeof classificationCandidates.$inferSelect;
export type InsertClassificationCandidate = typeof classificationCandidates.$inferInsert;

export type RootFolder = typeof rootFolders.$inferSelect;
export type InsertRootFolder = (typeof insertRootFolderSchema)["_output"];
export type UpdateRootFolder = z.infer<typeof updateRootFolderSchema>;

// A file discovered by scanning a game's library folder on disk, as returned by
// GET /api/games/:gameId/files. Distinct from GameFile (a persisted game_files row):
// this reflects the live filesystem scan, not an imported/tracked file. The scan only
// walks into subdirectories to find files within them — it never lists a directory
// itself as an entry.
export interface ScannedGameFile {
  name: string;
  path: string;
  category: GameFileCategory;
  size: number;
}

// Response contract for GET/PUT /api/downloaders/debug-logging, shared so the
// client can validate the payload at runtime instead of trusting a local
// TypeScript annotation.
export const downloaderDebugLoggingResponseSchema = z.object({
  enabled: z.boolean(),
});
export type DownloaderDebugLoggingResponse = z.infer<typeof downloaderDebugLoggingResponseSchema>;

// ── Integration API keys ─────────────────────────────────────────────────────
// Long-lived credentials for machine clients that cannot run the interactive
// login flow (the Playnite extension, scripts, other self-hosted tools). Only a
// SHA-256 hash of the key is stored, so a database leak never yields a usable
// credential; the raw key is shown to the user once, at creation.
// What a key may call. One scope per key; stored as plain text (no CHECK) and
// validated here, so adding a scope never needs a migration.
// `admin` unlocks the configuration surface (downloaders, indexers, Apprise,
// settings, import config) for deployment automation. It is deliberately NOT
// implied by `all`, which only covers the integration API.
export const API_KEY_SCOPES = ["all", "library:write", "read", "requests", "admin"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];
export const DEFAULT_API_KEY_SCOPE: ApiKeyScope = "all";

export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull(),
    // Leading characters of the raw key, kept so the UI can tell two keys apart
    // without being able to reconstruct either of them.
    prefix: text("prefix").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    // Existing keys migrate to all with no expiry.
    scope: text("scope").$type<ApiKeyScope>().notNull().default("all"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("api_keys_key_hash_idx").on(t.keyHash),
    index("api_keys_user_id_idx").on(t.userId),
  ]
);

export const insertApiKeySchema = createInsertSchema(apiKeys, {
  name: (schema) => schema.trim().min(1, "Name is required").max(100, "Name is too long"),
}).omit({
  id: true,
  createdAt: true,
  lastUsedAt: true,
});

export type ApiKey = typeof apiKeys.$inferSelect;

/** Input to storage.addApiKey: omitted scope/expiresAt mean "all routes, never expires". */
export type NewApiKeyInput = {
  userId: string;
  name: string;
  keyHash: string;
  prefix: string;
  scope?: ApiKeyScope;
  expiresAt?: Date | null;
};
export type InsertApiKey = (typeof insertApiKeySchema)["_output"];

// An API key as returned to the client: never includes the hash.
export type ApiKeyPublic = Omit<ApiKey, "keyHash">;

// Response contracts for the /api/api-keys endpoints, shared so the client
// can validate the payload at runtime instead of trusting a local TypeScript
// annotation. Timestamps come back as JSON (ISO strings or null), not the
// `Date` that ApiKey/ApiKeyPublic type as server-side.
export const apiKeyPublicResponseSchema = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  prefix: z.string(),
  createdAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  scope: z.enum(API_KEY_SCOPES),
  expiresAt: z.string().nullable(),
});
export type ApiKeyPublicResponse = z.infer<typeof apiKeyPublicResponseSchema>;

export const apiKeyListResponseSchema = z.array(apiKeyPublicResponseSchema);

// POST /api/api-keys additionally returns the raw key — shown to the user
// exactly once, since the server only ever persists its hash.
export const apiKeyCreatedResponseSchema = apiKeyPublicResponseSchema.extend({
  key: z.string(),
});
export type ApiKeyCreatedResponse = z.infer<typeof apiKeyCreatedResponseSchema>;

// ── External requests ledger ─────────────────────────────────────────────────
// Durable record of a request made by an external request app (SeerrNG). The
// app owns users, approvals and quotas; Questarr only remembers which of its
// own games answers which external request id, so a replayed POST is
// idempotent and status can be read back after either service restarts.
export const INTEGRATION_REQUEST_PROVIDERS = ["seerrng"] as const;
export type IntegrationRequestProvider = (typeof INTEGRATION_REQUEST_PROVIDERS)[number];
export const INTEGRATION_REQUEST_STATUSES = [
  "accepted",
  "searching",
  "failed",
  "cancelled",
] as const;
export type IntegrationRequestStatus = (typeof INTEGRATION_REQUEST_STATUSES)[number];
export const SEERRNG_OPERATING_SYSTEMS = ["windows", "linux", "macos"] as const;
export const SEERRNG_ARCHITECTURES = ["x64", "arm64", "x86", "universal"] as const;
export type SeerrngOperatingSystem = (typeof SEERRNG_OPERATING_SYSTEMS)[number];
export type SeerrngArchitecture = (typeof SEERRNG_ARCHITECTURES)[number];

export const integrationRequests = sqliteTable(
  "integration_requests",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").$type<IntegrationRequestProvider>().notNull().default("seerrng"),
    externalRequestId: text("external_request_id").notNull(),
    // Exact IGDB identity supplied by the request app; null when it sent a title only.
    igdbId: integer("igdb_id"),
    // The game answering the request. Set null if the game is deleted, so the
    // request stays readable (and retryable) instead of vanishing.
    gameId: text("game_id").references(() => games.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    operatingSystem: text("operating_system").$type<SeerrngOperatingSystem>(),
    architecture: text("architecture").$type<SeerrngArchitecture>(),
    status: text("status").$type<IntegrationRequestStatus>().notNull().default("accepted"),
    errorMessage: text("error_message"),
    // JSON of the edition or add-ons the request app selected (contract v2.1); null for a plain game.
    selection: text("selection"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).default(
      sql`(strftime('%s', 'now') * 1000)`
    ),
  },
  (t) => [
    uniqueIndex("integration_requests_user_provider_external_idx").on(
      t.userId,
      t.provider,
      t.externalRequestId
    ),
    index("integration_requests_game_id_idx").on(t.gameId),
    // One live request per game; a cancelled request keeps its gameId until a new one takes over.
    uniqueIndex("integration_requests_live_game_idx")
      .on(t.userId, t.provider, t.gameId)
      .where(sql`${t.gameId} is not null and ${t.status} <> 'cancelled'`),
  ]
);

export type IntegrationRequest = typeof integrationRequests.$inferSelect;

/** What a request asked for beyond the base game: a whole edition, or the missing add-ons. */
export type IntegrationRequestSelection =
  | { kind: "game-content"; mode: "edition"; editionId: number }
  | { kind: "game-content"; mode: "missing-selected"; addonIds: number[] };
export type NewIntegrationRequest = Pick<
  IntegrationRequest,
  "userId" | "externalRequestId" | "title"
> &
  Partial<
    Pick<
      IntegrationRequest,
      "provider" | "igdbId" | "gameId" | "operatingSystem" | "architecture" | "selection"
    >
  >;
export type IntegrationRequestUpdate = Partial<
  Pick<IntegrationRequest, "gameId" | "status" | "errorMessage" | "selection">
>;
