import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  doublePrecision,
  jsonb,
  customType,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import type {
  ApiKeyScope,
  WebhookEventType,
  IntegrationRequestProvider,
  IntegrationRequestStatus,
  SeerrngArchitecture,
  SeerrngOperatingSystem,
  CollectionRules,
  DownloadEventType,
  GameExpansion,
  GameFileCategory,
  FileIntegrityStatus,
  FileIntegritySource,
  ImportTaskItemResult,
  ImportTaskStatus,
  ImportTaskType,
} from "./schema.js";
import type { FormatSpec, ReleaseProfile } from "./release-scoring.js";
import type { SystemRequirements } from "./system-requirements.js";

/**
 * Postgres mirror of shared/schema.ts.
 *
 * This file is RUNTIME ONLY. shared/schema.ts remains the single source of
 * TypeScript types and Zod schemas for the whole codebase (the client imports
 * from it in 47 places); nothing here is re-exported as a type.
 *
 * Do not add Zod schemas, type exports, or helper types to this file. The two
 * schemas are kept structurally identical by shared/schema-parity.ts (compile
 * time) and shared/__tests__/schema-parity.test.ts (runtime) -- server/db/tables.ts
 * casts between them and is only sound because those guards exist.
 *
 * Type mapping rationale, where it is not a straight copy:
 *   integer({mode:"boolean"})      -> boolean       native; same TS type
 *   integer({mode:"timestamp_ms"}) -> timestampMs   see below
 *   text({mode:"json"})            -> jsonb         native; same TS type
 *   real                           -> doublePrecision  sqlite-core real is
 *                                     8-byte, pg real is 4-byte
 *   integer (byte counts)          -> bigint        pg integer is 32-bit, so
 *                                     file sizes and disk capacities overflow
 */

/**
 * Epoch-milliseconds stored as bigint, surfaced as Date.
 *
 * This is the same representation SQLite's integer({mode:"timestamp_ms"}) uses,
 * which is deliberate: raw SQL in storage.ts compares these columns against
 * Date.now(), and a native timestamptz column would reject an integer bind.
 * Keeping the storage representation identical keeps storage.ts free of
 * per-dialect branches.
 *
 * Switching to timestamptz later is a Postgres-only migration
 * (ALTER TABLE ... USING to_timestamp(col / 1000.0)) plus a new body for this
 * type; because the TypeScript type stays Date either way, no application code
 * would change. See docs/DATABASE.md.
 *
 * fromDriver must accept string: node-postgres returns int8 (OID 20) as a
 * string. Do not "fix" that with a global pg.types.setTypeParser(20, Number) --
 * that would change every bigint process-wide, including count(*).
 */
export const timestampMs = customType<{ data: Date; driverData: string | number }>({
  dataType: () => "bigint",
  fromDriver: (v) => new Date(typeof v === "string" ? Number(v) : v),
  toDriver: (v) => v.getTime(),
});

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  steamId64: text("steam_id_64"),
});

export const pathMappings = pgTable("path_mappings", {
  id: text("id").primaryKey(),
  remotePath: text("remote_path").notNull(),
  localPath: text("local_path").notNull(),
  remoteHost: text("remote_host"),
});

export const platformMappings = pgTable("platform_mappings", {
  id: text("id").primaryKey(),
  igdbPlatformId: integer("igdb_platform_id").notNull(),
  sourcePlatformName: text("source_platform_name").notNull(),
});

export const userSettings = pgTable("user_settings", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .references(() => users.id, { onDelete: "cascade" })
    .notNull()
    .unique(),
  autoSearchEnabled: boolean("auto_search_enabled").notNull().default(true),
  autoDownloadEnabled: boolean("auto_download_enabled").notNull().default(false),
  notificationPreferences: text("notification_preferences"),
  searchIntervalHours: integer("search_interval_hours").notNull().default(6),
  igdbRateLimitPerSecond: integer("igdb_rate_limit_per_second").notNull().default(3),
  downloadRules: text("download_rules"),
  lastAutoSearch: timestampMs("last_auto_search"),
  xrelSceneReleases: boolean("xrel_scene_releases").notNull().default(true),
  xrelP2pReleases: boolean("xrel_p2p_releases").notNull().default(false),
  autoSearchUnreleased: boolean("auto_search_unreleased").notNull().default(false),
  upgradePolicy: text("upgrade_policy").notNull().default("notify"),
  steamSyncFailures: integer("steam_sync_failures").notNull().default(0),
  steamSyncEnabled: boolean("steam_sync_enabled").notNull().default(false),
  steamSyncIntervalHours: integer("steam_sync_interval_hours").notNull().default(24),
  lastSteamSync: timestampMs("last_steam_sync"),
  preferredReleaseGroups: text("preferred_release_groups"),
  filterByPreferredGroups: boolean("filter_by_preferred_groups").notNull().default(false),
  releaseNameBlacklist: text("release_name_blacklist"),
  preferredPlatform: text("preferred_platform"),
  linuxAutoSearchPolicy: text("linux_auto_search_policy").notNull().default("off"),
  hideAdultContent: boolean("hide_adult_content").notNull().default(true),
  hideAgeRestrictedContent: boolean("hide_age_restricted_content").notNull().default(true),
  hideShelvedByDefault: boolean("hide_shelved_by_default").notNull().default(true),
  hideOwnedInHasResults: boolean("hide_owned_in_has_results").notNull().default(true),
  // Import Engine Settings
  enablePostProcessing: boolean("enable_post_processing").notNull().default(false),
  autoUnpack: boolean("auto_unpack").notNull().default(false),
  renamePattern: text("rename_pattern").notNull().default("{Platform}/{Title} ({Region})"),
  overwriteExisting: boolean("overwrite_existing").notNull().default(false),
  transferMode: text("transfer_mode").notNull().default("hardlink"),
  importPlatformIds: jsonb("import_platform_ids").$type<number[]>().default([]),
  ignoredExtensions: jsonb("ignored_extensions").$type<string[]>().default([]),
  minFileSize: bigint("min_file_size", { mode: "number" }).notNull().default(0),
  libraryRoot: text("library_root").notNull().default("/data"),
  autoDeleteAfterImport: boolean("auto_delete_after_import").notNull().default(false),
  sortExtras: boolean("sort_extras").notNull().default(false),
  // What happens to the version already in the library when a new one is imported:
  // "off" (kept), "archive" (moved to .questarr-replaced) or "delete".
  upgradeReplaceMode: text("upgrade_replace_mode").notNull().default("off"),
  // A release that is a single file lands in a folder named like the game, as multi-file
  // releases do, instead of directly in the platform folder.
  folderForSingleFiles: boolean("folder_for_single_files").notNull().default(true),
  addonSubfolders: boolean("addon_subfolders").notNull().default(false),
  hardlinkOnly: boolean("hardlink_only").notNull().default(false),
  // Telemetry: opt-in, off by default. When enabled, automatically-detected server
  // errors are sent as a diagnostic report without prompting (see server/error-telemetry.ts).
  telemetryEnabled: boolean("telemetry_enabled").notNull().default(false),
  questsEnabled: boolean("quests_enabled").notNull().default(true),
  updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const systemConfig = pgTable("system_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const games = pgTable("games", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  igdbId: integer("igdb_id"),
  steamAppId: integer("steam_appid"),
  title: text("title").notNull(),
  summary: text("summary"),
  coverUrl: text("cover_url"),
  releaseDate: text("release_date"),
  rating: doublePrecision("rating"),
  platforms: jsonb("platforms").$type<string[]>(),
  targetPlatformId: integer("target_platform_id"),
  targetPlatformName: text("target_platform_name"),
  genres: jsonb("genres").$type<string[]>(),
  themes: jsonb("themes").$type<string[]>(),
  publishers: jsonb("publishers").$type<string[]>(),
  developers: jsonb("developers").$type<string[]>(),
  screenshots: jsonb("screenshots").$type<string[]>(),
  gameModes: jsonb("game_modes").$type<string[]>(),
  ageRatings: jsonb("age_ratings").$type<string[]>(),
  videos: jsonb("videos").$type<Array<{ name: string; videoId: string }>>(),
  source: text("source").default("manual"), // "manual" | "steam" | "api" | "gog" | "epic" | "itch"
  statusSyncSource: text("status_sync_source"),
  igdbWebsites: jsonb("igdb_websites").$type<Array<{ category: number; url: string }>>(),
  expansions: jsonb("expansions").$type<GameExpansion[]>(),
  aggregatedRating: doublePrecision("aggregated_rating"),
  timeToBeatHastily: doublePrecision("time_to_beat_hastily"),
  timeToBeatNormally: doublePrecision("time_to_beat_normally"),
  timeToBeatCompletely: doublePrecision("time_to_beat_completely"),
  status: text("status").notNull().default("wanted"), // Enum validation handled by Zod
  originalReleaseDate: text("original_release_date"),
  releaseStatus: text("release_status").default("upcoming"), // Enum validation handled by Zod
  earlyAccess: boolean("early_access").notNull().default(false),
  hidden: boolean("hidden").notNull().default(false),
  isAdultContent: boolean("is_adult_content").notNull().default(false),
  isAgeRestricted: boolean("is_age_restricted").notNull().default(false),
  userRating: doublePrecision("user_rating"),
  libraryPath: text("library_path"),
  installedVersion: text("installed_version"),
  installedVersionSource: text("installed_version_source"),
  protonTier: text("proton_tier"),
  deckStatus: text("deck_status"),
  linuxCompatCheckedAt: timestampMs("linux_compat_checked_at"),
  systemRequirements: jsonb("system_requirements").$type<SystemRequirements>(),
  requirementsCheckedAt: timestampMs("requirements_checked_at"),
  upgradePolicy: text("upgrade_policy"),
  finishBy: text("finish_by"),
  searchResultsAvailable: boolean("search_results_available").default(false).notNull(),
  searchResultsAvailableAt: timestampMs("search_results_available_at"),
  updateSearchResultsAvailable: boolean("update_search_results_available").default(false).notNull(),
  packsSearchResultsAvailable: boolean("packs_search_results_available").default(false).notNull(),
  addedAt: timestampMs("added_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  completedAt: timestampMs("completed_at"),
});

export const indexers = pgTable("indexers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  apiKey: text("api_key").notNull(),
  protocol: text("protocol").notNull().default("torznab"),
  enabled: boolean("enabled").notNull().default(true),
  priority: integer("priority").notNull().default(1),
  categories: jsonb("categories").$type<string[]>().default([]),
  rssEnabled: boolean("rss_enabled").notNull().default(true),
  autoSearchEnabled: boolean("auto_search_enabled").notNull().default(true),
  // Opt-in per-indexer bypass allowing API keys to be sent over plain HTTP.
  // Off by default: API keys must not travel in clear text unless the user
  // explicitly acknowledges the risk (e.g. an indexer on a trusted LAN that
  // does not support TLS). When this flag is false and the indexer URL uses
  // HTTP, API keys are omitted from every outbound request.
  allowInsecureLan: boolean("allow_insecure_lan").notNull().default(false),
  timeoutSeconds: integer("timeout_seconds"),
  createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const downloaders = pgTable("downloaders", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type").notNull(), // Enum validation handled by Zod
  url: text("url").notNull(),
  port: integer("port"),
  useSsl: boolean("use_ssl").default(false),
  urlPath: text("url_path"),
  // Opt-in per-downloader bypass for TLS certificate validation. Left off by
  // default: a hung/failed TLS handshake should surface as an error, not
  // silently fall back to an insecure connection unless the user explicitly
  // trusts this downloader's self-signed certificate.
  allowSelfSignedCertificate: boolean("allow_self_signed_certificate").notNull().default(false),
  // Opt-in per-downloader bypass allowing credentials to be sent over plain
  // HTTP. Off by default: passwords and API keys must not travel in clear text
  // unless the user explicitly acknowledges the risk (e.g. a download client on
  // a trusted LAN that does not support TLS). Requires `useSsl` to be false
  // (otherwise the connection is already encrypted and this flag is irrelevant).
  allowInsecureLan: boolean("allow_insecure_lan").notNull().default(false),
  username: text("username"),
  password: text("password"),
  enabled: boolean("enabled").notNull().default(true),
  priority: integer("priority").notNull().default(1),
  downloadPath: text("download_path"),
  category: text("category").default("games"),
  label: text("label").default("Questarr"),
  addStopped: boolean("add_stopped").default(false),
  removeCompleted: boolean("remove_completed").default(false),
  postImportCategory: text("post_import_category"),
  settings: text("settings"),
  createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const gameDownloads = pgTable(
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
    fileSize: bigint("file_size", { mode: "number" }),
    category: text("category"),
    linkOnly: boolean("link_only"),
    addedAt: timestampMs("added_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
    completedAt: timestampMs("completed_at"),
  },
  (t) => [uniqueIndex("game_downloads_downloader_hash_idx").on(t.downloaderId, t.downloadHash)]
);

// Legacy table name for backward compatibility during migration
export const legacy_gameDownloads = gameDownloads;

export const xrelNotifiedReleases = pgTable("xrel_notified_releases", {
  id: text("id").primaryKey(),
  gameId: text("game_id")
    .notNull()
    .references(() => games.id, { onDelete: "cascade" }),
  xrelReleaseId: text("xrel_release_id").notNull(),
  createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const releaseBlacklist = pgTable(
  "release_blacklist",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    releaseTitle: text("release_title").notNull(),
    indexerName: text("indexer_name"),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [uniqueIndex("release_blacklist_game_title_idx").on(t.gameId, t.releaseTitle)]
);

export const downloadEvents = pgTable(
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
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("download_events_user_created_idx").on(t.userId, t.createdAt)]
);

export const aiAutoDownloadHolds = pgTable(
  "ai_auto_download_holds",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    releaseTitle: text("release_title").notNull(),
    reason: text("reason").notNull(),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [uniqueIndex("ai_auto_download_holds_game_title_idx").on(t.gameId, t.releaseTitle)]
);

export const releaseProfiles = pgTable("release_profiles", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  minScore: integer("min_score").notNull().default(0),
  protocolPreference: text("protocol_preference").notNull().default("either"),
  requiredTerms: jsonb("required_terms").$type<string[]>().notNull().default([]),
  ignoredTerms: jsonb("ignored_terms").$type<string[]>().notNull().default([]),
  minSeeders: integer("min_seeders").notNull().default(0),
  maxSizeBytes: bigint("max_size_bytes", { mode: "number" }),
  builtInOverrides: jsonb("built_in_overrides")
    .$type<ReleaseProfile["builtInOverrides"]>()
    .notNull()
    .default({}),
  formatScores: jsonb("format_scores").$type<Record<string, number>>().notNull().default({}),
  createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const customFormats = pgTable(
  "custom_formats",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    specs: jsonb("specs").$type<FormatSpec[]>().notNull().default([]),
    score: integer("score").notNull().default(0),
    hardReject: boolean("hard_reject").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
    updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("custom_formats_user_idx").on(t.userId)]
);

export const collections = pgTable(
  "collections",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    type: text("type").notNull().default("manual"),
    rules: jsonb("rules").$type<CollectionRules>(),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("collections_user_idx").on(t.userId)]
);

export const collectionGames = pgTable(
  "collection_games",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    addedAt: timestampMs("added_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [uniqueIndex("collection_games_collection_game_idx").on(t.collectionId, t.gameId)]
);

export const tags = pgTable(
  "tags",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color"),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
    updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("tags_user_idx").on(t.userId)]
);

export const hardwareProfiles = pgTable(
  "hardware_profiles",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("custom"),
    presetKey: text("preset_key"),
    isDefaultFilter: boolean("is_default_filter").notNull().default(false),
    cpuName: text("cpu_name"),
    gpuName: text("gpu_name"),
    ramMb: integer("ram_mb"),
    vramMb: integer("vram_mb"),
    diskFreeMb: integer("disk_free_mb"),
    os: text("os"),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
    updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("hardware_profiles_user_idx").on(t.userId)]
);

export const plannedSessions = pgTable(
  "planned_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    startsAt: timestampMs("starts_at").notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(120),
    invitees: jsonb("invitees").$type<string[]>().notNull().default([]),
    notes: text("notes"),
    reminderMinutes: integer("reminder_minutes"),
    reminderSentAt: timestampMs("reminder_sent_at"),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
    updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [
    index("planned_sessions_user_starts_idx").on(t.userId, t.startsAt),
    index("planned_sessions_game_idx").on(t.gameId),
  ]
);

export const gameTags = pgTable(
  "game_tags",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    addedAt: timestampMs("added_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [uniqueIndex("game_tags_game_tag_idx").on(t.gameId, t.tagId)]
);

export const gameJournalEntries = pgTable(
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
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("game_journal_entries_game_user_idx").on(t.gameId, t.userId)]
);

export const gamePlaySessions = pgTable(
  "game_play_sessions",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    startedAt: timestampMs("started_at").notNull(),
    endedAt: timestampMs("ended_at"),
    source: text("source").notNull().default("manual"),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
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

export const gameStatusEvents = pgTable(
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
    createdAt: timestampMs("created_at")
      .notNull()
      .default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [
    index("game_status_events_game_idx").on(t.gameId),
    index("game_status_events_user_created_idx").on(t.userId, t.createdAt),
  ]
);

export const quests = pgTable(
  "quests",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    period: text("period").notNull(),
    periodStart: text("period_start").notNull(),
    kind: text("kind").notNull(),
    gameId: text("game_id").references(() => games.id, { onDelete: "set null" }),
    target: integer("target").notNull(),
    progress: integer("progress").notNull().default(0),
    status: text("status").notNull().default("active"),
    completedAt: timestampMs("completed_at"),
    createdAt: timestampMs("created_at")
      .notNull()
      .default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [
    uniqueIndex("quests_user_period_kind_idx").on(t.userId, t.period, t.periodStart, t.kind),
    index("quests_user_start_idx").on(t.userId, t.periodStart),
  ]
);

export const gameAchievementProgress = pgTable(
  "game_achievement_progress",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    unlocked: integer("unlocked").notNull().default(0),
    total: integer("total").notNull().default(0),
    rarestName: text("rarest_name"),
    rarestPercent: doublePrecision("rarest_percent"),
    lastUnlockedAt: timestampMs("last_unlocked_at"),
    syncedAt: timestampMs("synced_at")
      .notNull()
      .default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [
    uniqueIndex("game_achievement_progress_unique_idx").on(t.gameId, t.userId, t.provider),
    index("game_achievement_progress_user_idx").on(t.userId),
  ]
);

// Audio files found in a game's folder, with their embedded tags, so a file is only read again when
// its size or modification time changes.
export const gameSoundtrackTracks = pgTable(
  "game_soundtrack_tracks",
  {
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    path: text("path").notNull(), // relative to the game folder
    size: bigint("size", { mode: "number" }).notNull(),
    modifiedAt: timestampMs("modified_at").notNull(),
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
export const ddlJobs = pgTable(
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
    links: jsonb("links").$type<string[]>().notNull(),
    password: text("password"),
    createdAt: timestampMs("created_at")
      .notNull()
      .default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("ddl_jobs_downloader_idx").on(t.downloaderId)]
);

// Bytes a debrid downloader has fetched from one file hoster on one UTC day, so a per-hoster daily
// traffic cap can be enforced. The id is "<downloader id>|<hoster>|<YYYY-MM-DD>".
export const ddlHosterUsage = pgTable(
  "ddl_hoster_usage",
  {
    id: text("id").primaryKey(),
    downloaderId: text("downloader_id")
      .notNull()
      .references(() => downloaders.id, { onDelete: "cascade" }),
    hoster: text("hoster").notNull(),
    day: text("day").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
  },
  (t) => [index("ddl_hoster_usage_downloader_idx").on(t.downloaderId)]
);

export const webhookSubscriptions = pgTable(
  "webhook_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    secret: text("secret").notNull(),
    events: jsonb("events").$type<WebhookEventType[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
    updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("webhook_subscriptions_user_id_idx").on(t.userId)]
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => webhookSubscriptions.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    attempt: integer("attempt").notNull().default(1),
    statusCode: integer("status_code"),
    error: text("error"),
    durationMs: integer("duration_ms"),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("webhook_deliveries_sub_created_idx").on(t.subscriptionId, t.createdAt)]
);

export const gameMilestones = pgTable(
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
    completedAt: timestampMs("completed_at"),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("game_milestones_game_user_idx").on(t.gameId, t.userId)]
);

export const gameManuals = pgTable(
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
    fileSize: bigint("file_size", { mode: "number" }).notNull(),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("game_manuals_game_user_idx").on(t.gameId, t.userId)]
);

export const gameNotes = pgTable(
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
    updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [uniqueIndex("game_notes_game_user_idx").on(t.gameId, t.userId)]
);

export const gameScreenshots = pgTable(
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
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("game_screenshots_game_user_idx").on(t.gameId, t.userId)]
);

export const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  title: text("title").notNull(),
  message: text("message").notNull(),
  link: text("link"),
  read: boolean("read").notNull().default(false),
  createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const rssFeeds = pgTable("rss_feeds", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  type: text("type").notNull().default("custom"), // 'preset' or 'custom'
  enabled: boolean("enabled").notNull().default(true),
  mapping: jsonb("mapping").$type<{
    titleField?: string | undefined;
    linkField?: string | undefined;
    linksField?: string | undefined;
  }>(),
  extractLinks: boolean("extract_links").notNull().default(false),
  lastCheck: timestampMs("last_check"),
  status: text("status").default("ok"), // 'ok' or 'error'
  errorMessage: text("error_message"),
  createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const rssFeedItems = pgTable("rss_feed_items", {
  id: text("id").primaryKey(),
  feedId: text("feed_id")
    .notNull()
    .references(() => rssFeeds.id, { onDelete: "cascade" }),
  guid: text("guid").notNull(),
  title: text("title").notNull(),
  link: text("link").notNull(),
  pubDate: timestampMs("pub_date"),
  sourceName: text("source_name"),
  igdbGameId: integer("igdb_game_id"),
  igdbGameName: text("igdb_game_name"),
  coverUrl: text("cover_url"),
  links: jsonb("links").$type<string[]>(),
  magnetLink: text("magnet_link"),
  createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const importTasks = pgTable("import_tasks", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  taskType: text("task_type").notNull().$type<ImportTaskType>(),
  triggeredBy: text("triggered_by").notNull(), // "manual" | "system"
  status: text("status").notNull().default("pending").$type<ImportTaskStatus>(),
  createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  startedAt: timestampMs("started_at"),
  completedAt: timestampMs("completed_at"),
  totalItems: integer("total_items").notNull().default(0),
  addedItems: integer("added_items").notNull().default(0),
  skippedItems: integer("skipped_items").notNull().default(0),
  failedItems: integer("failed_items").notNull().default(0),
  errorMessage: text("error_message"),
});

export const importTaskItems = pgTable(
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
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [index("import_task_items_task_id_idx").on(t.taskId)]
);

export const gameFiles = pgTable(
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
    categoryOverridden: boolean("category_overridden").notNull().default(false),
    filePath: text("file_path").notNull(),
    fileSize: bigint("file_size", { mode: "number" }),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [
    index("game_files_game_id_idx").on(t.gameId),
    index("game_files_download_id_idx").on(t.downloadId),
  ]
);

export const fileIntegrity = pgTable(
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
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    mtimeMs: bigint("mtime_ms", { mode: "number" }),
    detail: text("detail"),
    checkedAt: timestampMs("checked_at").notNull(),
  },
  (t) => [index("file_integrity_game_id_idx").on(t.gameId)]
);

export const rootFolders = pgTable("root_folders", {
  id: text("id").primaryKey(),
  path: text("path").notNull().unique(),
  name: text("name"),
  enabled: boolean("enabled").notNull().default(true),
  // Opt-in, off by default: whether Questarr's normal "delete game + files"
  // flow is allowed to remove files under this folder. Discovery on its own
  // never touches disk; this only affects the explicit delete flow, and only
  // for games whose libraryPath resolves inside this specific folder.
  allowDelete: boolean("allow_delete").notNull().default(false),
  accessible: boolean("accessible"),
  diskFreeBytes: bigint("disk_free_bytes", { mode: "number" }),
  diskTotalBytes: bigint("disk_total_bytes", { mode: "number" }),
  lastScannedAt: timestampMs("last_scanned_at"),
  createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
});

export const libraryScanIgnored = pgTable(
  "library_scan_ignored",
  {
    id: text("id").primaryKey(),
    rootFolderId: text("root_folder_id")
      .notNull()
      .references(() => rootFolders.id, { onDelete: "cascade" }),
    folderName: text("folder_name").notNull(),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [uniqueIndex("library_scan_ignored_root_name_idx").on(t.rootFolderId, t.folderName)]
);

export const classificationCandidates = pgTable(
  "classification_candidates",
  {
    id: text("id").primaryKey(),
    dedupeKey: text("dedupe_key").notNull(),
    releaseName: text("release_name").notNull(),
    gameTitle: text("game_title"),
    platform: text("platform"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    reasons: text("reasons").notNull(),
    signals: text("signals").notNull(),
    priority: integer("priority").notNull().default(0),
    seenCount: integer("seen_count").notNull().default(1),
    status: text("status").notNull().default("pending"),
    humanLabel: text("human_label"),
    notes: text("notes"),
    reviewedAt: timestampMs("reviewed_at"),
    suggestedLabel: text("suggested_label"),
    suggestedConfidence: doublePrecision("suggested_confidence"),
    suggestedModel: text("suggested_model"),
    suggestedAt: timestampMs("suggested_at"),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
  },
  (t) => [uniqueIndex("classification_candidates_dedupe_idx").on(t.dedupeKey)]
);

export const classificationCache = pgTable(
  "classification_cache",
  {
    id: text("id").primaryKey(),
    namespace: text("namespace").notNull(),
    verdict: text("verdict").notNull(),
    storedAt: timestampMs("stored_at").notNull(),
  },
  (t) => [index("classification_cache_stored_at_idx").on(t.storedAt)]
);

export const apiKeys = pgTable(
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
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
    lastUsedAt: timestampMs("last_used_at"),
    scope: text("scope").$type<ApiKeyScope>().notNull().default("all"),
    expiresAt: timestampMs("expires_at"),
  },
  (t) => [
    uniqueIndex("api_keys_key_hash_idx").on(t.keyHash),
    index("api_keys_user_id_idx").on(t.userId),
  ]
);

export const integrationRequests = pgTable(
  "integration_requests",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").$type<IntegrationRequestProvider>().notNull().default("seerrng"),
    externalRequestId: text("external_request_id").notNull(),
    igdbId: integer("igdb_id"),
    gameId: text("game_id").references(() => games.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    operatingSystem: text("operating_system").$type<SeerrngOperatingSystem>(),
    architecture: text("architecture").$type<SeerrngArchitecture>(),
    status: text("status").$type<IntegrationRequestStatus>().notNull().default("accepted"),
    errorMessage: text("error_message"),
    // JSON of the edition or add-ons the request app selected (contract v2.1); null for a plain game.
    selection: text("selection"),
    createdAt: timestampMs("created_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
    updatedAt: timestampMs("updated_at").default(sql`(EXTRACT(EPOCH FROM now()) * 1000)::bigint`),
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
