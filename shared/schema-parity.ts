/**
 * Compile-time proof that the SQLite and Postgres schemas are interchangeable.
 *
 * shared/schema.ts is the single source of types for the codebase;
 * shared/schema.pg.ts is a runtime-only mirror. server/db/tables.ts casts
 * between the two, and that cast is sound only while every table infers the
 * same row and insert shapes on both sides.
 *
 * These assertions are checked by `npm run check` (tsc) and cost nothing at
 * runtime. Adding a column to one schema and not the other breaks the build
 * here, which is the point -- parallel schema files drift silently otherwise.
 *
 * Column NAMES, nullability and defaults are not visible to these type-level
 * checks; shared/__tests__/schema-parity.test.ts covers that at runtime.
 *
 * The assertions are exported purely to satisfy noUnusedLocals: each one exists
 * to be checked by the compiler, never to be referenced.
 */
import type * as sqliteSchema from "./schema.js";
import type * as pgSchema from "./schema.pg.js";

/**
 * Invariant type equality. The two-function-signature trick is the standard way
 * to get TypeScript to compare types nominally rather than with assignability,
 * so a widened or optional field is caught instead of being silently accepted.
 */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

export type _SelectUsers = Expect<
  Equal<typeof sqliteSchema.users.$inferSelect, typeof pgSchema.users.$inferSelect>
>;
export type _InsertUsers = Expect<
  Equal<typeof sqliteSchema.users.$inferInsert, typeof pgSchema.users.$inferInsert>
>;
export type _SelectPathMappings = Expect<
  Equal<typeof sqliteSchema.pathMappings.$inferSelect, typeof pgSchema.pathMappings.$inferSelect>
>;
export type _InsertPathMappings = Expect<
  Equal<typeof sqliteSchema.pathMappings.$inferInsert, typeof pgSchema.pathMappings.$inferInsert>
>;
export type _SelectPlatformMappings = Expect<
  Equal<
    typeof sqliteSchema.platformMappings.$inferSelect,
    typeof pgSchema.platformMappings.$inferSelect
  >
>;
export type _InsertPlatformMappings = Expect<
  Equal<
    typeof sqliteSchema.platformMappings.$inferInsert,
    typeof pgSchema.platformMappings.$inferInsert
  >
>;
export type _SelectUserSettings = Expect<
  Equal<typeof sqliteSchema.userSettings.$inferSelect, typeof pgSchema.userSettings.$inferSelect>
>;
export type _InsertUserSettings = Expect<
  Equal<typeof sqliteSchema.userSettings.$inferInsert, typeof pgSchema.userSettings.$inferInsert>
>;
export type _SelectSystemConfig = Expect<
  Equal<typeof sqliteSchema.systemConfig.$inferSelect, typeof pgSchema.systemConfig.$inferSelect>
>;
export type _InsertSystemConfig = Expect<
  Equal<typeof sqliteSchema.systemConfig.$inferInsert, typeof pgSchema.systemConfig.$inferInsert>
>;
export type _SelectGames = Expect<
  Equal<typeof sqliteSchema.games.$inferSelect, typeof pgSchema.games.$inferSelect>
>;
export type _InsertGames = Expect<
  Equal<typeof sqliteSchema.games.$inferInsert, typeof pgSchema.games.$inferInsert>
>;
export type _SelectIndexers = Expect<
  Equal<typeof sqliteSchema.indexers.$inferSelect, typeof pgSchema.indexers.$inferSelect>
>;
export type _InsertIndexers = Expect<
  Equal<typeof sqliteSchema.indexers.$inferInsert, typeof pgSchema.indexers.$inferInsert>
>;
export type _SelectDownloaders = Expect<
  Equal<typeof sqliteSchema.downloaders.$inferSelect, typeof pgSchema.downloaders.$inferSelect>
>;
export type _InsertDownloaders = Expect<
  Equal<typeof sqliteSchema.downloaders.$inferInsert, typeof pgSchema.downloaders.$inferInsert>
>;
export type _SelectGameDownloads = Expect<
  Equal<typeof sqliteSchema.gameDownloads.$inferSelect, typeof pgSchema.gameDownloads.$inferSelect>
>;
export type _InsertGameDownloads = Expect<
  Equal<typeof sqliteSchema.gameDownloads.$inferInsert, typeof pgSchema.gameDownloads.$inferInsert>
>;
export type _SelectXrelNotifiedReleases = Expect<
  Equal<
    typeof sqliteSchema.xrelNotifiedReleases.$inferSelect,
    typeof pgSchema.xrelNotifiedReleases.$inferSelect
  >
>;
export type _InsertXrelNotifiedReleases = Expect<
  Equal<
    typeof sqliteSchema.xrelNotifiedReleases.$inferInsert,
    typeof pgSchema.xrelNotifiedReleases.$inferInsert
  >
>;
export type _SelectReleaseBlacklist = Expect<
  Equal<
    typeof sqliteSchema.releaseBlacklist.$inferSelect,
    typeof pgSchema.releaseBlacklist.$inferSelect
  >
>;
export type _InsertReleaseBlacklist = Expect<
  Equal<
    typeof sqliteSchema.releaseBlacklist.$inferInsert,
    typeof pgSchema.releaseBlacklist.$inferInsert
  >
>;
export type _SelectAiAutoDownloadHolds = Expect<
  Equal<
    typeof sqliteSchema.aiAutoDownloadHolds.$inferSelect,
    typeof pgSchema.aiAutoDownloadHolds.$inferSelect
  >
>;
export type _InsertAiAutoDownloadHolds = Expect<
  Equal<
    typeof sqliteSchema.aiAutoDownloadHolds.$inferInsert,
    typeof pgSchema.aiAutoDownloadHolds.$inferInsert
  >
>;
export type _SelectReleaseProfiles = Expect<
  Equal<
    typeof sqliteSchema.releaseProfiles.$inferSelect,
    typeof pgSchema.releaseProfiles.$inferSelect
  >
>;
export type _InsertReleaseProfiles = Expect<
  Equal<
    typeof sqliteSchema.releaseProfiles.$inferInsert,
    typeof pgSchema.releaseProfiles.$inferInsert
  >
>;
export type _SelectCustomFormats = Expect<
  Equal<typeof sqliteSchema.customFormats.$inferSelect, typeof pgSchema.customFormats.$inferSelect>
>;
export type _InsertCustomFormats = Expect<
  Equal<typeof sqliteSchema.customFormats.$inferInsert, typeof pgSchema.customFormats.$inferInsert>
>;
export type _SelectNotifications = Expect<
  Equal<typeof sqliteSchema.notifications.$inferSelect, typeof pgSchema.notifications.$inferSelect>
>;
export type _InsertNotifications = Expect<
  Equal<typeof sqliteSchema.notifications.$inferInsert, typeof pgSchema.notifications.$inferInsert>
>;
export type _SelectRssFeeds = Expect<
  Equal<typeof sqliteSchema.rssFeeds.$inferSelect, typeof pgSchema.rssFeeds.$inferSelect>
>;
export type _InsertRssFeeds = Expect<
  Equal<typeof sqliteSchema.rssFeeds.$inferInsert, typeof pgSchema.rssFeeds.$inferInsert>
>;
export type _SelectRssFeedItems = Expect<
  Equal<typeof sqliteSchema.rssFeedItems.$inferSelect, typeof pgSchema.rssFeedItems.$inferSelect>
>;
export type _InsertRssFeedItems = Expect<
  Equal<typeof sqliteSchema.rssFeedItems.$inferInsert, typeof pgSchema.rssFeedItems.$inferInsert>
>;
export type _SelectImportTasks = Expect<
  Equal<typeof sqliteSchema.importTasks.$inferSelect, typeof pgSchema.importTasks.$inferSelect>
>;
export type _InsertImportTasks = Expect<
  Equal<typeof sqliteSchema.importTasks.$inferInsert, typeof pgSchema.importTasks.$inferInsert>
>;
export type _SelectImportTaskItems = Expect<
  Equal<
    typeof sqliteSchema.importTaskItems.$inferSelect,
    typeof pgSchema.importTaskItems.$inferSelect
  >
>;
export type _InsertImportTaskItems = Expect<
  Equal<
    typeof sqliteSchema.importTaskItems.$inferInsert,
    typeof pgSchema.importTaskItems.$inferInsert
  >
>;
export type _SelectGameFiles = Expect<
  Equal<typeof sqliteSchema.gameFiles.$inferSelect, typeof pgSchema.gameFiles.$inferSelect>
>;
export type _InsertGameFiles = Expect<
  Equal<typeof sqliteSchema.gameFiles.$inferInsert, typeof pgSchema.gameFiles.$inferInsert>
>;
export type _SelectCollections = Expect<
  Equal<typeof sqliteSchema.collections.$inferSelect, typeof pgSchema.collections.$inferSelect>
>;
export type _InsertCollections = Expect<
  Equal<typeof sqliteSchema.collections.$inferInsert, typeof pgSchema.collections.$inferInsert>
>;
export type _SelectCollectionGames = Expect<
  Equal<
    typeof sqliteSchema.collectionGames.$inferSelect,
    typeof pgSchema.collectionGames.$inferSelect
  >
>;
export type _InsertCollectionGames = Expect<
  Equal<
    typeof sqliteSchema.collectionGames.$inferInsert,
    typeof pgSchema.collectionGames.$inferInsert
  >
>;
export type _SelectGameJournalEntries = Expect<
  Equal<
    typeof sqliteSchema.gameJournalEntries.$inferSelect,
    typeof pgSchema.gameJournalEntries.$inferSelect
  >
>;
export type _InsertGameJournalEntries = Expect<
  Equal<
    typeof sqliteSchema.gameJournalEntries.$inferInsert,
    typeof pgSchema.gameJournalEntries.$inferInsert
  >
>;
export type _SelectGamePlaySessions = Expect<
  Equal<
    typeof sqliteSchema.gamePlaySessions.$inferSelect,
    typeof pgSchema.gamePlaySessions.$inferSelect
  >
>;
export type _InsertGamePlaySessions = Expect<
  Equal<
    typeof sqliteSchema.gamePlaySessions.$inferInsert,
    typeof pgSchema.gamePlaySessions.$inferInsert
  >
>;
export type _SelectGameStatusEvents = Expect<
  Equal<
    typeof sqliteSchema.gameStatusEvents.$inferSelect,
    typeof pgSchema.gameStatusEvents.$inferSelect
  >
>;
export type _InsertGameStatusEvents = Expect<
  Equal<
    typeof sqliteSchema.gameStatusEvents.$inferInsert,
    typeof pgSchema.gameStatusEvents.$inferInsert
  >
>;
export type _SelectQuests = Expect<
  Equal<typeof sqliteSchema.quests.$inferSelect, typeof pgSchema.quests.$inferSelect>
>;
export type _InsertQuests = Expect<
  Equal<typeof sqliteSchema.quests.$inferInsert, typeof pgSchema.quests.$inferInsert>
>;
export type _SelectGameAchievementProgress = Expect<
  Equal<
    typeof sqliteSchema.gameAchievementProgress.$inferSelect,
    typeof pgSchema.gameAchievementProgress.$inferSelect
  >
>;
export type _InsertGameAchievementProgress = Expect<
  Equal<
    typeof sqliteSchema.gameAchievementProgress.$inferInsert,
    typeof pgSchema.gameAchievementProgress.$inferInsert
  >
>;
export type _SelectGameSoundtrackTracks = Expect<
  Equal<
    typeof sqliteSchema.gameSoundtrackTracks.$inferSelect,
    typeof pgSchema.gameSoundtrackTracks.$inferSelect
  >
>;
export type _InsertGameSoundtrackTracks = Expect<
  Equal<
    typeof sqliteSchema.gameSoundtrackTracks.$inferInsert,
    typeof pgSchema.gameSoundtrackTracks.$inferInsert
  >
>;
export type _SelectDdlJobs = Expect<
  Equal<typeof sqliteSchema.ddlJobs.$inferSelect, typeof pgSchema.ddlJobs.$inferSelect>
>;
export type _InsertDdlJobs = Expect<
  Equal<typeof sqliteSchema.ddlJobs.$inferInsert, typeof pgSchema.ddlJobs.$inferInsert>
>;
export type _SelectFileIntegrity = Expect<
  Equal<typeof sqliteSchema.fileIntegrity.$inferSelect, typeof pgSchema.fileIntegrity.$inferSelect>
>;
export type _InsertFileIntegrity = Expect<
  Equal<typeof sqliteSchema.fileIntegrity.$inferInsert, typeof pgSchema.fileIntegrity.$inferInsert>
>;
export type _SelectDdlHosterUsage = Expect<
  Equal<
    typeof sqliteSchema.ddlHosterUsage.$inferSelect,
    typeof pgSchema.ddlHosterUsage.$inferSelect
  >
>;
export type _InsertDdlHosterUsage = Expect<
  Equal<
    typeof sqliteSchema.ddlHosterUsage.$inferInsert,
    typeof pgSchema.ddlHosterUsage.$inferInsert
  >
>;
export type _SelectHardwareProfiles = Expect<
  Equal<
    typeof sqliteSchema.hardwareProfiles.$inferSelect,
    typeof pgSchema.hardwareProfiles.$inferSelect
  >
>;
export type _InsertHardwareProfiles = Expect<
  Equal<
    typeof sqliteSchema.hardwareProfiles.$inferInsert,
    typeof pgSchema.hardwareProfiles.$inferInsert
  >
>;
export type _SelectPlannedSessions = Expect<
  Equal<
    typeof sqliteSchema.plannedSessions.$inferSelect,
    typeof pgSchema.plannedSessions.$inferSelect
  >
>;
export type _InsertPlannedSessions = Expect<
  Equal<
    typeof sqliteSchema.plannedSessions.$inferInsert,
    typeof pgSchema.plannedSessions.$inferInsert
  >
>;
export type _SelectWebhookSubscriptions = Expect<
  Equal<
    typeof sqliteSchema.webhookSubscriptions.$inferSelect,
    typeof pgSchema.webhookSubscriptions.$inferSelect
  >
>;
export type _InsertWebhookSubscriptions = Expect<
  Equal<
    typeof sqliteSchema.webhookSubscriptions.$inferInsert,
    typeof pgSchema.webhookSubscriptions.$inferInsert
  >
>;
export type _SelectWebhookDeliveries = Expect<
  Equal<
    typeof sqliteSchema.webhookDeliveries.$inferSelect,
    typeof pgSchema.webhookDeliveries.$inferSelect
  >
>;
export type _InsertWebhookDeliveries = Expect<
  Equal<
    typeof sqliteSchema.webhookDeliveries.$inferInsert,
    typeof pgSchema.webhookDeliveries.$inferInsert
  >
>;
export type _SelectGameMilestones = Expect<
  Equal<
    typeof sqliteSchema.gameMilestones.$inferSelect,
    typeof pgSchema.gameMilestones.$inferSelect
  >
>;
export type _InsertGameMilestones = Expect<
  Equal<
    typeof sqliteSchema.gameMilestones.$inferInsert,
    typeof pgSchema.gameMilestones.$inferInsert
  >
>;
export type _SelectGameScreenshots = Expect<
  Equal<
    typeof sqliteSchema.gameScreenshots.$inferSelect,
    typeof pgSchema.gameScreenshots.$inferSelect
  >
>;
export type _InsertGameScreenshots = Expect<
  Equal<
    typeof sqliteSchema.gameScreenshots.$inferInsert,
    typeof pgSchema.gameScreenshots.$inferInsert
  >
>;
export type _SelectGameManuals = Expect<
  Equal<typeof sqliteSchema.gameManuals.$inferSelect, typeof pgSchema.gameManuals.$inferSelect>
>;
export type _InsertGameManuals = Expect<
  Equal<typeof sqliteSchema.gameManuals.$inferInsert, typeof pgSchema.gameManuals.$inferInsert>
>;
export type _SelectGameNotes = Expect<
  Equal<typeof sqliteSchema.gameNotes.$inferSelect, typeof pgSchema.gameNotes.$inferSelect>
>;
export type _InsertGameNotes = Expect<
  Equal<typeof sqliteSchema.gameNotes.$inferInsert, typeof pgSchema.gameNotes.$inferInsert>
>;
export type _SelectRootFolders = Expect<
  Equal<typeof sqliteSchema.rootFolders.$inferSelect, typeof pgSchema.rootFolders.$inferSelect>
>;
export type _InsertRootFolders = Expect<
  Equal<typeof sqliteSchema.rootFolders.$inferInsert, typeof pgSchema.rootFolders.$inferInsert>
>;
export type _SelectLibraryScanIgnored = Expect<
  Equal<
    typeof sqliteSchema.libraryScanIgnored.$inferSelect,
    typeof pgSchema.libraryScanIgnored.$inferSelect
  >
>;
export type _InsertLibraryScanIgnored = Expect<
  Equal<
    typeof sqliteSchema.libraryScanIgnored.$inferInsert,
    typeof pgSchema.libraryScanIgnored.$inferInsert
  >
>;
export type _SelectClassificationCandidates = Expect<
  Equal<
    typeof sqliteSchema.classificationCandidates.$inferSelect,
    typeof pgSchema.classificationCandidates.$inferSelect
  >
>;
export type _InsertClassificationCandidates = Expect<
  Equal<
    typeof sqliteSchema.classificationCandidates.$inferInsert,
    typeof pgSchema.classificationCandidates.$inferInsert
  >
>;
export type _SelectClassificationCache = Expect<
  Equal<
    typeof sqliteSchema.classificationCache.$inferSelect,
    typeof pgSchema.classificationCache.$inferSelect
  >
>;
export type _InsertClassificationCache = Expect<
  Equal<
    typeof sqliteSchema.classificationCache.$inferInsert,
    typeof pgSchema.classificationCache.$inferInsert
  >
>;
export type _SelectIntegrationRequests = Expect<
  Equal<
    typeof sqliteSchema.integrationRequests.$inferSelect,
    typeof pgSchema.integrationRequests.$inferSelect
  >
>;
export type _InsertIntegrationRequests = Expect<
  Equal<
    typeof sqliteSchema.integrationRequests.$inferInsert,
    typeof pgSchema.integrationRequests.$inferInsert
  >
>;
export type _SelectApiKeys = Expect<
  Equal<typeof sqliteSchema.apiKeys.$inferSelect, typeof pgSchema.apiKeys.$inferSelect>
>;
export type _InsertApiKeys = Expect<
  Equal<typeof sqliteSchema.apiKeys.$inferInsert, typeof pgSchema.apiKeys.$inferInsert>
>;

export type _SelectDownloadEvents = Expect<
  Equal<
    typeof sqliteSchema.downloadEvents.$inferSelect,
    typeof pgSchema.downloadEvents.$inferSelect
  >
>;
export type _InsertDownloadEvents = Expect<
  Equal<
    typeof sqliteSchema.downloadEvents.$inferInsert,
    typeof pgSchema.downloadEvents.$inferInsert
  >
>;
