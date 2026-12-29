import {
  type User,
  type InsertUser,
  type Game,
  type InsertGame,
  type UpdateGameStatus,
  type Indexer,
  type InsertIndexer,
  type Downloader,
  type InsertDownloader,
  type GameDownload,
  type InsertGameDownload,
  type DownloadSummary,
  type DashboardStatus,
  type Notification,
  type InsertNotification,
  type UserSettings,
  type InsertUserSettings,
  type UpdateUserSettings,
  type XrelNotifiedRelease,
  type InsertXrelNotifiedRelease,
  type RssFeed,
  type InsertRssFeed,
  type RssFeedItem,
  type InsertRssFeedItem,
  type ReleaseBlacklist,
  type ReleaseProfileRow,
  type ReleaseProfileInput,
  type CustomFormatRow,
  type CustomFormatInput,
  type CustomFormatUpdate,
  type InsertReleaseBlacklist,
  type DownloadEvent,
  type InsertDownloadEvent,
  type DownloadEventType,
  type AiAutoDownloadHold,
  type InsertAiAutoDownloadHold,
  type ImportTask,
  type ImportTaskItem,
  type ImportTaskType,
  type ImportTaskItemResult,
  type InsertImportTaskItem,
  type PathMapping,
  type InsertPathMapping,
  type PlatformMapping,
  type InsertPlatformMapping,
  type ImportConfig,
  importConfigSchema,
  type GameFile,
  type InsertGameFile,
  type FileIntegrity,
  type InsertFileIntegrity,
  type GameFileCategory,
  type ApiKey,
  DEFAULT_API_KEY_SCOPE,
  type ApiKeyPublic,
  type WebhookSubscription,
  type WebhookDelivery,
  type NewWebhookSubscriptionInput,
  type UpdateWebhookSubscriptionInput,
  type NewWebhookDeliveryInput,
  type NewApiKeyInput,
  type IntegrationRequest,
  type IntegrationRequestProvider,
  type IntegrationRequestUpdate,
  type NewIntegrationRequest,
  GAME_LINK_REQUIRED_STATUS,
  QUARANTINED_STATUS,
  USER_CURATED_GAME_STATUSES,
  isUserCuratedGameStatus,
  type RootFolder,
  type LibraryScanIgnored,
  type ClassificationCandidate,
  type InsertClassificationCandidate,
  type ClassificationCacheRow,
  type InsertRootFolder,
  type UpdateRootFolder,
  type Collection,
  type InsertCollection,
  type GameJournalEntry,
  type GamePlaySession,
  EDITABLE_PLAY_SESSION_SOURCES,
  isEditablePlaySession,
  type InsertGamePlaySession,
  type InsertGameJournalEntry,
  type GameMilestone,
  type InsertGameMilestone,
  type GameScreenshot,
  type GameManual,
  type GameNote,
  type Tag,
  type InsertTag,
  type UpdateTag,
  type GameTag,
  type InsertGameTag,
  type HardwareProfile,
  type PlannedSession,
  type InsertPlannedSession,
  type UpdatePlannedSession,
  type InsertHardwareProfile,
  type UpdateHardwareProfile,
  type UpgradePolicy,
  DEFAULT_UPGRADE_POLICY,
  type DetectedVersionSource,
  type GameStatusEvent,
  type Quest,
  type InsertQuest,
  type GameAchievementProgress,
  type InsertGameAchievementProgress,
  type DdlJob,
  type InsertDdlJob,
} from "../shared/schema.js";
import {
  users,
  webhookDeliveries,
  webhookSubscriptions,
  games,
  indexers,
  downloaders,
  notifications,
  gameDownloads,
  userSettings,
  systemConfig,
  xrelNotifiedReleases,
  rssFeeds,
  rssFeedItems,
  pathMappings,
  platformMappings,
  importTasks,
  importTaskItems,
  releaseBlacklist,
  releaseProfiles,
  customFormats,
  downloadEvents,
  aiAutoDownloadHolds,
  gameFiles,
  fileIntegrity,
  apiKeys,
  integrationRequests,
  rootFolders,
  libraryScanIgnored,
  collectionGames,
  collections,
  gameJournalEntries,
  gameMilestones,
  gamePlaySessions,
  gameStatusEvents,
  quests,
  gameAchievementProgress,
  ddlJobs,
  ddlHosterUsage,
  gameScreenshots,
  gameManuals,
  gameNotes,
  classificationCache,
  classificationCandidates,
  tags,
  gameTags,
  hardwareProfiles,
  plannedSessions,
} from "./db/tables.js";
import { randomUUID } from "crypto";
import { db } from "./db.js";
import { logger } from "./logger.js";
import { normalizeDownloadHash } from "./download-hash.js";
import {
  eq,
  ne,
  like,
  or,
  sql,
  desc,
  asc,
  and,
  not,
  inArray,
  count,
  max,
  isNull,
  isNotNull,
  type SQL,
  gt,
  gte,
  lt,
  lte,
  exists,
} from "drizzle-orm";
import { containsCI, distinctJoin, affectedRows } from "./sql-compat.js";
import {
  transactionalOps,
  type ExpectedPlaySession,
  type PlaySessionReplacement,
} from "./db/transactional-ops.js";
import { categorizeDownload } from "../shared/download-categorizer.js";
import { canAutoWriteVersion } from "../shared/version-utils.js";
import { DEFAULT_NAMING_PATTERN } from "../shared/naming.js";
import { firstOrThrow, stripUndefined } from "./object-utils.js";
import {
  encryptCredential,
  decryptCredential,
  getCredentialsEncryptionKey,
} from "./credential-crypto.js";

const isUpdateDownload = (title: string): boolean =>
  categorizeDownload(title).category === "update";

// How long an AI auto-download hold blocks re-download before it's treated as expired.
// Holds aren't actively cleaned up on expiry (the row just stops being checked) -- this
// only matters for a release that keeps reappearing in search after being held, so a
// week gives a user ample time to review without holding a release forever.
const AI_AUTO_DOWNLOAD_HOLD_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const STATUS_PRIORITY: Record<string, number> = {
  failed: 4,
  downloading: 3,
  paused: 2,
  completed: 1,
};

function resolveTopStatus(
  a: DownloadSummary["topStatus"],
  b: DownloadSummary["topStatus"]
): DownloadSummary["topStatus"] {
  return (STATUS_PRIORITY[a] ?? 0) >= (STATUS_PRIORITY[b] ?? 0) ? a : b;
}

function buildImportConfigFromSettings(
  settings?: Pick<
    UserSettings,
    | "enablePostProcessing"
    | "autoUnpack"
    | "renamePattern"
    | "overwriteExisting"
    | "transferMode"
    | "importPlatformIds"
    | "ignoredExtensions"
    | "minFileSize"
    | "libraryRoot"
    | "autoDeleteAfterImport"
    | "sortExtras"
    | "upgradeReplaceMode"
    | "folderForSingleFiles"
    | "addonSubfolders"
    | "hardlinkOnly"
  >
): ImportConfig {
  const parsed = importConfigSchema.safeParse({
    enablePostProcessing: settings?.enablePostProcessing ?? false,
    autoUnpack: settings?.autoUnpack ?? false,
    renamePattern: settings?.renamePattern ?? DEFAULT_NAMING_PATTERN,
    overwriteExisting: settings?.overwriteExisting ?? false,
    transferMode: settings?.transferMode ?? "hardlink",
    importPlatformIds: settings?.importPlatformIds ?? [],
    ignoredExtensions: settings?.ignoredExtensions ?? [],
    minFileSize: settings?.minFileSize ?? 0,
    libraryRoot: settings?.libraryRoot ?? "/data",
    autoDeleteAfterImport: settings?.autoDeleteAfterImport ?? false,
    sortExtras: settings?.sortExtras ?? false,
    upgradeReplaceMode: settings?.upgradeReplaceMode ?? "off",
    folderForSingleFiles: settings?.folderForSingleFiles ?? true,
    addonSubfolders: settings?.addonSubfolders ?? false,
    hardlinkOnly: settings?.hardlinkOnly ?? false,
  });

  if (parsed.success) return parsed.data;

  return {
    enablePostProcessing: settings?.enablePostProcessing ?? false,
    autoUnpack: settings?.autoUnpack ?? false,
    renamePattern: settings?.renamePattern ?? DEFAULT_NAMING_PATTERN,
    overwriteExisting: settings?.overwriteExisting ?? false,
    transferMode: "hardlink",
    importPlatformIds: settings?.importPlatformIds ?? [],
    ignoredExtensions: settings?.ignoredExtensions ?? [],
    minFileSize: settings?.minFileSize ?? 0,
    libraryRoot: settings?.libraryRoot ?? "/data",
    autoDeleteAfterImport: settings?.autoDeleteAfterImport ?? false,
    sortExtras: settings?.sortExtras ?? false,
    upgradeReplaceMode: "off",
    folderForSingleFiles: settings?.folderForSingleFiles ?? true,
    addonSubfolders: settings?.addonSubfolders ?? false,
    hardlinkOnly: settings?.hardlinkOnly ?? false,
  };
}

type ImportTaskUpdate = Pick<
  ImportTask,
  | "status"
  | "startedAt"
  | "completedAt"
  | "totalItems"
  | "addedItems"
  | "skippedItems"
  | "failedItems"
  | "errorMessage"
>;

/**
 * Result of resolving a temporary questarr-add-* correlation tag to a real hash.
 * - "updated": the tag row now carries the real hash.
 * - "merged": the tag row was deleted because a real-hash row already tracked
 *   the same torrent; callers must stop processing the deleted record.
 * - "noop": nothing changed (record missing or already has a real hash).
 */
export type UpdateGameDownloadHashOutcome = "updated" | "merged" | "noop";

/** Minimum gap between two "last used" writes for one API key. */
export const API_KEY_TOUCH_INTERVAL_MS = 60_000;

/** Guards for a status write; every one is enforced in the same statement as the write. */
export interface GameStatusWriteOptions {
  preserveCurated?: boolean;
  syncSource?: string;
  allowWanted?: boolean;
  /** Only write while the game still has this status. */
  onlyFrom?: string;
}

export interface IStorage {
  // System Config methods
  getSystemConfig(key: string): Promise<string | undefined>;
  /** Reads several keys in one query, so related keys come from one committed state. */
  getSystemConfigs(keys: readonly string[]): Promise<(string | undefined)[]>;
  setSystemConfig(key: string, value: string): Promise<void>;
  /** Writes several system_config entries atomically -- use for related keys (e.g. a URL + its API key) that must never be observed half-updated. */
  setSystemConfigBatch(entries: { key: string; value: string }[]): Promise<void>;

  // User methods
  getUser(id: string): Promise<User | undefined>;
  getUserByUsername(username: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
  updateUserPassword(userId: string, passwordHash: string): Promise<User | undefined>;
  registerSetupUser(user: InsertUser): Promise<User>;
  updateUserSteamId(userId: string, steamId: string): Promise<User | undefined>;
  getAllUsers(): Promise<User[]>;
  countUsers(): Promise<number>;

  // Game methods
  getGame(id: string): Promise<Game | undefined>;
  getGameByIgdbId(igdbId: number): Promise<Game | undefined>;
  getUserGames(userId: string, includeHidden?: boolean, statuses?: string[]): Promise<Game[]>;
  getAllGames(): Promise<Game[]>; // Keep for admin/debug or global search? Or maybe deprecated.
  getUserGamesByStatus(userId: string, status: string, includeHidden?: boolean): Promise<Game[]>;
  searchUserGames(userId: string, query: string, includeHidden?: boolean): Promise<Game[]>;
  addGame(game: InsertGame): Promise<Game>;
  /**
   * Set a game's status. With `preserveCurated`, the write only applies while the
   * game's *current* status is not one the user set by hand (playing, shelved,
   * completed), checked in the same statement so a status the user picks while
   * a download or import is running can't be overwritten by the pipeline.
   * Returns undefined when nothing was updated.
   *
   * With `syncSource`, the write comes from a library sync (e.g. Playnite): it is recorded as
   * `statusSyncSource` and only applies while the current status is not a user-curated one set
   * by hand, again checked in the same statement. Any write without it clears `statusSyncSource`,
   * so a status the user picks afterwards is protected from the next sync. A sync write also never
   * touches a game that is downloading, nor a wanted one unless `allowWanted` is set.
   */
  updateGameStatus(
    id: string,
    statusUpdate: UpdateGameStatus,
    options?: GameStatusWriteOptions
  ): Promise<Game | undefined>;
  updateGameHidden(id: string, hidden: boolean): Promise<Game | undefined>;
  updateGameUserRating(
    id: string,
    userId: string,
    userRating: number | null
  ): Promise<Game | undefined>;
  updateGameFinishBy(
    id: string,
    userId: string,
    finishBy: string | null
  ): Promise<Game | undefined>;
  updateGameInstalledVersion(
    id: string,
    userId: string,
    installedVersion: string | null
  ): Promise<Game | undefined>;
  /**
   * Sets a game's detected installed version only if it still equals `expected` (null = not
   * set) and was not typed by the user, so a detected version can't overwrite one written in
   * between. `overManual` lets the caller replace a typed version too; it is for a version the
   * caller has already compared and found strictly newer. Returns whether it was written.
   */
  replaceGameInstalledVersion(
    id: string,
    expected: string | null,
    installedVersion: string,
    source?: DetectedVersionSource,
    overManual?: boolean
  ): Promise<boolean>;
  updateGameUpgradePolicy(
    id: string,
    userId: string,
    upgradePolicy: UpgradePolicy | null
  ): Promise<Game | undefined>;
  updateGameSearchResultsAvailable(gameId: string, available: boolean): Promise<void>;
  updateGameSearchResultsByCategory(
    gameId: string,
    availability: { updates: boolean; packs: boolean }
  ): Promise<void>;
  updateGame(id: string, updates: Partial<Game>): Promise<Game | undefined>;
  /**
   * Links a game to a Steam app only while it has no Steam app id and still is the given IGDB
   * game, so an id written in the meantime is kept. With `unclaimedOnly`, also only while no other
   * game of the same user holds the id. Returns the game when it was linked.
   */
  linkSteamAppId(
    id: string,
    igdbId: number | null,
    steamAppId: number,
    options?: { unclaimedOnly?: boolean }
  ): Promise<Game | undefined>;
  updateGamesBatch(updates: { id: string; data: Partial<Game> }[]): Promise<void>;
  removeGame(id: string): Promise<boolean>;
  assignOrphanGamesToUser(userId: string): Promise<number>;

  // Collections (manual lists and smart rule-based groups of games)
  getCollections(userId: string): Promise<Collection[]>;
  getCollection(id: string, userId: string): Promise<Collection | undefined>;
  createCollection(collection: InsertCollection): Promise<Collection>;
  updateCollection(
    id: string,
    userId: string,
    patch: Partial<Omit<InsertCollection, "userId">>
  ): Promise<Collection | undefined>;
  deleteCollection(id: string, userId: string): Promise<boolean>;
  /** Explicit game links of the user's manual collections, as collectionId/gameId pairs. */
  getCollectionLinks(userId: string): Promise<{ collectionId: string; gameId: string }[]>;
  addGameToCollection(collectionId: string, gameId: string): Promise<boolean>;
  removeGameFromCollection(collectionId: string, gameId: string): Promise<boolean>;

  // Hardware profiles (the player's PC or handheld, compared with Steam requirements)
  getHardwareProfiles(userId: string): Promise<HardwareProfile[]>;
  getHardwareProfile(id: string, userId: string): Promise<HardwareProfile | undefined>;
  createHardwareProfile(
    profile: InsertHardwareProfile & { userId: string }
  ): Promise<HardwareProfile>;
  updateHardwareProfile(
    id: string,
    userId: string,
    patch: UpdateHardwareProfile
  ): Promise<HardwareProfile | undefined>;
  deleteHardwareProfile(id: string, userId: string): Promise<boolean>;

  // Planned solo gaming sessions shown in the Calendar
  getPlannedSessions(userId: string, range?: { from?: Date; to?: Date }): Promise<PlannedSession[]>;
  getPlannedSession(id: string, userId: string): Promise<PlannedSession | undefined>;
  createPlannedSession(
    session: InsertPlannedSession & { userId: string }
  ): Promise<PlannedSession | undefined>;
  updatePlannedSession(
    id: string,
    userId: string,
    patch: UpdatePlannedSession
  ): Promise<PlannedSession | undefined>;
  deletePlannedSession(id: string, userId: string): Promise<boolean>;
  /** Sessions whose reminder lead time has been reached and that were not reminded yet. */
  getDueSessionReminders(now: Date): Promise<PlannedSession[]>;
  markSessionReminderSent(
    id: string,
    sentAt: Date,
    expected: { startsAt: Date; reminderMinutes: number | null }
  ): Promise<boolean>;
  /** Undoes a claim made by markSessionReminderSent when delivery failed, so it is retried. */
  releaseSessionReminder(id: string, sentAt: Date): Promise<void>;

  // Tag methods (user-defined labels for games)
  getTags(userId: string): Promise<Tag[]>;
  getTag(id: string, userId: string): Promise<Tag | undefined>;
  createTag(tag: InsertTag & { userId: string }): Promise<Tag>;
  updateTag(id: string, userId: string, patch: UpdateTag): Promise<Tag | undefined>;
  deleteTag(id: string, userId: string): Promise<boolean>;
  getGameTags(gameId: string): Promise<GameTag[]>;
  getGamesByTag(tagId: string, userId: string): Promise<string[]>;
  getTagsByIds(tagIds: string[]): Promise<Tag[]>;
  getGamesByIds(gameIds: string[]): Promise<Game[]>;
  addTagToGame(gameTag: InsertGameTag): Promise<GameTag>;
  removeTagFromGame(gameId: string, tagId: string): Promise<boolean>;

  // Game journal methods (local-only notes while playing)
  getGameJournalEntries(gameId: string, userId: string): Promise<GameJournalEntry[]>;
  addGameJournalEntry(entry: InsertGameJournalEntry): Promise<GameJournalEntry>;
  deleteGameJournalEntry(id: string, gameId: string, userId: string): Promise<boolean>;

  // Play session methods (time spent per game: manual entries and a start/stop timer)
  getGamePlaySessions(gameId: string, userId: string): Promise<GamePlaySession[]>;
  getUserPlaySessions(userId: string): Promise<GamePlaySession[]>;
  /** The user's status history (one row per status change), oldest first. */
  getUserGameStatusEvents(userId: string): Promise<GameStatusEvent[]>;

  // Backlog quests
  /** The user's quests, newest period first. */
  getUserQuests(userId: string): Promise<Quest[]>;
  /** Adds quests; one that already exists for the same user, period and kind is left alone. */
  addQuests(rows: InsertQuest[]): Promise<void>;
  updateQuest(
    id: string,
    patch: Partial<Pick<Quest, "progress" | "status" | "completedAt">>
  ): Promise<boolean>;
  // Achievement progress (one row per game, user and provider)
  getUserAchievementProgress(userId: string): Promise<GameAchievementProgress[]>;
  /** Insert or replace the row for (gameId, userId, provider). */
  upsertAchievementProgress(
    progress: Omit<InsertGameAchievementProgress, "id">
  ): Promise<GameAchievementProgress>;
  /** Drop every stored row of one provider for the user (the linked account changed). */
  /** Forget a provider's rows of one user: all of them, or only those of the given games. */
  deleteAchievementProgress(userId: string, provider: string, gameIds?: string[]): Promise<void>;

  // Direct-download (DDL) jobs
  addDdlJob(job: InsertDdlJob): Promise<DdlJob>;
  getDdlJob(id: string): Promise<DdlJob | undefined>;
  getDdlJobsByDownloader(downloaderId: string): Promise<DdlJob[]>;
  deleteDdlJob(id: string): Promise<void>;
  /** Adds bytes (negative gives them back, never below zero) to a downloader's tally for one hoster on one UTC day (YYYY-MM-DD). */
  addDdlHosterBytes(
    downloaderId: string,
    hoster: string,
    day: string,
    bytes: number
  ): Promise<void>;
  /** Bytes fetched per hoster by a downloader on one UTC day. */
  getDdlHosterUsage(downloaderId: string, day: string): Promise<Record<string, number>>;
  /** The user's running timer (a session with no end), if any. */
  getRunningPlaySession(userId: string): Promise<GamePlaySession | undefined>;
  addGamePlaySession(
    session: Omit<InsertGamePlaySession, "id" | "createdAt">
  ): Promise<GamePlaySession>;
  /** Ends a running session; resolves to `undefined` if it is missing or already ended. */
  stopGamePlaySession(
    id: string,
    userId: string,
    endedAt: Date
  ): Promise<GamePlaySession | undefined>;
  deleteGamePlaySession(id: string, gameId: string, userId: string): Promise<boolean>;
  /** Moves a finished manual or timer session; `undefined` if it is missing, running or imported. */
  updateGamePlaySession(
    id: string,
    gameId: string,
    userId: string,
    times: { startedAt: Date; endedAt: Date },
    expected: { startedAt: Date; endedAt: Date }
  ): Promise<GamePlaySession | undefined>;
  /** Swaps finished manual or timer sessions for new ones in one transaction (merge, split). */
  replaceGamePlaySessions(
    userId: string,
    gameId: string,
    expected: ExpectedPlaySession[],
    replacements: PlaySessionReplacement[]
  ): Promise<GamePlaySession[] | undefined>;

  // Game milestone methods (manual "successes" checklist)
  getGameMilestones(gameId: string, userId: string): Promise<GameMilestone[]>;
  addGameMilestone(milestone: InsertGameMilestone): Promise<GameMilestone>;
  updateGameMilestone(
    id: string,
    gameId: string,
    userId: string,
    completed: boolean
  ): Promise<GameMilestone | undefined>;
  deleteGameMilestone(id: string, gameId: string, userId: string): Promise<boolean>;

  // Game screenshot methods
  getGameScreenshots(gameId: string, userId: string): Promise<GameScreenshot[]>;
  addGameScreenshot(screenshot: {
    gameId: string;
    userId: string;
    filePath: string;
    caption?: string | null;
  }): Promise<GameScreenshot>;
  updateGameScreenshotCaption(
    id: string,
    gameId: string,
    userId: string,
    caption: string | null
  ): Promise<GameScreenshot | undefined>;
  deleteGameScreenshot(id: string, userId: string): Promise<GameScreenshot | undefined>;

  getGameManuals(gameId: string, userId: string): Promise<GameManual[]>;
  addGameManual(manual: {
    gameId: string;
    userId: string;
    filePath: string;
    title: string;
    fileSize: number;
  }): Promise<GameManual>;
  renameGameManual(
    id: string,
    gameId: string,
    userId: string,
    title: string
  ): Promise<GameManual | undefined>;
  deleteGameManual(id: string, gameId: string, userId: string): Promise<GameManual | undefined>;

  getGameNote(gameId: string, userId: string): Promise<GameNote | undefined>;
  saveGameNote(gameId: string, userId: string, body: string): Promise<GameNote>;
  /**
   * Saves only if the stored note is still at `revision` (its `updatedAt` in ms; null means no
   * note yet). Returns null when someone else saved in between, so the caller can report it.
   */
  saveGameNoteIfRevision(
    gameId: string,
    userId: string,
    body: string,
    revision: number | null
  ): Promise<GameNote | null>;

  // Indexer methods
  getAllIndexers(): Promise<Indexer[]>;
  getIndexer(id: string): Promise<Indexer | undefined>;
  getEnabledIndexers(): Promise<Indexer[]>;
  addIndexer(indexer: InsertIndexer): Promise<Indexer>;
  updateIndexer(id: string, updates: Partial<InsertIndexer>): Promise<Indexer | undefined>;
  removeIndexer(id: string): Promise<boolean>;
  syncIndexers(
    indexers: Partial<Indexer>[]
  ): Promise<{ added: number; updated: number; failed: number; errors: string[] }>;

  // Downloader methods
  getAllDownloaders(): Promise<Downloader[]>;
  getDownloader(id: string): Promise<Downloader | undefined>;
  getEnabledDownloaders(): Promise<Downloader[]>;
  addDownloader(downloader: InsertDownloader): Promise<Downloader>;
  updateDownloader(id: string, updates: Partial<InsertDownloader>): Promise<Downloader | undefined>;
  removeDownloader(id: string): Promise<boolean>;

  // GameDownload methods
  getDownloadingGameDownloads(): Promise<GameDownload[]>;
  // Usenet downloads marked "failed" since `since` that still carry a real downloader id
  // (not a pending "questarr-add-" tag), so a job the user repaired in the client can be revived.
  getRecentFailedUsenetDownloads(since: Date): Promise<GameDownload[]>;
  getPendingImportReviews(userId: string): Promise<GameDownload[]>;
  // Downloads whose linked game record couldn't be found (status "game_link_required").
  // Unlike getPendingImportReviews, this can't be scoped by userId — there's no game
  // row left to join against to determine ownership.
  getUnlinkedImportReviews(): Promise<GameDownload[]>;
  // Downloads quarantined by the pre-import security scan (status "quarantined").
  getQuarantinedDownloads(userId: string): Promise<GameDownload[]>;
  getGameDownload(id: string, userId?: string): Promise<GameDownload | undefined>;
  getDownloadsByGameId(
    gameId: string
  ): Promise<(GameDownload & { downloaderName: string | null })[]>;
  // `linkOnly` records how a completed row was delivered (see gameDownloads.linkOnly).
  updateGameDownloadStatus(
    id: string,
    status: string,
    errorMessage?: string | null,
    linkOnly?: boolean
  ): Promise<void>;
  // Resolves a temporary correlation-tag hash (from an async qBittorrent add)
  // to the real torrent hash once it becomes known. No-op if the record already
  // has a real hash or doesn't exist. If another row already tracks the same
  // (downloaderId, downloadHash) — e.g. claimed before cron resolved the tag —
  // the stale tag row is deleted and "merged" is returned, so callers can stop
  // processing the now-deleted record instead of acting on a stale id.
  updateGameDownloadHash(id: string, downloadHash: string): Promise<UpdateGameDownloadHashOutcome>;
  // Attaches a "game_link_required" download to the given game and drops it back into
  // the normal "manual_review_required" path-review flow.
  relinkGameDownload(id: string, gameId: string): Promise<GameDownload | undefined>;
  // Dismisses a "game_link_required" download without linking it to a game.
  // Conditional on the download still being game_link_required at write time,
  // so it can't race with a concurrent relinkGameDownload for the same id.
  completeUnlinkedGameDownload(id: string): Promise<GameDownload | undefined>;
  addGameDownload(gameDownload: InsertGameDownload): Promise<GameDownload | undefined>;
  removeGameDownload(id: string, gameId: string): Promise<boolean>;
  getDownloadSummaryByGame(userId: string): Promise<Record<string, DownloadSummary>>;
  getTrackedDownloadKeys(): Promise<Set<string>>;
  getTrackedDownloadGameStatuses(): Promise<Map<string, string>>;
  // Lightweight aggregate stats for the /api/status dashboard endpoint.
  getDashboardStatus(userId: string): Promise<DashboardStatus>;

  // Notification methods
  getNotifications(userId: string, limit?: number): Promise<Notification[]>;
  getUnreadNotificationsCount(userId: string): Promise<number>;
  addNotification(notification: InsertNotification): Promise<Notification>;
  addNotificationsBatch(notifications: InsertNotification[]): Promise<Notification[]>;
  markNotificationAsRead(id: string, userId: string): Promise<Notification | undefined>;
  markAllNotificationsAsRead(userId: string): Promise<void>;
  deleteReadNotifications(userId: string): Promise<void>;
  // RSS Feed methods
  getAllRssFeeds(): Promise<RssFeed[]>;
  getRssFeed(id: string): Promise<RssFeed | undefined>;
  addRssFeed(feed: InsertRssFeed): Promise<RssFeed>;
  /** Adds several feeds in one statement: either all of them are stored or none. */
  addRssFeeds(feeds: InsertRssFeed[]): Promise<RssFeed[]>;
  updateRssFeed(id: string, updates: Partial<RssFeed>): Promise<RssFeed | undefined>;
  removeRssFeed(id: string): Promise<boolean>;
  getRssFeedItem(id: string): Promise<RssFeedItem | undefined>;
  getRssFeedItems(feedId: string): Promise<RssFeedItem[]>;
  getAllRssFeedItems(limit?: number): Promise<RssFeedItem[]>;
  addRssFeedItem(item: InsertRssFeedItem): Promise<RssFeedItem>;
  getRssFeedItemByGuid(guid: string): Promise<RssFeedItem | undefined>;
  updateRssFeedItem(
    id: string,
    updates: Partial<InsertRssFeedItem>
  ): Promise<RssFeedItem | undefined>;

  // UserSettings methods
  getUserSettings(userId: string): Promise<UserSettings | undefined>;
  createUserSettings(settings: InsertUserSettings): Promise<UserSettings>;
  updateUserSettings(
    userId: string,
    updates: UpdateUserSettings
  ): Promise<UserSettings | undefined>;

  // Release scoring (profile + custom formats), one profile per user
  getReleaseProfile(userId: string): Promise<ReleaseProfileRow | undefined>;
  saveReleaseProfile(userId: string, input: ReleaseProfileInput): Promise<ReleaseProfileRow>;
  getCustomFormats(userId: string): Promise<CustomFormatRow[]>;
  createCustomFormat(userId: string, input: CustomFormatInput): Promise<CustomFormatRow>;
  updateCustomFormat(
    userId: string,
    id: string,
    updates: CustomFormatUpdate
  ): Promise<CustomFormatRow | undefined>;
  deleteCustomFormat(userId: string, id: string): Promise<boolean>;

  // xREL notified releases (for notifications + "on xREL" indicator)
  addXrelNotifiedRelease(insert: InsertXrelNotifiedRelease): Promise<XrelNotifiedRelease>;
  hasXrelNotifiedRelease(gameId: string, xrelReleaseId: string): Promise<boolean>;
  getGameIdsWithXrelReleases(): Promise<string[]>;
  getWantedGamesGroupedByUser(): Promise<Map<string, Game[]>>;

  // Path Mapping methods
  getPathMappings(): Promise<PathMapping[]>;
  getPathMapping(id: string): Promise<PathMapping | undefined>;
  addPathMapping(mapping: InsertPathMapping): Promise<PathMapping>;
  updatePathMapping(
    id: string,
    updates: Partial<InsertPathMapping>
  ): Promise<PathMapping | undefined>;
  removePathMapping(id: string): Promise<boolean>;

  // Platform Mapping methods
  getPlatformMappings(): Promise<PlatformMapping[]>;
  getPlatformMapping(igdbPlatformId: number): Promise<PlatformMapping | undefined>;
  addPlatformMapping(mapping: InsertPlatformMapping): Promise<PlatformMapping>;
  seedPlatformMappingsIfEmpty(
    mappings: InsertPlatformMapping[]
  ): Promise<{ seeded: boolean; count: number }>;
  updatePlatformMapping(
    id: string,
    updates: Partial<InsertPlatformMapping>
  ): Promise<PlatformMapping | undefined>;
  removePlatformMapping(id: string): Promise<boolean>;

  // Config Accessors (Helper methods)
  getImportConfig(userId?: string): Promise<ImportConfig>;

  // Release blacklist methods
  addReleaseBlacklist(entry: InsertReleaseBlacklist): Promise<ReleaseBlacklist>;
  getReleaseBlacklist(gameId: string): Promise<ReleaseBlacklist[]>;
  getAllReleaseBlacklists(userId: string): Promise<(ReleaseBlacklist & { gameTitle: string })[]>;
  removeReleaseBlacklist(id: string, gameId: string): Promise<boolean>;
  removeAllReleaseBlacklists(userId: string): Promise<number>;
  getReleaseBlacklistSet(gameId: string): Promise<Set<string>>;

  // Download event log (Activity > History)
  addDownloadEvent(event: InsertDownloadEvent): Promise<void>;
  getDownloadEvents(
    userId: string,
    options?: { eventType?: DownloadEventType; search?: string; limit?: number; offset?: number }
  ): Promise<{ events: DownloadEvent[]; total: number }>;
  deleteDownloadEventsOlderThan(cutoffMs: number): Promise<number>;

  // AI auto-download hold methods (TypeSafe review holds -- see aiAutoDownloadHolds in schema)
  // Returns true when a new hold row was created, false when one already existed --
  // callers use this to send the review notification only once, at the moment of the hold.
  recordAiAutoDownloadHold(entry: InsertAiAutoDownloadHold): Promise<boolean>;
  hasAiAutoDownloadHold(gameId: string, releaseTitle: string): Promise<boolean>;
  clearAiAutoDownloadHold(gameId: string, releaseTitle: string): Promise<void>;

  // Import task history methods
  createImportTask(data: {
    userId: string;
    taskType: ImportTaskType;
    triggeredBy: "manual" | "system";
  }): Promise<ImportTask>;
  startImportTask(id: string): Promise<void>;
  updateImportTask(id: string, updates: Partial<ImportTaskUpdate>): Promise<void>;
  addImportTaskItem(item: InsertImportTaskItem): Promise<ImportTaskItem>;
  addImportTaskItemsBatch(items: InsertImportTaskItem[]): Promise<ImportTaskItem[]>;
  getImportTasks(userId: string, limit?: number, offset?: number): Promise<ImportTask[]>;
  getImportTask(id: string): Promise<ImportTask | undefined>;
  getImportTaskItems(taskId: string): Promise<ImportTaskItem[]>;
  deleteImportTasksOlderThan(cutoffMs: number): Promise<number>;

  // GameFile methods
  getGameFiles(gameId: string): Promise<GameFile[]>;
  getGameFile(id: string): Promise<GameFile | undefined>;
  getGameFilesByDownload(downloadId: string): Promise<GameFile[]>;
  addGameFile(file: InsertGameFile): Promise<GameFile>;
  addGameFilesBatch(files: InsertGameFile[]): Promise<GameFile[]>;
  /** Sets a user-chosen category and marks it so later scans keep it. */
  updateGameFileCategory(id: string, category: GameFileCategory): Promise<GameFile | undefined>;
  updateGameFilePath(id: string, filePath: string): Promise<GameFile | undefined>;
  removeGameFile(id: string): Promise<boolean>;
  removeGameFilesByGameId(gameId: string): Promise<number>;
  /** Every game file across the library (integrity scans walk all of them). */
  getAllGameFiles(): Promise<GameFile[]>;

  // File integrity results (one row per game file)
  getFileIntegrity(gameId?: string): Promise<FileIntegrity[]>;
  upsertFileIntegrity(row: InsertFileIntegrity): Promise<void>;

  // RootFolder methods (extra directories scanned for games already on disk)
  getAllRootFolders(): Promise<RootFolder[]>;
  getEnabledRootFolders(): Promise<RootFolder[]>;
  getRootFolder(id: string): Promise<RootFolder | undefined>;
  getRootFolderByPath(path: string): Promise<RootFolder | undefined>;
  addRootFolder(folder: InsertRootFolder): Promise<RootFolder>;
  updateRootFolder(id: string, updates: UpdateRootFolder): Promise<RootFolder | undefined>;
  updateRootFolderHealth(
    id: string,
    health: { accessible: boolean; diskFreeBytes: number | null; diskTotalBytes: number | null }
  ): Promise<RootFolder | undefined>;
  touchRootFolderScanned(id: string): Promise<void>;
  removeRootFolder(id: string): Promise<boolean>;
  // Folders skipped by the library scan for good (Needs Review "Ignore")
  getIgnoredScanFolders(rootFolderId?: string): Promise<LibraryScanIgnored[]>;
  /** Idempotent: ignoring an already ignored folder returns the existing row. */
  addIgnoredScanFolder(rootFolderId: string, folderName: string): Promise<LibraryScanIgnored>;
  removeIgnoredScanFolder(id: string): Promise<LibraryScanIgnored | undefined>;

  // Active-learning candidates (releases kept for labeling; never ground truth by themselves)
  /** Inserts a candidate, or counts one more sighting of the existing one with the same key. */
  upsertClassificationCandidate(
    input: InsertClassificationCandidate
  ): Promise<{ candidate: ClassificationCandidate; created: boolean }>;
  getClassificationCandidates(filter?: { status?: string }): Promise<ClassificationCandidate[]>;
  countClassificationCandidates(filter?: { status?: string }): Promise<number>;
  getClassificationCandidate(id: string): Promise<ClassificationCandidate | undefined>;
  updateClassificationCandidate(
    id: string,
    patch: Partial<Omit<InsertClassificationCandidate, "id" | "dedupeKey">>
  ): Promise<ClassificationCandidate | undefined>;
  /** Deletes every candidate, or only those with the given status. Returns how many. */
  deleteClassificationCandidates(status?: string): Promise<number>;

  // Persistent classification cache (second level behind the in-memory caches; never ground truth)
  getClassificationCacheEntry(id: string): Promise<ClassificationCacheRow | undefined>;
  putClassificationCacheEntry(row: ClassificationCacheRow): Promise<void>;
  /** Drops rows stored before `olderThan`, then the oldest ones beyond `maxRows`. Returns how many. */
  pruneClassificationCache(olderThan: Date, maxRows: number): Promise<number>;
  countClassificationCache(): Promise<number>;
  /** Empties the cache and returns how many rows it held. */
  clearClassificationCache(): Promise<number>;

  // Integration API key methods
  getApiKeys(userId: string): Promise<ApiKeyPublic[]>;
  /** Throws "API key limit reached" (as a plain Error) if the user already has maxKeys. */
  addApiKey(key: NewApiKeyInput, maxKeys: number): Promise<ApiKeyPublic>;
  getApiKeyByHash(keyHash: string): Promise<ApiKey | undefined>;
  touchApiKey(id: string): Promise<void>;
  removeApiKey(id: string, userId: string): Promise<boolean>;

  // Outbound webhooks. Subscription reads return the stored (encrypted) secret: only the
  // dispatcher uses it; routes must strip it with toPublicWebhookSubscription.
  getWebhookSubscriptions(userId: string): Promise<WebhookSubscription[]>;
  getWebhookSubscription(id: string, userId: string): Promise<WebhookSubscription | undefined>;
  /** Enabled subscriptions across all users, for event dispatch. */
  getEnabledWebhookSubscriptions(): Promise<WebhookSubscription[]>;
  addWebhookSubscription(input: NewWebhookSubscriptionInput): Promise<WebhookSubscription>;
  updateWebhookSubscription(
    id: string,
    userId: string,
    patch: UpdateWebhookSubscriptionInput
  ): Promise<WebhookSubscription | undefined>;
  removeWebhookSubscription(id: string, userId: string): Promise<boolean>;
  addWebhookDelivery(input: NewWebhookDeliveryInput): Promise<WebhookDelivery>;
  /** Newest first. */
  getWebhookDeliveries(subscriptionId: string, limit: number): Promise<WebhookDelivery[]>;
  /** Keeps the newest `keepPerSubscription` attempts of each subscription; returns rows removed. */
  pruneWebhookDeliveries(keepPerSubscription: number): Promise<number>;

  // External request ledger (SeerrNG), always scoped to the owning user.
  getIntegrationRequest(
    userId: string,
    externalRequestId: string,
    provider?: IntegrationRequestProvider
  ): Promise<IntegrationRequest | undefined>;
  /** Inserts a request, or returns the existing row for the same (user, provider, id) with created=false. */
  addIntegrationRequest(
    request: NewIntegrationRequest
  ): Promise<{ request: IntegrationRequest; created: boolean }>;
  updateIntegrationRequest(
    userId: string,
    externalRequestId: string,
    updates: IntegrationRequestUpdate,
    provider?: IntegrationRequestProvider
  ): Promise<IntegrationRequest | undefined>;
  /** The request currently linked to a game, so one game never answers two requests. */
  getIntegrationRequestByGameId(
    userId: string,
    gameId: string,
    provider?: IntegrationRequestProvider
  ): Promise<IntegrationRequest | undefined>;
  /** All requests of a user, to relate requests that name the same add-on. */
  getIntegrationRequests(
    userId: string,
    provider?: IntegrationRequestProvider
  ): Promise<IntegrationRequest[]>;
}

/** A note's revision is its `updatedAt`; every write must move it forward, even within one ms. */
function nextNoteRevision() {
  const now = Date.now();
  return sql`CASE WHEN ${gameNotes.updatedAt} >= ${now} THEN ${gameNotes.updatedAt} + 1 ELSE ${now} END`;
}

export class MemStorage implements IStorage {
  private users: Map<string, User>;
  private games: Map<string, Game>;
  private indexers: Map<string, Indexer>;
  private downloaders: Map<string, Downloader>;
  private notifications: Map<string, Notification>;
  private gameDownloads: Map<string, GameDownload>;
  private userSettings: Map<string, UserSettings>;
  private systemConfig: Map<string, string>;
  private xrelNotified: Map<string, XrelNotifiedRelease>;
  private rssFeeds: Map<string, RssFeed>;
  private rssFeedItems: Map<string, RssFeedItem>;
  private readonly pathMappings: Map<string, PathMapping>;
  private readonly platformMappings: Map<string, PlatformMapping>;
  private releaseBlacklists: Map<string, ReleaseBlacklist>;
  private releaseProfiles: Map<string, ReleaseProfileRow>;
  private customFormats: Map<string, CustomFormatRow>;
  private downloadEventLog: DownloadEvent[];
  private aiAutoDownloadHolds: Map<string, AiAutoDownloadHold>;
  private gameFiles: Map<string, GameFile>;
  private fileIntegrity = new Map<string, FileIntegrity>();
  private rootFolders: Map<string, RootFolder>;
  private ignoredScanFolders: Map<string, LibraryScanIgnored>;
  private classificationCandidates: Map<string, ClassificationCandidate>;
  private classificationCacheRows: Map<string, ClassificationCacheRow>;
  private apiKeys: Map<string, ApiKey>;
  private webhookSubscriptionRows: Map<string, WebhookSubscription>;
  private webhookDeliveryRows: Map<string, WebhookDelivery>;
  private integrationRequests: Map<string, IntegrationRequest>;
  private collections: Map<string, Collection>;
  private collectionGames: Map<string, { id: string; collectionId: string; gameId: string }>;
  private tags: Map<string, Tag>;
  private hardwareProfiles: Map<string, HardwareProfile>;
  private plannedSessions: Map<string, PlannedSession>;
  private gameTags: Map<string, GameTag>;
  private gameJournalEntries: Map<string, GameJournalEntry>;
  private gameMilestones: Map<string, GameMilestone>;
  private gamePlaySessions: Map<string, GamePlaySession>;
  private gameStatusEvents: GameStatusEvent[];
  private quests: Quest[];
  private achievementProgress: Map<string, GameAchievementProgress>;
  private ddlJobs = new Map<string, DdlJob>();
  private ddlHosterUsage = new Map<string, number>();
  private gameScreenshots: Map<string, GameScreenshot>;
  private gameManuals: Map<string, GameManual>;
  private gameNotes: Map<string, GameNote>;

  constructor() {
    this.users = new Map();
    this.games = new Map();
    this.indexers = new Map();
    this.downloaders = new Map();
    this.notifications = new Map();
    this.gameDownloads = new Map();
    this.userSettings = new Map();
    this.systemConfig = new Map();
    this.xrelNotified = new Map();
    this.rssFeeds = new Map();
    this.rssFeedItems = new Map();
    this.pathMappings = new Map();
    this.platformMappings = new Map();
    this.releaseBlacklists = new Map();
    this.releaseProfiles = new Map();
    this.customFormats = new Map();
    this.downloadEventLog = [];
    this.aiAutoDownloadHolds = new Map();
    this.gameFiles = new Map();
    this.rootFolders = new Map();
    this.ignoredScanFolders = new Map();
    this.classificationCandidates = new Map();
    this.classificationCacheRows = new Map();
    this.webhookSubscriptionRows = new Map();
    this.webhookDeliveryRows = new Map();
    this.apiKeys = new Map();
    this.integrationRequests = new Map();
    this.collections = new Map();
    this.collectionGames = new Map();
    this.tags = new Map();
    this.hardwareProfiles = new Map();
    this.plannedSessions = new Map();
    this.gameTags = new Map();
    this.gameJournalEntries = new Map();
    this.gameMilestones = new Map();
    this.gamePlaySessions = new Map();
    this.gameStatusEvents = [];
    this.quests = [];
    this.achievementProgress = new Map();
    this.gameScreenshots = new Map();
    this.gameManuals = new Map();
    this.gameNotes = new Map();
  }

  // System Config methods
  async getSystemConfig(key: string): Promise<string | undefined> {
    return this.systemConfig.get(key);
  }

  async getSystemConfigs(keys: readonly string[]): Promise<(string | undefined)[]> {
    return keys.map((key) => this.systemConfig.get(key));
  }

  async setSystemConfig(key: string, value: string): Promise<void> {
    this.systemConfig.set(key, value);
  }

  async setSystemConfigBatch(entries: { key: string; value: string }[]): Promise<void> {
    for (const { key, value } of entries) {
      this.systemConfig.set(key, value);
    }
  }

  // User methods
  async getUser(id: string): Promise<User | undefined> {
    return this.users.get(id);
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    return Array.from(this.users.values()).find((user) => user.username === username);
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const id = randomUUID();
    const user: User = { ...insertUser, id, steamId64: null };
    this.users.set(id, user);
    return user;
  }

  async updateUserPassword(userId: string, passwordHash: string): Promise<User | undefined> {
    const user = this.users.get(userId);
    if (!user) return undefined;
    const updatedUser = { ...user, passwordHash };
    this.users.set(userId, updatedUser);
    return updatedUser;
  }

  async updateUserSteamId(userId: string, steamId: string): Promise<User | undefined> {
    const user = this.users.get(userId);
    if (!user) return undefined;
    const updatedUser = { ...user, steamId64: steamId };
    this.users.set(userId, updatedUser);
    if (user.steamId64 !== steamId) {
      // Another account's achievement counts must not become this account's baseline.
      for (const [key, row] of this.achievementProgress) {
        if (row.userId === userId && row.provider === "steam") this.achievementProgress.delete(key);
      }
    }
    return updatedUser;
  }

  async getAllUsers(): Promise<User[]> {
    return Array.from(this.users.values());
  }

  async countUsers(): Promise<number> {
    return this.users.size;
  }

  async registerSetupUser(insertUser: InsertUser): Promise<User> {
    if (this.users.size > 0) {
      throw new Error("Setup already completed");
    }
    const id = randomUUID();
    const user: User = { ...insertUser, id, steamId64: null };
    this.users.set(id, user);
    return user;
  }

  // Game methods
  async getGame(id: string): Promise<Game | undefined> {
    return this.games.get(id);
  }

  async getGameByIgdbId(igdbId: number): Promise<Game | undefined> {
    return Array.from(this.games.values()).find((game) => game.igdbId === igdbId);
  }

  async getUserGames(userId: string, includeHidden = false, statuses?: string[]): Promise<Game[]> {
    return Array.from(this.games.values())
      .filter(
        (game) =>
          game.userId === userId &&
          (includeHidden || !game.hidden) &&
          (!statuses || statuses.includes(game.status))
      )
      .sort((a, b) => new Date(b.addedAt || 0).getTime() - new Date(a.addedAt || 0).getTime());
  }

  async getAllGames(): Promise<Game[]> {
    return Array.from(this.games.values()).sort(
      (a, b) => new Date(b.addedAt || 0).getTime() - new Date(a.addedAt || 0).getTime()
    );
  }

  async getUserGamesByStatus(
    userId: string,
    status: string,
    includeHidden = false
  ): Promise<Game[]> {
    return Array.from(this.games.values())
      .filter(
        (game) =>
          game.userId === userId && game.status === status && (includeHidden || !game.hidden)
      )
      .sort((a, b) => new Date(b.addedAt || 0).getTime() - new Date(a.addedAt || 0).getTime());
  }

  async searchUserGames(userId: string, query: string, includeHidden = false): Promise<Game[]> {
    const lowercaseQuery = query.toLowerCase();
    return Array.from(this.games.values())
      .filter(
        (game) =>
          game.userId === userId &&
          (includeHidden || !game.hidden) &&
          (game.title.toLowerCase().includes(lowercaseQuery) ||
            game.genres?.some((genre) => genre.toLowerCase().includes(lowercaseQuery)) ||
            game.platforms?.some((platform) => platform.toLowerCase().includes(lowercaseQuery)))
      )
      .sort((a, b) => new Date(b.addedAt || 0).getTime() - new Date(a.addedAt || 0).getTime());
  }

  async addGame(insertGame: InsertGame): Promise<Game> {
    const id = randomUUID();
    const game: Game = {
      ...insertGame,
      id,
      userId: insertGame.userId || null,
      status: insertGame.status || "wanted",
      statusSyncSource: null,
      hidden: insertGame.hidden ?? false, // Convert boolean to number or keep as boolean depending on memory usage
      isAdultContent: insertGame.isAdultContent ?? false,
      isAgeRestricted: insertGame.isAgeRestricted ?? false,
      summary: insertGame.summary || null,
      coverUrl: insertGame.coverUrl || null,
      releaseDate: insertGame.releaseDate || null,
      rating: insertGame.rating || null,
      platforms: insertGame.platforms || null,
      targetPlatformId: insertGame.targetPlatformId ?? null,
      targetPlatformName: insertGame.targetPlatformName ?? null,
      genres: insertGame.genres || null,
      themes: insertGame.themes || null,
      publishers: insertGame.publishers || null,
      developers: insertGame.developers || null,
      screenshots: insertGame.screenshots || null,
      gameModes: insertGame.gameModes || null,
      ageRatings: insertGame.ageRatings || null,
      videos: insertGame.videos || null,
      igdbId: insertGame.igdbId || null,
      steamAppId: insertGame.steamAppId || null,
      source: insertGame.source ?? null,
      igdbWebsites: insertGame.igdbWebsites || null,
      expansions: insertGame.expansions || null,
      aggregatedRating: insertGame.aggregatedRating ?? null,
      timeToBeatHastily: insertGame.timeToBeatHastily ?? null,
      timeToBeatNormally: insertGame.timeToBeatNormally ?? null,
      timeToBeatCompletely: insertGame.timeToBeatCompletely ?? null,
      originalReleaseDate: insertGame.originalReleaseDate || null,
      releaseStatus: insertGame.releaseStatus || "upcoming",
      earlyAccess: insertGame.earlyAccess ?? false,
      searchResultsAvailable: false,
      searchResultsAvailableAt: null,
      updateSearchResultsAvailable: false,
      packsSearchResultsAvailable: false,
      userRating: insertGame.userRating ?? null,
      libraryPath: null,
      installedVersion: null,
      installedVersionSource: null,
      protonTier: null,
      deckStatus: null,
      linuxCompatCheckedAt: null,
      systemRequirements: null,
      requirementsCheckedAt: null,
      upgradePolicy: null,
      finishBy: null,
      addedAt: new Date(),
      completedAt: null,
    };
    this.games.set(id, game);
    this.recordStatusEvent(game);
    return game;
  }

  private recordStatusEvent(game: Game): void {
    if (!game.userId) return;
    // Strictly increasing per game, so quick successive changes keep their order.
    const last = this.gameStatusEvents
      .filter((e) => e.gameId === game.id)
      .reduce((max, e) => Math.max(max, e.createdAt.getTime()), 0);
    this.gameStatusEvents.push({
      id: randomUUID(),
      gameId: game.id,
      userId: game.userId,
      status: game.status,
      createdAt: new Date(Math.max(Date.now(), last + 1)),
    });
  }

  async getUserGameStatusEvents(userId: string): Promise<GameStatusEvent[]> {
    return this.gameStatusEvents.filter((e) => e.userId === userId);
  }

  async getUserQuests(userId: string): Promise<Quest[]> {
    return this.quests
      .filter((q) => q.userId === userId)
      .sort((a, b) => b.periodStart.localeCompare(a.periodStart));
  }

  async addQuests(rows: InsertQuest[]): Promise<void> {
    for (const row of rows) {
      const exists = this.quests.some(
        (q) =>
          q.userId === row.userId &&
          q.period === row.period &&
          q.periodStart === row.periodStart &&
          q.kind === row.kind
      );
      if (exists) continue;
      this.quests.push({
        id: row.id,
        userId: row.userId,
        period: row.period,
        periodStart: row.periodStart,
        kind: row.kind,
        gameId: row.gameId ?? null,
        target: row.target,
        progress: row.progress ?? 0,
        status: row.status ?? "active",
        completedAt: row.completedAt ?? null,
        createdAt: new Date(),
      });
    }
  }

  async updateQuest(
    id: string,
    patch: Partial<Pick<Quest, "progress" | "status" | "completedAt">>
  ): Promise<boolean> {
    const quest = this.quests.find((q) => q.id === id);
    if (quest?.status !== "active") return false;
    Object.assign(quest, patch);
    return true;
  }

  async getUserAchievementProgress(userId: string): Promise<GameAchievementProgress[]> {
    return [...this.achievementProgress.values()].filter((r) => r.userId === userId);
  }

  async deleteAchievementProgress(
    userId: string,
    provider: string,
    gameIds?: string[]
  ): Promise<void> {
    for (const [key, row] of this.achievementProgress) {
      if (row.userId !== userId || row.provider !== provider) continue;
      if (!gameIds || gameIds.includes(row.gameId)) this.achievementProgress.delete(key);
    }
  }

  async upsertAchievementProgress(
    progress: Omit<InsertGameAchievementProgress, "id">
  ): Promise<GameAchievementProgress> {
    const key = `${progress.gameId}:${progress.userId}:${progress.provider}`;
    const row: GameAchievementProgress = {
      id: this.achievementProgress.get(key)?.id ?? randomUUID(),
      gameId: progress.gameId,
      userId: progress.userId,
      provider: progress.provider,
      unlocked: progress.unlocked ?? 0,
      total: progress.total ?? 0,
      rarestName: progress.rarestName ?? null,
      rarestPercent: progress.rarestPercent ?? null,
      lastUnlockedAt: progress.lastUnlockedAt ?? null,
      syncedAt: progress.syncedAt ?? new Date(),
    };
    this.achievementProgress.set(key, row);
    return row;
  }

  async addDdlJob(job: InsertDdlJob): Promise<DdlJob> {
    const created: DdlJob = {
      id: job.id,
      downloaderId: job.downloaderId,
      gameId: job.gameId,
      title: job.title,
      links: job.links,
      password: job.password ?? null,
      createdAt: job.createdAt ?? new Date(),
    };
    this.ddlJobs.set(created.id, created);
    return created;
  }

  async getDdlJob(id: string): Promise<DdlJob | undefined> {
    return this.ddlJobs.get(id);
  }

  async getDdlJobsByDownloader(downloaderId: string): Promise<DdlJob[]> {
    return [...this.ddlJobs.values()].filter((j) => j.downloaderId === downloaderId);
  }

  async deleteDdlJob(id: string): Promise<void> {
    this.ddlJobs.delete(id);
  }

  async addDdlHosterBytes(
    downloaderId: string,
    hoster: string,
    day: string,
    bytes: number
  ): Promise<void> {
    const key = `${downloaderId}|${hoster}|${day}`;
    this.ddlHosterUsage.set(key, Math.max(0, (this.ddlHosterUsage.get(key) ?? 0) + bytes));
  }

  async getDdlHosterUsage(downloaderId: string, day: string): Promise<Record<string, number>> {
    const usage: Record<string, number> = {};
    const prefix = `${downloaderId}|`;
    const suffix = `|${day}`;
    for (const [key, bytes] of this.ddlHosterUsage) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) {
        usage[key.slice(prefix.length, key.length - suffix.length)] = bytes;
      }
    }
    return usage;
  }

  async updateGameStatus(
    id: string,
    statusUpdate: UpdateGameStatus,
    options?: GameStatusWriteOptions
  ): Promise<Game | undefined> {
    const game = this.games.get(id);
    if (!game) return undefined;
    if (options?.preserveCurated && isUserCuratedGameStatus(game.status)) return undefined;
    if (options?.syncSource && isSyncBlocked(game, options.allowWanted)) return undefined;
    if (options?.onlyFrom && game.status !== options.onlyFrom) return undefined;

    const leavingWanted = game.status === "wanted" && statusUpdate.status !== "wanted";

    const updatedGame: Game = {
      ...game,
      status: statusUpdate.status,
      statusSyncSource: options?.syncSource ?? null,
      completedAt: statusUpdate.status === "completed" ? new Date() : null,
      ...(leavingWanted
        ? {
            searchResultsAvailable: false,
            updateSearchResultsAvailable: false,
            packsSearchResultsAvailable: false,
          }
        : {}),
    };

    this.games.set(id, updatedGame);
    if (game.status !== updatedGame.status) this.recordStatusEvent(updatedGame);
    return updatedGame;
  }

  async updateGameHidden(id: string, hidden: boolean): Promise<Game | undefined> {
    const game = this.games.get(id);
    if (!game) return undefined;

    const updatedGame: Game = {
      ...game,
      hidden: hidden,
    };

    this.games.set(id, updatedGame);
    return updatedGame;
  }

  async updateGameUserRating(
    id: string,
    userId: string,
    userRating: number | null
  ): Promise<Game | undefined> {
    const game = this.games.get(id);
    if (!game || game.userId !== userId) return undefined;

    const updatedGame: Game = { ...game, userRating };
    this.games.set(id, updatedGame);
    return updatedGame;
  }

  async updateGameFinishBy(
    id: string,
    userId: string,
    finishBy: string | null
  ): Promise<Game | undefined> {
    const game = this.games.get(id);
    if (!game || game.userId !== userId) return undefined;

    const updatedGame: Game = { ...game, finishBy };
    this.games.set(id, updatedGame);
    return updatedGame;
  }

  updateGameUpgradePolicy(
    id: string,
    userId: string,
    upgradePolicy: UpgradePolicy | null
  ): Promise<Game | undefined> {
    const game = this.games.get(id);
    if (game?.userId !== userId) return Promise.resolve(undefined);

    const updatedGame: Game = { ...game, upgradePolicy };
    this.games.set(id, updatedGame);
    return Promise.resolve(updatedGame);
  }

  updateGameInstalledVersion(
    id: string,
    userId: string,
    installedVersion: string | null
  ): Promise<Game | undefined> {
    const game = this.games.get(id);
    if (game?.userId !== userId) return Promise.resolve(undefined);

    // A version typed by the user is "manual"; clearing it clears the source too.
    const updatedGame: Game = {
      ...game,
      installedVersion,
      installedVersionSource: installedVersion ? "manual" : null,
    };
    this.games.set(id, updatedGame);
    return Promise.resolve(updatedGame);
  }

  replaceGameInstalledVersion(
    id: string,
    expected: string | null,
    installedVersion: string,
    source: DetectedVersionSource = "release",
    overManual = false
  ): Promise<boolean> {
    const game = this.games.get(id);
    if (
      !game ||
      (game.installedVersion ?? null) !== expected ||
      (!overManual && !canAutoWriteVersion(game))
    ) {
      return Promise.resolve(false);
    }
    this.games.set(id, { ...game, installedVersion, installedVersionSource: source });
    return Promise.resolve(true);
  }

  async getCollections(userId: string): Promise<Collection[]> {
    return Array.from(this.collections.values())
      .filter((c) => c.userId === userId)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getCollection(id: string, userId: string): Promise<Collection | undefined> {
    const collection = this.collections.get(id);
    return collection?.userId === userId ? collection : undefined;
  }

  async createCollection(collection: InsertCollection): Promise<Collection> {
    const created: Collection = {
      id: randomUUID(),
      userId: collection.userId,
      name: collection.name,
      description: collection.description,
      type: collection.type,
      rules: collection.rules,
      createdAt: new Date(),
    };
    this.collections.set(created.id, created);
    return created;
  }

  async updateCollection(
    id: string,
    userId: string,
    patch: Partial<Omit<InsertCollection, "userId">>
  ): Promise<Collection | undefined> {
    const existing = await this.getCollection(id, userId);
    if (!existing) return undefined;
    const updated: Collection = { ...existing, ...patch };
    this.collections.set(id, updated);
    if (patch.type === "smart") {
      for (const [linkId, link] of this.collectionGames) {
        if (link.collectionId === id) this.collectionGames.delete(linkId);
      }
    }
    return updated;
  }

  async deleteCollection(id: string, userId: string): Promise<boolean> {
    if (!(await this.getCollection(id, userId))) return false;
    for (const [linkId, link] of this.collectionGames) {
      if (link.collectionId === id) this.collectionGames.delete(linkId);
    }
    return this.collections.delete(id);
  }

  async getCollectionLinks(userId: string): Promise<{ collectionId: string; gameId: string }[]> {
    return Array.from(this.collectionGames.values())
      .filter((link) => this.collections.get(link.collectionId)?.userId === userId)
      .map(({ collectionId, gameId }) => ({ collectionId, gameId }));
  }

  async addGameToCollection(collectionId: string, gameId: string): Promise<boolean> {
    const exists = Array.from(this.collectionGames.values()).some(
      (link) => link.collectionId === collectionId && link.gameId === gameId
    );
    if (exists || this.collections.get(collectionId)?.type === "smart") return false;
    const id = randomUUID();
    this.collectionGames.set(id, { id, collectionId, gameId });
    return true;
  }

  async removeGameFromCollection(collectionId: string, gameId: string): Promise<boolean> {
    for (const [id, link] of this.collectionGames) {
      if (link.collectionId === collectionId && link.gameId === gameId) {
        return this.collectionGames.delete(id);
      }
    }
    return false;
  }

  // Hardware profile methods (in-memory implementation)
  async getHardwareProfiles(userId: string): Promise<HardwareProfile[]> {
    return Array.from(this.hardwareProfiles.values())
      .filter((p) => p.userId === userId)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getHardwareProfile(id: string, userId: string): Promise<HardwareProfile | undefined> {
    const profile = this.hardwareProfiles.get(id);
    return profile?.userId === userId ? profile : undefined;
  }

  private clearOtherDefaultProfiles(userId: string, keepId: string): void {
    for (const [id, profile] of this.hardwareProfiles) {
      if (profile.userId === userId && id !== keepId && profile.isDefaultFilter) {
        this.hardwareProfiles.set(id, { ...profile, isDefaultFilter: false });
      }
    }
  }

  async createHardwareProfile(
    profile: InsertHardwareProfile & { userId: string }
  ): Promise<HardwareProfile> {
    const id = randomUUID();
    const now = new Date();
    const created: HardwareProfile = {
      id,
      userId: profile.userId,
      name: profile.name,
      kind: profile.kind ?? "custom",
      presetKey: profile.presetKey ?? null,
      cpuName: profile.cpuName ?? null,
      gpuName: profile.gpuName ?? null,
      ramMb: profile.ramMb ?? null,
      vramMb: profile.vramMb ?? null,
      diskFreeMb: profile.diskFreeMb ?? null,
      os: profile.os ?? null,
      isDefaultFilter: profile.isDefaultFilter ?? false,
      createdAt: now,
      updatedAt: now,
    };
    this.hardwareProfiles.set(id, created);
    if (created.isDefaultFilter) this.clearOtherDefaultProfiles(created.userId, id);
    return created;
  }

  async updateHardwareProfile(
    id: string,
    userId: string,
    patch: UpdateHardwareProfile
  ): Promise<HardwareProfile | undefined> {
    const existing = this.hardwareProfiles.get(id);
    if (!existing || existing.userId !== userId) return undefined;
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined)
    ) as Partial<HardwareProfile>;
    const updated: HardwareProfile = { ...existing, ...defined, id, userId, updatedAt: new Date() };
    this.hardwareProfiles.set(id, updated);
    if (updated.isDefaultFilter) this.clearOtherDefaultProfiles(userId, id);
    return updated;
  }

  async deleteHardwareProfile(id: string, userId: string): Promise<boolean> {
    const profile = this.hardwareProfiles.get(id);
    if (!profile || profile.userId !== userId) return false;
    return this.hardwareProfiles.delete(id);
  }

  // Planned session methods (in-memory implementation)
  async getPlannedSessions(
    userId: string,
    range?: { from?: Date; to?: Date }
  ): Promise<PlannedSession[]> {
    return Array.from(this.plannedSessions.values())
      .filter(
        (p) =>
          p.userId === userId &&
          (!range?.from || p.startsAt >= range.from) &&
          (!range?.to || p.startsAt < range.to)
      )
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  }

  async getPlannedSession(id: string, userId: string): Promise<PlannedSession | undefined> {
    const session = this.plannedSessions.get(id);
    return session?.userId === userId ? session : undefined;
  }

  async createPlannedSession(
    session: InsertPlannedSession & { userId: string }
  ): Promise<PlannedSession | undefined> {
    const game = this.games.get(session.gameId);
    if (!game || game.userId !== session.userId) return undefined;
    const id = randomUUID();
    const now = new Date();
    const created: PlannedSession = {
      id,
      userId: session.userId,
      gameId: session.gameId,
      startsAt: session.startsAt,
      durationMinutes: session.durationMinutes,
      invitees: session.invitees,
      notes: session.notes,
      reminderMinutes: session.reminderMinutes ?? null,
      reminderSentAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.plannedSessions.set(id, created);
    return created;
  }

  async updatePlannedSession(
    id: string,
    userId: string,
    patch: UpdatePlannedSession
  ): Promise<PlannedSession | undefined> {
    const existing = this.plannedSessions.get(id);
    if (!existing || existing.userId !== userId) return undefined;
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined)
    ) as Partial<PlannedSession>;
    const reschedules =
      (patch.startsAt !== undefined && patch.startsAt.getTime() !== existing.startsAt.getTime()) ||
      (patch.reminderMinutes !== undefined && patch.reminderMinutes !== existing.reminderMinutes);
    const updated: PlannedSession = {
      ...existing,
      ...defined,
      ...(reschedules ? { reminderSentAt: null } : {}),
      id,
      userId,
      updatedAt: new Date(),
    };
    this.plannedSessions.set(id, updated);
    return updated;
  }

  async getDueSessionReminders(now: Date): Promise<PlannedSession[]> {
    return Array.from(this.plannedSessions.values()).filter(
      (s) =>
        s.reminderMinutes != null &&
        !s.reminderSentAt &&
        s.startsAt.getTime() > now.getTime() &&
        s.startsAt.getTime() - s.reminderMinutes * 60_000 <= now.getTime()
    );
  }

  async markSessionReminderSent(
    id: string,
    sentAt: Date,
    expected: { startsAt: Date; reminderMinutes: number | null }
  ): Promise<boolean> {
    const session = this.plannedSessions.get(id);
    // Refused when the session was deleted, rescheduled or re-armed since the reminder was read.
    if (
      !session ||
      session.reminderSentAt ||
      session.startsAt.getTime() !== expected.startsAt.getTime() ||
      session.reminderMinutes !== expected.reminderMinutes
    ) {
      return false;
    }
    this.plannedSessions.set(id, { ...session, reminderSentAt: sentAt });
    return true;
  }

  async releaseSessionReminder(id: string, sentAt: Date): Promise<void> {
    const session = this.plannedSessions.get(id);
    if (session?.reminderSentAt?.getTime() === sentAt.getTime()) {
      this.plannedSessions.set(id, { ...session, reminderSentAt: null });
    }
  }

  async deletePlannedSession(id: string, userId: string): Promise<boolean> {
    const session = this.plannedSessions.get(id);
    if (!session || session.userId !== userId) return false;
    return this.plannedSessions.delete(id);
  }

  // Tag methods (SQLite implementation)
  async getTags(userId: string): Promise<Tag[]> {
    return Array.from(this.tags.values())
      .filter((tag) => tag.userId === userId)
      .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  }

  async getTag(id: string, userId: string): Promise<Tag | undefined> {
    const tag = this.tags.get(id);
    return tag?.userId === userId ? tag : undefined;
  }

  async createTag(tag: InsertTag & { userId: string }): Promise<Tag> {
    const id = randomUUID();
    const now = new Date();
    const newTag: Tag = {
      id,
      userId: tag.userId,
      name: tag.name,
      color: tag.color,
      createdAt: now,
      updatedAt: now,
    };
    this.tags.set(id, newTag);
    return newTag;
  }

  async updateTag(id: string, userId: string, patch: UpdateTag): Promise<Tag | undefined> {
    const existing = this.tags.get(id);
    if (!existing || existing.userId !== userId) return undefined;
    const updated: Tag = {
      ...existing,
      ...patch,
      id,
      name: patch.name ?? existing.name,
      color: patch.color ?? existing.color,
      updatedAt: new Date(),
    };
    this.tags.set(id, updated);
    return updated;
  }

  async deleteTag(id: string, userId: string): Promise<boolean> {
    const tag = this.tags.get(id);
    if (!tag || tag.userId !== userId) return false;
    // Remove all game_tags that reference this tag
    for (const [gtId, gt] of this.gameTags) {
      if (gt.tagId === id) {
        this.gameTags.delete(gtId);
      }
    }
    return this.tags.delete(id);
  }

  async getGameTags(gameId: string): Promise<GameTag[]> {
    return Array.from(this.gameTags.values())
      .filter((gt) => gt.gameId === gameId)
      .map(({ id, gameId, tagId, addedAt }) => ({ id, gameId, tagId, addedAt }));
  }

  async getGamesByTag(tagId: string, userId: string): Promise<string[]> {
    const tag = this.tags.get(tagId);
    if (!tag || tag.userId !== userId) return [];
    return Array.from(this.gameTags.values())
      .filter((gt) => gt.tagId === tagId)
      .map((gt) => gt.gameId);
  }

  async getTagsByIds(tagIds: string[]): Promise<Tag[]> {
    return Array.from(this.tags.values()).filter((tag) => tagIds.includes(tag.id));
  }

  async getGamesByIds(gameIds: string[]): Promise<Game[]> {
    return Array.from(this.games.values()).filter((game) => gameIds.includes(game.id));
  }

  async addTagToGame(gameTag: InsertGameTag): Promise<GameTag> {
    const id = randomUUID();
    const now = new Date();
    const newGameTag: GameTag = {
      id,
      gameId: gameTag.gameId,
      tagId: gameTag.tagId,
      addedAt: now,
    };
    this.gameTags.set(id, newGameTag);
    return newGameTag;
  }

  async removeTagFromGame(gameId: string, tagId: string): Promise<boolean> {
    for (const [id, gt] of this.gameTags) {
      if (gt.gameId === gameId && gt.tagId === tagId) {
        return this.gameTags.delete(id);
      }
    }
    return false;
  }

  async getGameJournalEntries(gameId: string, userId: string): Promise<GameJournalEntry[]> {
    return Array.from(this.gameJournalEntries.values())
      .filter((entry) => entry.gameId === gameId && entry.userId === userId)
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  }

  async addGameJournalEntry(entry: InsertGameJournalEntry): Promise<GameJournalEntry> {
    const journalEntry: GameJournalEntry = {
      id: randomUUID(),
      gameId: entry.gameId,
      userId: entry.userId,
      note: entry.note,
      createdAt: new Date(),
    };
    this.gameJournalEntries.set(journalEntry.id, journalEntry);
    return journalEntry;
  }

  async deleteGameJournalEntry(id: string, gameId: string, userId: string): Promise<boolean> {
    const entry = this.gameJournalEntries.get(id);
    if (entry?.gameId !== gameId || entry.userId !== userId) return false;
    return this.gameJournalEntries.delete(id);
  }

  async getGamePlaySessions(gameId: string, userId: string): Promise<GamePlaySession[]> {
    return Array.from(this.gamePlaySessions.values())
      .filter((s) => s.gameId === gameId && s.userId === userId)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  }

  async getUserPlaySessions(userId: string): Promise<GamePlaySession[]> {
    return Array.from(this.gamePlaySessions.values())
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  }

  async getRunningPlaySession(userId: string): Promise<GamePlaySession | undefined> {
    return Array.from(this.gamePlaySessions.values()).find(
      (s) => s.userId === userId && s.endedAt === null
    );
  }

  async addGamePlaySession(
    session: Omit<InsertGamePlaySession, "id" | "createdAt">
  ): Promise<GamePlaySession> {
    const created: GamePlaySession = {
      id: randomUUID(),
      gameId: session.gameId,
      userId: session.userId,
      startedAt: session.startedAt,
      endedAt: session.endedAt ?? null,
      source: session.source ?? "manual",
      createdAt: new Date(),
    };
    this.gamePlaySessions.set(created.id, created);
    return created;
  }

  async stopGamePlaySession(
    id: string,
    userId: string,
    endedAt: Date
  ): Promise<GamePlaySession | undefined> {
    const session = this.gamePlaySessions.get(id);
    if (session?.userId !== userId || session.endedAt !== null) return undefined;
    const stopped = { ...session, endedAt };
    this.gamePlaySessions.set(id, stopped);
    return stopped;
  }

  async deleteGamePlaySession(id: string, gameId: string, userId: string): Promise<boolean> {
    const session = this.gamePlaySessions.get(id);
    if (session?.gameId !== gameId || session.userId !== userId) return false;
    return this.gamePlaySessions.delete(id);
  }

  async updateGamePlaySession(
    id: string,
    gameId: string,
    userId: string,
    times: { startedAt: Date; endedAt: Date },
    expected: { startedAt: Date; endedAt: Date }
  ): Promise<GamePlaySession | undefined> {
    const session = this.gamePlaySessions.get(id);
    if (session?.gameId !== gameId || session.userId !== userId) return undefined;
    if (!isEditablePlaySession(session)) return undefined;
    if (
      session.startedAt.getTime() !== expected.startedAt.getTime() ||
      session.endedAt?.getTime() !== expected.endedAt.getTime()
    ) {
      return undefined;
    }
    const updated = { ...session, ...times };
    this.gamePlaySessions.set(id, updated);
    return updated;
  }

  async replaceGamePlaySessions(
    userId: string,
    gameId: string,
    expected: ExpectedPlaySession[],
    replacements: PlaySessionReplacement[]
  ): Promise<GamePlaySession[] | undefined> {
    const unique = new Map(expected.map((e) => [e.id, e]));
    const valid = Array.from(unique.values()).every((e) => {
      const s = this.gamePlaySessions.get(e.id);
      return (
        s?.gameId === gameId &&
        s.userId === userId &&
        isEditablePlaySession(s) &&
        s.startedAt.getTime() === e.startedAt.getTime() &&
        s.endedAt?.getTime() === e.endedAt.getTime()
      );
    });
    if (!valid) return undefined;
    for (const id of unique.keys()) this.gamePlaySessions.delete(id);
    return Promise.all(replacements.map((r) => this.addGamePlaySession({ gameId, userId, ...r })));
  }

  async getGameMilestones(gameId: string, userId: string): Promise<GameMilestone[]> {
    return Array.from(this.gameMilestones.values())
      .filter((m) => m.gameId === gameId && m.userId === userId)
      .sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0));
  }

  async addGameMilestone(milestone: InsertGameMilestone): Promise<GameMilestone> {
    const gameMilestone: GameMilestone = {
      id: randomUUID(),
      gameId: milestone.gameId,
      userId: milestone.userId,
      label: milestone.label,
      completedAt: null,
      createdAt: new Date(),
    };
    this.gameMilestones.set(gameMilestone.id, gameMilestone);
    return gameMilestone;
  }

  async updateGameMilestone(
    id: string,
    gameId: string,
    userId: string,
    completed: boolean
  ): Promise<GameMilestone | undefined> {
    const milestone = this.gameMilestones.get(id);
    if (milestone?.gameId !== gameId || milestone.userId !== userId) return undefined;

    const updated: GameMilestone = { ...milestone, completedAt: completed ? new Date() : null };
    this.gameMilestones.set(id, updated);
    return updated;
  }

  async deleteGameMilestone(id: string, gameId: string, userId: string): Promise<boolean> {
    const milestone = this.gameMilestones.get(id);
    if (!milestone || milestone.gameId !== gameId || milestone.userId !== userId) return false;
    return this.gameMilestones.delete(id);
  }

  async getGameScreenshots(gameId: string, userId: string): Promise<GameScreenshot[]> {
    return Array.from(this.gameScreenshots.values())
      .filter((s) => s.gameId === gameId && s.userId === userId)
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  }

  async addGameScreenshot(screenshot: {
    gameId: string;
    userId: string;
    filePath: string;
    caption?: string | null;
  }): Promise<GameScreenshot> {
    const gameScreenshot: GameScreenshot = {
      id: randomUUID(),
      gameId: screenshot.gameId,
      userId: screenshot.userId,
      filePath: screenshot.filePath,
      caption: screenshot.caption ?? null,
      createdAt: new Date(),
    };
    this.gameScreenshots.set(gameScreenshot.id, gameScreenshot);
    return gameScreenshot;
  }

  async updateGameScreenshotCaption(
    id: string,
    gameId: string,
    userId: string,
    caption: string | null
  ): Promise<GameScreenshot | undefined> {
    const screenshot = this.gameScreenshots.get(id);
    if (screenshot?.gameId !== gameId || screenshot.userId !== userId) return undefined;

    const updated: GameScreenshot = { ...screenshot, caption };
    this.gameScreenshots.set(id, updated);
    return updated;
  }

  async deleteGameScreenshot(id: string, userId: string): Promise<GameScreenshot | undefined> {
    const screenshot = this.gameScreenshots.get(id);
    if (screenshot?.userId !== userId) return undefined;
    this.gameScreenshots.delete(id);
    return screenshot;
  }

  async getGameManuals(gameId: string, userId: string): Promise<GameManual[]> {
    return Array.from(this.gameManuals.values())
      .filter((m) => m.gameId === gameId && m.userId === userId)
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  }

  async addGameManual(manual: {
    gameId: string;
    userId: string;
    filePath: string;
    title: string;
    fileSize: number;
  }): Promise<GameManual> {
    const gameManual: GameManual = { id: randomUUID(), ...manual, createdAt: new Date() };
    this.gameManuals.set(gameManual.id, gameManual);
    return gameManual;
  }

  async renameGameManual(
    id: string,
    gameId: string,
    userId: string,
    title: string
  ): Promise<GameManual | undefined> {
    const manual = this.gameManuals.get(id);
    if (manual?.gameId !== gameId || manual.userId !== userId) return undefined;
    const updated: GameManual = { ...manual, title };
    this.gameManuals.set(id, updated);
    return updated;
  }

  async deleteGameManual(
    id: string,
    gameId: string,
    userId: string
  ): Promise<GameManual | undefined> {
    const manual = this.gameManuals.get(id);
    if (manual?.gameId !== gameId || manual.userId !== userId) return undefined;
    this.gameManuals.delete(id);
    return manual;
  }

  async getGameNote(gameId: string, userId: string): Promise<GameNote | undefined> {
    return Array.from(this.gameNotes.values()).find(
      (n) => n.gameId === gameId && n.userId === userId
    );
  }

  /** Writes a note with a revision strictly newer than the stored one. No awaits, so it is atomic. */
  private writeGameNote(gameId: string, userId: string, body: string): GameNote {
    const existing = Array.from(this.gameNotes.values()).find(
      (n) => n.gameId === gameId && n.userId === userId
    );
    const note: GameNote = {
      id: existing?.id ?? randomUUID(),
      gameId,
      userId,
      body,
      updatedAt: new Date(Math.max(Date.now(), (existing?.updatedAt?.getTime() ?? 0) + 1)),
    };
    this.gameNotes.set(note.id, note);
    return note;
  }

  async saveGameNote(gameId: string, userId: string, body: string): Promise<GameNote> {
    return this.writeGameNote(gameId, userId, body);
  }

  async saveGameNoteIfRevision(
    gameId: string,
    userId: string,
    body: string,
    revision: number | null
  ): Promise<GameNote | null> {
    const existing = Array.from(this.gameNotes.values()).find(
      (n) => n.gameId === gameId && n.userId === userId
    );
    if ((existing?.updatedAt?.getTime() ?? null) !== revision) return null;
    return this.writeGameNote(gameId, userId, body);
  }

  async updateGameSearchResultsAvailable(gameId: string, available: boolean): Promise<void> {
    const game = this.games.get(gameId);
    if (game) {
      if (available && !game.searchResultsAvailable) {
        game.searchResultsAvailableAt = new Date();
      }
      game.searchResultsAvailable = available;
      this.games.set(gameId, game);
    }
  }

  async updateGameSearchResultsByCategory(
    gameId: string,
    availability: { updates: boolean; packs: boolean }
  ): Promise<void> {
    const game = this.games.get(gameId);
    if (game) {
      const wasAvailable = game.searchResultsAvailable;
      const nowAvailable = availability.updates || availability.packs;
      if (nowAvailable && !wasAvailable) {
        game.searchResultsAvailableAt = new Date();
      }
      game.updateSearchResultsAvailable = availability.updates;
      game.packsSearchResultsAvailable = availability.packs;
      game.searchResultsAvailable = nowAvailable;
      this.games.set(gameId, game);
    }
  }

  async updateGame(id: string, updates: Partial<Game>): Promise<Game | undefined> {
    const game = this.games.get(id);
    if (!game) return undefined;

    const updatedGame: Game = {
      ...game,
      ...updates,
    };

    this.games.set(id, updatedGame);
    return updatedGame;
  }

  async linkSteamAppId(
    id: string,
    igdbId: number | null,
    steamAppId: number,
    options?: { unclaimedOnly?: boolean }
  ): Promise<Game | undefined> {
    const game = this.games.get(id);
    if (!game || game.steamAppId != null || (game.igdbId ?? null) !== igdbId) return undefined;
    const claimed = () =>
      [...this.games.values()].some((g) => g.userId === game.userId && g.steamAppId === steamAppId);
    if (options?.unclaimedOnly && claimed()) return undefined;
    return this.updateGame(id, { steamAppId });
  }

  async updateGamesBatch(updates: { id: string; data: Partial<Game> }[]): Promise<void> {
    for (const update of updates) {
      await this.updateGame(update.id, update.data);
    }
  }

  async removeGame(id: string): Promise<boolean> {
    const deleted = this.games.delete(id);
    if (deleted) await this.removeGameFilesByGameId(id);
    return deleted;
  }

  async assignOrphanGamesToUser(userId: string): Promise<number> {
    let count = 0;
    Array.from(this.games.values()).forEach((game) => {
      if (!game.userId) {
        const updatedGame = { ...game, userId };
        this.games.set(game.id, updatedGame);
        count++;
      }
    });
    return count;
  }

  async getWantedGamesGroupedByUser(): Promise<Map<string, Game[]>> {
    const gamesByUser = new Map<string, Game[]>();
    for (const game of Array.from(this.games.values())) {
      if (game.userId && game.status === "wanted" && !game.hidden) {
        const list = gamesByUser.get(game.userId) || [];
        list.push(game);
        gamesByUser.set(game.userId, list);
      }
    }
    return gamesByUser;
  }

  // Indexer methods
  async getAllIndexers(): Promise<Indexer[]> {
    return Array.from(this.indexers.values()).sort((a, b) => a.priority - b.priority);
  }

  async getIndexer(id: string): Promise<Indexer | undefined> {
    return this.indexers.get(id);
  }

  async getEnabledIndexers(): Promise<Indexer[]> {
    return Array.from(this.indexers.values())
      .filter((indexer) => indexer.enabled)
      .sort((a, b) => a.priority - b.priority);
  }

  async addIndexer(insertIndexer: InsertIndexer): Promise<Indexer> {
    const id = randomUUID();
    const indexer: Indexer = {
      id,
      name: insertIndexer.name,
      url: insertIndexer.url,
      apiKey: insertIndexer.apiKey,
      protocol: insertIndexer.protocol ?? "torznab",
      enabled: insertIndexer.enabled ?? true,
      priority: insertIndexer.priority ?? 1,
      categories: insertIndexer.categories ?? [],
      rssEnabled: insertIndexer.rssEnabled ?? true,
      autoSearchEnabled: insertIndexer.autoSearchEnabled ?? true,
      allowInsecureLan: insertIndexer.allowInsecureLan ?? false,
      timeoutSeconds: insertIndexer.timeoutSeconds ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.indexers.set(id, indexer);
    return indexer;
  }

  async updateIndexer(id: string, updates: Partial<InsertIndexer>): Promise<Indexer | undefined> {
    const indexer = this.indexers.get(id);
    if (!indexer) return undefined;

    const updatedIndexer: Indexer = {
      ...indexer,
      ...stripUndefined(updates),
      updatedAt: new Date(),
    };

    this.indexers.set(id, updatedIndexer);
    return updatedIndexer;
  }

  async removeIndexer(id: string): Promise<boolean> {
    return this.indexers.delete(id);
  }

  async syncIndexers(
    indexersToSync: Partial<Indexer>[]
  ): Promise<{ added: number; updated: number; failed: number; errors: string[] }> {
    const results = {
      added: 0,
      updated: 0,
      failed: 0,
      errors: [] as string[],
    };

    for (const idx of indexersToSync) {
      try {
        if (!idx.name || !idx.url || !idx.apiKey) {
          results.failed++;
          results.errors.push(`Skipping ${idx.name || "unknown"} - missing required fields`);
          continue;
        }

        const existing = Array.from(this.indexers.values()).find((e) => e.url === idx.url);

        if (existing) {
          // Explicitly update only allowed fields
          const updatedIndexer: Indexer = {
            ...existing,
            name: idx.name || existing.name,
            url: idx.url || existing.url,
            apiKey: idx.apiKey || existing.apiKey,
            protocol: idx.protocol || existing.protocol,
            enabled: idx.enabled ?? existing.enabled,
            priority: idx.priority ?? existing.priority,
            categories: idx.categories || existing.categories,
            rssEnabled: idx.rssEnabled ?? existing.rssEnabled,
            autoSearchEnabled: idx.autoSearchEnabled ?? existing.autoSearchEnabled,
            allowInsecureLan: idx.allowInsecureLan ?? existing.allowInsecureLan,
            updatedAt: new Date(),
          };
          this.indexers.set(existing.id, updatedIndexer);
          results.updated++;
        } else {
          const id = randomUUID();
          const newIndexer: Indexer = {
            id,
            name: idx.name,
            url: idx.url,
            apiKey: idx.apiKey,
            protocol: idx.protocol ?? "torznab",
            enabled: idx.enabled ?? true,
            priority: idx.priority ?? 1,
            categories: idx.categories ?? [],
            rssEnabled: idx.rssEnabled ?? true,
            autoSearchEnabled: idx.autoSearchEnabled ?? true,
            allowInsecureLan: idx.allowInsecureLan ?? false,
            timeoutSeconds: idx.timeoutSeconds ?? null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          this.indexers.set(id, newIndexer);
          results.added++;
        }
      } catch (error) {
        results.failed++;
        results.errors.push(
          `Failed to sync ${idx.name}: ${error instanceof Error ? error.message : "Unknown error"}`
        );
      }
    }

    return results;
  }

  // Downloader methods
  async getAllDownloaders(): Promise<Downloader[]> {
    return Array.from(this.downloaders.values()).sort((a, b) => a.priority - b.priority);
  }

  async getDownloader(id: string): Promise<Downloader | undefined> {
    return this.downloaders.get(id);
  }

  async getEnabledDownloaders(): Promise<Downloader[]> {
    return Array.from(this.downloaders.values())
      .filter((downloader) => downloader.enabled)
      .sort((a, b) => a.priority - b.priority);
  }

  async addDownloader(insertDownloader: InsertDownloader): Promise<Downloader> {
    const id = randomUUID();
    const downloader: Downloader = {
      id,
      name: insertDownloader.name,
      type: insertDownloader.type,
      url: insertDownloader.url,
      port: insertDownloader.port ?? null,
      useSsl: insertDownloader.useSsl ?? false,
      urlPath: insertDownloader.urlPath ?? null,
      username: insertDownloader.username ?? null,
      password: insertDownloader.password ?? null,
      enabled: insertDownloader.enabled ?? true,
      priority: insertDownloader.priority ?? 1,
      downloadPath: insertDownloader.downloadPath ?? null,
      category: insertDownloader.category ?? "games",
      label: insertDownloader.label ?? "Questarr",
      addStopped: insertDownloader.addStopped ?? false,
      removeCompleted: insertDownloader.removeCompleted ?? false,
      postImportCategory: insertDownloader.postImportCategory ?? null,
      settings: insertDownloader.settings ?? null,
      allowSelfSignedCertificate: insertDownloader.allowSelfSignedCertificate ?? false,
      allowInsecureLan: insertDownloader.allowInsecureLan ?? false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.downloaders.set(id, downloader);
    return downloader;
  }

  async updateDownloader(
    id: string,
    updates: Partial<InsertDownloader>
  ): Promise<Downloader | undefined> {
    const downloader = this.downloaders.get(id);
    if (!downloader) return undefined;

    const updatedDownloader: Downloader = {
      ...downloader,
      ...stripUndefined(updates),
      updatedAt: new Date(),
    };

    this.downloaders.set(id, updatedDownloader);
    return updatedDownloader;
  }

  async removeDownloader(id: string): Promise<boolean> {
    return this.downloaders.delete(id);
  }

  // GameDownload methods
  async getDownloadingGameDownloads(): Promise<GameDownload[]> {
    return Array.from(this.gameDownloads.values()).filter((d) => d.status === "downloading");
  }

  async getRecentFailedUsenetDownloads(since: Date): Promise<GameDownload[]> {
    return Array.from(this.gameDownloads.values()).filter(
      (d) =>
        d.status === "failed" &&
        d.downloadType === "usenet" &&
        !d.downloadHash.startsWith("questarr-add-") &&
        (d.addedAt?.getTime() ?? 0) >= since.getTime()
    );
  }

  async getPendingImportReviews(userId: string): Promise<GameDownload[]> {
    return Array.from(this.gameDownloads.values()).filter((d) => {
      if (d.status !== "manual_review_required") return false;
      const game = this.games.get(d.gameId);
      return game?.userId === userId;
    });
  }

  async getUnlinkedImportReviews(): Promise<GameDownload[]> {
    return Array.from(this.gameDownloads.values()).filter(
      (d) => d.status === GAME_LINK_REQUIRED_STATUS
    );
  }

  async getQuarantinedDownloads(userId: string): Promise<GameDownload[]> {
    return Array.from(this.gameDownloads.values()).filter((d) => {
      if (d.status !== QUARANTINED_STATUS) return false;
      const game = this.games.get(d.gameId);
      return game?.userId === userId;
    });
  }

  async relinkGameDownload(id: string, gameId: string): Promise<GameDownload | undefined> {
    const gd = this.gameDownloads.get(id);
    // Conditional on still being game_link_required, not just present, so two
    // concurrent relink requests for the same download can't race: only the
    // first to observe this status wins, the second sees it already moved on
    // and returns undefined instead of silently overwriting the first pick.
    if (gd?.status !== GAME_LINK_REQUIRED_STATUS) return undefined;
    const updated: GameDownload = {
      ...gd,
      gameId,
      status: "manual_review_required",
      errorMessage: null,
    };
    this.gameDownloads.set(id, updated);
    return updated;
  }

  async completeUnlinkedGameDownload(id: string): Promise<GameDownload | undefined> {
    const gd = this.gameDownloads.get(id);
    if (gd?.status !== GAME_LINK_REQUIRED_STATUS) return undefined;
    const updated: GameDownload = { ...gd, status: "completed", completedAt: new Date() };
    this.gameDownloads.set(id, updated);
    return updated;
  }

  async getGameDownload(id: string, userId?: string): Promise<GameDownload | undefined> {
    const download = this.gameDownloads.get(id);
    if (download && userId !== undefined) {
      const game = this.games.get(download.gameId);
      if (game?.userId !== userId) return undefined;
    }
    return download;
  }

  async getDownloadsByGameId(
    gameId: string
  ): Promise<(GameDownload & { downloaderName: string | null })[]> {
    return Array.from(this.gameDownloads.values())
      .filter((gd) => gd.gameId === gameId)
      .map((gd) => ({
        ...gd,
        downloaderName: this.downloaders.get(gd.downloaderId)?.name ?? null,
      }));
  }

  async updateGameDownloadStatus(
    id: string,
    status: string,
    errorMessage?: string | null,
    linkOnly?: boolean
  ): Promise<void> {
    const gd = this.gameDownloads.get(id);
    if (gd) {
      this.gameDownloads.set(id, {
        ...gd,
        status,
        completedAt: status === "completed" ? new Date() : null,
        ...(errorMessage !== undefined ? { errorMessage } : {}),
        ...(linkOnly !== undefined ? { linkOnly } : {}),
      });
    }
  }

  async updateGameDownloadHash(
    id: string,
    downloadHash: string
  ): Promise<UpdateGameDownloadHashOutcome> {
    const gd = this.gameDownloads.get(id);
    if (!gd || !gd.downloadHash.startsWith("questarr-add-")) {
      return "noop";
    }
    const normalizedHash = normalizeDownloadHash(downloadHash);
    // Claim race: the torrent may already be tracked under its real hash
    // (e.g. claimed via /api/downloads/claim before cron resolved the tag).
    // The unique index on (downloaderId, downloadHash) forbids converging both
    // rows, so drop the stale tag row and keep the real-hash row. The lookup is
    // case-insensitive because rows written before normalization can hold the
    // uppercase form of the same hex hash; comparing raw text would miss them
    // and leave the torrent tracked twice.
    for (const [otherId, other] of this.gameDownloads) {
      if (
        otherId !== id &&
        other.downloaderId === gd.downloaderId &&
        other.downloadHash.toLowerCase() === normalizedHash.toLowerCase()
      ) {
        this.gameDownloads.delete(id);
        return "merged";
      }
    }
    this.gameDownloads.set(id, { ...gd, downloadHash: normalizedHash });
    return "updated";
  }

  async addGameDownload(insertGameDownload: InsertGameDownload): Promise<GameDownload> {
    const id = randomUUID();
    const gameDownload: GameDownload = {
      ...insertGameDownload,
      id,
      downloadHash: normalizeDownloadHash(insertGameDownload.downloadHash),
      status: insertGameDownload.status || "downloading",
      downloadType: insertGameDownload.downloadType || "torrent",
      errorMessage: insertGameDownload.errorMessage ?? null,
      fileSize: insertGameDownload.fileSize ?? null,
      category: insertGameDownload.category ?? null,
      linkOnly: insertGameDownload.linkOnly ?? null,
      addedAt: new Date(),
      completedAt: null,
    };
    this.gameDownloads.set(id, gameDownload);
    return gameDownload;
  }

  async removeGameDownload(id: string, gameId: string): Promise<boolean> {
    const gd = this.gameDownloads.get(id);
    if (!gd || gd.gameId !== gameId) return false;
    for (const [fileId, file] of this.gameFiles.entries()) {
      if (file.downloadId === id) this.gameFiles.set(fileId, { ...file, downloadId: null });
    }
    return this.gameDownloads.delete(id);
  }

  async getTrackedDownloadKeys(): Promise<Set<string>> {
    const keys = new Set<string>();
    for (const gd of Array.from(this.gameDownloads.values())) {
      keys.add(`${gd.downloaderId}:${gd.downloadHash}`);
    }
    return keys;
  }

  async getTrackedDownloadGameStatuses(): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    for (const gd of Array.from(this.gameDownloads.values())) {
      const game = this.games.get(gd.gameId);
      if (game) {
        result.set(`${gd.downloaderId}:${gd.downloadHash}`, game.status);
      }
    }
    return result;
  }

  async getDownloadSummaryByGame(userId: string): Promise<Record<string, DownloadSummary>> {
    const userGameIds = new Set(
      Array.from(this.games.values())
        .filter((g) => g.userId === userId)
        .map((g) => g.id)
    );
    const result: Record<string, DownloadSummary> = {};
    for (const gd of Array.from(this.gameDownloads.values())) {
      const gameId = gd.gameId;
      if (!userGameIds.has(gameId)) continue;
      const status = gd.status as DownloadSummary["topStatus"];
      const downloadType = (gd.downloadType ?? "torrent") as "torrent" | "usenet";
      const isUpdate = isUpdateDownload(gd.downloadTitle);
      if (!result[gameId]) {
        result[gameId] = {
          topStatus: status,
          count: 1,
          downloadTypes: [downloadType],
          hasUpdateDownload: isUpdate,
        };
      } else {
        result[gameId].topStatus = resolveTopStatus(result[gameId].topStatus, status);
        result[gameId].count += 1;
        if (!result[gameId].downloadTypes.includes(downloadType)) {
          result[gameId].downloadTypes.push(downloadType);
        }
        if (isUpdate) result[gameId].hasUpdateDownload = true;
      }
    }
    return result;
  }

  /**
   * Computes lightweight aggregate dashboard stats for a given user.
   * Returns total games count, pending wishlist count, active downloads count,
   * and recent completed imports within the last 7 days, excluding hidden games.
   */
  async getDashboardStatus(userId: string): Promise<DashboardStatus> {
    const userGames = new Map(
      Array.from(this.games.values())
        .filter((g) => g.userId === userId && !g.hidden)
        .map((g) => [g.id, g] as const)
    );

    const totalGames = userGames.size;
    const pendingWishlist = Array.from(userGames.values()).filter(
      (g) => g.status === "wanted"
    ).length;

    const userDownloads = Array.from(this.gameDownloads.values()).filter((gd) =>
      userGames.has(gd.gameId)
    );

    const activeDownloads = userDownloads.filter((gd) =>
      ["downloading", "paused"].includes(gd.status)
    ).length;

    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const recentCompleted = userDownloads
      .filter(
        (gd) =>
          gd.status === "completed" &&
          gd.completedAt &&
          new Date(gd.completedAt).getTime() >= sevenDaysAgo
      )
      .sort(
        (a, b) => new Date(b.completedAt || 0).getTime() - new Date(a.completedAt || 0).getTime()
      );

    return {
      totalGames,
      pendingWishlist,
      activeDownloads,
      recentImports: {
        count: recentCompleted.length,
        items: recentCompleted.slice(0, 5).map((gd) => ({
          gameId: gd.gameId,
          title: userGames.get(gd.gameId)?.title ?? gd.downloadTitle,
          completedAt: gd.completedAt ? new Date(gd.completedAt).toISOString() : null,
        })),
      },
    };
  }

  // Notification methods
  async getNotifications(userId: string, limit: number = 50): Promise<Notification[]> {
    return Array.from(this.notifications.values())
      .filter((n) => n.userId === userId)
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
      .slice(0, limit);
  }

  async getUnreadNotificationsCount(userId: string): Promise<number> {
    return Array.from(this.notifications.values()).filter((n) => n.userId === userId && !n.read)
      .length;
  }

  async addNotification(insertNotification: InsertNotification): Promise<Notification> {
    const id = randomUUID();
    const notification: Notification = {
      id,
      userId: insertNotification.userId ?? null,
      type: insertNotification.type,
      title: insertNotification.title,
      message: insertNotification.message,
      link: insertNotification.link ?? null,
      read: false,
      createdAt: new Date(),
    };
    this.notifications.set(id, notification);
    return notification;
  }

  async addNotificationsBatch(insertNotifications: InsertNotification[]): Promise<Notification[]> {
    const result: Notification[] = [];
    for (const insert of insertNotifications) {
      result.push(await this.addNotification(insert));
    }
    return result;
  }

  async markNotificationAsRead(id: string, userId: string): Promise<Notification | undefined> {
    const notification = this.notifications.get(id);
    if (!notification || notification.userId !== userId) return undefined;

    const updatedNotification: Notification = {
      ...notification,
      read: true,
    };
    this.notifications.set(id, updatedNotification);
    return updatedNotification;
  }

  async markAllNotificationsAsRead(userId: string): Promise<void> {
    Array.from(this.notifications.entries()).forEach(([id, notification]) => {
      if (notification.userId === userId && !notification.read) {
        this.notifications.set(id, { ...notification, read: true });
      }
    });
  }

  async deleteReadNotifications(userId: string): Promise<void> {
    Array.from(this.notifications.entries()).forEach(([id, notification]) => {
      if (notification.userId === userId && notification.read) {
        this.notifications.delete(id);
      }
    });
  }

  // RSS Feed methods
  async getAllRssFeeds(): Promise<RssFeed[]> {
    return Array.from(this.rssFeeds.values());
  }

  async getRssFeed(id: string): Promise<RssFeed | undefined> {
    return this.rssFeeds.get(id);
  }

  async addRssFeed(feed: InsertRssFeed): Promise<RssFeed> {
    const id = randomUUID();
    const newFeed: RssFeed = {
      ...feed,
      id,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastCheck: null,
      status: "ok",
      errorMessage: null,
      type: feed.type || "custom",
      enabled: feed.enabled ?? true,
      extractLinks: feed.extractLinks ?? false,
      mapping: feed.mapping || null,
    };
    this.rssFeeds.set(id, newFeed);
    return newFeed;
  }

  async addRssFeeds(feeds: InsertRssFeed[]): Promise<RssFeed[]> {
    return Promise.all(feeds.map((feed) => this.addRssFeed(feed)));
  }

  async updateRssFeed(id: string, updates: Partial<RssFeed>): Promise<RssFeed | undefined> {
    const feed = this.rssFeeds.get(id);
    if (!feed) return undefined;
    const updatedFeed = { ...feed, ...updates, updatedAt: new Date() };
    this.rssFeeds.set(id, updatedFeed);
    return updatedFeed;
  }

  async removeRssFeed(id: string): Promise<boolean> {
    return this.rssFeeds.delete(id);
  }

  async getRssFeedItem(id: string): Promise<RssFeedItem | undefined> {
    return this.rssFeedItems.get(id);
  }

  async getRssFeedItems(feedId: string): Promise<RssFeedItem[]> {
    return Array.from(this.rssFeedItems.values())
      .filter((item) => item.feedId === feedId)
      .sort((a, b) => (b.pubDate?.getTime() ?? 0) - (a.pubDate?.getTime() ?? 0));
  }

  async getAllRssFeedItems(limit: number = 100): Promise<RssFeedItem[]> {
    return Array.from(this.rssFeedItems.values())
      .sort((a, b) => (b.pubDate?.getTime() ?? 0) - (a.pubDate?.getTime() ?? 0))
      .slice(0, limit);
  }

  async addRssFeedItem(item: InsertRssFeedItem): Promise<RssFeedItem> {
    const id = randomUUID();
    const newItem: RssFeedItem = {
      ...item,
      id,
      createdAt: new Date(),
      igdbGameId: item.igdbGameId ?? null,
      igdbGameName: item.igdbGameName ?? null,
      coverUrl: item.coverUrl ?? null,
      links: item.links ?? null,
      magnetLink: item.magnetLink ?? null,
      pubDate: item.pubDate ?? null,
      sourceName: item.sourceName ?? null,
    };
    this.rssFeedItems.set(id, newItem);
    return newItem;
  }

  async getRssFeedItemByGuid(guid: string): Promise<RssFeedItem | undefined> {
    return Array.from(this.rssFeedItems.values()).find((item) => item.guid === guid);
  }

  async updateRssFeedItem(
    id: string,
    updates: Partial<InsertRssFeedItem>
  ): Promise<RssFeedItem | undefined> {
    const item = this.rssFeedItems.get(id);
    if (!item) return undefined;
    const updatedItem = { ...item, ...stripUndefined(updates) };
    this.rssFeedItems.set(id, updatedItem);
    return updatedItem;
  }

  // UserSettings methods
  async getUserSettings(userId: string): Promise<UserSettings | undefined> {
    return Array.from(this.userSettings.values()).find((settings) => settings.userId === userId);
  }

  async createUserSettings(insertSettings: InsertUserSettings): Promise<UserSettings> {
    const id = randomUUID();
    const settings: UserSettings = {
      id,
      userId: insertSettings.userId,
      autoSearchEnabled: insertSettings.autoSearchEnabled ?? true,
      autoDownloadEnabled: insertSettings.autoDownloadEnabled ?? false,
      notificationPreferences: insertSettings.notificationPreferences ?? null,
      searchIntervalHours: insertSettings.searchIntervalHours ?? 6,
      igdbRateLimitPerSecond: insertSettings.igdbRateLimitPerSecond ?? 3,
      downloadRules: insertSettings.downloadRules ?? null,
      lastAutoSearch: insertSettings.lastAutoSearch ?? null,
      xrelSceneReleases: insertSettings.xrelSceneReleases ?? true,
      xrelP2pReleases: insertSettings.xrelP2pReleases ?? false,
      autoSearchUnreleased: insertSettings.autoSearchUnreleased ?? false,
      upgradePolicy: insertSettings.upgradePolicy ?? DEFAULT_UPGRADE_POLICY,
      steamSyncFailures: 0,
      steamSyncEnabled: insertSettings.steamSyncEnabled ?? false,
      steamSyncIntervalHours: insertSettings.steamSyncIntervalHours ?? 24,
      lastSteamSync: insertSettings.lastSteamSync ?? null,

      // Import Engine Defaults
      enablePostProcessing: insertSettings.enablePostProcessing ?? false,
      autoUnpack: insertSettings.autoUnpack ?? false,
      renamePattern: insertSettings.renamePattern ?? DEFAULT_NAMING_PATTERN,
      overwriteExisting: insertSettings.overwriteExisting ?? false,
      transferMode: insertSettings.transferMode ?? "hardlink",
      importPlatformIds: insertSettings.importPlatformIds ?? [],
      ignoredExtensions: insertSettings.ignoredExtensions ?? [],
      minFileSize: insertSettings.minFileSize ?? 0,
      libraryRoot: insertSettings.libraryRoot ?? "/data",
      autoDeleteAfterImport: insertSettings.autoDeleteAfterImport ?? false,
      sortExtras: insertSettings.sortExtras ?? false,
      upgradeReplaceMode: insertSettings.upgradeReplaceMode ?? "off",
      folderForSingleFiles: insertSettings.folderForSingleFiles ?? true,
      addonSubfolders: insertSettings.addonSubfolders ?? false,
      hardlinkOnly: insertSettings.hardlinkOnly ?? false,

      preferredReleaseGroups: insertSettings.preferredReleaseGroups ?? null,
      filterByPreferredGroups: insertSettings.filterByPreferredGroups ?? false,
      releaseNameBlacklist: insertSettings.releaseNameBlacklist ?? null,
      preferredPlatform: insertSettings.preferredPlatform ?? null,
      linuxAutoSearchPolicy: insertSettings.linuxAutoSearchPolicy ?? "off",
      hideAdultContent: insertSettings.hideAdultContent ?? true,
      hideAgeRestrictedContent: insertSettings.hideAgeRestrictedContent ?? true,
      hideShelvedByDefault: insertSettings.hideShelvedByDefault ?? true,
      hideOwnedInHasResults: insertSettings.hideOwnedInHasResults ?? true,
      telemetryEnabled: insertSettings.telemetryEnabled ?? false,
      questsEnabled: insertSettings.questsEnabled ?? true,
      updatedAt: new Date(),
    };
    this.userSettings.set(id, settings);
    return settings;
  }

  async updateUserSettings(
    userId: string,
    updates: UpdateUserSettings
  ): Promise<UserSettings | undefined> {
    const existing = await this.getUserSettings(userId);
    if (!existing) return undefined;

    const updated: UserSettings = {
      ...existing,
      ...stripUndefined(updates),
      updatedAt: new Date(),
    };
    this.userSettings.set(existing.id, updated);
    return updated;
  }

  // Release scoring
  async getReleaseProfile(userId: string): Promise<ReleaseProfileRow | undefined> {
    return this.releaseProfiles.get(userId);
  }

  async saveReleaseProfile(userId: string, input: ReleaseProfileInput): Promise<ReleaseProfileRow> {
    const existing = this.releaseProfiles.get(userId);
    const row: ReleaseProfileRow = {
      id: existing?.id ?? randomUUID(),
      userId,
      ...input,
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: new Date(),
    };
    this.releaseProfiles.set(userId, row);
    return row;
  }

  async getCustomFormats(userId: string): Promise<CustomFormatRow[]> {
    return Array.from(this.customFormats.values())
      .filter((row) => row.userId === userId)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  async createCustomFormat(userId: string, input: CustomFormatInput): Promise<CustomFormatRow> {
    const existing = await this.getCustomFormats(userId);
    const row: CustomFormatRow = {
      id: randomUUID(),
      userId,
      ...input,
      sortOrder: existing.reduce((max, f) => Math.max(max, f.sortOrder + 1), 0),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.customFormats.set(row.id, row);
    return row;
  }

  async updateCustomFormat(
    userId: string,
    id: string,
    updates: CustomFormatUpdate
  ): Promise<CustomFormatRow | undefined> {
    const existing = this.customFormats.get(id);
    if (existing?.userId !== userId) return undefined;
    const updated: CustomFormatRow = {
      ...existing,
      ...stripUndefined(updates),
      updatedAt: new Date(),
    };
    this.customFormats.set(id, updated);
    return updated;
  }

  async deleteCustomFormat(userId: string, id: string): Promise<boolean> {
    if (this.customFormats.get(id)?.userId !== userId) return false;
    return this.customFormats.delete(id);
  }

  async addXrelNotifiedRelease(insert: InsertXrelNotifiedRelease): Promise<XrelNotifiedRelease> {
    const id = randomUUID();
    const row: XrelNotifiedRelease = {
      id,
      gameId: insert.gameId,
      xrelReleaseId: insert.xrelReleaseId,
      createdAt: new Date(),
    };
    this.xrelNotified.set(`${insert.gameId}:${insert.xrelReleaseId}`, row);
    return row;
  }

  async hasXrelNotifiedRelease(gameId: string, xrelReleaseId: string): Promise<boolean> {
    return this.xrelNotified.has(`${gameId}:${xrelReleaseId}`);
  }

  async getGameIdsWithXrelReleases(): Promise<string[]> {
    const ids = new Set<string>();
    Array.from(this.xrelNotified.values()).forEach((r) => ids.add(r.gameId));
    return Array.from(ids);
  }

  // Path Mapping methods
  async getPathMappings(): Promise<PathMapping[]> {
    return Array.from(this.pathMappings.values());
  }

  async getPathMapping(id: string): Promise<PathMapping | undefined> {
    return this.pathMappings.get(id);
  }

  async addPathMapping(insertMapping: InsertPathMapping): Promise<PathMapping> {
    const id = randomUUID();
    const mapping: PathMapping = {
      ...insertMapping,
      id,
      remoteHost: insertMapping.remoteHost ?? null,
    };
    this.pathMappings.set(id, mapping);
    return mapping;
  }

  async updatePathMapping(
    id: string,
    updates: Partial<InsertPathMapping>
  ): Promise<PathMapping | undefined> {
    const existing = this.pathMappings.get(id);
    if (!existing) return undefined;
    const updated: PathMapping = {
      ...existing,
      ...updates,
      remoteHost:
        updates.remoteHost === undefined ? existing.remoteHost : (updates.remoteHost ?? null),
    };
    this.pathMappings.set(id, updated);
    return updated;
  }

  async removePathMapping(id: string): Promise<boolean> {
    return this.pathMappings.delete(id);
  }

  // Platform Mapping methods
  async getPlatformMappings(): Promise<PlatformMapping[]> {
    return Array.from(this.platformMappings.values());
  }

  async getPlatformMapping(igdbPlatformId: number): Promise<PlatformMapping | undefined> {
    return Array.from(this.platformMappings.values()).find(
      (m) => m.igdbPlatformId === igdbPlatformId
    );
  }

  async addPlatformMapping(insertMapping: InsertPlatformMapping): Promise<PlatformMapping> {
    const id = randomUUID();
    const mapping: PlatformMapping = { ...insertMapping, id };
    this.platformMappings.set(id, mapping);
    return mapping;
  }

  async seedPlatformMappingsIfEmpty(
    mappings: InsertPlatformMapping[]
  ): Promise<{ seeded: boolean; count: number }> {
    if (this.platformMappings.size > 0) {
      return { seeded: false, count: this.platformMappings.size };
    }

    for (const mapping of mappings) {
      await this.addPlatformMapping(mapping);
    }

    return { seeded: true, count: this.platformMappings.size };
  }

  async updatePlatformMapping(
    id: string,
    updates: Partial<InsertPlatformMapping>
  ): Promise<PlatformMapping | undefined> {
    const existing = this.platformMappings.get(id);
    if (!existing) return undefined;
    const updated = { ...existing, ...updates };
    this.platformMappings.set(id, updated);
    return updated;
  }

  async removePlatformMapping(id: string): Promise<boolean> {
    return this.platformMappings.delete(id);
  }

  // Config Accessors
  async getImportConfig(userId?: string): Promise<ImportConfig> {
    const scopedSettings = userId
      ? Array.from(this.userSettings.values()).find((s) => s.userId === userId)
      : this.userSettings.values().next().value;
    return buildImportConfigFromSettings(scopedSettings);
  }

  async addReleaseBlacklist(entry: InsertReleaseBlacklist): Promise<ReleaseBlacklist> {
    const existing = Array.from(this.releaseBlacklists.values()).find(
      (r) => r.gameId === entry.gameId && r.releaseTitle === entry.releaseTitle
    );
    if (existing) return existing;
    const id = randomUUID();
    const record: ReleaseBlacklist = {
      id,
      gameId: entry.gameId,
      releaseTitle: entry.releaseTitle,
      indexerName: entry.indexerName ?? null,
      createdAt: new Date(),
    };
    this.releaseBlacklists.set(id, record);
    return record;
  }

  async getReleaseBlacklist(gameId: string): Promise<ReleaseBlacklist[]> {
    return Array.from(this.releaseBlacklists.values())
      .filter((r) => r.gameId === gameId)
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  }

  async getAllReleaseBlacklists(
    userId: string
  ): Promise<(ReleaseBlacklist & { gameTitle: string })[]> {
    const userGames = Array.from(this.games.values()).filter((g) => g.userId === userId);
    const gameMap = new Map(userGames.map((g) => [g.id, g.title]));
    return Array.from(this.releaseBlacklists.values())
      .filter((r) => gameMap.has(r.gameId))
      .map((r) => ({ ...r, gameTitle: gameMap.get(r.gameId)! }))
      .sort((a, b) => {
        const titleCmp = a.gameTitle.localeCompare(b.gameTitle);
        return titleCmp !== 0
          ? titleCmp
          : (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0);
      });
  }

  async removeReleaseBlacklist(id: string, gameId: string): Promise<boolean> {
    const entry = this.releaseBlacklists.get(id);
    if (!entry || entry.gameId !== gameId) return false;
    this.releaseBlacklists.delete(id);
    return true;
  }

  async removeAllReleaseBlacklists(userId: string): Promise<number> {
    const userGameIds = new Set(
      Array.from(this.games.values())
        .filter((g) => g.userId === userId)
        .map((g) => g.id)
    );
    let removed = 0;
    for (const [id, entry] of Array.from(this.releaseBlacklists.entries())) {
      if (userGameIds.has(entry.gameId)) {
        this.releaseBlacklists.delete(id);
        removed++;
      }
    }
    return removed;
  }

  async getReleaseBlacklistSet(gameId: string): Promise<Set<string>> {
    const titles = Array.from(this.releaseBlacklists.values())
      .filter((r) => r.gameId === gameId)
      .map((r) => r.releaseTitle);
    return new Set(titles);
  }

  async addDownloadEvent(event: InsertDownloadEvent): Promise<void> {
    this.downloadEventLog.push({
      ...event,
      id: randomUUID(),
      gameId: event.gameId ?? null,
      downloaderName: event.downloaderName ?? null,
      message: event.message ?? null,
      createdAt: new Date(),
    });
  }

  async getDownloadEvents(
    userId: string,
    options: {
      eventType?: DownloadEventType;
      search?: string;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<{ events: DownloadEvent[]; total: number }> {
    const matching = this.downloadEventLog
      .filter(
        (e) =>
          e.userId === userId &&
          (!options.eventType || e.eventType === options.eventType) &&
          (!options.search ||
            `${e.releaseTitle} ${e.gameTitle}`.toLowerCase().includes(options.search.toLowerCase()))
      )
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
    const offset = options.offset ?? 0;
    return {
      events: matching.slice(offset, offset + (options.limit ?? 50)),
      total: matching.length,
    };
  }

  async deleteDownloadEventsOlderThan(cutoffMs: number): Promise<number> {
    const before = this.downloadEventLog.length;
    this.downloadEventLog = this.downloadEventLog.filter(
      (e) => (e.createdAt?.getTime() ?? 0) >= cutoffMs
    );
    return before - this.downloadEventLog.length;
  }

  // AI auto-download hold methods
  async recordAiAutoDownloadHold(entry: InsertAiAutoDownloadHold): Promise<boolean> {
    const cutoff = Date.now() - AI_AUTO_DOWNLOAD_HOLD_TTL_MS;
    const existingEntry = Array.from(this.aiAutoDownloadHolds.entries()).find(
      ([, h]) => h.gameId === entry.gameId && h.releaseTitle === entry.releaseTitle
    );
    if (existingEntry) {
      const [id, hold] = existingEntry;
      if ((hold.createdAt?.getTime() ?? 0) > cutoff) return false;
      // The existing hold expired -- replace it to start a new review period
      // instead of leaving a stale row that silently blocks re-notification forever.
      this.aiAutoDownloadHolds.set(id, { ...hold, reason: entry.reason, createdAt: new Date() });
      return true;
    }
    const id = randomUUID();
    this.aiAutoDownloadHolds.set(id, {
      id,
      gameId: entry.gameId,
      releaseTitle: entry.releaseTitle,
      reason: entry.reason,
      createdAt: new Date(),
    });
    return true;
  }

  async hasAiAutoDownloadHold(gameId: string, releaseTitle: string): Promise<boolean> {
    const cutoff = Date.now() - AI_AUTO_DOWNLOAD_HOLD_TTL_MS;
    return Array.from(this.aiAutoDownloadHolds.values()).some(
      (h) =>
        h.gameId === gameId &&
        h.releaseTitle === releaseTitle &&
        (h.createdAt?.getTime() ?? 0) > cutoff
    );
  }

  async clearAiAutoDownloadHold(gameId: string, releaseTitle: string): Promise<void> {
    for (const [id, hold] of Array.from(this.aiAutoDownloadHolds.entries())) {
      if (hold.gameId === gameId && hold.releaseTitle === releaseTitle) {
        this.aiAutoDownloadHolds.delete(id);
      }
    }
  }

  // GameFile methods
  async getGameFiles(gameId: string): Promise<GameFile[]> {
    return Array.from(this.gameFiles.values()).filter((f) => f.gameId === gameId);
  }

  async getGameFile(id: string): Promise<GameFile | undefined> {
    return this.gameFiles.get(id);
  }

  async getGameFilesByDownload(downloadId: string): Promise<GameFile[]> {
    return Array.from(this.gameFiles.values()).filter((f) => f.downloadId === downloadId);
  }

  async addGameFile(file: InsertGameFile): Promise<GameFile> {
    if (!this.games.has(file.gameId)) throw new Error(`Game ${file.gameId} not found`);
    if (file.downloadId && !this.gameDownloads.has(file.downloadId)) {
      throw new Error(`Download ${file.downloadId} not found`);
    }
    const id = randomUUID();
    const gf: GameFile = {
      ...file,
      id,
      downloadId: file.downloadId ?? null,
      category: file.category as GameFile["category"],
      fileSize: file.fileSize ?? null,
      categoryOverridden: false,
      createdAt: new Date(),
    };
    this.gameFiles.set(id, gf);
    return gf;
  }

  async addGameFilesBatch(files: InsertGameFile[]): Promise<GameFile[]> {
    const result: GameFile[] = [];
    for (const file of files) {
      result.push(await this.addGameFile(file));
    }
    return result;
  }

  async updateGameFileCategory(
    id: string,
    category: GameFileCategory
  ): Promise<GameFile | undefined> {
    const existing = this.gameFiles.get(id);
    if (!existing) return undefined;
    const updated: GameFile = { ...existing, category, categoryOverridden: true };
    this.gameFiles.set(id, updated);
    return updated;
  }

  async updateGameFilePath(id: string, filePath: string): Promise<GameFile | undefined> {
    const existing = this.gameFiles.get(id);
    if (!existing) return undefined;
    const updated: GameFile = { ...existing, filePath };
    this.gameFiles.set(id, updated);
    return updated;
  }

  async removeGameFile(id: string): Promise<boolean> {
    return this.gameFiles.delete(id);
  }

  async removeGameFilesByGameId(gameId: string): Promise<number> {
    const toDelete = Array.from(this.gameFiles.values()).filter((f) => f.gameId === gameId);
    for (const f of toDelete) {
      this.gameFiles.delete(f.id);
    }
    return toDelete.length;
  }

  async getAllGameFiles(): Promise<GameFile[]> {
    return Array.from(this.gameFiles.values());
  }

  async getFileIntegrity(gameId?: string): Promise<FileIntegrity[]> {
    const rows = Array.from(this.fileIntegrity.values());
    return gameId ? rows.filter((r) => r.gameId === gameId) : rows;
  }

  async upsertFileIntegrity(row: InsertFileIntegrity): Promise<void> {
    this.fileIntegrity.set(row.gameFileId, {
      ...row,
      checksum: row.checksum ?? null,
      sizeBytes: row.sizeBytes ?? null,
      mtimeMs: row.mtimeMs ?? null,
      detail: row.detail ?? null,
    });
  }

  // Import task history — not implemented in MemStorage (tests use DatabaseStorage)
  async createImportTask(_data: {
    userId: string;
    taskType: ImportTaskType;
    triggeredBy: "manual" | "system";
  }): Promise<ImportTask> {
    throw new Error("Not implemented in MemStorage");
  }
  async startImportTask(_id: string): Promise<void> {
    throw new Error("Not implemented in MemStorage");
  }
  async updateImportTask(_id: string, _updates: Partial<ImportTaskUpdate>): Promise<void> {
    throw new Error("Not implemented in MemStorage");
  }
  async addImportTaskItem(_item: InsertImportTaskItem): Promise<ImportTaskItem> {
    throw new Error("Not implemented in MemStorage");
  }
  async addImportTaskItemsBatch(_items: InsertImportTaskItem[]): Promise<ImportTaskItem[]> {
    return [];
  }
  async getImportTasks(_userId: string): Promise<ImportTask[]> {
    return [];
  }
  async getImportTask(_id: string): Promise<ImportTask | undefined> {
    return undefined;
  }
  async getImportTaskItems(_taskId: string): Promise<ImportTaskItem[]> {
    return [];
  }
  async deleteImportTasksOlderThan(_cutoffMs: number): Promise<number> {
    return 0;
  }

  // RootFolder methods
  async getAllRootFolders(): Promise<RootFolder[]> {
    return Array.from(this.rootFolders.values());
  }

  async getEnabledRootFolders(): Promise<RootFolder[]> {
    return Array.from(this.rootFolders.values()).filter((f) => f.enabled);
  }

  async getRootFolder(id: string): Promise<RootFolder | undefined> {
    return this.rootFolders.get(id);
  }

  async getRootFolderByPath(path: string): Promise<RootFolder | undefined> {
    return Array.from(this.rootFolders.values()).find((f) => f.path === path);
  }

  async addRootFolder(folder: InsertRootFolder): Promise<RootFolder> {
    const id = randomUUID();
    const rf: RootFolder = {
      id,
      path: folder.path,
      name: folder.name ?? null,
      enabled: folder.enabled ?? true,
      allowDelete: folder.allowDelete ?? false,
      accessible: null,
      diskFreeBytes: null,
      diskTotalBytes: null,
      lastScannedAt: null,
      createdAt: new Date(),
    };
    this.rootFolders.set(id, rf);
    return rf;
  }

  async updateRootFolder(id: string, updates: UpdateRootFolder): Promise<RootFolder | undefined> {
    const existing = this.rootFolders.get(id);
    if (!existing) return undefined;
    const updated: RootFolder = { ...existing, ...stripUndefined(updates) };
    this.rootFolders.set(id, updated);
    return updated;
  }

  async updateRootFolderHealth(
    id: string,
    health: { accessible: boolean; diskFreeBytes: number | null; diskTotalBytes: number | null }
  ): Promise<RootFolder | undefined> {
    const existing = this.rootFolders.get(id);
    if (!existing) return undefined;
    const updated: RootFolder = { ...existing, ...health };
    this.rootFolders.set(id, updated);
    return updated;
  }

  async touchRootFolderScanned(id: string): Promise<void> {
    const existing = this.rootFolders.get(id);
    if (!existing) return;
    this.rootFolders.set(id, { ...existing, lastScannedAt: new Date() });
  }

  async removeRootFolder(id: string): Promise<boolean> {
    for (const [ignoredId, row] of this.ignoredScanFolders) {
      if (row.rootFolderId === id) this.ignoredScanFolders.delete(ignoredId);
    }
    return this.rootFolders.delete(id);
  }

  async getIgnoredScanFolders(rootFolderId?: string): Promise<LibraryScanIgnored[]> {
    return Array.from(this.ignoredScanFolders.values()).filter(
      (r) => rootFolderId === undefined || r.rootFolderId === rootFolderId
    );
  }

  async addIgnoredScanFolder(
    rootFolderId: string,
    folderName: string
  ): Promise<LibraryScanIgnored> {
    const existing = Array.from(this.ignoredScanFolders.values()).find(
      (r) => r.rootFolderId === rootFolderId && r.folderName === folderName
    );
    if (existing) return existing;
    const row: LibraryScanIgnored = {
      id: randomUUID(),
      rootFolderId,
      folderName,
      createdAt: new Date(),
    };
    this.ignoredScanFolders.set(row.id, row);
    return row;
  }

  async removeIgnoredScanFolder(id: string): Promise<LibraryScanIgnored | undefined> {
    const row = this.ignoredScanFolders.get(id);
    this.ignoredScanFolders.delete(id);
    return row;
  }

  async upsertClassificationCandidate(
    input: InsertClassificationCandidate
  ): Promise<{ candidate: ClassificationCandidate; created: boolean }> {
    const existing = Array.from(this.classificationCandidates.values()).find(
      (c) => c.dedupeKey === input.dedupeKey
    );
    if (existing) {
      const refreshed: ClassificationCandidate = {
        ...existing,
        seenCount: existing.seenCount + 1,
        ...(existing.status === "pending"
          ? {
              priority: input.priority ?? existing.priority,
              reasons: input.reasons,
              signals: input.signals,
            }
          : {}),
      };
      this.classificationCandidates.set(existing.id, refreshed);
      return { candidate: refreshed, created: false };
    }
    const row: ClassificationCandidate = {
      id: input.id,
      dedupeKey: input.dedupeKey,
      releaseName: input.releaseName,
      gameTitle: input.gameTitle ?? null,
      platform: input.platform ?? null,
      sizeBytes: input.sizeBytes ?? null,
      reasons: input.reasons,
      signals: input.signals,
      priority: input.priority ?? 0,
      seenCount: 1,
      status: "pending",
      humanLabel: null,
      notes: null,
      reviewedAt: null,
      suggestedLabel: null,
      suggestedConfidence: null,
      suggestedModel: null,
      suggestedAt: null,
      createdAt: new Date(),
    };
    this.classificationCandidates.set(row.id, row);
    return { candidate: row, created: true };
  }

  async getClassificationCandidates(filter?: {
    status?: string;
  }): Promise<ClassificationCandidate[]> {
    return Array.from(this.classificationCandidates.values()).filter(
      (c) => filter?.status === undefined || c.status === filter.status
    );
  }

  async countClassificationCandidates(filter?: { status?: string }): Promise<number> {
    if (filter?.status === undefined) return this.classificationCandidates.size;
    let n = 0;
    for (const c of this.classificationCandidates.values()) if (c.status === filter.status) n++;
    return n;
  }

  async getClassificationCandidate(id: string): Promise<ClassificationCandidate | undefined> {
    return this.classificationCandidates.get(id);
  }

  async updateClassificationCandidate(
    id: string,
    patch: Partial<Omit<InsertClassificationCandidate, "id" | "dedupeKey">>
  ): Promise<ClassificationCandidate | undefined> {
    const existing = this.classificationCandidates.get(id);
    if (!existing) return undefined;
    const updated = { ...existing, ...stripUndefined(patch) } as ClassificationCandidate;
    this.classificationCandidates.set(id, updated);
    return updated;
  }

  async deleteClassificationCandidates(status?: string): Promise<number> {
    let removed = 0;
    for (const [id, row] of this.classificationCandidates) {
      if (status === undefined || row.status === status) {
        this.classificationCandidates.delete(id);
        removed++;
      }
    }
    return removed;
  }

  async getClassificationCacheEntry(id: string): Promise<ClassificationCacheRow | undefined> {
    return this.classificationCacheRows.get(id);
  }

  async putClassificationCacheEntry(row: ClassificationCacheRow): Promise<void> {
    this.classificationCacheRows.set(row.id, row);
  }

  async pruneClassificationCache(olderThan: Date, maxRows: number): Promise<number> {
    let removed = 0;
    for (const [id, row] of this.classificationCacheRows) {
      if (row.storedAt.getTime() < olderThan.getTime()) {
        this.classificationCacheRows.delete(id);
        removed++;
      }
    }
    const newestFirst = Array.from(this.classificationCacheRows.values()).sort(
      (a, b) => b.storedAt.getTime() - a.storedAt.getTime() || (a.id < b.id ? 1 : -1)
    );
    for (const row of newestFirst.slice(maxRows)) {
      this.classificationCacheRows.delete(row.id);
      removed++;
    }
    return removed;
  }

  async countClassificationCache(): Promise<number> {
    return this.classificationCacheRows.size;
  }

  async clearClassificationCache(): Promise<number> {
    const removed = this.classificationCacheRows.size;
    this.classificationCacheRows.clear();
    return removed;
  }

  // Integration API key methods
  async getApiKeys(userId: string): Promise<ApiKeyPublic[]> {
    return Array.from(this.apiKeys.values())
      .filter((k) => k.userId === userId)
      .map(({ keyHash: _keyHash, ...rest }) => rest)
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  }

  async addApiKey(key: NewApiKeyInput, maxKeys: number): Promise<ApiKeyPublic> {
    // MemStorage has no concurrent callers (single-threaded test usage), so a
    // plain count check is sufficient here; DatabaseStorage's transaction is
    // what actually closes the race for the real, multi-request server.
    const existingCount = Array.from(this.apiKeys.values()).filter(
      (k) => k.userId === key.userId
    ).length;
    if (existingCount >= maxKeys) {
      throw new Error("API key limit reached");
    }

    const id = randomUUID();
    const record: ApiKey = {
      ...key,
      id,
      createdAt: new Date(),
      lastUsedAt: null,
      scope: key.scope ?? DEFAULT_API_KEY_SCOPE,
      expiresAt: key.expiresAt ?? null,
    };
    this.apiKeys.set(id, record);
    const { keyHash: _keyHash, ...rest } = record;
    return rest;
  }

  async getApiKeyByHash(keyHash: string): Promise<ApiKey | undefined> {
    return Array.from(this.apiKeys.values()).find((k) => k.keyHash === keyHash);
  }

  async touchApiKey(id: string): Promise<void> {
    const existing = this.apiKeys.get(id);
    if (!existing) return;
    const now = Date.now();
    if (existing.lastUsedAt && now - existing.lastUsedAt.getTime() < API_KEY_TOUCH_INTERVAL_MS) {
      return;
    }
    this.apiKeys.set(id, { ...existing, lastUsedAt: new Date(now) });
  }

  async removeApiKey(id: string, userId: string): Promise<boolean> {
    const existing = this.apiKeys.get(id);
    if (!existing || existing.userId !== userId) return false;
    return this.apiKeys.delete(id);
  }

  async getWebhookSubscriptions(userId: string): Promise<WebhookSubscription[]> {
    return Array.from(this.webhookSubscriptionRows.values())
      .filter((s) => s.userId === userId)
      .sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0));
  }

  async getWebhookSubscription(
    id: string,
    userId: string
  ): Promise<WebhookSubscription | undefined> {
    const row = this.webhookSubscriptionRows.get(id);
    return row && row.userId === userId ? row : undefined;
  }

  async getEnabledWebhookSubscriptions(): Promise<WebhookSubscription[]> {
    return Array.from(this.webhookSubscriptionRows.values()).filter((s) => s.enabled);
  }

  async addWebhookSubscription(input: NewWebhookSubscriptionInput): Promise<WebhookSubscription> {
    const now = new Date();
    const row: WebhookSubscription = {
      id: randomUUID(),
      userId: input.userId,
      name: input.name,
      url: input.url,
      secret: input.secret,
      events: input.events,
      enabled: input.enabled ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.webhookSubscriptionRows.set(row.id, row);
    return row;
  }

  async updateWebhookSubscription(
    id: string,
    userId: string,
    patch: UpdateWebhookSubscriptionInput
  ): Promise<WebhookSubscription | undefined> {
    const existing = await this.getWebhookSubscription(id, userId);
    if (!existing) return undefined;
    const updated = { ...existing, ...stripUndefined(patch), updatedAt: new Date() };
    this.webhookSubscriptionRows.set(id, updated);
    return updated;
  }

  async removeWebhookSubscription(id: string, userId: string): Promise<boolean> {
    const existing = await this.getWebhookSubscription(id, userId);
    if (!existing) return false;
    this.webhookSubscriptionRows.delete(id);
    for (const [deliveryId, d] of this.webhookDeliveryRows) {
      if (d.subscriptionId === id) this.webhookDeliveryRows.delete(deliveryId);
    }
    return true;
  }

  async addWebhookDelivery(input: NewWebhookDeliveryInput): Promise<WebhookDelivery> {
    const row: WebhookDelivery = { ...input, id: randomUUID(), createdAt: new Date() };
    this.webhookDeliveryRows.set(row.id, row);
    return row;
  }

  async getWebhookDeliveries(subscriptionId: string, limit: number): Promise<WebhookDelivery[]> {
    return Array.from(this.webhookDeliveryRows.values())
      .filter((d) => d.subscriptionId === subscriptionId)
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0))
      .slice(0, limit);
  }

  async pruneWebhookDeliveries(keepPerSubscription: number): Promise<number> {
    let removed = 0;
    for (const sub of this.webhookSubscriptionRows.values()) {
      const rows = await this.getWebhookDeliveries(sub.id, Number.MAX_SAFE_INTEGER);
      for (const stale of rows.slice(keepPerSubscription)) {
        if (this.webhookDeliveryRows.delete(stale.id)) removed++;
      }
    }
    return removed;
  }

  private integrationRequestKey(
    userId: string,
    provider: IntegrationRequestProvider,
    externalRequestId: string
  ): string {
    return `${userId}\0${provider}\0${externalRequestId}`;
  }

  async getIntegrationRequest(
    userId: string,
    externalRequestId: string,
    provider: IntegrationRequestProvider = "seerrng"
  ): Promise<IntegrationRequest | undefined> {
    return this.integrationRequests.get(
      this.integrationRequestKey(userId, provider, externalRequestId)
    );
  }

  async addIntegrationRequest(
    request: NewIntegrationRequest
  ): Promise<{ request: IntegrationRequest; created: boolean }> {
    const provider = request.provider ?? "seerrng";
    const key = this.integrationRequestKey(request.userId, provider, request.externalRequestId);
    const existing = this.integrationRequests.get(key);
    if (existing) return { request: existing, created: false };
    const now = new Date();
    const record: IntegrationRequest = {
      id: randomUUID(),
      userId: request.userId,
      provider,
      externalRequestId: request.externalRequestId,
      igdbId: request.igdbId ?? null,
      gameId: request.gameId ?? null,
      title: request.title,
      operatingSystem: request.operatingSystem ?? null,
      architecture: request.architecture ?? null,
      selection: request.selection ?? null,
      status: "accepted",
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    };
    this.integrationRequests.set(key, record);
    return { request: record, created: true };
  }

  async getIntegrationRequestByGameId(
    userId: string,
    gameId: string,
    provider: IntegrationRequestProvider = "seerrng"
  ): Promise<IntegrationRequest | undefined> {
    // A live holder wins over a cancelled one: the unique index allows both on one game.
    const holders = Array.from(this.integrationRequests.values()).filter(
      (r) => r.userId === userId && r.provider === provider && r.gameId === gameId
    );
    return holders.find((r) => r.status !== "cancelled") ?? holders[0];
  }

  async getIntegrationRequests(
    userId: string,
    provider: IntegrationRequestProvider = "seerrng"
  ): Promise<IntegrationRequest[]> {
    return Array.from(this.integrationRequests.values()).filter(
      (r) => r.userId === userId && r.provider === provider
    );
  }

  async updateIntegrationRequest(
    userId: string,
    externalRequestId: string,
    updates: IntegrationRequestUpdate,
    provider: IntegrationRequestProvider = "seerrng"
  ): Promise<IntegrationRequest | undefined> {
    const key = this.integrationRequestKey(userId, provider, externalRequestId);
    const existing = this.integrationRequests.get(key);
    if (!existing) return undefined;
    const updated = { ...existing, ...stripUndefined(updates), updatedAt: new Date() };
    this.integrationRequests.set(key, updated);
    return updated;
  }
}

// Download status changes worth a line in Activity > History.
const DOWNLOAD_STATUS_EVENTS: Partial<Record<string, DownloadEventType>> = {
  completed: "completed",
  imported: "imported",
  failed: "failed",
  manual_review_required: "needs_review",
};

/** Thrown when a planned session keeps changing under concurrent edits; routes map it to 409. */
export class PlannedSessionConflictError extends Error {
  constructor() {
    super("Planned session was changed concurrently; please retry");
    this.name = "PlannedSessionConflictError";
  }
}

export class DatabaseStorage implements IStorage {
  // System Config methods
  async getSystemConfig(key: string): Promise<string | undefined> {
    const [config] = await db.select().from(systemConfig).where(eq(systemConfig.key, key));
    return config?.value;
  }

  async getSystemConfigs(keys: readonly string[]): Promise<(string | undefined)[]> {
    if (keys.length === 0) return [];
    const rows = await db
      .select()
      .from(systemConfig)
      .where(inArray(systemConfig.key, [...keys]));
    const byKey = new Map(rows.map((row) => [row.key, row.value]));
    return keys.map((key) => byKey.get(key));
  }

  async setSystemConfig(key: string, value: string): Promise<void> {
    await db
      .insert(systemConfig)
      .values({ key, value })
      .onConflictDoUpdate({
        target: systemConfig.key,
        set: { value, updatedAt: new Date() },
      });
  }

  async setSystemConfigBatch(entries: { key: string; value: string }[]): Promise<void> {
    return transactionalOps.setSystemConfigBatch(entries);
  }

  // Path Mapping methods
  async getPathMappings(): Promise<PathMapping[]> {
    return db.select().from(pathMappings);
  }

  async getPathMapping(id: string): Promise<PathMapping | undefined> {
    const [mapping] = await db.select().from(pathMappings).where(eq(pathMappings.id, id));
    return mapping || undefined;
  }

  async addPathMapping(insertMapping: InsertPathMapping): Promise<PathMapping> {
    const id = randomUUID();
    const rows = await db
      .insert(pathMappings)
      .values({ ...insertMapping, id })
      .returning();
    return firstOrThrow(rows);
  }

  async updatePathMapping(
    id: string,
    updates: Partial<InsertPathMapping>
  ): Promise<PathMapping | undefined> {
    const [updated] = await db
      .update(pathMappings)
      .set(updates)
      .where(eq(pathMappings.id, id))
      .returning();
    return updated || undefined;
  }

  async removePathMapping(id: string): Promise<boolean> {
    const deleted = await db.delete(pathMappings).where(eq(pathMappings.id, id)).returning();
    return deleted.length > 0;
  }

  // Platform Mapping methods
  async getPlatformMappings(): Promise<PlatformMapping[]> {
    return db.select().from(platformMappings);
  }

  async getPlatformMapping(igdbPlatformId: number): Promise<PlatformMapping | undefined> {
    const [mapping] = await db
      .select()
      .from(platformMappings)
      .where(eq(platformMappings.igdbPlatformId, igdbPlatformId));
    return mapping || undefined;
  }

  async addPlatformMapping(insertMapping: InsertPlatformMapping): Promise<PlatformMapping> {
    const id = randomUUID();
    const rows = await db
      .insert(platformMappings)
      .values({ ...insertMapping, id })
      .returning();
    return firstOrThrow(rows);
  }

  async seedPlatformMappingsIfEmpty(
    mappings: InsertPlatformMapping[]
  ): Promise<{ seeded: boolean; count: number }> {
    return transactionalOps.seedPlatformMappingsIfEmpty(mappings);
  }

  async updatePlatformMapping(
    id: string,
    updates: Partial<InsertPlatformMapping>
  ): Promise<PlatformMapping | undefined> {
    const [updated] = await db
      .update(platformMappings)
      .set(updates)
      .where(eq(platformMappings.id, id))
      .returning();
    return updated || undefined;
  }

  async removePlatformMapping(id: string): Promise<boolean> {
    const deleted = await db
      .delete(platformMappings)
      .where(eq(platformMappings.id, id))
      .returning();
    return deleted.length > 0;
  }

  // Config Accessors
  async getImportConfig(userId?: string): Promise<ImportConfig> {
    const [settings] = userId
      ? await db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1)
      : await db.select().from(userSettings).limit(1);
    return buildImportConfigFromSettings(settings);
  }

  // User methods
  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user || undefined;
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.username, username));
    return user || undefined;
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    // Manually generate UUID for SQLite
    const id = randomUUID();
    const rows = await db
      .insert(users)
      .values({ ...insertUser, id })
      .returning();
    return firstOrThrow(rows);
  }

  async updateUserPassword(userId: string, passwordHash: string): Promise<User | undefined> {
    const [user] = await db
      .update(users)
      .set({ passwordHash })
      .where(eq(users.id, userId))
      .returning();
    return user;
  }

  async updateUserSteamId(userId: string, steamId: string): Promise<User | undefined> {
    const [before] = await db.select().from(users).where(eq(users.id, userId));
    const [user] = await db
      .update(users)
      .set({ steamId64: steamId })
      .where(eq(users.id, userId))
      .returning();
    if (before && before.steamId64 !== steamId) {
      // Another account's achievement counts must not become this account's baseline.
      await db
        .delete(gameAchievementProgress)
        .where(
          and(
            eq(gameAchievementProgress.userId, userId),
            eq(gameAchievementProgress.provider, "steam")
          )
        );
    }
    return user;
  }

  async getAllUsers(): Promise<User[]> {
    return db.select().from(users);
  }

  async countUsers(): Promise<number> {
    // A bare count() aggregate with no GROUP BY always returns exactly one row,
    // even over an empty table.
    const [result] = await db.select({ count: count() }).from(users);
    return result!.count;
  }

  async registerSetupUser(insertUser: InsertUser): Promise<User> {
    return transactionalOps.registerSetupUser(insertUser);
  }

  // Game methods
  async getGame(id: string): Promise<Game | undefined> {
    const [game] = await db.select().from(games).where(eq(games.id, id));
    return game || undefined;
  }

  async getGameByIgdbId(igdbId: number): Promise<Game | undefined> {
    const [game] = await db.select().from(games).where(eq(games.igdbId, igdbId));
    return game || undefined;
  }

  async getUserGames(userId: string, includeHidden = false, statuses?: string[]): Promise<Game[]> {
    return db
      .select()
      .from(games)
      .where(
        and(
          eq(games.userId, userId),
          includeHidden ? undefined : eq(games.hidden, false),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          statuses && statuses.length > 0 ? inArray(games.status, statuses as any[]) : undefined
        )
      )
      .orderBy(desc(games.addedAt));
  }

  async getAllGames(): Promise<Game[]> {
    return db.select().from(games).orderBy(desc(games.addedAt));
  }

  async getUserGamesByStatus(
    userId: string,
    status: string,
    includeHidden = false
  ): Promise<Game[]> {
    return db
      .select()
      .from(games)
      .where(
        and(
          eq(games.userId, userId),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          eq(games.status, status as any),
          includeHidden ? undefined : eq(games.hidden, false)
        )
      )
      .orderBy(desc(games.addedAt));
  }

  async searchUserGames(userId: string, query: string, includeHidden = false): Promise<Game[]> {
    return db
      .select()
      .from(games)
      .where(
        and(
          eq(games.userId, userId),
          includeHidden ? undefined : eq(games.hidden, false),
          or(
            containsCI(games.title, query),
            containsCI(games.genres, query),
            containsCI(games.platforms, query)
          )
        )
      )
      .orderBy(desc(games.addedAt));
  }

  async addGame(insertGame: InsertGame): Promise<Game> {
    const gameWithId = {
      id: randomUUID(),
      userId: insertGame.userId ?? null,
      title: insertGame.title,
      igdbId: insertGame.igdbId ?? null,
      summary: insertGame.summary ?? null,
      coverUrl: insertGame.coverUrl ?? null,
      releaseDate: insertGame.releaseDate ?? null,
      rating: insertGame.rating ?? null,
      platforms: insertGame.platforms ?? null,
      targetPlatformId: insertGame.targetPlatformId ?? null,
      targetPlatformName: insertGame.targetPlatformName ?? null,
      genres: insertGame.genres ?? null,
      themes: insertGame.themes ?? null,
      publishers: insertGame.publishers ?? null,
      developers: insertGame.developers ?? null,
      screenshots: insertGame.screenshots ?? null,
      gameModes: insertGame.gameModes ?? null,
      ageRatings: insertGame.ageRatings ?? null,
      videos: insertGame.videos ?? null,
      steamAppId: insertGame.steamAppId ?? null,
      source: insertGame.source ?? null,
      userRating: insertGame.userRating ?? null,
      igdbWebsites: insertGame.igdbWebsites ?? null,
      expansions: insertGame.expansions ?? null,
      aggregatedRating: insertGame.aggregatedRating ?? null,
      timeToBeatHastily: insertGame.timeToBeatHastily ?? null,
      timeToBeatNormally: insertGame.timeToBeatNormally ?? null,
      timeToBeatCompletely: insertGame.timeToBeatCompletely ?? null,
      status: insertGame.status ?? "wanted",
      hidden: insertGame.hidden ?? false,
      isAdultContent: insertGame.isAdultContent ?? false,
      isAgeRestricted: insertGame.isAgeRestricted ?? false,
      originalReleaseDate: insertGame.originalReleaseDate ?? null,
      releaseStatus: insertGame.releaseStatus ?? "upcoming",
      earlyAccess: insertGame.earlyAccess ?? false,
      addedAt: new Date(),
    };

    const rows = await db.insert(games).values(gameWithId).returning();
    const created = firstOrThrow(rows);
    await this.recordStatusEvent(created);
    return created;
  }

  /** Tail of the pending status writes of each game, so those writes run one at a time. */
  private readonly statusEventQueues = new Map<string, Promise<unknown>>();

  /** Runs `task` after the earlier status writes of the same game, keeping their order. */
  private runPerGame<T>(gameId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.statusEventQueues.get(gameId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => undefined);
    this.statusEventQueues.set(gameId, tail);
    void tail.then(() => {
      if (this.statusEventQueues.get(gameId) === tail) this.statusEventQueues.delete(gameId);
    });
    return run;
  }

  /** Writes one status-history row, queued behind the other status writes of the game. */
  private recordStatusEvent(game: Game): Promise<void> {
    return this.runPerGame(game.id, () => this.writeStatusEvent(game));
  }

  /** Writes one status-history row; a game with no owner has no history. */
  private async writeStatusEvent(game: Game): Promise<void> {
    if (!game.userId) return;
    try {
      // Strictly increasing per game, so changes made within the same millisecond keep their order.
      const [latest] = await db
        .select({ at: max(gameStatusEvents.createdAt) })
        .from(gameStatusEvents)
        .where(eq(gameStatusEvents.gameId, game.id));
      const last = latest?.at ? new Date(latest.at).getTime() : 0;
      await db.insert(gameStatusEvents).values({
        id: randomUUID(),
        gameId: game.id,
        userId: game.userId,
        status: game.status,
        createdAt: new Date(Math.max(Date.now(), last + 1)),
      });
    } catch (error) {
      // The history is a nice-to-have; never fail the status change because of it.
      logger.warn({ error, gameId: game.id }, "Could not record the game status change");
    }
  }

  async getUserGameStatusEvents(userId: string): Promise<GameStatusEvent[]> {
    return db
      .select()
      .from(gameStatusEvents)
      .where(eq(gameStatusEvents.userId, userId))
      .orderBy(asc(gameStatusEvents.createdAt), asc(gameStatusEvents.id));
  }

  async getUserQuests(userId: string): Promise<Quest[]> {
    return db
      .select()
      .from(quests)
      .where(eq(quests.userId, userId))
      .orderBy(desc(quests.periodStart), asc(quests.kind));
  }

  async addQuests(rows: InsertQuest[]): Promise<void> {
    if (rows.length === 0) return;
    await db.insert(quests).values(rows).onConflictDoNothing();
  }

  async updateQuest(
    id: string,
    patch: Partial<Pick<Quest, "progress" | "status" | "completedAt">>
  ): Promise<boolean> {
    // Only an open quest changes: a completed or missed one is final, even if two syncs overlap.
    const rows = await db
      .update(quests)
      .set(patch)
      .where(and(eq(quests.id, id), eq(quests.status, "active")))
      .returning({ id: quests.id });
    // False when another sync already changed it, so only one of them notifies.
    return rows.length > 0;
  }

  async getUserAchievementProgress(userId: string): Promise<GameAchievementProgress[]> {
    return db
      .select()
      .from(gameAchievementProgress)
      .where(eq(gameAchievementProgress.userId, userId));
  }

  async deleteAchievementProgress(
    userId: string,
    provider: string,
    gameIds?: string[]
  ): Promise<void> {
    if (gameIds && gameIds.length === 0) return;
    await db
      .delete(gameAchievementProgress)
      .where(
        and(
          eq(gameAchievementProgress.userId, userId),
          eq(gameAchievementProgress.provider, provider),
          gameIds ? inArray(gameAchievementProgress.gameId, gameIds) : undefined
        )
      );
  }

  async upsertAchievementProgress(
    progress: Omit<InsertGameAchievementProgress, "id">
  ): Promise<GameAchievementProgress> {
    const values = {
      ...progress,
      unlocked: progress.unlocked ?? 0,
      total: progress.total ?? 0,
      syncedAt: progress.syncedAt ?? new Date(),
    };
    const rows = await db
      .insert(gameAchievementProgress)
      .values({ id: randomUUID(), ...values })
      .onConflictDoUpdate({
        target: [
          gameAchievementProgress.gameId,
          gameAchievementProgress.userId,
          gameAchievementProgress.provider,
        ],
        set: {
          unlocked: values.unlocked,
          total: values.total,
          rarestName: values.rarestName ?? null,
          rarestPercent: values.rarestPercent ?? null,
          lastUnlockedAt: values.lastUnlockedAt ?? null,
          syncedAt: values.syncedAt,
        },
      })
      .returning();
    return firstOrThrow(rows);
  }

  async addDdlJob(job: InsertDdlJob): Promise<DdlJob> {
    return firstOrThrow(await db.insert(ddlJobs).values(job).returning());
  }

  async getDdlJob(id: string): Promise<DdlJob | undefined> {
    const rows = await db.select().from(ddlJobs).where(eq(ddlJobs.id, id)).limit(1);
    return rows[0];
  }

  async getDdlJobsByDownloader(downloaderId: string): Promise<DdlJob[]> {
    return db.select().from(ddlJobs).where(eq(ddlJobs.downloaderId, downloaderId));
  }

  async deleteDdlJob(id: string): Promise<void> {
    await db.delete(ddlJobs).where(eq(ddlJobs.id, id));
  }

  async addDdlHosterBytes(
    downloaderId: string,
    hoster: string,
    day: string,
    bytes: number
  ): Promise<void> {
    // A negative amount gives booked bytes back; the tally never goes below zero.
    const amount = Math.round(bytes);
    await db
      .insert(ddlHosterUsage)
      .values({
        id: `${downloaderId}|${hoster}|${day}`,
        downloaderId,
        hoster,
        day,
        bytes: Math.max(0, amount),
      })
      .onConflictDoUpdate({
        target: ddlHosterUsage.id,
        set: {
          bytes: sql`CASE WHEN ${ddlHosterUsage.bytes} + ${amount} < 0 THEN 0 ELSE ${ddlHosterUsage.bytes} + ${amount} END`,
        },
      });
    // Earlier days are never read again: keep the table small.
    await db
      .delete(ddlHosterUsage)
      .where(and(eq(ddlHosterUsage.downloaderId, downloaderId), lt(ddlHosterUsage.day, day)));
  }

  async getDdlHosterUsage(downloaderId: string, day: string): Promise<Record<string, number>> {
    const rows = await db
      .select()
      .from(ddlHosterUsage)
      .where(and(eq(ddlHosterUsage.downloaderId, downloaderId), eq(ddlHosterUsage.day, day)));
    return Object.fromEntries(rows.map((row) => [row.hoster, row.bytes]));
  }

  async updateGameStatus(
    id: string,
    statusUpdate: UpdateGameStatus,
    options?: GameStatusWriteOptions
  ): Promise<Game | undefined> {
    // The UPDATE and its history row share one queue entry, so the history follows the commit order.
    return this.runPerGame(id, () => this.applyGameStatus(id, statusUpdate, options));
  }

  private async applyGameStatus(
    id: string,
    statusUpdate: UpdateGameStatus,
    options?: GameStatusWriteOptions
  ): Promise<Game | undefined> {
    const existingGame = await this.getGame(id);
    const leavingWanted = existingGame?.status === "wanted" && statusUpdate.status !== "wanted";

    // Every applicable guard is checked in the UPDATE itself, so a status the user picks while a
    // pipeline or a sync runs is never overwritten.
    const guards: SQL[] = [eq(games.id, id)];
    if (options?.onlyFrom) guards.push(eq(games.status, options.onlyFrom));
    if (options?.syncSource) {
      guards.push(
        not(
          inArray(games.status, options.allowWanted ? ["downloading"] : ["downloading", "wanted"])
        )
      );
    }
    if (options?.preserveCurated) {
      guards.push(not(inArray(games.status, [...USER_CURATED_GAME_STATUSES])));
    } else if (options?.syncSource) {
      // A curated status only yields to a sync when an earlier sync wrote it.
      guards.push(
        or(
          not(inArray(games.status, [...USER_CURATED_GAME_STATUSES])),
          isNotNull(games.statusSyncSource)
        )!
      );
    }

    const [updatedGame] = await db
      .update(games)
      .set({
        status: statusUpdate.status,
        statusSyncSource: options?.syncSource ?? null,
        completedAt: statusUpdate.status === "completed" ? new Date() : null,
        ...(leavingWanted
          ? {
              searchResultsAvailable: false,
              updateSearchResultsAvailable: false,
              packsSearchResultsAvailable: false,
            }
          : {}),
      })
      .where(and(...guards))
      .returning();

    if (updatedGame && existingGame?.status !== updatedGame.status) {
      await this.writeStatusEvent(updatedGame);
    }
    return updatedGame || undefined;
  }

  async updateGameHidden(id: string, hidden: boolean): Promise<Game | undefined> {
    const [updatedGame] = await db
      .update(games)
      .set({ hidden })
      .where(eq(games.id, id))
      .returning();
    return updatedGame || undefined;
  }

  async updateGameUserRating(
    id: string,
    userId: string,
    userRating: number | null
  ): Promise<Game | undefined> {
    const [updatedGame] = await db
      .update(games)
      .set({ userRating })
      .where(and(eq(games.id, id), eq(games.userId, userId)))
      .returning();
    return updatedGame || undefined;
  }

  async updateGameFinishBy(
    id: string,
    userId: string,
    finishBy: string | null
  ): Promise<Game | undefined> {
    const [updatedGame] = await db
      .update(games)
      .set({ finishBy })
      .where(and(eq(games.id, id), eq(games.userId, userId)))
      .returning();
    return updatedGame || undefined;
  }

  async updateGameUpgradePolicy(
    id: string,
    userId: string,
    upgradePolicy: UpgradePolicy | null
  ): Promise<Game | undefined> {
    const [updatedGame] = await db
      .update(games)
      .set({ upgradePolicy })
      .where(and(eq(games.id, id), eq(games.userId, userId)))
      .returning();
    return updatedGame || undefined;
  }

  async updateGameInstalledVersion(
    id: string,
    userId: string,
    installedVersion: string | null
  ): Promise<Game | undefined> {
    const [updatedGame] = await db
      .update(games)
      // A version typed by the user is "manual"; clearing it clears the source too.
      .set({ installedVersion, installedVersionSource: installedVersion ? "manual" : null })
      .where(and(eq(games.id, id), eq(games.userId, userId)))
      .returning();
    return updatedGame || undefined;
  }

  async replaceGameInstalledVersion(
    id: string,
    expected: string | null,
    installedVersion: string,
    source: DetectedVersionSource = "release",
    overManual = false
  ): Promise<boolean> {
    const current =
      expected === null ? isNull(games.installedVersion) : eq(games.installedVersion, expected);
    // Never over a version the user typed (or a legacy one with no source recorded), unless the
    // caller found the new one strictly newer (overManual); `current` still guards the race.
    const notManual = or(
      inArray(games.installedVersionSource, ["release", "install"]),
      and(isNull(games.installedVersionSource), isNull(games.installedVersion))
    );
    const result = await db
      .update(games)
      .set({ installedVersion, installedVersionSource: source })
      .where(and(eq(games.id, id), current, overManual ? undefined : notManual));
    return affectedRows(result) > 0;
  }

  async getCollections(userId: string): Promise<Collection[]> {
    return db
      .select()
      .from(collections)
      .where(eq(collections.userId, userId))
      .orderBy(collections.name);
  }

  async getCollection(id: string, userId: string): Promise<Collection | undefined> {
    const [collection] = await db
      .select()
      .from(collections)
      .where(and(eq(collections.id, id), eq(collections.userId, userId)));
    return collection || undefined;
  }

  async createCollection(collection: InsertCollection): Promise<Collection> {
    const rows = await db
      .insert(collections)
      .values({ id: randomUUID(), ...collection })
      .returning();
    return firstOrThrow(rows);
  }

  async updateCollection(
    id: string,
    userId: string,
    patch: Partial<Omit<InsertCollection, "userId">>
  ): Promise<Collection | undefined> {
    if (Object.keys(patch).length === 0) return this.getCollection(id, userId);
    const [updated] = await db
      .update(collections)
      .set(patch)
      .where(and(eq(collections.id, id), eq(collections.userId, userId)))
      .returning();
    // A smart collection derives its members from rules: drop stale manual links so they
    // cannot reappear if the collection is switched back to manual.
    if (updated && patch.type === "smart") {
      await db.delete(collectionGames).where(eq(collectionGames.collectionId, id));
    }
    return updated || undefined;
  }

  async deleteCollection(id: string, userId: string): Promise<boolean> {
    const result = await db
      .delete(collections)
      .where(and(eq(collections.id, id), eq(collections.userId, userId)))
      .returning();
    return result.length > 0;
  }

  async getCollectionLinks(userId: string): Promise<{ collectionId: string; gameId: string }[]> {
    return db
      .select({ collectionId: collectionGames.collectionId, gameId: collectionGames.gameId })
      .from(collectionGames)
      .innerJoin(collections, eq(collections.id, collectionGames.collectionId))
      .where(eq(collections.userId, userId));
  }

  async addGameToCollection(collectionId: string, gameId: string): Promise<boolean> {
    const rows = await db
      .insert(collectionGames)
      .values({ id: randomUUID(), collectionId, gameId })
      .onConflictDoNothing()
      .returning();
    if (rows.length === 0) return false;
    // A concurrent switch to smart clears links before or after this insert: re-check the
    // type so a link can never survive on a smart collection.
    const [collection] = await db
      .select({ type: collections.type })
      .from(collections)
      .where(eq(collections.id, collectionId));
    if (collection?.type === "smart") {
      await db
        .delete(collectionGames)
        .where(
          and(eq(collectionGames.collectionId, collectionId), eq(collectionGames.gameId, gameId))
        );
      return false;
    }
    return true;
  }

  async removeGameFromCollection(collectionId: string, gameId: string): Promise<boolean> {
    const result = await db
      .delete(collectionGames)
      .where(
        and(eq(collectionGames.collectionId, collectionId), eq(collectionGames.gameId, gameId))
      )
      .returning();
    return result.length > 0;
  }

  // Hardware profile methods (DatabaseStorage implementation)
  async getHardwareProfiles(userId: string): Promise<HardwareProfile[]> {
    return db
      .select()
      .from(hardwareProfiles)
      .where(eq(hardwareProfiles.userId, userId))
      .orderBy(asc(hardwareProfiles.name));
  }

  async getHardwareProfile(id: string, userId: string): Promise<HardwareProfile | undefined> {
    const result = await db
      .select()
      .from(hardwareProfiles)
      .where(and(eq(hardwareProfiles.id, id), eq(hardwareProfiles.userId, userId)))
      .limit(1);
    return result[0];
  }

  // Only one profile per user can drive the library filter by default, so saving a default goes
  // through a transaction that also clears the previous one.
  async createHardwareProfile(
    profile: InsertHardwareProfile & { userId: string }
  ): Promise<HardwareProfile> {
    const id = randomUUID();
    if (profile.isDefaultFilter) {
      const saved = await transactionalOps.saveDefaultHardwareProfile(profile.userId, id, {
        insert: profile,
      });
      return firstOrThrow(saved ? [saved] : []);
    }
    const now = new Date();
    const rows = await db
      .insert(hardwareProfiles)
      .values({ ...profile, id, createdAt: now, updatedAt: now })
      .returning();
    return firstOrThrow(rows);
  }

  async updateHardwareProfile(
    id: string,
    userId: string,
    patch: UpdateHardwareProfile
  ): Promise<HardwareProfile | undefined> {
    if (patch.isDefaultFilter === true) {
      return transactionalOps.saveDefaultHardwareProfile(userId, id, { update: patch });
    }
    const result = await db
      .update(hardwareProfiles)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(hardwareProfiles.id, id), eq(hardwareProfiles.userId, userId)))
      .returning();
    return result[0];
  }

  async deleteHardwareProfile(id: string, userId: string): Promise<boolean> {
    const result = await db
      .delete(hardwareProfiles)
      .where(and(eq(hardwareProfiles.id, id), eq(hardwareProfiles.userId, userId)))
      .returning();
    return result.length > 0;
  }

  // Planned session methods (DatabaseStorage implementation)
  async getPlannedSessions(
    userId: string,
    range?: { from?: Date; to?: Date }
  ): Promise<PlannedSession[]> {
    const conditions = [eq(plannedSessions.userId, userId)];
    if (range?.from) conditions.push(gte(plannedSessions.startsAt, range.from));
    if (range?.to) conditions.push(lt(plannedSessions.startsAt, range.to));
    return db
      .select()
      .from(plannedSessions)
      .where(and(...conditions))
      .orderBy(asc(plannedSessions.startsAt));
  }

  async getPlannedSession(id: string, userId: string): Promise<PlannedSession | undefined> {
    const result = await db
      .select()
      .from(plannedSessions)
      .where(and(eq(plannedSessions.id, id), eq(plannedSessions.userId, userId)))
      .limit(1);
    return result[0];
  }

  async createPlannedSession(
    session: InsertPlannedSession & { userId: string }
  ): Promise<PlannedSession | undefined> {
    const game = await db
      .select({ id: games.id })
      .from(games)
      .where(and(eq(games.id, session.gameId), eq(games.userId, session.userId)))
      .limit(1);
    if (game.length === 0) return undefined;
    const now = new Date();
    const rows = await db
      .insert(plannedSessions)
      .values({ ...session, id: randomUUID(), createdAt: now, updatedAt: now })
      .returning();
    return firstOrThrow(rows);
  }

  async updatePlannedSession(
    id: string,
    userId: string,
    patch: UpdatePlannedSession
  ): Promise<PlannedSession | undefined> {
    // Optimistic: the re-arm decision is made against a snapshot, and the UPDATE only applies
    // while the row still matches it, so a concurrent change can never leave a stale marker.
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await this.getPlannedSession(id, userId);
      if (!existing) return undefined;
      // Only a new time or lead time re-arms the reminder; editing notes or invitees must not.
      const reschedules =
        (patch.startsAt !== undefined &&
          patch.startsAt.getTime() !== existing.startsAt.getTime()) ||
        (patch.reminderMinutes !== undefined && patch.reminderMinutes !== existing.reminderMinutes);
      const result = await db
        .update(plannedSessions)
        .set({
          ...patch,
          ...(reschedules ? { reminderSentAt: null } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(plannedSessions.id, id),
            eq(plannedSessions.userId, userId),
            eq(plannedSessions.startsAt, existing.startsAt),
            existing.reminderMinutes === null
              ? isNull(plannedSessions.reminderMinutes)
              : eq(plannedSessions.reminderMinutes, existing.reminderMinutes)
          )
        )
        .returning();
      if (result[0]) return result[0];
    }
    throw new PlannedSessionConflictError();
  }

  async getDueSessionReminders(now: Date): Promise<PlannedSession[]> {
    const rows = await db
      .select()
      .from(plannedSessions)
      .where(
        and(
          isNotNull(plannedSessions.reminderMinutes),
          isNull(plannedSessions.reminderSentAt),
          gt(plannedSessions.startsAt, now)
        )
      );
    return rows.filter(
      (s) => s.startsAt.getTime() - (s.reminderMinutes ?? 0) * 60_000 <= now.getTime()
    );
  }

  async markSessionReminderSent(
    id: string,
    sentAt: Date,
    expected: { startsAt: Date; reminderMinutes: number | null }
  ): Promise<boolean> {
    // Conditional, so a reschedule or lead time change that re-armed the reminder in the
    // meantime is not overwritten.
    const result = await db
      .update(plannedSessions)
      .set({ reminderSentAt: sentAt })
      .where(
        and(
          eq(plannedSessions.id, id),
          isNull(plannedSessions.reminderSentAt),
          eq(plannedSessions.startsAt, expected.startsAt),
          expected.reminderMinutes === null
            ? isNull(plannedSessions.reminderMinutes)
            : eq(plannedSessions.reminderMinutes, expected.reminderMinutes)
        )
      )
      .returning({ id: plannedSessions.id });
    return result.length > 0;
  }

  async releaseSessionReminder(id: string, sentAt: Date): Promise<void> {
    await db
      .update(plannedSessions)
      .set({ reminderSentAt: null })
      .where(and(eq(plannedSessions.id, id), eq(plannedSessions.reminderSentAt, sentAt)));
  }

  async deletePlannedSession(id: string, userId: string): Promise<boolean> {
    const result = await db
      .delete(plannedSessions)
      .where(and(eq(plannedSessions.id, id), eq(plannedSessions.userId, userId)))
      .returning();
    return result.length > 0;
  }

  // Tag methods (DatabaseStorage implementation)
  async getTags(userId: string): Promise<Tag[]> {
    return db.select().from(tags).where(eq(tags.userId, userId)).orderBy(asc(tags.name));
  }

  async getTag(id: string, userId: string): Promise<Tag | undefined> {
    const result = await db
      .select()
      .from(tags)
      .where(and(eq(tags.id, id), eq(tags.userId, userId)))
      .limit(1);
    return result[0];
  }

  async createTag(tag: InsertTag & { userId: string }): Promise<Tag> {
    const now = new Date();
    const rows = await db
      .insert(tags)
      .values({
        id: randomUUID(),
        userId: tag.userId,
        name: tag.name,
        color: tag.color,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return firstOrThrow(rows);
  }

  async updateTag(id: string, userId: string, patch: UpdateTag): Promise<Tag | undefined> {
    const result = await db
      .update(tags)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(tags.id, id), eq(tags.userId, userId)))
      .returning();
    return result[0];
  }

  async deleteTag(id: string, userId: string): Promise<boolean> {
    // First, delete all game_tags that reference this tag
    await db.delete(gameTags).where(
      and(
        eq(gameTags.tagId, id),
        exists(
          db
            .select()
            .from(tags)
            .where(and(eq(tags.id, id), eq(tags.userId, userId)))
        )
      )
    );

    const result = await db
      .delete(tags)
      .where(and(eq(tags.id, id), eq(tags.userId, userId)))
      .returning();
    return result.length > 0;
  }

  async getGameTags(gameId: string): Promise<GameTag[]> {
    return db.select().from(gameTags).where(eq(gameTags.gameId, gameId));
  }

  async getGamesByTag(tagId: string, userId: string): Promise<string[]> {
    const result = await db
      .select({ gameId: gameTags.gameId })
      .from(gameTags)
      .where(
        and(
          eq(gameTags.tagId, tagId),
          exists(
            db
              .select()
              .from(tags)
              .where(and(eq(tags.id, tagId), eq(tags.userId, userId)))
          )
        )
      );
    return result.map((row) => row.gameId);
  }

  async getTagsByIds(tagIds: string[]): Promise<Tag[]> {
    return db.select().from(tags).where(inArray(tags.id, tagIds));
  }

  async getGamesByIds(gameIds: string[]): Promise<Game[]> {
    return db.select().from(games).where(inArray(games.id, gameIds));
  }

  async addTagToGame(gameTag: InsertGameTag): Promise<GameTag> {
    const rows = await db
      .insert(gameTags)
      .values({
        id: randomUUID(),
        gameId: gameTag.gameId,
        tagId: gameTag.tagId,
        addedAt: new Date(),
      })
      .returning();
    return firstOrThrow(rows);
  }

  async removeTagFromGame(gameId: string, tagId: string): Promise<boolean> {
    const result = await db
      .delete(gameTags)
      .where(and(eq(gameTags.gameId, gameId), eq(gameTags.tagId, tagId)))
      .returning();
    return result.length > 0;
  }

  async getGameJournalEntries(gameId: string, userId: string): Promise<GameJournalEntry[]> {
    return db
      .select()
      .from(gameJournalEntries)
      .where(and(eq(gameJournalEntries.gameId, gameId), eq(gameJournalEntries.userId, userId)))
      .orderBy(desc(gameJournalEntries.createdAt));
  }

  async addGameJournalEntry(entry: InsertGameJournalEntry): Promise<GameJournalEntry> {
    const rows = await db
      .insert(gameJournalEntries)
      .values({ id: randomUUID(), ...entry })
      .returning();
    return firstOrThrow(rows);
  }

  async deleteGameJournalEntry(id: string, gameId: string, userId: string): Promise<boolean> {
    const result = await db
      .delete(gameJournalEntries)
      .where(
        and(
          eq(gameJournalEntries.id, id),
          eq(gameJournalEntries.gameId, gameId),
          eq(gameJournalEntries.userId, userId)
        )
      )
      .returning();
    return result.length > 0;
  }

  async getGamePlaySessions(gameId: string, userId: string): Promise<GamePlaySession[]> {
    return db
      .select()
      .from(gamePlaySessions)
      .where(and(eq(gamePlaySessions.gameId, gameId), eq(gamePlaySessions.userId, userId)))
      .orderBy(desc(gamePlaySessions.startedAt));
  }

  async getUserPlaySessions(userId: string): Promise<GamePlaySession[]> {
    return db
      .select()
      .from(gamePlaySessions)
      .where(eq(gamePlaySessions.userId, userId))
      .orderBy(desc(gamePlaySessions.startedAt));
  }

  async getRunningPlaySession(userId: string): Promise<GamePlaySession | undefined> {
    const rows = await db
      .select()
      .from(gamePlaySessions)
      .where(and(eq(gamePlaySessions.userId, userId), isNull(gamePlaySessions.endedAt)))
      .limit(1);
    return rows[0];
  }

  async addGamePlaySession(
    session: Omit<InsertGamePlaySession, "id" | "createdAt">
  ): Promise<GamePlaySession> {
    const rows = await db
      .insert(gamePlaySessions)
      .values({ id: randomUUID(), ...session })
      .returning();
    return firstOrThrow(rows);
  }

  async stopGamePlaySession(
    id: string,
    userId: string,
    endedAt: Date
  ): Promise<GamePlaySession | undefined> {
    const rows = await db
      .update(gamePlaySessions)
      .set({ endedAt })
      .where(
        and(
          eq(gamePlaySessions.id, id),
          eq(gamePlaySessions.userId, userId),
          isNull(gamePlaySessions.endedAt)
        )
      )
      .returning();
    return rows[0];
  }

  async deleteGamePlaySession(id: string, gameId: string, userId: string): Promise<boolean> {
    const result = await db
      .delete(gamePlaySessions)
      .where(
        and(
          eq(gamePlaySessions.id, id),
          eq(gamePlaySessions.gameId, gameId),
          eq(gamePlaySessions.userId, userId)
        )
      )
      .returning();
    return result.length > 0;
  }

  async updateGamePlaySession(
    id: string,
    gameId: string,
    userId: string,
    times: { startedAt: Date; endedAt: Date },
    expected: { startedAt: Date; endedAt: Date }
  ): Promise<GamePlaySession | undefined> {
    const rows = await db
      .update(gamePlaySessions)
      .set(times)
      .where(
        and(
          eq(gamePlaySessions.id, id),
          eq(gamePlaySessions.gameId, gameId),
          eq(gamePlaySessions.userId, userId),
          eq(gamePlaySessions.startedAt, expected.startedAt),
          eq(gamePlaySessions.endedAt, expected.endedAt),
          inArray(gamePlaySessions.source, [...EDITABLE_PLAY_SESSION_SOURCES])
        )
      )
      .returning();
    return rows[0];
  }

  async replaceGamePlaySessions(
    userId: string,
    gameId: string,
    expected: ExpectedPlaySession[],
    replacements: PlaySessionReplacement[]
  ): Promise<GamePlaySession[] | undefined> {
    return transactionalOps.replaceGamePlaySessions(userId, gameId, expected, replacements);
  }

  async getGameMilestones(gameId: string, userId: string): Promise<GameMilestone[]> {
    return db
      .select()
      .from(gameMilestones)
      .where(and(eq(gameMilestones.gameId, gameId), eq(gameMilestones.userId, userId)))
      .orderBy(gameMilestones.createdAt);
  }

  async addGameMilestone(milestone: InsertGameMilestone): Promise<GameMilestone> {
    const rows = await db
      .insert(gameMilestones)
      .values({ id: randomUUID(), ...milestone })
      .returning();
    return firstOrThrow(rows);
  }

  async updateGameMilestone(
    id: string,
    gameId: string,
    userId: string,
    completed: boolean
  ): Promise<GameMilestone | undefined> {
    const [updated] = await db
      .update(gameMilestones)
      .set({ completedAt: completed ? new Date() : null })
      .where(
        and(
          eq(gameMilestones.id, id),
          eq(gameMilestones.gameId, gameId),
          eq(gameMilestones.userId, userId)
        )
      )
      .returning();
    return updated || undefined;
  }

  async deleteGameMilestone(id: string, gameId: string, userId: string): Promise<boolean> {
    const result = await db
      .delete(gameMilestones)
      .where(
        and(
          eq(gameMilestones.id, id),
          eq(gameMilestones.gameId, gameId),
          eq(gameMilestones.userId, userId)
        )
      )
      .returning();
    return result.length > 0;
  }

  async getGameScreenshots(gameId: string, userId: string): Promise<GameScreenshot[]> {
    return db
      .select()
      .from(gameScreenshots)
      .where(and(eq(gameScreenshots.gameId, gameId), eq(gameScreenshots.userId, userId)))
      .orderBy(desc(gameScreenshots.createdAt));
  }

  async addGameScreenshot(screenshot: {
    gameId: string;
    userId: string;
    filePath: string;
    caption?: string | null;
  }): Promise<GameScreenshot> {
    const rows = await db
      .insert(gameScreenshots)
      .values({
        id: randomUUID(),
        gameId: screenshot.gameId,
        userId: screenshot.userId,
        filePath: screenshot.filePath,
        caption: screenshot.caption ?? null,
      })
      .returning();
    return firstOrThrow(rows);
  }

  async updateGameScreenshotCaption(
    id: string,
    gameId: string,
    userId: string,
    caption: string | null
  ): Promise<GameScreenshot | undefined> {
    const [updated] = await db
      .update(gameScreenshots)
      .set({ caption })
      .where(
        and(
          eq(gameScreenshots.id, id),
          eq(gameScreenshots.gameId, gameId),
          eq(gameScreenshots.userId, userId)
        )
      )
      .returning();
    return updated || undefined;
  }

  async deleteGameScreenshot(id: string, userId: string): Promise<GameScreenshot | undefined> {
    const [deleted] = await db
      .delete(gameScreenshots)
      .where(and(eq(gameScreenshots.id, id), eq(gameScreenshots.userId, userId)))
      .returning();
    return deleted || undefined;
  }

  async getGameManuals(gameId: string, userId: string): Promise<GameManual[]> {
    return db
      .select()
      .from(gameManuals)
      .where(and(eq(gameManuals.gameId, gameId), eq(gameManuals.userId, userId)))
      .orderBy(desc(gameManuals.createdAt));
  }

  async addGameManual(manual: {
    gameId: string;
    userId: string;
    filePath: string;
    title: string;
    fileSize: number;
  }): Promise<GameManual> {
    const rows = await db
      .insert(gameManuals)
      .values({ id: randomUUID(), ...manual })
      .returning();
    return firstOrThrow(rows);
  }

  async renameGameManual(
    id: string,
    gameId: string,
    userId: string,
    title: string
  ): Promise<GameManual | undefined> {
    const [updated] = await db
      .update(gameManuals)
      .set({ title })
      .where(
        and(eq(gameManuals.id, id), eq(gameManuals.gameId, gameId), eq(gameManuals.userId, userId))
      )
      .returning();
    return updated || undefined;
  }

  async deleteGameManual(
    id: string,
    gameId: string,
    userId: string
  ): Promise<GameManual | undefined> {
    const [deleted] = await db
      .delete(gameManuals)
      .where(
        and(eq(gameManuals.id, id), eq(gameManuals.gameId, gameId), eq(gameManuals.userId, userId))
      )
      .returning();
    return deleted || undefined;
  }

  async getGameNote(gameId: string, userId: string): Promise<GameNote | undefined> {
    const [note] = await db
      .select()
      .from(gameNotes)
      .where(and(eq(gameNotes.gameId, gameId), eq(gameNotes.userId, userId)));
    return note || undefined;
  }

  async saveGameNote(gameId: string, userId: string, body: string): Promise<GameNote> {
    const rows = await db
      .insert(gameNotes)
      .values({ id: randomUUID(), gameId, userId, body, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: [gameNotes.gameId, gameNotes.userId],
        set: { body, updatedAt: nextNoteRevision() },
      })
      .returning();
    return firstOrThrow(rows);
  }

  async saveGameNoteIfRevision(
    gameId: string,
    userId: string,
    body: string,
    revision: number | null
  ): Promise<GameNote | null> {
    const now = new Date();
    if (revision === null) {
      // No note yet: lose the race gracefully if another tab inserted one first.
      const rows = await db
        .insert(gameNotes)
        .values({ id: randomUUID(), gameId, userId, body, updatedAt: now })
        .onConflictDoNothing()
        .returning();
      return rows[0] ?? null;
    }
    const rows = await db
      .update(gameNotes)
      .set({ body, updatedAt: nextNoteRevision() })
      .where(
        and(
          eq(gameNotes.gameId, gameId),
          eq(gameNotes.userId, userId),
          eq(gameNotes.updatedAt, new Date(revision))
        )
      )
      .returning();
    return rows[0] ?? null;
  }

  async updateGameSearchResultsAvailable(gameId: string, available: boolean): Promise<void> {
    await db
      .update(games)
      .set(
        available
          ? {
              searchResultsAvailable: true,
              // Only stamp the "became downloadable" time on the false→true transition,
              // so re-confirming availability on subsequent cron runs doesn't keep bumping it.
              searchResultsAvailableAt: sql`CASE WHEN ${eq(games.searchResultsAvailable, false)} THEN ${Date.now()} ELSE ${games.searchResultsAvailableAt} END`,
            }
          : {
              searchResultsAvailable: false,
              updateSearchResultsAvailable: false,
              packsSearchResultsAvailable: false,
            }
      )
      .where(eq(games.id, gameId));
  }

  async updateGameSearchResultsByCategory(
    gameId: string,
    availability: { updates: boolean; packs: boolean }
  ): Promise<void> {
    const nowAvailable = availability.updates || availability.packs;
    await db
      .update(games)
      .set({
        updateSearchResultsAvailable: availability.updates,
        packsSearchResultsAvailable: availability.packs,
        searchResultsAvailable: nowAvailable,
        searchResultsAvailableAt: nowAvailable
          ? sql`CASE WHEN ${eq(games.searchResultsAvailable, false)} THEN ${Date.now()} ELSE ${games.searchResultsAvailableAt} END`
          : games.searchResultsAvailableAt,
      })
      .where(eq(games.id, gameId));
  }

  async updateGame(id: string, updates: Partial<Game>): Promise<Game | undefined> {
    const [updatedGame] = await db.update(games).set(updates).where(eq(games.id, id)).returning();

    return updatedGame || undefined;
  }

  async linkSteamAppId(
    id: string,
    igdbId: number | null,
    steamAppId: number,
    options?: { unclaimedOnly?: boolean }
  ): Promise<Game | undefined> {
    if (options?.unclaimedOnly) {
      return transactionalOps.linkUnclaimedSteamAppId(id, igdbId, steamAppId);
    }
    const [linked] = await db
      .update(games)
      .set({ steamAppId })
      .where(
        and(
          eq(games.id, id),
          igdbId === null ? isNull(games.igdbId) : eq(games.igdbId, igdbId),
          isNull(games.steamAppId)
        )
      )
      .returning();
    return linked || undefined;
  }

  async updateGamesBatch(updates: { id: string; data: Partial<Game> }[]): Promise<void> {
    return transactionalOps.updateGamesBatch(updates);
  }

  async removeGame(id: string): Promise<boolean> {
    await db.delete(games).where(eq(games.id, id));
    return true;
  }

  async assignOrphanGamesToUser(userId: string): Promise<number> {
    const result = await db.update(games).set({ userId }).where(isNull(games.userId)).returning();
    return result.length;
  }

  async getWantedGamesGroupedByUser(): Promise<Map<string, Game[]>> {
    const wantedGames = await db
      .select()
      .from(games)
      .where(and(eq(games.status, "wanted"), eq(games.hidden, false), isNotNull(games.userId)));

    const gamesByUser = new Map<string, Game[]>();
    for (const game of wantedGames) {
      if (game.userId) {
        const list = gamesByUser.get(game.userId) || [];
        list.push(game);
        gamesByUser.set(game.userId, list);
      }
    }
    return gamesByUser;
  }

  // Indexer methods
  private async decryptIndexer(indexer: Indexer): Promise<Indexer> {
    return { ...indexer, apiKey: await decryptCredential(indexer.apiKey) };
  }

  async getAllIndexers(): Promise<Indexer[]> {
    const rows = await db.select().from(indexers).orderBy(indexers.priority);
    return Promise.all(rows.map((row) => this.decryptIndexer(row)));
  }

  async getIndexer(id: string): Promise<Indexer | undefined> {
    const [indexer] = await db.select().from(indexers).where(eq(indexers.id, id));
    return indexer ? this.decryptIndexer(indexer) : undefined;
  }

  async getEnabledIndexers(): Promise<Indexer[]> {
    const rows = await db
      .select()
      .from(indexers)
      .where(eq(indexers.enabled, true))
      .orderBy(indexers.priority);
    return Promise.all(rows.map((row) => this.decryptIndexer(row)));
  }

  async addIndexer(insertIndexer: InsertIndexer): Promise<Indexer> {
    // Generate UUID manually
    const id = randomUUID();
    const apiKey = await encryptCredential(insertIndexer.apiKey);
    const rows = await db
      .insert(indexers)
      .values({ ...insertIndexer, apiKey, id })
      .returning();
    return this.decryptIndexer(firstOrThrow(rows));
  }

  async updateIndexer(id: string, updates: Partial<InsertIndexer>): Promise<Indexer | undefined> {
    const encryptedUpdates = { ...updates };
    if (updates.apiKey !== undefined) {
      encryptedUpdates.apiKey = await encryptCredential(updates.apiKey);
    }

    const [updatedIndexer] = await db
      .update(indexers)
      .set({ ...encryptedUpdates, updatedAt: new Date() })
      .where(eq(indexers.id, id))
      .returning();

    return updatedIndexer ? this.decryptIndexer(updatedIndexer) : undefined;
  }

  async removeIndexer(id: string): Promise<boolean> {
    await db.delete(indexers).where(eq(indexers.id, id));
    return true;
  }

  async syncIndexers(
    indexersToSync: Partial<Indexer>[]
  ): Promise<{ added: number; updated: number; failed: number; errors: string[] }> {
    // Resolved here rather than inside the transaction: the SQLite transaction
    // callback is synchronous and cannot await this lookup.
    const encryptionKey = await getCredentialsEncryptionKey();
    return transactionalOps.syncIndexers(indexersToSync, encryptionKey);
  }

  // Downloader methods
  private async decryptDownloader(downloader: Downloader): Promise<Downloader> {
    return {
      ...downloader,
      username: await decryptCredential(downloader.username),
      password: await decryptCredential(downloader.password),
    };
  }

  async getAllDownloaders(): Promise<Downloader[]> {
    const rows = await db.select().from(downloaders).orderBy(downloaders.priority);
    return Promise.all(rows.map((row) => this.decryptDownloader(row)));
  }

  async getDownloader(id: string): Promise<Downloader | undefined> {
    const [downloader] = await db.select().from(downloaders).where(eq(downloaders.id, id));
    return downloader ? this.decryptDownloader(downloader) : undefined;
  }

  async getEnabledDownloaders(): Promise<Downloader[]> {
    const rows = await db
      .select()
      .from(downloaders)
      .where(eq(downloaders.enabled, true))
      .orderBy(downloaders.priority);
    return Promise.all(rows.map((row) => this.decryptDownloader(row)));
  }

  async addDownloader(insertDownloader: InsertDownloader): Promise<Downloader> {
    const id = randomUUID();
    const username = await encryptCredential(insertDownloader.username);
    const password = await encryptCredential(insertDownloader.password);
    const rows = await db
      .insert(downloaders)
      .values({ ...insertDownloader, username, password, id })
      .returning();
    return this.decryptDownloader(firstOrThrow(rows));
  }

  async updateDownloader(
    id: string,
    updates: Partial<InsertDownloader>
  ): Promise<Downloader | undefined> {
    const encryptedUpdates = { ...updates };
    if (updates.username !== undefined) {
      encryptedUpdates.username = await encryptCredential(updates.username);
    }
    if (updates.password !== undefined) {
      encryptedUpdates.password = await encryptCredential(updates.password);
    }

    const [updatedDownloader] = await db
      .update(downloaders)
      .set({ ...encryptedUpdates, updatedAt: new Date() })
      .where(eq(downloaders.id, id))
      .returning();

    return updatedDownloader ? this.decryptDownloader(updatedDownloader) : undefined;
  }

  async removeDownloader(id: string): Promise<boolean> {
    await db.delete(downloaders).where(eq(downloaders.id, id));
    return true;
  }

  // GameDownload methods
  async getDownloadingGameDownloads(): Promise<GameDownload[]> {
    return db
      .select()
      .from(gameDownloads)
      .where(
        not(
          inArray(gameDownloads.status, [
            "cancelled",
            "completed",
            "error",
            "failed",
            "imported",
            "manual_review_required",
            GAME_LINK_REQUIRED_STATUS,
            QUARANTINED_STATUS,
          ])
        )
      );
  }

  async getRecentFailedUsenetDownloads(since: Date): Promise<GameDownload[]> {
    return db
      .select()
      .from(gameDownloads)
      .where(
        and(
          eq(gameDownloads.status, "failed"),
          eq(gameDownloads.downloadType, "usenet"),
          not(like(gameDownloads.downloadHash, "questarr-add-%")),
          gte(gameDownloads.addedAt, since)
        )
      );
  }

  async getPendingImportReviews(userId: string): Promise<GameDownload[]> {
    const rows = await db
      .select({ gameDownloads })
      .from(gameDownloads)
      .innerJoin(games, eq(gameDownloads.gameId, games.id))
      .where(and(eq(gameDownloads.status, "manual_review_required"), eq(games.userId, userId)));
    return rows.map((r) => r.gameDownloads);
  }

  async getUnlinkedImportReviews(): Promise<GameDownload[]> {
    return db
      .select()
      .from(gameDownloads)
      .where(eq(gameDownloads.status, GAME_LINK_REQUIRED_STATUS));
  }

  async getQuarantinedDownloads(userId: string): Promise<GameDownload[]> {
    const rows = await db
      .select({ gameDownloads })
      .from(gameDownloads)
      .innerJoin(games, eq(gameDownloads.gameId, games.id))
      .where(and(eq(gameDownloads.status, QUARANTINED_STATUS), eq(games.userId, userId)));
    return rows.map((r) => r.gameDownloads);
  }

  async relinkGameDownload(id: string, gameId: string): Promise<GameDownload | undefined> {
    // Conditional on still being game_link_required, not just id, so two
    // concurrent relink requests for the same download can't race: only the
    // first to match this predicate updates anything, the second's WHERE
    // matches zero rows and it returns undefined instead of silently
    // overwriting the first pick.
    const [updated] = await db
      .update(gameDownloads)
      .set({ gameId, status: "manual_review_required", errorMessage: null })
      .where(and(eq(gameDownloads.id, id), eq(gameDownloads.status, GAME_LINK_REQUIRED_STATUS)))
      .returning();
    const eventType = DOWNLOAD_STATUS_EVENTS["manual_review_required"];
    if (updated && eventType) {
      // Read after the write so the event carries the newly linked game.
      const context = await this.getDownloadEventContext(id);
      if (context) {
        await this.recordDownloadEvent({
          userId: context.userId,
          gameId: context.gameId,
          gameTitle: context.gameTitle,
          eventType,
          releaseTitle: context.releaseTitle,
          downloaderName: context.downloaderName,
        });
      }
    }
    return updated;
  }

  async completeUnlinkedGameDownload(id: string): Promise<GameDownload | undefined> {
    // Same conditional-update pattern as relinkGameDownload: only transitions
    // rows still game_link_required, so this can't race with a concurrent
    // relink for the same download silently discarding it.
    const [updated] = await db
      .update(gameDownloads)
      .set({ status: "completed", completedAt: new Date() })
      .where(and(eq(gameDownloads.id, id), eq(gameDownloads.status, GAME_LINK_REQUIRED_STATUS)))
      .returning();
    return updated;
  }

  async getGameDownload(id: string, userId?: string): Promise<GameDownload | undefined> {
    if (userId !== undefined) {
      const [download] = await db
        .select({ gameDownloads })
        .from(gameDownloads)
        .innerJoin(games, eq(gameDownloads.gameId, games.id))
        .where(and(eq(gameDownloads.id, id), eq(games.userId, userId)));
      return download?.gameDownloads;
    }
    const [download] = await db.select().from(gameDownloads).where(eq(gameDownloads.id, id));
    return download;
  }

  async getDownloadsByGameId(
    gameId: string
  ): Promise<(GameDownload & { downloaderName: string | null })[]> {
    const rows = await db
      .select({
        id: gameDownloads.id,
        gameId: gameDownloads.gameId,
        downloaderId: gameDownloads.downloaderId,
        downloadType: gameDownloads.downloadType,
        downloadHash: gameDownloads.downloadHash,
        downloadTitle: gameDownloads.downloadTitle,
        status: gameDownloads.status,
        errorMessage: gameDownloads.errorMessage,
        fileSize: gameDownloads.fileSize,
        category: gameDownloads.category,
        linkOnly: gameDownloads.linkOnly,
        addedAt: gameDownloads.addedAt,
        completedAt: gameDownloads.completedAt,
        downloaderName: downloaders.name,
      })
      .from(gameDownloads)
      .leftJoin(downloaders, eq(gameDownloads.downloaderId, downloaders.id))
      .where(eq(gameDownloads.gameId, gameId))
      .orderBy(desc(gameDownloads.addedAt));
    return rows;
  }

  async updateGameDownloadStatus(
    id: string,
    status: string,
    errorMessage?: string | null,
    linkOnly?: boolean
  ): Promise<void> {
    const updates: Partial<typeof gameDownloads.$inferInsert> = {
      status: status as (typeof gameDownloads.$inferInsert)["status"],
      completedAt: status === "completed" ? new Date() : null,
    };
    if (errorMessage !== undefined) {
      updates.errorMessage = errorMessage;
    }
    if (linkOnly !== undefined) {
      updates.linkOnly = linkOnly;
    }
    const eventType = DOWNLOAD_STATUS_EVENTS[status];
    const previous = eventType ? await this.getDownloadEventContext(id) : undefined;
    // One conditional write carries the status and its metadata, and only the call that really
    // changes the status gets a row back and logs the event, even under concurrency.
    const changed = await db
      .update(gameDownloads)
      .set(updates)
      .where(and(eq(gameDownloads.id, id), ne(gameDownloads.status, status as never)))
      .returning({ id: gameDownloads.id });
    if (changed.length === 0) {
      // Same status as before: only the metadata (error message, completion time) moves, and
      // only while the status still matches, so a newer transition is never overwritten.
      const { status: _status, ...metadata } = updates;
      await db
        .update(gameDownloads)
        .set(metadata)
        .where(and(eq(gameDownloads.id, id), eq(gameDownloads.status, status as never)));
    }
    if (eventType && previous && changed.length > 0) {
      await this.recordDownloadEvent({
        userId: previous.userId,
        gameId: previous.gameId,
        gameTitle: previous.gameTitle,
        eventType,
        releaseTitle: previous.releaseTitle,
        downloaderName: previous.downloaderName,
        message: errorMessage ?? null,
      });
    }
  }

  private async getDownloadEventContext(id: string) {
    try {
      return await this.loadDownloadEventContext(id);
    } catch (error) {
      logger.warn({ error, downloadId: id }, "Failed to load download event context");
      return undefined;
    }
  }

  private async loadDownloadEventContext(id: string) {
    const [row] = await db
      .select({
        status: gameDownloads.status,
        gameId: gameDownloads.gameId,
        releaseTitle: gameDownloads.downloadTitle,
        gameTitle: games.title,
        userId: games.userId,
        downloaderName: downloaders.name,
      })
      .from(gameDownloads)
      .innerJoin(games, eq(gameDownloads.gameId, games.id))
      .leftJoin(downloaders, eq(gameDownloads.downloaderId, downloaders.id))
      .where(eq(gameDownloads.id, id));
    // Rows without an owner cannot be shown in anyone's history.
    return row?.userId ? { ...row, userId: row.userId } : undefined;
  }

  async updateGameDownloadHash(
    id: string,
    downloadHash: string
  ): Promise<UpdateGameDownloadHashOutcome> {
    const [current] = await db
      .select({
        downloaderId: gameDownloads.downloaderId,
        downloadHash: gameDownloads.downloadHash,
      })
      .from(gameDownloads)
      .where(eq(gameDownloads.id, id));
    if (!current || !current.downloadHash.startsWith("questarr-add-")) {
      return "noop";
    }
    const normalizedHash = normalizeDownloadHash(downloadHash);
    // Claim race: the torrent may already be tracked under its real hash
    // (e.g. claimed via /api/downloads/claim before cron resolved the tag).
    // The unique index on (downloaderId, downloadHash) forbids converging both
    // rows, so drop the stale tag row and keep the real-hash row. The lookup is
    // case-insensitive because rows written before normalization can hold the
    // uppercase form of the same hex hash; comparing raw text would miss them
    // and leave the torrent tracked twice.
    const existing = await db
      .select({ id: gameDownloads.id })
      .from(gameDownloads)
      .where(
        and(
          eq(gameDownloads.downloaderId, current.downloaderId),
          eq(sql`lower(${gameDownloads.downloadHash})`, normalizedHash.toLowerCase())
        )
      );
    if (existing.some((row) => row.id !== id)) {
      await db.delete(gameDownloads).where(eq(gameDownloads.id, id));
      return "merged";
    }
    try {
      await db
        .update(gameDownloads)
        .set({ downloadHash: normalizedHash })
        .where(and(eq(gameDownloads.id, id), like(gameDownloads.downloadHash, "questarr-add-%")));
      return "updated";
    } catch (error) {
      // TOCTOU: /api/downloads/claim may have inserted the real-hash row
      // between our check and update, violating the unique index on
      // (downloaderId, downloadHash). Re-check; if the conflict is the
      // expected claim race, drop the stale tag row instead of propagating.
      // Drizzle wraps driver errors, so the Postgres code may sit on
      // error.cause rather than error itself.
      const pgCode =
        (error as { code?: string; cause?: { code?: string } })?.code ??
        (error as { cause?: { code?: string } })?.cause?.code;
      const isUniqueConflict =
        error instanceof Error &&
        (/UNIQUE constraint failed/i.test(error.message) ||
          /duplicate key value violates unique constraint/i.test(error.message) ||
          pgCode === "23505" ||
          (error as NodeJS.ErrnoException).code === "SQLITE_CONSTRAINT_UNIQUE" ||
          (error as NodeJS.ErrnoException).code === "SQLITE_CONSTRAINT");
      if (!isUniqueConflict) throw error;
      const retry = await db
        .select({ id: gameDownloads.id })
        .from(gameDownloads)
        .where(
          and(
            eq(gameDownloads.downloaderId, current.downloaderId),
            eq(sql`lower(${gameDownloads.downloadHash})`, normalizedHash.toLowerCase())
          )
        );
      if (retry.some((row) => row.id !== id)) {
        await db.delete(gameDownloads).where(eq(gameDownloads.id, id));
        return "merged";
      }
      throw error;
    }
  }

  async addGameDownload(insertGameDownload: InsertGameDownload): Promise<GameDownload | undefined> {
    const id = randomUUID();
    const [gameDownload] = await db
      .insert(gameDownloads)
      .values({
        ...insertGameDownload,
        id,
        downloadHash: normalizeDownloadHash(insertGameDownload.downloadHash),
      })
      .onConflictDoNothing()
      .returning();
    if (gameDownload) {
      const context = await this.getDownloadEventContext(gameDownload.id);
      if (context) {
        await this.recordDownloadEvent({
          userId: context.userId,
          gameId: context.gameId,
          gameTitle: context.gameTitle,
          eventType: "grabbed",
          releaseTitle: context.releaseTitle,
          downloaderName: context.downloaderName,
        });
        // Rows inserted already finished (claimed completed items) never go through a status update.
        const insertedEvent = DOWNLOAD_STATUS_EVENTS[gameDownload.status];
        if (insertedEvent) {
          await this.recordDownloadEvent({
            userId: context.userId,
            gameId: context.gameId,
            gameTitle: context.gameTitle,
            eventType: insertedEvent,
            releaseTitle: context.releaseTitle,
            downloaderName: context.downloaderName,
          });
        }
      }
    }
    return gameDownload;
  }

  async removeGameDownload(id: string, gameId: string): Promise<boolean> {
    const context = await this.getDownloadEventContext(id);
    const result = await db
      .delete(gameDownloads)
      .where(and(eq(gameDownloads.id, id), eq(gameDownloads.gameId, gameId)))
      .returning();
    if (result.length > 0 && context && context.gameId === gameId) {
      await this.recordDownloadEvent({
        userId: context.userId,
        gameId: context.gameId,
        gameTitle: context.gameTitle,
        eventType: "removed",
        releaseTitle: context.releaseTitle,
        downloaderName: context.downloaderName,
      });
    }
    return result.length > 0;
  }

  async getTrackedDownloadKeys(): Promise<Set<string>> {
    const rows = await db
      .select({
        downloaderId: gameDownloads.downloaderId,
        downloadHash: gameDownloads.downloadHash,
      })
      .from(gameDownloads);
    return new Set(rows.map((r) => `${r.downloaderId}:${r.downloadHash}`));
  }

  async getTrackedDownloadGameStatuses(): Promise<Map<string, string>> {
    const rows = await db
      .select({
        downloaderId: gameDownloads.downloaderId,
        downloadHash: gameDownloads.downloadHash,
        gameStatus: games.status,
      })
      .from(gameDownloads)
      .innerJoin(games, eq(gameDownloads.gameId, games.id));
    const result = new Map<string, string>();
    for (const r of rows) {
      result.set(`${r.downloaderId}:${r.downloadHash}`, r.gameStatus);
    }
    return result;
  }

  async getDownloadSummaryByGame(userId: string): Promise<Record<string, DownloadSummary>> {
    const rows = await db
      .select({
        gameId: gameDownloads.gameId,
        count: count(),
        topStatus: sql<string>`
          CASE
            WHEN sum(CASE WHEN ${gameDownloads.status} = 'failed' THEN 1 ELSE 0 END) > 0 THEN 'failed'
            WHEN sum(CASE WHEN ${gameDownloads.status} = 'downloading' THEN 1 ELSE 0 END) > 0 THEN 'downloading'
            WHEN sum(CASE WHEN ${gameDownloads.status} = 'paused' THEN 1 ELSE 0 END) > 0 THEN 'paused'
            ELSE 'completed'
          END
        `,
        downloadTypes: distinctJoin(gameDownloads.downloadType),
        // lower() is required, not cosmetic: SQLite's LIKE is case-insensitive
        // for ASCII but Postgres's is not, so an uppercased "Update" in a
        // release title would match on one dialect and not the other.
        hasUpdateDownload: sql<number>`max(CASE
          WHEN lower(${gameDownloads.downloadTitle}) LIKE '%update%'
            OR lower(${gameDownloads.downloadTitle}) LIKE '%patch%'
            OR lower(${gameDownloads.downloadTitle}) LIKE '%hotfix%'
            OR lower(${gameDownloads.downloadTitle}) LIKE '%crackfix%'
            OR lower(${gameDownloads.downloadTitle}) LIKE '%fix%'
          THEN 1 ELSE 0 END)`.mapWith(Number),
      })
      .from(gameDownloads)
      .innerJoin(games, eq(gameDownloads.gameId, games.id))
      .where(eq(games.userId, userId))
      .groupBy(gameDownloads.gameId);

    return Object.fromEntries(
      rows.map((row) => {
        return [
          row.gameId,
          {
            topStatus: row.topStatus as DownloadSummary["topStatus"],
            count: row.count,
            downloadTypes: (row.downloadTypes ?? "torrent").split(",").filter(Boolean) as (
              "torrent" | "usenet"
            )[],
            hasUpdateDownload: row.hasUpdateDownload > 0,
          },
        ];
      })
    );
  }

  /**
   * Computes lightweight aggregate dashboard stats for a given user.
   * Returns total games count, pending wishlist count, active downloads count,
   * and recent completed imports within the last 7 days, excluding hidden games.
   */
  async getDashboardStatus(userId: string): Promise<DashboardStatus> {
    const [gameCounts] = await db
      .select({
        totalGames: count(),
        pendingWishlist:
          sql<number>`sum(CASE WHEN ${games.status} = 'wanted' THEN 1 ELSE 0 END)`.mapWith(Number),
      })
      .from(games)
      .where(and(eq(games.userId, userId), eq(games.hidden, false)));

    const [activeDownloadsResult] = await db
      .select({ count: count() })
      .from(gameDownloads)
      .innerJoin(games, eq(gameDownloads.gameId, games.id))
      .where(
        and(
          eq(games.userId, userId),
          eq(games.hidden, false),
          inArray(gameDownloads.status, ["downloading", "paused"])
        )
      );

    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [recentImportsCountResult] = await db
      .select({ count: count() })
      .from(gameDownloads)
      .innerJoin(games, eq(gameDownloads.gameId, games.id))
      .where(
        and(
          eq(games.userId, userId),
          eq(games.hidden, false),
          eq(gameDownloads.status, "completed"),
          gte(gameDownloads.completedAt, sevenDaysAgo)
        )
      );

    const recentImportItems = await db
      .select({
        gameId: gameDownloads.gameId,
        title: games.title,
        completedAt: gameDownloads.completedAt,
      })
      .from(gameDownloads)
      .innerJoin(games, eq(gameDownloads.gameId, games.id))
      .where(
        and(
          eq(games.userId, userId),
          eq(games.hidden, false),
          eq(gameDownloads.status, "completed"),
          gte(gameDownloads.completedAt, sevenDaysAgo)
        )
      )
      .orderBy(desc(gameDownloads.completedAt))
      .limit(5);

    return {
      totalGames: gameCounts?.totalGames ?? 0,
      pendingWishlist: gameCounts?.pendingWishlist ?? 0,
      activeDownloads: activeDownloadsResult?.count ?? 0,
      recentImports: {
        count: recentImportsCountResult?.count ?? 0,
        items: recentImportItems.map((row) => ({
          gameId: row.gameId,
          title: row.title,
          completedAt: row.completedAt ? new Date(row.completedAt).toISOString() : null,
        })),
      },
    };
  }

  // Notification methods
  async getNotifications(userId: string, limit: number = 50): Promise<Notification[]> {
    return db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId))
      .orderBy(desc(notifications.createdAt))
      .limit(limit);
  }

  async getUnreadNotificationsCount(userId: string): Promise<number> {
    // A bare count() aggregate with no GROUP BY always returns exactly one row,
    // even over an empty table.
    const [result] = await db
      .select({ count: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.read, false)));
    return result!.count;
  }

  async addNotification(insertNotification: InsertNotification): Promise<Notification> {
    const id = randomUUID();
    const rows = await db
      .insert(notifications)
      .values({ ...insertNotification, id })
      .returning();
    return firstOrThrow(rows);
  }

  async addNotificationsBatch(insertNotifications: InsertNotification[]): Promise<Notification[]> {
    if (insertNotifications.length === 0) return [];
    const values = insertNotifications.map((insertNotification) => ({
      ...insertNotification,
      id: randomUUID(),
    }));
    return db.insert(notifications).values(values).returning();
  }

  async markNotificationAsRead(id: string, userId: string): Promise<Notification | undefined> {
    const [updatedNotification] = await db
      .update(notifications)
      .set({ read: true })
      .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
      .returning();
    return updatedNotification || undefined;
  }

  async markAllNotificationsAsRead(userId: string): Promise<void> {
    await db
      .update(notifications)
      .set({ read: true })
      .where(and(eq(notifications.userId, userId), eq(notifications.read, false)));
  }

  async deleteReadNotifications(userId: string): Promise<void> {
    await db
      .delete(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.read, true)));
  }

  // RSS Feed methods
  async getAllRssFeeds(): Promise<RssFeed[]> {
    return db.select().from(rssFeeds);
  }

  async getRssFeed(id: string): Promise<RssFeed | undefined> {
    const [feed] = await db.select().from(rssFeeds).where(eq(rssFeeds.id, id));
    return feed;
  }

  async addRssFeed(feed: InsertRssFeed): Promise<RssFeed> {
    const id = randomUUID();
    const rows = await db
      .insert(rssFeeds)
      .values({ ...feed, id })
      .returning();
    return firstOrThrow(rows);
  }

  async addRssFeeds(feeds: InsertRssFeed[]): Promise<RssFeed[]> {
    if (feeds.length === 0) return [];
    // One INSERT statement is atomic on both dialects
    return db
      .insert(rssFeeds)
      .values(feeds.map((feed) => ({ ...feed, id: randomUUID() })))
      .returning();
  }

  async updateRssFeed(id: string, updates: Partial<RssFeed>): Promise<RssFeed | undefined> {
    const [updated] = await db
      .update(rssFeeds)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(rssFeeds.id, id))
      .returning();
    return updated;
  }

  async removeRssFeed(id: string): Promise<boolean> {
    const [deleted] = await db.delete(rssFeeds).where(eq(rssFeeds.id, id)).returning();
    return !!deleted;
  }

  async getRssFeedItem(id: string): Promise<RssFeedItem | undefined> {
    const [item] = await db.select().from(rssFeedItems).where(eq(rssFeedItems.id, id));
    return item;
  }

  async getRssFeedItems(feedId: string): Promise<RssFeedItem[]> {
    return db
      .select()
      .from(rssFeedItems)
      .where(eq(rssFeedItems.feedId, feedId))
      .orderBy(desc(rssFeedItems.pubDate));
  }

  async getAllRssFeedItems(limit: number = 100): Promise<RssFeedItem[]> {
    return db.select().from(rssFeedItems).orderBy(desc(rssFeedItems.pubDate)).limit(limit);
  }

  async addRssFeedItem(item: InsertRssFeedItem): Promise<RssFeedItem> {
    const id = randomUUID();
    const rows = await db
      .insert(rssFeedItems)
      .values({ ...item, id })
      .returning();
    return firstOrThrow(rows);
  }

  async getRssFeedItemByGuid(guid: string): Promise<RssFeedItem | undefined> {
    const [item] = await db.select().from(rssFeedItems).where(eq(rssFeedItems.guid, guid));
    return item;
  }

  async updateRssFeedItem(
    id: string,
    updates: Partial<InsertRssFeedItem>
  ): Promise<RssFeedItem | undefined> {
    const [updated] = await db
      .update(rssFeedItems)
      .set(updates)
      .where(eq(rssFeedItems.id, id))
      .returning();
    return updated;
  }

  // UserSettings methods
  async getUserSettings(userId: string): Promise<UserSettings | undefined> {
    const [settings] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
    return settings || undefined;
  }

  async createUserSettings(insertSettings: InsertUserSettings): Promise<UserSettings> {
    const id = randomUUID();
    const rows = await db
      .insert(userSettings)
      .values({
        ...insertSettings,
        enablePostProcessing: insertSettings.enablePostProcessing ?? false,
        id,
      })
      .returning();
    return firstOrThrow(rows);
  }

  async updateUserSettings(
    userId: string,
    updates: UpdateUserSettings
  ): Promise<UserSettings | undefined> {
    const [updated] = await db
      .update(userSettings)
      .set({
        ...updates,
        updatedAt: new Date(),
      })
      .where(eq(userSettings.userId, userId))
      .returning();
    return updated || undefined;
  }

  // Release scoring
  async getReleaseProfile(userId: string): Promise<ReleaseProfileRow | undefined> {
    const [row] = await db.select().from(releaseProfiles).where(eq(releaseProfiles.userId, userId));
    return row || undefined;
  }

  async saveReleaseProfile(userId: string, input: ReleaseProfileInput): Promise<ReleaseProfileRow> {
    const now = new Date();
    const rows = await db
      .insert(releaseProfiles)
      .values({ id: randomUUID(), userId, ...input, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: releaseProfiles.userId,
        set: { ...input, updatedAt: now },
      })
      .returning();
    return firstOrThrow(rows);
  }

  async getCustomFormats(userId: string): Promise<CustomFormatRow[]> {
    return db
      .select()
      .from(customFormats)
      .where(eq(customFormats.userId, userId))
      .orderBy(asc(customFormats.sortOrder), asc(customFormats.createdAt));
  }

  async createCustomFormat(userId: string, input: CustomFormatInput): Promise<CustomFormatRow> {
    const [last] = await db
      .select({ sortOrder: customFormats.sortOrder })
      .from(customFormats)
      .where(eq(customFormats.userId, userId))
      .orderBy(desc(customFormats.sortOrder))
      .limit(1);
    const now = new Date();
    const rows = await db
      .insert(customFormats)
      .values({
        id: randomUUID(),
        userId,
        ...input,
        sortOrder: last ? last.sortOrder + 1 : 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return firstOrThrow(rows);
  }

  async updateCustomFormat(
    userId: string,
    id: string,
    updates: CustomFormatUpdate
  ): Promise<CustomFormatRow | undefined> {
    const [row] = await db
      .update(customFormats)
      .set({ ...stripUndefined(updates), updatedAt: new Date() })
      .where(and(eq(customFormats.id, id), eq(customFormats.userId, userId)))
      .returning();
    return row || undefined;
  }

  async deleteCustomFormat(userId: string, id: string): Promise<boolean> {
    const rows = await db
      .delete(customFormats)
      .where(and(eq(customFormats.id, id), eq(customFormats.userId, userId)))
      .returning({ id: customFormats.id });
    return rows.length > 0;
  }

  async addXrelNotifiedRelease(insert: InsertXrelNotifiedRelease): Promise<XrelNotifiedRelease> {
    const id = randomUUID();
    const rows = await db
      .insert(xrelNotifiedReleases)
      .values({ ...insert, id })
      .returning();
    return firstOrThrow(rows);
  }

  async hasXrelNotifiedRelease(gameId: string, xrelReleaseId: string): Promise<boolean> {
    const rows = await db
      .select()
      .from(xrelNotifiedReleases)
      .where(
        and(
          eq(xrelNotifiedReleases.gameId, gameId),
          eq(xrelNotifiedReleases.xrelReleaseId, xrelReleaseId)
        )
      );
    return rows.length > 0;
  }

  async getGameIdsWithXrelReleases(): Promise<string[]> {
    const rows = await db
      .selectDistinct({ gameId: xrelNotifiedReleases.gameId })
      .from(xrelNotifiedReleases);
    return rows.map((r) => r.gameId);
  }

  async addReleaseBlacklist(entry: InsertReleaseBlacklist): Promise<ReleaseBlacklist> {
    const id = randomUUID();
    const [row] = await db
      .insert(releaseBlacklist)
      .values({
        id,
        gameId: entry.gameId,
        releaseTitle: entry.releaseTitle,
        indexerName: entry.indexerName ?? null,
        createdAt: new Date(),
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      const existingRows = await db
        .select()
        .from(releaseBlacklist)
        .where(
          and(
            eq(releaseBlacklist.gameId, entry.gameId),
            eq(releaseBlacklist.releaseTitle, entry.releaseTitle)
          )
        );
      return firstOrThrow(existingRows);
    }
    try {
      const [game] = await db.select().from(games).where(eq(games.id, entry.gameId));
      if (game?.userId) {
        await this.recordDownloadEvent({
          userId: game.userId,
          gameId: game.id,
          gameTitle: game.title,
          eventType: "blocklisted",
          releaseTitle: entry.releaseTitle,
          downloaderName: entry.indexerName ?? null,
        });
      }
    } catch (error) {
      logger.warn({ error, gameId: entry.gameId }, "Failed to record blocklist event");
    }
    return row;
  }

  async getReleaseBlacklist(gameId: string): Promise<ReleaseBlacklist[]> {
    return db
      .select()
      .from(releaseBlacklist)
      .where(eq(releaseBlacklist.gameId, gameId))
      .orderBy(desc(releaseBlacklist.createdAt));
  }

  async getAllReleaseBlacklists(
    userId: string
  ): Promise<(ReleaseBlacklist & { gameTitle: string })[]> {
    return db
      .select({
        id: releaseBlacklist.id,
        gameId: releaseBlacklist.gameId,
        releaseTitle: releaseBlacklist.releaseTitle,
        indexerName: releaseBlacklist.indexerName,
        createdAt: releaseBlacklist.createdAt,
        gameTitle: games.title,
      })
      .from(releaseBlacklist)
      .innerJoin(games, eq(releaseBlacklist.gameId, games.id))
      .where(eq(games.userId, userId))
      .orderBy(games.title, desc(releaseBlacklist.createdAt));
  }

  async removeReleaseBlacklist(id: string, gameId: string): Promise<boolean> {
    const result = await db
      .delete(releaseBlacklist)
      .where(and(eq(releaseBlacklist.id, id), eq(releaseBlacklist.gameId, gameId)));
    return affectedRows(result) > 0;
  }

  async removeAllReleaseBlacklists(userId: string): Promise<number> {
    const result = await db
      .delete(releaseBlacklist)
      .where(
        inArray(
          releaseBlacklist.gameId,
          db.select({ id: games.id }).from(games).where(eq(games.userId, userId))
        )
      );
    return affectedRows(result);
  }

  async getReleaseBlacklistSet(gameId: string): Promise<Set<string>> {
    const rows = await db
      .select({ releaseTitle: releaseBlacklist.releaseTitle })
      .from(releaseBlacklist)
      .where(eq(releaseBlacklist.gameId, gameId));
    return new Set(rows.map((r) => r.releaseTitle));
  }

  /** Event logging must never break the operation that triggered it. */
  private lastDownloadEventMs = 0;

  private async recordDownloadEvent(event: InsertDownloadEvent): Promise<void> {
    try {
      await this.addDownloadEvent(event);
    } catch (error) {
      logger.warn({ error, eventType: event.eventType }, "Failed to record download event");
    }
  }

  async addDownloadEvent(event: InsertDownloadEvent): Promise<void> {
    // Strictly increasing timestamps keep events recorded back to back in insertion order.
    const nowMs = Math.max(Date.now(), this.lastDownloadEventMs + 1);
    this.lastDownloadEventMs = nowMs;
    await db
      .insert(downloadEvents)
      .values({ ...event, id: randomUUID(), createdAt: new Date(nowMs) });
  }

  async getDownloadEvents(
    userId: string,
    options: {
      eventType?: DownloadEventType;
      search?: string;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<{ events: DownloadEvent[]; total: number }> {
    const search = options.search?.trim();
    const where = and(
      eq(downloadEvents.userId, userId),
      options.eventType ? eq(downloadEvents.eventType, options.eventType) : undefined,
      search
        ? or(
            containsCI(downloadEvents.releaseTitle, search),
            containsCI(downloadEvents.gameTitle, search)
          )
        : undefined
    );
    const [events, [totalRow]] = await Promise.all([
      db
        .select()
        .from(downloadEvents)
        .where(where)
        .orderBy(desc(downloadEvents.createdAt), desc(downloadEvents.id))
        .limit(options.limit ?? 50)
        .offset(options.offset ?? 0),
      db.select({ total: count() }).from(downloadEvents).where(where),
    ]);
    return { events, total: totalRow?.total ?? 0 };
  }

  async deleteDownloadEventsOlderThan(cutoffMs: number): Promise<number> {
    const result = await db
      .delete(downloadEvents)
      .where(lt(downloadEvents.createdAt, new Date(cutoffMs)));
    return affectedRows(result);
  }

  // AI auto-download hold methods
  async recordAiAutoDownloadHold(entry: InsertAiAutoDownloadHold): Promise<boolean> {
    const id = randomUUID();
    const now = new Date();
    const cutoffMs = now.getTime() - AI_AUTO_DOWNLOAD_HOLD_TTL_MS;
    const [row] = await db
      .insert(aiAutoDownloadHolds)
      .values({
        id,
        gameId: entry.gameId,
        releaseTitle: entry.releaseTitle,
        reason: entry.reason,
        createdAt: now,
      })
      // A conflicting row that has since expired is replaced to start a new review
      // period; an active (unexpired) conflicting row is left alone (the WHERE clause
      // makes SQLite treat this exactly like DO NOTHING for that row -- no RETURNING row).
      .onConflictDoUpdate({
        target: [aiAutoDownloadHolds.gameId, aiAutoDownloadHolds.releaseTitle],
        set: { reason: entry.reason, createdAt: now },
        where: sql`${aiAutoDownloadHolds.createdAt} <= ${cutoffMs}`,
      })
      .returning();
    return !!row;
  }

  async hasAiAutoDownloadHold(gameId: string, releaseTitle: string): Promise<boolean> {
    const cutoffMs = Date.now() - AI_AUTO_DOWNLOAD_HOLD_TTL_MS;
    const rows = await db
      .select({ id: aiAutoDownloadHolds.id })
      .from(aiAutoDownloadHolds)
      .where(
        and(
          eq(aiAutoDownloadHolds.gameId, gameId),
          eq(aiAutoDownloadHolds.releaseTitle, releaseTitle),
          sql`${aiAutoDownloadHolds.createdAt} > ${cutoffMs}`
        )
      )
      .limit(1);
    return rows.length > 0;
  }

  async clearAiAutoDownloadHold(gameId: string, releaseTitle: string): Promise<void> {
    await db
      .delete(aiAutoDownloadHolds)
      .where(
        and(
          eq(aiAutoDownloadHolds.gameId, gameId),
          eq(aiAutoDownloadHolds.releaseTitle, releaseTitle)
        )
      );
  }

  // GameFile methods
  async getGameFiles(gameId: string): Promise<GameFile[]> {
    return db.select().from(gameFiles).where(eq(gameFiles.gameId, gameId));
  }

  async getGameFile(id: string): Promise<GameFile | undefined> {
    const [file] = await db.select().from(gameFiles).where(eq(gameFiles.id, id)).limit(1);
    return file;
  }

  async getGameFilesByDownload(downloadId: string): Promise<GameFile[]> {
    return db.select().from(gameFiles).where(eq(gameFiles.downloadId, downloadId));
  }

  async addGameFile(file: InsertGameFile): Promise<GameFile> {
    const id = randomUUID();
    const rows = await db
      .insert(gameFiles)
      .values({ ...file, id, category: file.category as "main" | "dlc" | "update" | "extra" })
      .returning();
    return firstOrThrow(rows);
  }

  async addGameFilesBatch(files: InsertGameFile[]): Promise<GameFile[]> {
    if (files.length === 0) return [];
    const values = files.map((file) => ({
      ...file,
      id: randomUUID(),
      category: file.category as "main" | "dlc" | "update" | "extra",
    }));
    return db.insert(gameFiles).values(values).returning();
  }

  async updateGameFileCategory(
    id: string,
    category: GameFileCategory
  ): Promise<GameFile | undefined> {
    const [updated] = await db
      .update(gameFiles)
      .set({ category, categoryOverridden: true })
      .where(eq(gameFiles.id, id))
      .returning();
    return updated;
  }

  async updateGameFilePath(id: string, filePath: string): Promise<GameFile | undefined> {
    const [updated] = await db
      .update(gameFiles)
      .set({ filePath })
      .where(eq(gameFiles.id, id))
      .returning();
    return updated;
  }

  async removeGameFile(id: string): Promise<boolean> {
    const result = await db.delete(gameFiles).where(eq(gameFiles.id, id));
    return affectedRows(result) > 0;
  }

  async removeGameFilesByGameId(gameId: string): Promise<number> {
    const result = await db.delete(gameFiles).where(eq(gameFiles.gameId, gameId));
    return affectedRows(result);
  }

  async getAllGameFiles(): Promise<GameFile[]> {
    return db.select().from(gameFiles);
  }

  async getFileIntegrity(gameId?: string): Promise<FileIntegrity[]> {
    const query = db.select().from(fileIntegrity);
    return gameId ? query.where(eq(fileIntegrity.gameId, gameId)) : query;
  }

  async upsertFileIntegrity(row: InsertFileIntegrity): Promise<void> {
    const { gameFileId: _id, ...rest } = row;
    await db
      .insert(fileIntegrity)
      .values(row)
      .onConflictDoUpdate({ target: fileIntegrity.gameFileId, set: rest });
  }

  // Import task history methods
  async createImportTask(data: {
    userId: string;
    taskType: ImportTaskType;
    triggeredBy: "manual" | "system";
  }): Promise<ImportTask> {
    const id = randomUUID();
    const rows = await db
      .insert(importTasks)
      .values({
        id,
        userId: data.userId,
        taskType: data.taskType,
        triggeredBy: data.triggeredBy,
        status: "pending",
      })
      .returning();
    return firstOrThrow(rows);
  }

  async startImportTask(id: string): Promise<void> {
    await db
      .update(importTasks)
      .set({ status: "in_progress", startedAt: new Date() })
      .where(eq(importTasks.id, id));
  }

  async updateImportTask(id: string, updates: Partial<ImportTaskUpdate>): Promise<void> {
    await db.update(importTasks).set(updates).where(eq(importTasks.id, id));
  }

  async addImportTaskItem(item: InsertImportTaskItem): Promise<ImportTaskItem> {
    const id = randomUUID();
    const rows = await db
      .insert(importTaskItems)
      .values({
        id,
        taskId: item.taskId,
        itemName: item.itemName,
        result: item.result as ImportTaskItemResult,
        gameId: item.gameId ?? null,
        gameTitle: item.gameTitle ?? null,
        errorMessage: item.errorMessage ?? null,
      })
      .returning();
    return firstOrThrow(rows);
  }

  async addImportTaskItemsBatch(items: InsertImportTaskItem[]): Promise<ImportTaskItem[]> {
    if (items.length === 0) return [];
    const values = items.map((item) => ({
      id: randomUUID(),
      taskId: item.taskId,
      itemName: item.itemName,
      result: item.result as ImportTaskItemResult,
      gameId: item.gameId ?? null,
      gameTitle: item.gameTitle ?? null,
      errorMessage: item.errorMessage ?? null,
    }));
    return db.insert(importTaskItems).values(values).returning();
  }

  async getImportTasks(userId: string, limit = 50, offset = 0): Promise<ImportTask[]> {
    return db
      .select()
      .from(importTasks)
      .where(eq(importTasks.userId, userId))
      .orderBy(desc(importTasks.createdAt))
      .limit(limit)
      .offset(offset);
  }

  async getImportTask(id: string): Promise<ImportTask | undefined> {
    const [task] = await db.select().from(importTasks).where(eq(importTasks.id, id));
    return task ?? undefined;
  }

  async getImportTaskItems(taskId: string): Promise<ImportTaskItem[]> {
    return db
      .select()
      .from(importTaskItems)
      .where(eq(importTaskItems.taskId, taskId))
      .orderBy(importTaskItems.createdAt);
  }

  async deleteImportTasksOlderThan(cutoffMs: number): Promise<number> {
    const result = await db
      .delete(importTasks)
      .where(
        and(
          not(eq(importTasks.status, "in_progress")),
          lt(importTasks.createdAt, new Date(cutoffMs))
        )
      );
    return affectedRows(result);
  }

  // RootFolder methods
  async getAllRootFolders(): Promise<RootFolder[]> {
    return db.select().from(rootFolders);
  }

  async getEnabledRootFolders(): Promise<RootFolder[]> {
    return db.select().from(rootFolders).where(eq(rootFolders.enabled, true));
  }

  async getRootFolder(id: string): Promise<RootFolder | undefined> {
    const [folder] = await db.select().from(rootFolders).where(eq(rootFolders.id, id)).limit(1);
    return folder;
  }

  async getRootFolderByPath(path: string): Promise<RootFolder | undefined> {
    const [folder] = await db.select().from(rootFolders).where(eq(rootFolders.path, path)).limit(1);
    return folder;
  }

  async addRootFolder(folder: InsertRootFolder): Promise<RootFolder> {
    const id = randomUUID();
    const rows = await db
      .insert(rootFolders)
      .values({ ...folder, id })
      .returning();
    return firstOrThrow(rows);
  }

  async updateRootFolder(id: string, updates: UpdateRootFolder): Promise<RootFolder | undefined> {
    // Every field on UpdateRootFolder is optional, so an empty {} is a valid
    // input (e.g. a PATCH with no recognized fields). Drizzle's .set({})
    // throws "No values to set" rather than returning the unchanged row —
    // short-circuit here to match MemStorage's behavior for the same input.
    if (Object.keys(updates).length === 0) {
      return this.getRootFolder(id);
    }
    const [rf] = await db
      .update(rootFolders)
      .set(updates)
      .where(eq(rootFolders.id, id))
      .returning();
    return rf;
  }

  async updateRootFolderHealth(
    id: string,
    health: { accessible: boolean; diskFreeBytes: number | null; diskTotalBytes: number | null }
  ): Promise<RootFolder | undefined> {
    const [rf] = await db.update(rootFolders).set(health).where(eq(rootFolders.id, id)).returning();
    return rf;
  }

  async touchRootFolderScanned(id: string): Promise<void> {
    await db.update(rootFolders).set({ lastScannedAt: new Date() }).where(eq(rootFolders.id, id));
  }

  async removeRootFolder(id: string): Promise<boolean> {
    const result = await db.delete(rootFolders).where(eq(rootFolders.id, id));
    return affectedRows(result) > 0;
  }

  async getIgnoredScanFolders(rootFolderId?: string): Promise<LibraryScanIgnored[]> {
    const query = db.select().from(libraryScanIgnored);
    return rootFolderId === undefined
      ? query.orderBy(libraryScanIgnored.createdAt)
      : query
          .where(eq(libraryScanIgnored.rootFolderId, rootFolderId))
          .orderBy(libraryScanIgnored.createdAt);
  }

  async addIgnoredScanFolder(
    rootFolderId: string,
    folderName: string
  ): Promise<LibraryScanIgnored> {
    await db
      .insert(libraryScanIgnored)
      .values({ id: randomUUID(), rootFolderId, folderName })
      .onConflictDoNothing();
    const [row] = await db
      .select()
      .from(libraryScanIgnored)
      .where(
        and(
          eq(libraryScanIgnored.rootFolderId, rootFolderId),
          eq(libraryScanIgnored.folderName, folderName)
        )
      )
      .limit(1);
    return firstOrThrow(row ? [row] : []);
  }

  async removeIgnoredScanFolder(id: string): Promise<LibraryScanIgnored | undefined> {
    const [row] = await db
      .delete(libraryScanIgnored)
      .where(eq(libraryScanIgnored.id, id))
      .returning();
    return row;
  }

  async upsertClassificationCandidate(
    input: InsertClassificationCandidate
  ): Promise<{ candidate: ClassificationCandidate; created: boolean }> {
    const inserted = await db
      .insert(classificationCandidates)
      .values(input)
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) return { candidate: inserted[0], created: true };
    // Same key already collected: count the sighting, and only refresh what no one has reviewed yet
    await db
      .update(classificationCandidates)
      .set({ seenCount: sql`${classificationCandidates.seenCount} + 1` })
      .where(eq(classificationCandidates.dedupeKey, input.dedupeKey));
    await db
      .update(classificationCandidates)
      .set({
        priority: input.priority ?? 0,
        reasons: input.reasons,
        signals: input.signals,
      })
      .where(
        and(
          eq(classificationCandidates.dedupeKey, input.dedupeKey),
          eq(classificationCandidates.status, "pending")
        )
      );
    const [row] = await db
      .select()
      .from(classificationCandidates)
      .where(eq(classificationCandidates.dedupeKey, input.dedupeKey))
      .limit(1);
    return { candidate: firstOrThrow(row ? [row] : []), created: false };
  }

  async getClassificationCandidates(filter?: {
    status?: string;
  }): Promise<ClassificationCandidate[]> {
    const query = db.select().from(classificationCandidates);
    return filter?.status === undefined
      ? query.orderBy(desc(classificationCandidates.priority))
      : query
          .where(eq(classificationCandidates.status, filter.status))
          .orderBy(desc(classificationCandidates.priority));
  }

  async countClassificationCandidates(filter?: { status?: string }): Promise<number> {
    const query = db.select({ value: count() }).from(classificationCandidates);
    const [row] = await (filter?.status === undefined
      ? query
      : query.where(eq(classificationCandidates.status, filter.status)));
    return Number(row?.value ?? 0);
  }

  async getClassificationCandidate(id: string): Promise<ClassificationCandidate | undefined> {
    const [row] = await db
      .select()
      .from(classificationCandidates)
      .where(eq(classificationCandidates.id, id))
      .limit(1);
    return row;
  }

  async updateClassificationCandidate(
    id: string,
    patch: Partial<Omit<InsertClassificationCandidate, "id" | "dedupeKey">>
  ): Promise<ClassificationCandidate | undefined> {
    const values = stripUndefined(patch);
    if (Object.keys(values).length === 0) return this.getClassificationCandidate(id);
    const [row] = await db
      .update(classificationCandidates)
      .set(values)
      .where(eq(classificationCandidates.id, id))
      .returning();
    return row;
  }

  async deleteClassificationCandidates(status?: string): Promise<number> {
    const result = await db
      .delete(classificationCandidates)
      .where(status === undefined ? undefined : eq(classificationCandidates.status, status));
    return affectedRows(result);
  }

  async getClassificationCacheEntry(id: string): Promise<ClassificationCacheRow | undefined> {
    const [row] = await db
      .select()
      .from(classificationCache)
      .where(eq(classificationCache.id, id))
      .limit(1);
    return row;
  }

  async putClassificationCacheEntry(row: ClassificationCacheRow): Promise<void> {
    await db
      .insert(classificationCache)
      .values(row)
      .onConflictDoUpdate({
        target: classificationCache.id,
        set: { verdict: row.verdict, storedAt: row.storedAt },
      });
  }

  async pruneClassificationCache(olderThan: Date, maxRows: number): Promise<number> {
    const expired = await db
      .delete(classificationCache)
      .where(lt(classificationCache.storedAt, olderThan));
    let removed = affectedRows(expired);
    // The row just past the limit marks the cut: it and every row after it in (storedAt, id)
    // order go, so rows sharing the cut's millisecond but inside the limit stay
    const [cut] = await db
      .select({ id: classificationCache.id, storedAt: classificationCache.storedAt })
      .from(classificationCache)
      .orderBy(desc(classificationCache.storedAt), desc(classificationCache.id))
      .limit(1)
      .offset(maxRows);
    if (cut) {
      const surplus = await db
        .delete(classificationCache)
        .where(
          or(
            lt(classificationCache.storedAt, cut.storedAt),
            and(eq(classificationCache.storedAt, cut.storedAt), lte(classificationCache.id, cut.id))
          )
        );
      removed += affectedRows(surplus);
    }
    return removed;
  }

  async countClassificationCache(): Promise<number> {
    const [row] = await db.select({ value: count() }).from(classificationCache);
    return Number(row?.value ?? 0);
  }

  async clearClassificationCache(): Promise<number> {
    return affectedRows(await db.delete(classificationCache));
  }

  // Integration API key methods
  async getApiKeys(userId: string): Promise<ApiKeyPublic[]> {
    return db
      .select({
        id: apiKeys.id,
        userId: apiKeys.userId,
        name: apiKeys.name,
        prefix: apiKeys.prefix,
        createdAt: apiKeys.createdAt,
        lastUsedAt: apiKeys.lastUsedAt,
        scope: apiKeys.scope,
        expiresAt: apiKeys.expiresAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.userId, userId))
      .orderBy(desc(apiKeys.createdAt));
  }

  async addApiKey(key: NewApiKeyInput, maxKeys: number): Promise<ApiKeyPublic> {
    return transactionalOps.addApiKey(key, maxKeys);
  }

  async getApiKeyByHash(keyHash: string): Promise<ApiKey | undefined> {
    const [key] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));
    return key ?? undefined;
  }

  async touchApiKey(id: string): Promise<void> {
    // Throttled in SQL (one write per interval per key) instead of one write
    // per request; the same statement works on both dialects.
    const now = Date.now();
    await db
      .update(apiKeys)
      .set({ lastUsedAt: new Date(now) })
      .where(
        and(
          eq(apiKeys.id, id),
          or(
            isNull(apiKeys.lastUsedAt),
            lt(apiKeys.lastUsedAt, new Date(now - API_KEY_TOUCH_INTERVAL_MS))
          )
        )
      );
  }

  async removeApiKey(id: string, userId: string): Promise<boolean> {
    const result = await db
      .delete(apiKeys)
      .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, userId)));
    return affectedRows(result) > 0;
  }

  async getWebhookSubscriptions(userId: string): Promise<WebhookSubscription[]> {
    return db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.userId, userId))
      .orderBy(asc(webhookSubscriptions.createdAt));
  }

  async getWebhookSubscription(
    id: string,
    userId: string
  ): Promise<WebhookSubscription | undefined> {
    const [row] = await db
      .select()
      .from(webhookSubscriptions)
      .where(and(eq(webhookSubscriptions.id, id), eq(webhookSubscriptions.userId, userId)));
    return row ?? undefined;
  }

  async getEnabledWebhookSubscriptions(): Promise<WebhookSubscription[]> {
    return db.select().from(webhookSubscriptions).where(eq(webhookSubscriptions.enabled, true));
  }

  async addWebhookSubscription(input: NewWebhookSubscriptionInput): Promise<WebhookSubscription> {
    const rows = await db
      .insert(webhookSubscriptions)
      .values({ id: randomUUID(), ...input, enabled: input.enabled ?? true })
      .returning();
    return firstOrThrow(rows);
  }

  async updateWebhookSubscription(
    id: string,
    userId: string,
    patch: UpdateWebhookSubscriptionInput
  ): Promise<WebhookSubscription | undefined> {
    const rows = await db
      .update(webhookSubscriptions)
      .set({ ...stripUndefined(patch), updatedAt: new Date() })
      .where(and(eq(webhookSubscriptions.id, id), eq(webhookSubscriptions.userId, userId)))
      .returning();
    return rows[0] ?? undefined;
  }

  async removeWebhookSubscription(id: string, userId: string): Promise<boolean> {
    const result = await db
      .delete(webhookSubscriptions)
      .where(and(eq(webhookSubscriptions.id, id), eq(webhookSubscriptions.userId, userId)));
    return affectedRows(result) > 0;
  }

  async addWebhookDelivery(input: NewWebhookDeliveryInput): Promise<WebhookDelivery> {
    const rows = await db
      .insert(webhookDeliveries)
      // createdAt set here: the column default only has second resolution, which ties
      // attempts of one event and breaks "newest first".
      .values({ id: randomUUID(), ...input, createdAt: new Date() })
      .returning();
    return firstOrThrow(rows);
  }

  async getWebhookDeliveries(subscriptionId: string, limit: number): Promise<WebhookDelivery[]> {
    return db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.subscriptionId, subscriptionId))
      .orderBy(desc(webhookDeliveries.createdAt))
      .limit(limit);
  }

  async pruneWebhookDeliveries(keepPerSubscription: number): Promise<number> {
    const subs = await db.select({ id: webhookSubscriptions.id }).from(webhookSubscriptions);
    let removed = 0;
    for (const { id } of subs) {
      const stale = await db
        .select({ id: webhookDeliveries.id })
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.subscriptionId, id))
        .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
        .offset(keepPerSubscription)
        .limit(1_000_000);
      if (stale.length === 0) continue;
      const result = await db.delete(webhookDeliveries).where(
        inArray(
          webhookDeliveries.id,
          stale.map((r) => r.id)
        )
      );
      removed += affectedRows(result);
    }
    return removed;
  }

  async getIntegrationRequest(
    userId: string,
    externalRequestId: string,
    provider: IntegrationRequestProvider = "seerrng"
  ): Promise<IntegrationRequest | undefined> {
    const [row] = await db
      .select()
      .from(integrationRequests)
      .where(
        and(
          eq(integrationRequests.userId, userId),
          eq(integrationRequests.provider, provider),
          eq(integrationRequests.externalRequestId, externalRequestId)
        )
      );
    return row ?? undefined;
  }

  async addIntegrationRequest(
    request: NewIntegrationRequest
  ): Promise<{ request: IntegrationRequest; created: boolean }> {
    const provider = request.provider ?? "seerrng";
    // The unique (user, provider, external id) index makes a concurrent replay
    // insert nothing, and the loser reads the winner's row.
    const inserted = await db
      .insert(integrationRequests)
      .values({ ...request, provider, id: randomUUID() })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) return { request: inserted[0], created: true };
    const existing = await this.getIntegrationRequest(
      request.userId,
      request.externalRequestId,
      provider
    );
    if (!existing) throw new Error("Integration request insert conflicted but no row exists");
    return { request: existing, created: false };
  }

  async getIntegrationRequestByGameId(
    userId: string,
    gameId: string,
    provider: IntegrationRequestProvider = "seerrng"
  ): Promise<IntegrationRequest | undefined> {
    const [row] = await db
      .select()
      .from(integrationRequests)
      .where(
        and(
          eq(integrationRequests.userId, userId),
          eq(integrationRequests.provider, provider),
          eq(integrationRequests.gameId, gameId)
        )
      )
      // A live holder wins over a cancelled one: the unique index allows both on one game.
      .orderBy(sql`case when ${integrationRequests.status} = 'cancelled' then 1 else 0 end`)
      .limit(1);
    return row ?? undefined;
  }

  async getIntegrationRequests(
    userId: string,
    provider: IntegrationRequestProvider = "seerrng"
  ): Promise<IntegrationRequest[]> {
    return db
      .select()
      .from(integrationRequests)
      .where(
        and(eq(integrationRequests.userId, userId), eq(integrationRequests.provider, provider))
      );
  }

  async updateIntegrationRequest(
    userId: string,
    externalRequestId: string,
    updates: IntegrationRequestUpdate,
    provider: IntegrationRequestProvider = "seerrng"
  ): Promise<IntegrationRequest | undefined> {
    const [row] = await db
      .update(integrationRequests)
      .set({ ...stripUndefined(updates), updatedAt: new Date() })
      .where(
        and(
          eq(integrationRequests.userId, userId),
          eq(integrationRequests.provider, provider),
          eq(integrationRequests.externalRequestId, externalRequestId)
        )
      )
      .returning();
    return row ?? undefined;
  }
}

export const storage = new DatabaseStorage();

/** Whether a sync-sourced status change must leave the game alone. */
function isSyncBlocked(game: Game, allowWanted?: boolean): boolean {
  if (game.status === "downloading") return true;
  if (game.status === "wanted" && !allowWanted) return true;
  return isUserCuratedGameStatus(game.status) && game.statusSyncSource === null;
}
