import { randomUUID } from "crypto";
import {
  applyDeliveredStatus,
  applyFailureStatus,
  hasMainReleaseInFlight,
  recordDeliveredVersion,
  readLinkOnlyMode,
  replayAfterMainFailure,
} from "./main-release-gate.js";
import { storage } from "./storage.js";
import { normalizeDownloadHash } from "./download-hash.js";
import { igdbClient, IGDB_EARLY_ACCESS_STATUS, toAgeRatingLabels } from "./igdb.js";
import { igdbLogger } from "./logger.js";
import { notifyUser } from "./socket.js";
import { resolvePrefs } from "./notification-prefs.js";
import { DownloaderManager } from "./downloaders.js";
import { resolveRemoteImportPath } from "./downloaders/utils.js";
import { torznabClient } from "./torznab.js";
import { newznabClient } from "./newznab.js";
import {
  searchAllIndexers,
  filterBlacklistedReleases,
  filterByReleaseNameBlacklist,
  type SearchItem,
} from "./search.js";
import { config } from "./config.js";
import { pipelineHoldReason, type HoldOptions } from "./classification/hold.js";
import { autoShareVerifiedLabels } from "./classification/share.js";
import { typesafeClient, type ReleaseType } from "./typesafe.js";
import { xrelClient, DEFAULT_XREL_BASE } from "./xrel.js";
import { steamService } from "./steam.js";
import { runScheduledSteamPlaytimeSync } from "./steam-playtime.js";
import { runScheduledSteamAchievementsSync } from "./steam-achievements.js";
import { runScheduledRommSync } from "./romm-sync.js";
import { runScheduledOwnershipSync } from "./library-ownership.js";
import { runScheduledLibraryRescan, LIBRARY_RESCAN_TICK_MS } from "./library-rescan.js";
import {
  runIntegrityCheck,
  runScheduledIntegrityCheck,
  INTEGRITY_TICK_MS,
} from "./integrity-checker.js";
import { appriseClient } from "./apprise.js";
import { emitWebhookEvent, purgeWebhookDeliveries } from "./webhooks.js";
import { refreshStaleLinuxCompat } from "./linux-compat.js";
import { refreshStaleRequirements } from "./system-requirements.js";
import { backfillSteamAppIds } from "./steam-id-backfill.js";
import { isLinuxAutoSearchPolicy, shouldSkipForLinux } from "../shared/linux-support.js";
import { importManager } from "./services/index.js";
import {
  downloadRulesSchema,
  DEFAULT_NOTIFICATION_PREFERENCES,
  isUserCuratedGameStatus,
  type Downloader,
  type DownloadStatus,
  type Game,
  type GameDownload,
  type InsertNotification,
  type NotificationEvent,
  type NotificationPreferences,
  resolveUpgradePolicy,
  OWNED_GAME_STATUSES,
} from "../shared/schema.js";
import { categorizeDownload } from "../shared/download-categorizer.js";
import {
  compareVersions,
  extractVersionFromReleaseName,
  isReleasePossiblyNewer,
} from "../shared/version-utils.js";
import { decideUpgrade, type UpgradeDecision } from "../shared/upgrade-decision.js";
import { rssService } from "./rss.js";
import { checkSessionReminders } from "./session-reminders.js";
import { registerTask, startTaskScheduler, type TaskDefinition } from "./task-registry.js";
import {
  activePreferredGroupFormat,
  isAutoEligible,
  isResultEligible,
  trustFor,
  loadScoringConfig,
  type ScoringConfig,
} from "./release-scoring-service.js";
import {
  getXrelPredb,
  INTERACTIVE_LOOKUP_TIMEOUT_MS,
  xrelEnabledFor,
  xrelTypesFor,
  type XrelPredbTypes,
} from "./xrel-predb.js";
import {
  compareEvaluatedReleases,
  evaluateReleases,
  type ReleaseEvaluation,
  type XrelPredbEntry,
} from "../shared/release-scoring.js";
import {
  releaseMatchesGame,
  strictMatchTitle,
  normalizeTitle,
  cleanReleaseName,
  parseJsonStringArray,
  parseReleaseMetadata,
  matchesPlatformFilter,
  resolveGamePlatformPreference,
} from "../shared/title-utils.js";

const DELAY_THRESHOLD_DAYS = 7;
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DOWNLOAD_CHECK_INTERVAL_MS = 60 * 1000; // 1 minute

// Track consecutive "not found" counts per download to avoid prematurely marking
// downloads as owned during the brief SABnzbd queue→history transition window.
const downloadMissCount = new Map<string, number>();
const DOWNLOAD_MISS_THRESHOLD = 3;

// Track consecutive unresolved tag-resolution attempts per download
// so an async qBittorrent add that never resolves doesn't stay
// "downloading" forever.
const downloadTagMissCount = new Map<string, number>();
const ASYNC_TAG_RESOLVE_THRESHOLD = 3;

// When a torrent client first reported an error for a download. Torrent errors are
// often transient (a tracker message in rTorrent, Transmission's errorString, a
// qBittorrent missingFiles while a disk remounts), so the download keeps being
// tracked until the error has lasted this long. Usenet failures are final.
const downloadErrorSince = new Map<string, number>();
const TORRENT_ERROR_GRACE_MS = 30 * 60 * 1000;

// Last state the client reported for each tracked download. When a download
// vanishes, this tells "removed right after finishing" (clients that purge
// completed jobs) apart from "removed mid-download".
const lastSeenRemote = new Map<string, { progress: number; status: DownloadStatus["status"] }>();
const PROBABLY_FINISHED_PROGRESS = 90;
// "unpacking" and "repairing" are deliberately absent: they also cover phases that start early
// (qBittorrent/Deluge "moving", NZBGet par-check), so only the progress threshold can say
// the job was nearly done. A job that vanishes mid-phase at low progress is a failure.
const PROBABLY_FINISHED_STATUSES = new Set<DownloadStatus["status"]>(["completed", "seeding"]);

/**
 * Whether a download's progress leaves the game's status alone. Statuses the user chose always
 * do. So does "owned": a manual or wanted-game grab sets the game to "downloading" itself, so a
 * game still owned while one of its downloads runs is being upgraded (the "auto" upgrade
 * policy) and keeps its working install, whatever becomes of the download.
 */
function keepsStatusDuringDownloads(status: string | null | undefined): boolean {
  return status === "owned" || isUserCuratedGameStatus(status);
}

const ACTIVE_DOWNLOAD_STATUSES = new Set([
  "downloading",
  "paused",
  "repairing",
  "unpacking",
  "completed_pending_import",
]);

// Download statuses that mean the release itself didn't work out; auto-search
// won't grab the same release again for that game.
const FAILED_DOWNLOAD_STATUSES = new Set(["failed", "error"]);

let downloadStatusCheckRunning = false;

/** Clears the in-memory per-download tracking. Test isolation only. */
export function resetDownloadStatusTracking(): void {
  for (const tracked of [
    downloadMissCount,
    downloadTagMissCount,
    downloadErrorSince,
    lastSeenRemote,
  ]) {
    tracked.clear();
  }
  downloadStatusCheckRunning = false;
  lastFailedRecoveryAt = 0;
}
const AUTO_SEARCH_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const ROMM_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const STEAM_SYNC_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1 hour (per-user interval gates actual sync)
const STEAM_PLAYTIME_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const STEAM_ACHIEVEMENTS_SYNC_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const XREL_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours (xREL search rate limit: 2/5s)
const CLIENT_VERSION_LOG_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const RSS_REFRESH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
// Every status where the user already has the game, so update/pack searches
// keep running while it's being played or shelved too.
const OWNED_STATUSES = OWNED_GAME_STATUSES;

const GAME_UPDATE_TITLE_TO_EVENT: Record<string, NotificationEvent> = {
  "Game Released": "gameReleased",
  "Game Delayed": "gameDelayed",
};

type DownloadSortBy = "score" | "seeders" | "date" | "size" | "priority";

export interface AutoSearchRules {
  minSeeders: number;
  sortBy: DownloadSortBy;
  visibleCategoriesSet: Set<string>;
}

export interface AutoSearchCategorizedItems {
  mainItems: SearchItem[];
  updateItems: SearchItem[];
  packsItems: SearchItem[];
}

// AI release-type classifications that mean "this probably isn't the full game" --
// auto-download should hold and let a human look, rather than silently grab something
// the numeric filters (seeders/platform/group) let through by accident.
const AI_AUTO_DOWNLOAD_BLOCK_TYPES = new Set<ReleaseType>([
  "dlc",
  "update",
  "crack_only",
  "demo",
  "soundtrack",
  "other",
]);
const AI_AUTO_DOWNLOAD_TYPE_CONFIDENCE_THRESHOLD = 0.6;
const AI_AUTO_DOWNLOAD_LEGITIMACY_THRESHOLD = 0.5;

/**
 * Best-effort AI sanity check on the single release an auto-download is about to send
 * to a downloader unattended. Returns a human-readable reason to hold it back for
 * manual review, or null when TypeSafe isn't configured, the call fails/times out, or
 * the release looks fine -- auto-download always proceeds in those cases (fail-open,
 * matching the rest of the TypeSafe integration).
 */
export async function getAiAutoDownloadHoldReason(
  item: Pick<SearchItem, "title" | "size">,
  platform: string | null,
  gameTitle?: string,
  options: HoldOptions = {}
): Promise<string | null> {
  // `cloud` (the legacy mode) keeps the Jev-only check below untouched
  if (config.classification.mode !== "cloud") {
    return pipelineHoldReason(item, platform, gameTitle, options);
  }
  let analysis: Awaited<ReturnType<typeof typesafeClient.analyzeRelease>>;
  try {
    if (!(await typesafeClient.isConfigured())) return null;
    analysis = await typesafeClient.analyzeRelease({
      releaseName: item.title,
      sizeBytes: item.size,
      platform: platform ?? undefined,
    });
  } catch (error) {
    // isConfigured()/analyzeRelease() aren't expected to throw (analyzeRelease already
    // catches its own network errors), but a storage/credential-decrypt failure could --
    // fail open here too rather than letting it abort the whole game's auto-search cycle.
    igdbLogger.warn(
      { error, title: item.title },
      "TypeSafe auto-download check failed, proceeding without it"
    );
    return null;
  }
  if (!analysis) return null;

  if (
    analysis.releaseType &&
    AI_AUTO_DOWNLOAD_BLOCK_TYPES.has(analysis.releaseType) &&
    !(options.allowPatch && analysis.releaseType === "update") &&
    (analysis.releaseTypeConfidence ?? 0) >= AI_AUTO_DOWNLOAD_TYPE_CONFIDENCE_THRESHOLD
  ) {
    return `AI classified this release as "${analysis.releaseType}" rather than the full game`;
  }

  if (
    item.size !== undefined &&
    analysis.legitimacyScore !== null &&
    analysis.legitimacyScore < AI_AUTO_DOWNLOAD_LEGITIMACY_THRESHOLD
  ) {
    return "AI flagged this release's file size as implausible for this type of release";
  }

  return null;
}

function getAutoSearchRules(downloadRules: string | null): AutoSearchRules {
  let minSeeders = 0;
  let sortBy: DownloadSortBy = "seeders";
  let visibleCategoriesSet = new Set(["main", "update", "dlc", "extra", "packs"]);

  if (downloadRules) {
    const parsed = JSON.parse(downloadRules);
    const rules = downloadRulesSchema.parse(parsed);
    minSeeders = rules.minSeeders;
    sortBy = rules.sortBy;
    visibleCategoriesSet = new Set(rules.visibleCategories);
  }

  return { minSeeders, sortBy, visibleCategoriesSet };
}

/** Whether the user asked auto-download to take the best-scored release among several. */
export function autoPickBestEnabled(downloadRules: string | null): boolean {
  if (!downloadRules) return false;
  try {
    return downloadRulesSchema.parse(JSON.parse(downloadRules)).autoPickBest;
  } catch {
    return false;
  }
}

/** Whether auto-download should also take a matching update patch with a wanted game's release. */
export function autoIncludeUpdatesEnabled(downloadRules: string | null): boolean {
  if (!downloadRules) return false;
  try {
    return downloadRulesSchema.parse(JSON.parse(downloadRules)).autoIncludeUpdates;
  } catch {
    return false;
  }
}

/** The user's settings for same-version swaps of the "auto" upgrade policy (off by default). */
export function upgradeSwapRules(downloadRules: string | null): {
  cutoffScore: number | null;
  minScoreGain: number;
  preferPatches: boolean;
} {
  const off = { cutoffScore: null, minScoreGain: 10, preferPatches: false };
  if (!downloadRules) return off;
  try {
    const rules = downloadRulesSchema.parse(JSON.parse(downloadRules));
    return {
      cutoffScore: rules.upgradeCutoffScore,
      minScoreGain: rules.upgradeMinScoreGain,
      preferPatches: rules.upgradePreferPatches,
    };
  } catch {
    return off;
  }
}

/**
 * Games whose ranked releases all failed already, with the set of releases the user was asked
 * to choose from. In memory: a restart asks once more at most, which beats never asking.
 */
const exhaustedPicks = new Map<string, string>();

/** Identifies a set of releases whatever their order. */
function picksSignature(ranked: readonly SearchItem[]): string {
  return ranked
    .map((item) => normalizeTitle(item.title))
    .sort((a, b) => a.localeCompare(b))
    .join("\n");
}

/** Test hook: forget which games were already reported as exhausted. */
export function resetExhaustedPicks(): void {
  exhaustedPicks.clear();
}

/**
 * Orders the releases left for a wanted game the way the scorer ranks them (score, preferred
 * protocol, indexer priority, torrent health), best first. Releases without an evaluation
 * can't be ranked, so the result is empty unless every one has been scored.
 */
export function rankAutoDownloadCandidates(
  items: SearchItem[],
  indexerPriorityMap: Map<string, number>
): SearchItem[] {
  const scored = [];
  for (const source of items) {
    if (!source.evaluation) return [];
    const indexerPriority = indexerPriorityMap.get(source.indexerId) ?? Number.MAX_SAFE_INTEGER;
    scored.push({ item: { ...source, indexerPriority }, evaluation: source.evaluation, source });
  }
  scored.sort(compareEvaluatedReleases);
  return scored.map(({ source }) => source);
}

function releaseHealth(item: SearchItem): number {
  return item.downloadType === "usenet" ? (item.grabs ?? 0) : (item.seeders ?? -1);
}

// Exported for unit testing of the sort/filter/category logic in isolation.
export function categorizeSearchItems(
  items: SearchItem[],
  rules: AutoSearchRules,
  indexerPriorityMap?: Map<string, number>
): AutoSearchCategorizedItems {
  const sortedItems = items
    // Usenet releases have no seeders, so the seeder floor only applies to
    // torrents (same rule as the manual download dialog); their health signal
    // for sorting is the grab count instead. A torrent whose source reports no
    // seeder count at all (FitGirl, Hydra) is unknown, not zero, so it passes.
    .filter(
      (item) =>
        item.downloadType === "usenet" ||
        item.seeders === undefined ||
        item.seeders >= rules.minSeeders
    )
    .sort((a, b) => {
      // Release scoring decides first; the user's sort order only breaks ties.
      if (a.evaluation && b.evaluation && a.evaluation.score !== b.evaluation.score) {
        return b.evaluation.score - a.evaluation.score;
      }
      // then the profile's preferred protocol, as in the engine and the download dialog
      if (
        a.evaluation &&
        b.evaluation &&
        a.evaluation.preferredProtocol !== b.evaluation.preferredProtocol
      ) {
        return a.evaluation.preferredProtocol ? -1 : 1;
      }
      if (rules.sortBy === "seeders" || rules.sortBy === "score") {
        // "score" has nothing left to sort by once the score and protocol tie
        return releaseHealth(b) - releaseHealth(a);
      }
      if (rules.sortBy === "date") {
        return new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime();
      }
      if (rules.sortBy === "priority") {
        // Lower priority number = higher-priority indexer, so it sorts first.
        const aPriority = indexerPriorityMap?.get(a.indexerId) ?? Infinity;
        const bPriority = indexerPriorityMap?.get(b.indexerId) ?? Infinity;
        return aPriority - bPriority;
      }
      return (b.size ?? 0) - (a.size ?? 0);
    });

  return sortedItems.reduce<AutoSearchCategorizedItems>(
    (acc, item) => {
      const { category } = categorizeDownload(item.title);

      if (!rules.visibleCategoriesSet.has(category)) {
        return acc;
      }

      if (category === "main") {
        acc.mainItems.push(item);
      } else if (category === "update") {
        acc.updateItems.push(item);
      } else if (category === "packs") {
        acc.packsItems.push(item);
      }

      return acc;
    },
    { mainItems: [], updateItems: [], packsItems: [] }
  );
}

function applyPreferredGroupsFilter(
  items: SearchItem[],
  preferredGroups: string[],
  strict: boolean
): SearchItem[] {
  if (preferredGroups.length === 0) return items;
  const filtered = items.filter(
    (item) =>
      item.group && preferredGroups.some((g) => g.toLowerCase() === item.group!.toLowerCase())
  );
  if (filtered.length > 0) return filtered;
  // When strict filtering is enabled, return nothing rather than falling back to all items.
  // This respects the user's intent to only accept releases from preferred groups.
  return strict ? [] : items;
}

/**
 * Scoring counterpart of the non-strict preferred-groups filter: while the user still has the
 * "Preferred release group" format (created from the old setting), results that matched it win
 * over the others, so one preferred release among several still counts as the single candidate
 * for auto-download. Without that format, with a score the user lowered to zero or below, or
 * without a match, every item stays.
 */
export function narrowToPreferredGroupFormat(
  items: SearchItem[],
  scoring: AutoSearchScoring
): SearchItem[] {
  const format = activePreferredGroupFormat(scoring.config);
  if (!format) return items;
  const preferred = items.filter((item) => item.evaluation?.matchedFormats.includes(format.id));
  return preferred.length > 0 ? preferred : items;
}

/**
 * De-duplicates search items that represent the same release (identical normalized title).
 * When duplicates exist (e.g. the same torrent listed by multiple indexers), the item
 * from the highest-priority indexer (lowest priority number) is kept.
 */
export function deduplicateByTitle(
  items: SearchItem[],
  indexerPriorityMap: Map<string, number>
): SearchItem[] {
  const seen = new Map<string, SearchItem>();
  for (const item of items) {
    const key = `${normalizeTitle(item.title)}:${item.downloadType}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, item);
    } else {
      // Keep the better-scored copy; on equal scores (or without scoring) keep the item from
      // the higher-priority indexer (lower number = higher priority)
      const itemScore = item.evaluation?.score ?? 0;
      const existingScore = existing.evaluation?.score ?? 0;
      const itemPriority = indexerPriorityMap.get(item.indexerId) ?? Infinity;
      const existingPriority = indexerPriorityMap.get(existing.indexerId) ?? Infinity;
      if (
        itemScore > existingScore ||
        (itemScore === existingScore && itemPriority < existingPriority)
      ) {
        seen.set(key, item);
      }
    }
  }
  return Array.from(seen.values());
}

/**
 * Applies a strict preferred platform filter to search items.
 * PC is special: matches releases with no detected platform as well as explicit PC detections.
 * Returns the input unchanged when no preferred platform is configured.
 */
function applyPreferredPlatformFilter(
  items: SearchItem[],
  preferredPlatform: string | null | undefined
): SearchItem[] {
  if (!preferredPlatform) return items;
  return items.filter((item) => {
    const { platform } = parseReleaseMetadata(item.title);
    return matchesPlatformFilter(platform, preferredPlatform);
  });
}

const AUTO_SEARCH_PAGE_SIZE = 10;
// How many result pages auto-search walks when the global release-name blacklist hides a
// whole page, or when a wanted game has no main release on the pages fetched so far, before
// concluding that no eligible release exists.
const AUTO_SEARCH_MAX_PAGES = 5;

/** Logs indexer errors from an auto-search, flagging when every error is network-related. */
function logAutoSearchErrors(gameTitle: string, errors: string[]): void {
  if (errors.length === 0) return;
  const networkKeywords = [
    "fetch failed",
    "Unsafe URL detected",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ETIMEDOUT",
    "network timeout",
  ];

  const areAllErrorsNetworkRelated = errors.every((err) =>
    networkKeywords.some((keyword) => err.includes(keyword))
  );

  if (areAllErrorsNetworkRelated) {
    igdbLogger.warn(
      { gameTitle, errorCount: errors.length },
      "Search failed due to network connectivity issues (DNS/Fetch/Safety check). Please check your internet connection."
    );
  } else {
    igdbLogger.warn({ gameTitle, errors }, "Errors during search");
  }
}

/** Release scoring inputs for one auto-search cycle of one user. */
export interface AutoSearchScoring {
  config: ScoringConfig;
  /** The user's default platform, used when the game has no target platform of its own. */
  preferredPlatform: string | null;
  /** Check the xREL PreDB (the user has an xREL feature on). */
  /** release types to check on xREL PreDB; absent when xREL is off */
  xrelTypes?: XrelPredbTypes;
  /** Skip the game while xREL cannot be checked: set only when an automatic grab could follow. */
  deferOnXrelUnavailable?: boolean;
  /** Oldest completed xREL result a slow lookup may fall back on (the auto-search interval). */
  xrelStaleMaxAgeMs?: number;
  /**
   * Also keep accepted "ambiguous" matches (an unconfirmed group suffix). For the badge and its
   * notification only: the caller takes nothing unattended from them.
   */
  includeAmbiguous?: boolean;
}

/**
 * Scores the results for a game and keeps the ones auto-search may take: accepted, and a clear
 * title match. "Ambiguous" names (a match followed by an unverified suffix) stay in manual
 * search. Each kept item carries its evaluation.
 */
function evaluateItemsForGame(
  items: SearchItem[],
  game: Pick<Game, "title" | "targetPlatformId" | "targetPlatformName">,
  scoring: AutoSearchScoring,
  xrelReleases?: XrelPredbEntry[],
  xrelUnavailable = false,
  hasOwnRemake?: boolean
): { item: SearchItem; evaluation: ReleaseEvaluation }[] {
  const platform = resolveGamePlatformPreference(game, scoring.preferredPlatform);
  return evaluateReleases(
    items,
    {
      gameTitle: game.title,
      platform,
      ...(xrelReleases ? { xrelReleases } : {}),
      ...(xrelUnavailable ? { xrelUnavailable } : {}),
      ...(hasOwnRemake !== undefined ? { hasOwnRemake } : {}),
    },
    scoring.config.profile,
    scoring.config.formats
  );
}

function keepEligibleEvaluations(
  evaluated: { item: SearchItem; evaluation: ReleaseEvaluation }[],
  scoring: AutoSearchScoring
): SearchItem[] {
  return evaluated
    .filter(({ evaluation }) =>
      scoring.includeAmbiguous
        ? isResultEligible(evaluation)
        : isAutoEligible(evaluation, scoring.config)
    )
    .map(({ item, evaluation }) => ({
      ...item,
      evaluation,
      trust: trustFor(evaluation, item.size, scoring.config),
    }));
}

export function scoreReleasesForGame(
  items: SearchItem[],
  game: Pick<Game, "title" | "targetPlatformId" | "targetPlatformName">,
  scoring: AutoSearchScoring,
  xrelReleases?: XrelPredbEntry[]
): SearchItem[] {
  return keepEligibleEvaluations(evaluateItemsForGame(items, game, scoring, xrelReleases), scoring);
}

/** Returned instead of null when the game is skipped for this cycle, so its badge stays as is. */
export const AUTO_SEARCH_DEFERRED = Symbol("auto-search-deferred");

/**
 * Searches all indexers for a game and returns its eligible releases, categorized by type.
 * Releases are title-matched, then filtered by the user's global release-name blacklist and
 * the game's own blacklist. When the global blacklist hides a whole page, later pages are
 * fetched (up to AUTO_SEARCH_MAX_PAGES). When `hasUsableMainRelease` is given (wanted games),
 * later pages are also fetched until it accepts the releases found so far: indexers return
 * newest first, so a game with many update releases can push its base release off the first
 * page. Eligible releases from every fetched page are kept. Returns null when no eligible
 * release is found.
 */
export async function searchAndCategorizeItemsForGame(
  game: Pick<Game, "id" | "title" | "targetPlatformId" | "targetPlatformName"> & {
    igdbId?: number | null;
  },
  downloadRules: string | null,
  indexerPriorityMap?: Map<string, number>,
  blacklistTerms: string[] = [],
  scoring?: AutoSearchScoring,
  hasUsableMainRelease?: (categorized: AutoSearchCategorizedItems) => boolean
): Promise<AutoSearchCategorizedItems | typeof AUTO_SEARCH_DEFERRED | null> {
  let rules: AutoSearchRules;
  try {
    rules = getAutoSearchRules(downloadRules);
  } catch (error) {
    igdbLogger.warn({ gameTitle: game.title, error }, "Failed to parse download rules");
    rules = getAutoSearchRules(null);
  }

  let matchedItems: SearchItem[] = [];
  // The query of the pages after the first: the simpler variant that found them when the full
  // title returned nothing. Releases are then matched against the strict form of the game's
  // title, not the variant, which may have lost the subtitle and so fit another game.
  let searchQuery = game.title;
  let matchTitle = game.title;
  const globallyFiltered: SearchItem[] = [];
  const blacklisted = await storage.getReleaseBlacklistSet(game.id);
  let xrelLookedUp = false;
  let xrelReleases: XrelPredbEntry[] | undefined;
  let xrelUnavailable = false;
  let remakeLookedUp = false;
  let hasOwnRemake: boolean | undefined;

  for (let page = 0; page < AUTO_SEARCH_MAX_PAGES; page++) {
    const { items, errors, queryUsed } = await searchAllIndexers({
      query: searchQuery,
      limit: AUTO_SEARCH_PAGE_SIZE,
      offset: page * AUTO_SEARCH_PAGE_SIZE,
      fallback: true,
      priority: "background",
    });
    if (queryUsed) {
      searchQuery = queryUsed;
      matchTitle = strictMatchTitle(game.title);
    }

    logAutoSearchErrors(game.title, errors);

    if (items.length === 0) {
      if (page === 0) return null;
      break;
    }

    // looked up once per game, and only when there is something to score
    if (scoring?.xrelTypes && !xrelLookedUp) {
      xrelLookedUp = true;
      // bounded so a slow xREL cannot stall the whole cycle; the lookup still fills the cache
      xrelReleases = await getXrelPredb(game.title, scoring.xrelTypes, {
        timeoutMs: INTERACTIVE_LOOKUP_TIMEOUT_MS,
        // cycles are hours apart, so a slow or failed lookup falls back on the last completed one
        staleFallback: true,
        ...(scoring.xrelStaleMaxAgeMs !== undefined
          ? { staleMaxAgeMs: scoring.xrelStaleMaxAgeMs }
          : {}),
        onUnavailable: () => {
          xrelUnavailable = true;
        },
      });
      // Nothing watches an automatic grab, so without the nuke check it waits for a later
      // cycle, when a finished lookup is cached. It never goes ahead unchecked: while xREL is
      // down the game keeps its badge and nothing is downloaded (disable xREL to opt out).
      // A cycle that cannot grab (notify-only, owned-game updates) goes on with the check marked
      // unavailable.
      if (xrelUnavailable && scoring.deferOnXrelUnavailable) {
        igdbLogger.warn(
          { gameTitle: game.title },
          "xREL unavailable, automatic grab skipped until the nuke check can run"
        );
        return AUTO_SEARCH_DEFERRED;
      }
    }
    // IGDB's remake relation, once per game: "Remake" only names another game when one exists
    if (scoring && !remakeLookedUp) {
      remakeLookedUp = true;
      if (game.igdbId) {
        // bounded like the xREL lookup: a slow IGDB queue must not stall the cycle
        hasOwnRemake = await Promise.race([
          igdbClient.hasRemake(game.igdbId),
          new Promise<undefined>((resolve) =>
            setTimeout(() => resolve(undefined), INTERACTIVE_LOOKUP_TIMEOUT_MS)
          ),
        ]);
      }
    }
    const evaluated = scoring
      ? evaluateItemsForGame(
          items,
          { ...game, title: matchTitle },
          scoring,
          xrelReleases,
          xrelUnavailable,
          hasOwnRemake
        )
      : null;
    matchedItems =
      evaluated && scoring
        ? keepEligibleEvaluations(evaluated, scoring)
        : items.filter((item) => releaseMatchesGame(item.title, matchTitle));
    // A first page with no title match means the search is not about this game. Later pages
    // are only fetched because the blacklist hid a whole page, so an unrelated page there
    // should not stop the search.
    // With scoring, an empty result may only mean every title match was rejected, so the
    // unrelated-search decision is made on the scorer's title class (which also handles
    // non-Latin titles) and paging continues otherwise.
    const unrelated = evaluated
      ? page === 0 && evaluated.every(({ evaluation }) => evaluation.titleMatch === "mismatch")
      : matchedItems.length === 0 && page === 0;
    if (unrelated) {
      igdbLogger.debug(
        { gameTitle: game.title, originalCount: items.length },
        "No items passed strict title matching"
      );
      return null;
    }

    // Filter out releases matching the user's global release-name blacklist before anything
    // else touches them (including the AI auto-download check further down the pipeline).
    const pageFiltered = filterByReleaseNameBlacklist(matchedItems, blacklistTerms);
    globallyFiltered.push(...pageFiltered);

    // Only page further when more results may exist and either the blacklist hid this whole
    // page or a wanted game still has no main release that would survive final selection.
    if (items.length < AUTO_SEARCH_PAGE_SIZE) break;
    const stillMissingMain =
      hasUsableMainRelease !== undefined &&
      !hasUsableMainRelease(
        categorizeSearchItems(
          filterBlacklistedReleases(globallyFiltered, blacklisted),
          rules,
          indexerPriorityMap
        )
      );
    if (pageFiltered.length > 0 && !stillMissingMain) break;
  }

  // Filter out per-game blacklisted releases
  const nonBlacklisted = filterBlacklistedReleases(globallyFiltered, blacklisted);

  if (nonBlacklisted.length === 0) {
    igdbLogger.debug(
      { gameTitle: game.title, matchedCount: matchedItems.length },
      "All matched items were blacklisted"
    );
    return null;
  }

  return categorizeSearchItems(nonBlacklisted, rules, indexerPriorityMap);
}

export function startCronJobs() {
  igdbLogger.info("Starting cron jobs...");
  registerCronTasks();
  startTaskScheduler().catch((err) => igdbLogger.error({ err }, "Failed to start task scheduler"));
}

const IMPORT_TASK_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const DOWNLOAD_EVENT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const IMPORT_TASK_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const LINUX_COMPAT_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SYSTEM_REQUIREMENTS_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SESSION_REMINDER_CHECK_INTERVAL_MS = 60 * 1000;
const STEAM_ID_BACKFILL_INTERVAL_MS = 24 * 60 * 60 * 1000;
const BACKUP_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const LABEL_SHARE_INTERVAL_MS = 6 * 60 * 60 * 1000;

function registerCronTasks(): void {
  const tasks: TaskDefinition[] = [
    {
      name: "game-updates",
      title: "Game updates",
      description: "Refresh release dates and metadata of tracked games from IGDB.",
      intervalMs: CHECK_INTERVAL_MS,
      runOnStartup: true,
      run: checkGameUpdates,
    },
    {
      name: "download-status",
      title: "Download status",
      description: "Poll download clients, update progress and trigger imports.",
      intervalMs: DOWNLOAD_CHECK_INTERVAL_MS,
      runOnStartup: true,
      run: checkDownloadStatus,
    },
    {
      name: "auto-search",
      title: "Auto search",
      description:
        "Search indexers for wanted games and grab matching releases. The task checks on this schedule, but each user is only searched once their own Search interval (Settings) has elapsed.",
      intervalMs: AUTO_SEARCH_CHECK_INTERVAL_MS,
      runOnStartup: true,
      run: checkAutoSearch,
    },
    {
      name: "session-reminders",
      title: "Session reminders",
      description: "Remind about planned game sessions that are about to start.",
      intervalMs: SESSION_REMINDER_CHECK_INTERVAL_MS,
      runOnStartup: false,
      run: () => checkSessionReminders(),
    },
    {
      name: "xrel-releases",
      title: "xREL.to releases",
      description: "Check xREL.to for new scene releases of tracked games.",
      intervalMs: XREL_CHECK_INTERVAL_MS,
      runOnStartup: true,
      run: checkXrelReleases,
    },
    {
      name: "steam-wishlist",
      title: "Steam wishlist sync",
      description: "Import wishlists of users with Steam sync enabled (per-user interval applies).",
      intervalMs: STEAM_SYNC_CHECK_INTERVAL_MS,
      runOnStartup: true,
      run: checkSteamWishlist,
    },
    {
      name: "steam-playtime",
      title: "Steam play-time sync",
      description:
        "Record new Steam play time as estimated sessions for users who turned the sync on.",
      intervalMs: STEAM_PLAYTIME_SYNC_INTERVAL_MS,
      runOnStartup: false,
      run: runScheduledSteamPlaytimeSync,
    },
    {
      name: "steam-achievements",
      title: "Steam achievements sync",
      description:
        "Refresh achievement progress of owned and playing Steam games for users who turned the sync on.",
      intervalMs: STEAM_ACHIEVEMENTS_SYNC_INTERVAL_MS,
      runOnStartup: false,
      run: runScheduledSteamAchievementsSync,
    },
    {
      name: "retroachievements-achievements",
      title: "RetroAchievements sync",
      description:
        "Refresh achievement progress of owned and playing retro games for users who saved a RetroAchievements account and turned the sync on.",
      intervalMs: STEAM_ACHIEVEMENTS_SYNC_INTERVAL_MS,
      runOnStartup: false,
      run: async () => {
        // Loaded on demand: it reads encrypted credentials, which needs the database module.
        const { runScheduledRetroAchievementsSync } = await import("./retroachievements-sync.js");
        await runScheduledRetroAchievementsSync();
      },
    },
    {
      name: "psn-achievements",
      title: "PlayStation trophies sync",
      description:
        "Refresh trophy progress of owned and playing PlayStation games for users who saved an NPSSO token and turned the sync on.",
      intervalMs: STEAM_ACHIEVEMENTS_SYNC_INTERVAL_MS,
      runOnStartup: false,
      run: async () => {
        const { psnAccount } = await import("./psn-sync.js");
        await psnAccount.runScheduled();
      },
    },
    {
      name: "xbox-achievements",
      title: "Xbox achievements sync",
      description:
        "Refresh achievement progress of owned and playing Xbox games for users who saved an OpenXBL key and turned the sync on.",
      intervalMs: STEAM_ACHIEVEMENTS_SYNC_INTERVAL_MS,
      runOnStartup: false,
      run: async () => {
        const { xboxAccount } = await import("./xbox-sync.js");
        await xboxAccount.runScheduled();
      },
    },
    {
      name: "gog-achievements",
      title: "GOG achievements sync",
      description:
        "Refresh achievement progress of owned and playing GOG games for users who signed in to GOG and turned the sync on.",
      intervalMs: STEAM_ACHIEVEMENTS_SYNC_INTERVAL_MS,
      runOnStartup: false,
      run: async () => {
        const { gogAccount } = await import("./gog-sync.js");
        await gogAccount.runScheduled();
      },
    },
    {
      name: "romm-sync",
      title: "RomM sync",
      description: "Synchronise the library with the configured RomM server.",
      intervalMs: ROMM_SYNC_INTERVAL_MS,
      runOnStartup: true,
      run: runScheduledRommSync,
    },
    {
      name: "library-ownership-sync",
      title: "Retrom and Gaseous ownership sync",
      description:
        "Mark wanted games that Retrom or Gaseous already has as owned, when the sync is on.",
      intervalMs: ROMM_SYNC_INTERVAL_MS,
      runOnStartup: false,
      run: runScheduledOwnershipSync,
    },
    {
      name: "library-rescan",
      title: "Library rescan",
      description:
        "Rescan the root folders for new games, at the interval set in Library Import (off by default).",
      intervalMs: LIBRARY_RESCAN_TICK_MS,
      runOnStartup: true,
      run: async () => {
        await runScheduledLibraryRescan();
      },
    },
    {
      name: "integrity-check",
      title: "Library integrity check",
      description:
        "Verify the files of every game against their SFV/MD5/SHA256 file or a recorded checksum, at the interval set in Library Import (off by default).",
      intervalMs: INTEGRITY_TICK_MS,
      run: async (trigger) => {
        // "Run now" always runs; the schedule honours the configured interval.
        if (trigger === "manual") {
          const result = await runIntegrityCheck();
          if (result === null) return { skipped: true, message: "A check is already running" };
          return undefined;
        }
        if (!(await runScheduledIntegrityCheck())) {
          return { skipped: true, message: "Not due yet, or the schedule is off" };
        }
        return undefined;
      },
    },
    {
      name: "client-versions",
      title: "Client version check",
      description: "Record the versions of the connected download clients and indexers.",
      intervalMs: CLIENT_VERSION_LOG_INTERVAL_MS,
      runOnStartup: true,
      run: logClientVersions,
    },
    {
      name: "rss-refresh",
      title: "RSS feeds",
      description: "Fetch every enabled RSS feed.",
      intervalMs: RSS_REFRESH_INTERVAL_MS,
      runOnStartup: true,
      run: () => rssService.refreshFeeds(),
    },
    {
      name: "label-sharing",
      title: "Label sharing",
      description:
        "Send newly verified release labels to the collection point, only if you allowed it in Settings.",
      intervalMs: LABEL_SHARE_INTERVAL_MS,
      run: autoShareVerifiedLabels,
    },
    {
      name: "backup",
      title: "Backup",
      description:
        "Create a scheduled backup when the interval in System > Backups has elapsed, and delete old ones.",
      intervalMs: BACKUP_CHECK_INTERVAL_MS,
      // Loaded on demand: the backup code pulls in the whole database layer.
      run: async () => (await import("./backup/backup-service.js")).runScheduledBackup(),
    },
    {
      name: "import-task-cleanup",
      title: "History cleanup",
      description: "Delete import history older than 30 days and download events older than 90.",
      intervalMs: IMPORT_TASK_CLEANUP_INTERVAL_MS,
      run: async () => {
        await storage.deleteImportTasksOlderThan(Date.now() - IMPORT_TASK_RETENTION_MS);
        await storage.deleteDownloadEventsOlderThan(Date.now() - DOWNLOAD_EVENT_RETENTION_MS);
      },
    },
    {
      name: "steam-id-backfill",
      title: "Steam app ids",
      description: "Look up on IGDB the Steam app id of games that do not have one.",
      intervalMs: STEAM_ID_BACKFILL_INTERVAL_MS,
      run: backfillSteamAppIds,
    },
    {
      name: "linux-compat-refresh",
      title: "Linux compatibility",
      description:
        "Look up ProtonDB tiers and Steam Deck status for games with a Steam app id, and refresh them every two weeks.",
      intervalMs: LINUX_COMPAT_CHECK_INTERVAL_MS,
      run: refreshStaleLinuxCompat,
    },
    {
      name: "system-requirements-refresh",
      title: "System requirements",
      description:
        "Fetch Steam's minimum and recommended PC requirements for games with a Steam app id, and refresh them monthly.",
      intervalMs: SYSTEM_REQUIREMENTS_CHECK_INTERVAL_MS,
      run: refreshStaleRequirements,
    },
    {
      name: "webhook-deliveries-purge",
      title: "Webhook delivery log",
      description: "Keep only the 50 most recent delivery attempts of each webhook.",
      intervalMs: IMPORT_TASK_CLEANUP_INTERVAL_MS,
      run: purgeWebhookDeliveries,
    },
  ];
  for (const task of tasks) registerTask(task);
}

async function logClientVersions(): Promise<void> {
  const [downloaders, indexers] = await Promise.all([
    storage.getEnabledDownloaders(),
    storage.getEnabledIndexers(),
  ]);

  if (downloaders.length === 0 && indexers.length === 0) {
    return;
  }

  igdbLogger.debug(
    { downloaderCount: downloaders.length, indexerCount: indexers.length },
    "Running periodic client version probes"
  );

  await Promise.allSettled([
    ...downloaders.map((downloader) => DownloaderManager.logVersionInfo(downloader)),
    // a Hydra catalog is a plain file: it has no server version to log
    ...indexers
      .filter((indexer) => indexer.protocol !== "hydra")
      .map((indexer) =>
        indexer.protocol === "newznab"
          ? newznabClient.logVersionInfo(indexer)
          : torznabClient.logVersionInfo(indexer)
      ),
  ]);
}

/** Refreshes tracked game metadata and queues notifications for release changes. */

/**
 * Manual games (no IGDB id) are never refreshed from IGDB, so flip them to "released" once their
 * typed release date has passed, and raise the same release webhook and notification the IGDB
 * path does, only after the status write succeeded.
 */
async function releaseDueManualGames(allGames: Game[]): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const notifications: InsertNotification[] = [];
  const gameUpdatePrefsCache = new Map<string, NotificationPreferences>();
  const getGameUpdatePrefs = async (userId: string): Promise<NotificationPreferences> => {
    if (!gameUpdatePrefsCache.has(userId)) {
      gameUpdatePrefsCache.set(userId, resolvePrefs(await storage.getUserSettings(userId)));
    }
    return gameUpdatePrefsCache.get(userId)!;
  };
  for (const game of allGames) {
    if (
      game.igdbId != null ||
      game.hidden ||
      game.releaseStatus === "released" ||
      !game.releaseDate ||
      game.releaseDate.slice(0, 10) > today
    ) {
      continue;
    }
    if (!game.userId) continue;
    try {
      // Read preferences first so a failure leaves the game retryable on the next run.
      const prefs = await getGameUpdatePrefs(game.userId);
      const updated = await storage.updateGame(game.id, { releaseStatus: "released" });
      if (!updated) continue;
      emitWebhookEvent(
        "game.released",
        { gameId: game.id, gameTitle: game.title, releaseDate: game.releaseDate },
        game.userId
      );
      const notification: InsertNotification = {
        type: "success",
        title: "Game Released" satisfies keyof typeof GAME_UPDATE_TITLE_TO_EVENT,
        message: `${game.title} has been released!`,
        link: `/games/${encodeURIComponent(game.id)}`,
        userId: game.userId,
      };
      if (prefs.gameReleased.inApp) notifications.push(notification);
      // Apprise does not depend on the in-app preference.
      else if (prefs.gameReleased.apprise) {
        void appriseClient.send({
          ...notification,
          id: randomUUID(),
          link: notification.link ?? null,
          userId: notification.userId ?? null,
          createdAt: new Date(),
          read: false,
        });
      }
    } catch (error) {
      igdbLogger.error({ error, gameId: game.id }, "Failed to release manual game");
    }
  }
  if (notifications.length === 0) return;
  try {
    const added = await storage.addNotificationsBatch(notifications);
    for (const notification of added) {
      notifyUser("notification", notification, notification.userId);
      const prefs =
        gameUpdatePrefsCache.get(notification.userId ?? "") ?? DEFAULT_NOTIFICATION_PREFERENCES;
      const eventKey = GAME_UPDATE_TITLE_TO_EVENT[notification.title];
      if (eventKey && prefs[eventKey].apprise) void appriseClient.send(notification);
    }
  } catch (error) {
    igdbLogger.error({ error }, "Failed to add manual game release notifications");
  }
}

export async function checkGameUpdates() {
  igdbLogger.info("Checking for game updates...");

  const allGames = await storage.getAllGames();

  await releaseDueManualGames(allGames);

  // Filter games that are tracked (have IGDB ID) and not hidden
  const gamesToCheck = allGames.filter((g) => g.igdbId !== null && !g.hidden);

  if (gamesToCheck.length === 0) {
    igdbLogger.info("No games to check for updates.");
    return;
  }

  const igdbIds = gamesToCheck.map((g) => g.igdbId as number);

  // Batch fetch from IGDB
  let igdbGames;
  try {
    igdbGames = await igdbClient.getGamesByIds(igdbIds);
  } catch (error) {
    if (error instanceof Error) {
      const err = error as Error & { code?: string };
      if (
        err.code === "ENOTFOUND" ||
        err.code === "EAI_AGAIN" ||
        err.message.includes("fetch failed")
      ) {
        igdbLogger.warn(
          { error: err.message },
          "Network error fetching updates from IGDB. Skipping this check."
        );
        return;
      }
    }
    throw error;
  }

  const igdbGameMap = new Map(igdbGames.map((g) => [g.id, g]));

  // Best-effort: a failed/empty fetch here just means no games get their
  // time-to-beat fields refreshed this cycle, never a reason to abort the
  // rest of checkGameUpdates.
  const timeToBeatMap = await igdbClient.getTimeToBeats(igdbIds);

  const updatesMap = new Map<string, Partial<Game>>();
  const notificationsToSend: InsertNotification[] = [];
  const pendingWebhookEvents: Array<{
    type: "game.released" | "game.delayed";
    data: Record<string, unknown>;
    userId: string | null | undefined;
  }> = [];
  const ageRatingChanged: Game[] = [];
  const gameUpdatePrefsCache = new Map<string, NotificationPreferences>();
  const getGameUpdatePrefs = async (userId: string): Promise<NotificationPreferences> => {
    if (!gameUpdatePrefsCache.has(userId)) {
      const s = await storage.getUserSettings(userId);
      gameUpdatePrefsCache.set(userId, resolvePrefs(s));
    }
    return gameUpdatePrefsCache.get(userId)!;
  };

  for (const game of gamesToCheck) {
    const igdbGame = igdbGameMap.get(game.igdbId!);

    if (!igdbGame) continue;

    // Helper to queue update
    const queueUpdate = (updates: Partial<Game>) => {
      const existing = updatesMap.get(game.id) || {};
      updatesMap.set(game.id, { ...existing, ...updates });
    };

    // Update early access flag regardless of whether a release date is known
    const newEarlyAccess = igdbGame.status === IGDB_EARLY_ACCESS_STATUS;
    if (game.earlyAccess !== newEarlyAccess) {
      queueUpdate({ earlyAccess: newEarlyAccess });
    }

    // Keep the PEGI/ESRB labels shown on the case back in sync. IGDB returning no
    // rating leaves any stored labels untouched rather than clearing them.
    const ageRatingLabels = toAgeRatingLabels(igdbGame.age_ratings);
    if (
      ageRatingLabels.length > 0 &&
      JSON.stringify(ageRatingLabels) !== JSON.stringify(game.ageRatings ?? null)
    ) {
      queueUpdate({ ageRatings: ageRatingLabels });
      ageRatingChanged.push(game);
    }

    // Refresh time-to-beat estimates regardless of release-date info; a
    // game absent from timeToBeatMap has no IGDB submissions yet, so leave
    // its existing (possibly null) values untouched rather than clearing them.
    const timeToBeat = timeToBeatMap.get(game.igdbId!);
    if (timeToBeat) {
      const newHastily = timeToBeat.hastily ?? null;
      const newNormally = timeToBeat.normally ?? null;
      const newCompletely = timeToBeat.completely ?? null;
      if (
        game.timeToBeatHastily !== newHastily ||
        game.timeToBeatNormally !== newNormally ||
        game.timeToBeatCompletely !== newCompletely
      ) {
        queueUpdate({
          timeToBeatHastily: newHastily,
          timeToBeatNormally: newNormally,
          timeToBeatCompletely: newCompletely,
        });
      }
    }

    if (!igdbGame.first_release_date) continue;

    const currentReleaseDate = new Date(igdbGame.first_release_date * 1000);
    const currentReleaseDateStr = currentReleaseDate.toISOString().split("T")[0]!;

    // Initialize originalReleaseDate if not set
    if (!game.originalReleaseDate) {
      if (game.releaseDate) {
        queueUpdate({ originalReleaseDate: game.releaseDate });
        game.originalReleaseDate = game.releaseDate;
      } else {
        queueUpdate({
          releaseDate: currentReleaseDateStr,
          originalReleaseDate: currentReleaseDateStr,
        });
        continue;
      }
    }

    // Now compare
    const storedOriginalDate = new Date(game.originalReleaseDate!);
    const diffTime = currentReleaseDate.getTime() - storedOriginalDate.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    let newReleaseStatus: "released" | "upcoming" | "delayed" | "tbd";
    const now = new Date();

    if (currentReleaseDate <= now) {
      newReleaseStatus = "released";
    } else if (diffDays > DELAY_THRESHOLD_DAYS) {
      newReleaseStatus = "delayed";
    } else {
      newReleaseStatus = "upcoming";
    }

    // Check if released status changed to released
    if (newReleaseStatus === "released" && game.releaseStatus !== "released") {
      const message = `${game.title} has been released!`;
      pendingWebhookEvents.push({
        type: "game.released",
        data: { gameId: game.id, gameTitle: game.title, releaseDate: currentReleaseDateStr },
        userId: game.userId,
      });
      const prefs = await getGameUpdatePrefs(game.userId!);
      if (prefs.gameReleased.inApp) {
        notificationsToSend.push({
          type: "success",
          title: "Game Released" satisfies keyof typeof GAME_UPDATE_TITLE_TO_EVENT,
          message,
          link: `/games/${encodeURIComponent(game.id)}`,
          userId: game.userId!,
        });
      }
    }

    // If release date or status changed, update DB
    if (game.releaseDate !== currentReleaseDateStr || game.releaseStatus !== newReleaseStatus) {
      igdbLogger.info(
        {
          game: game.title,
          oldDate: game.releaseDate,
          newDate: currentReleaseDateStr,
          oldStatus: game.releaseStatus,
          newStatus: newReleaseStatus,
          diffDays,
        },
        "Game release updated"
      );

      queueUpdate({
        releaseDate: currentReleaseDateStr,
        releaseStatus: newReleaseStatus,
      });

      // Send notification if game is delayed
      if (newReleaseStatus === "delayed" && game.releaseStatus !== "delayed") {
        const message = `${game.title} has been delayed to ${currentReleaseDateStr}`;
        pendingWebhookEvents.push({
          type: "game.delayed",
          data: { gameId: game.id, gameTitle: game.title, releaseDate: currentReleaseDateStr },
          userId: game.userId,
        });
        const prefs = await getGameUpdatePrefs(game.userId!);
        if (prefs.gameDelayed.inApp) {
          notificationsToSend.push({
            type: "delayed",
            title: "Game Delayed" satisfies keyof typeof GAME_UPDATE_TITLE_TO_EVENT,
            message,
            link: `/games/${encodeURIComponent(game.id)}`,
            userId: game.userId!,
          });
        }
      }
    }
  }

  // Apply batch updates
  if (updatesMap.size > 0) {
    const batchUpdates = Array.from(updatesMap.entries()).map(([id, data]) => ({ id, data }));
    await storage.updateGamesBatch(batchUpdates);
  }
  // The new labels are saved: tell open game pages to refetch the case back.
  // One event per owner (the client refetches every game query on it), and none for a game
  // without a known owner: the fallback would broadcast to every connected client.
  const ageRatingOwners = new Set(
    ageRatingChanged.map((game) => game.userId).filter((id): id is string => Boolean(id))
  );
  for (const ownerId of ageRatingOwners) notifyUser("gameUpdated", "age-ratings", ownerId);
  // Only now: the transitions are saved, so a receiver never sees one that was lost.
  for (const event of pendingWebhookEvents) {
    emitWebhookEvent(event.type, event.data, event.userId);
  }

  // Send notifications in batch
  if (notificationsToSend.length > 0) {
    try {
      const addedNotifications = await storage.addNotificationsBatch(notificationsToSend);
      for (const notification of addedNotifications) {
        notifyUser("notification", notification, notification.userId);
        const prefs =
          gameUpdatePrefsCache.get(notification.userId ?? "") ?? DEFAULT_NOTIFICATION_PREFERENCES;
        const eventKey = GAME_UPDATE_TITLE_TO_EVENT[notification.title];
        if (eventKey && prefs[eventKey].apprise) void appriseClient.send(notification);
      }
    } catch (error) {
      igdbLogger.error({ error }, "Failed to add notifications in batch");
    }
  }

  igdbLogger.info(
    { updatedCount: updatesMap.size, checkedCount: gamesToCheck.length },
    "Finished checking for game updates."
  );
}

/**
 * Polls every download client for the downloads Questarr tracks and moves each one
 * along: completion (and import), errors, and downloads that vanished from the client.
 * A run that is still going when the next tick fires makes that tick a no-op.
 */
export async function checkDownloadStatus() {
  if (downloadStatusCheckRunning) {
    igdbLogger.debug("Previous download status check still running — skipping this tick");
    return;
  }
  downloadStatusCheckRunning = true;
  try {
    await runDownloadStatusCheck();
    await recoverFailedUsenetDownloads();
  } finally {
    downloadStatusCheckRunning = false;
  }
}

const FAILED_USENET_RECOVERY_INTERVAL_MS = 10 * 60 * 1000;
let lastFailedRecoveryAt = 0;
const FAILED_USENET_RECOVERY_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const RECOVERABLE_REMOTE_STATUSES = new Set<DownloadStatus["status"]>([
  "downloading",
  "paused",
  "repairing",
  "unpacking",
  "completed",
]);

/**
 * Revives usenet downloads marked "failed" once the client no longer reports a failure --
 * e.g. an NZBGet unpack failed on a wrong archive password and the user fixed it and ran
 * post-processing again. Failed rows are otherwise never polled, so the finished job would
 * never be imported. The row goes back to "downloading" and the regular tracker takes over.
 */
async function recoverFailedUsenetDownloads() {
  // Most failed rows never come back, so don't ask the client about them every minute.
  const now = Date.now();
  if (now - lastFailedRecoveryAt < FAILED_USENET_RECOVERY_INTERVAL_MS) return;
  lastFailedRecoveryAt = now;
  const failed = await storage.getRecentFailedUsenetDownloads(
    new Date(Date.now() - FAILED_USENET_RECOVERY_WINDOW_MS)
  );
  // A downloader that errors out is skipped for the rest of this tick, so an unreachable
  // client costs one timeout instead of one per failed row.
  const unreachableDownloaders = new Set<string>();
  for (const download of failed) {
    if (unreachableDownloaders.has(download.downloaderId)) continue;
    try {
      const downloader = await storage.getDownloader(download.downloaderId);
      if (!downloader || !downloader.enabled) continue;
      const remote = await DownloaderManager.getDownloadStatus(downloader, download.downloadHash, {
        throwOnError: true,
      });
      if (!remote || !RECOVERABLE_REMOTE_STATUSES.has(remote.status)) continue;

      igdbLogger.info(
        { downloadId: download.id, title: download.downloadTitle, remoteStatus: remote.status },
        "Failed usenet download is healthy again in the client — restoring it"
      );
      await storage.updateGameDownloadStatus(download.id, "downloading", null);
      const game = await storage.getGame(download.gameId);
      if (game && game.status !== "downloading" && !keepsStatusDuringDownloads(game.status)) {
        await storage.updateGameStatus(
          download.gameId,
          { status: "downloading" },
          { preserveCurated: true }
        );
      }
      notifyUser("downloadUpdate", download.gameId);
    } catch (error) {
      unreachableDownloaders.add(download.downloaderId);
      igdbLogger.debug({ error, downloadId: download.id }, "Failed-download recovery check failed");
    }
  }
}

/**
 * Resolves the real hash of a download that was tracked under its correlation tag
 * (`questarr-add-…`), the way async qBittorrent adds are. Returns true once the row carries
 * its real hash and this tick can go on with it; false when the tick should skip the row
 * (tag lookup failed, torrent not visible yet, row merged into another, or the tag never
 * registered and the row was marked failed).
 */
async function resolveAsyncTagDownload(
  download: GameDownload,
  downloader: Downloader
): Promise<boolean> {
  const originalTag = download.downloadHash;
  let resolvedHash: string | null;
  try {
    resolvedHash = await DownloaderManager.findDownloadByTag(downloader, originalTag);
  } catch (error) {
    // Auth/transport/API failure — the torrent's visibility is unknown.
    // Skip this cycle without incrementing the miss counter, otherwise
    // a client outage would falsely mark the download failed.
    igdbLogger.warn(
      { error, downloadId: download.id, tag: originalTag },
      "Correlation tag lookup failed — skipping this cycle"
    );
    return false;
  }
  if (resolvedHash) {
    const outcome = await storage.updateGameDownloadHash(download.id, resolvedHash);
    // The tag is done with this row either way, so drop any accumulated
    // misses now instead of leaving the entry resident until the row hits
    // a terminal state.
    downloadTagMissCount.delete(download.id);
    if (outcome === "merged") {
      // The tag row was dropped because a real-hash row already tracks
      // this torrent (claim race). The stale object is gone, so stop
      // here rather than updating ownership or importing a dead id.
      igdbLogger.info(
        { downloadId: download.id, tag: originalTag, resolvedHash },
        "Correlation tag row merged into existing real-hash row — skipping"
      );
      return false;
    }
    // Normalize to match what storage just persisted, so the in-memory
    // row doesn't diverge from the DB for the rest of this tick.
    download.downloadHash = normalizeDownloadHash(resolvedHash);
    igdbLogger.info(
      { downloadId: download.id, tag: originalTag, resolvedHash },
      "Resolved async qBittorrent hash for tracked download"
    );
    return true;
  }
  // Torrent hasn't appeared yet. Bound the retry so an add
  // that the client silently dropped can't stay "downloading"
  // forever.
  const tagMisses = (downloadTagMissCount.get(download.id) ?? 0) + 1;
  downloadTagMissCount.set(download.id, tagMisses);
  if (tagMisses >= ASYNC_TAG_RESOLVE_THRESHOLD) {
    downloadTagMissCount.delete(download.id);
    await storage.updateGameDownloadStatus(
      download.id,
      "failed",
      "The download client never registered this download."
    );
    notifyUser("downloadUpdate", download.gameId);
    const unregisteredGame = await storage.getGame(download.gameId);
    emitDownloadFailed(
      download,
      unregisteredGame,
      "The download client never registered this download."
    );
    // Mirror the normal error path: reset the game to "wanted"
    // only when no sibling download for the same game is still
    // actively downloading.
    await replayAfterMainFailure(storage, download);
    const failedGame = await storage.getGame(download.gameId);
    if (await shouldResetGameAfterFailure(download, failedGame)) {
      await applyFailureStatus(storage, download, failedGame);
      igdbLogger.debug(
        { gameId: download.gameId, oldStatus: failedGame?.status, newStatus: "wanted" },
        "Reset game status after async tag resolution failure"
      );
    }
    igdbLogger.warn(
      {
        downloadId: download.id,
        tag: originalTag,
        threshold: ASYNC_TAG_RESOLVE_THRESHOLD,
      },
      "Async qBittorrent tag resolution exceeded threshold — marking as failed"
    );
    return false;
  }
  igdbLogger.debug(
    { downloadId: download.id, tag: originalTag, tagMisses },
    "Async qBittorrent download not yet visible — skipping"
  );
  return false;
}

async function runDownloadStatusCheck() {
  const downloadingDownloads = await storage.getDownloadingGameDownloads();

  if (downloadingDownloads.length === 0) {
    return;
  }

  igdbLogger.info({ downloadingCount: downloadingDownloads.length }, "Checking download status");

  // Prune stale entries from downloadMissCount (e.g. downloads removed from DB while still downloading)
  const activeDownloadIds = new Set(downloadingDownloads.map((d) => d.id));
  downloadMissCount.forEach((_, key) => {
    if (!activeDownloadIds.has(key)) {
      downloadMissCount.delete(key);
    }
  });
  for (const tracked of [downloadTagMissCount, downloadErrorSince, lastSeenRemote]) {
    tracked.forEach((_, key) => {
      if (!activeDownloadIds.has(key)) {
        tracked.delete(key);
      }
    });
  }

  // Group by downloader
  const downloadsByDownloader = new Map<string, typeof downloadingDownloads>();
  for (const d of downloadingDownloads) {
    const list = downloadsByDownloader.get(d.downloaderId) || [];
    list.push(d);
    downloadsByDownloader.set(d.downloaderId, list);
  }

  const entries = Array.from(downloadsByDownloader.entries());
  for (const [downloaderId, downloads] of entries) {
    try {
      const downloader = await storage.getDownloader(downloaderId);
      if (!downloader || !downloader.enabled) continue;

      // throwOnError: an unreachable client must not look like a client that
      // no longer has any of our downloads, or an outage would mark them all
      // failed. The catch at the bottom skips this downloader for the tick.
      const activeDownloads = await DownloaderManager.getAllDownloads(downloader, {
        throwOnError: true,
      });
      const activeDownloadMap = new Map(activeDownloads.map((t) => [t.id.toLowerCase(), t]));

      igdbLogger.debug(
        {
          downloaderId,
          activeDownloadCount: activeDownloads.length,
          trackingCount: downloads.length,
        },
        "Checking downloads for downloader"
      );

      for (const download of downloads) {
        // Defensive: getDownloadingGameDownloads excludes terminal failed rows,
        // but a status written after that query ran could still surface one here.
        // Skip it rather than restarting a new miss cycle. The guard also covers
        // MemStorage, whose filter is narrower (status === "downloading").
        if (download.status === "failed" && download.downloadHash.startsWith("questarr-add-")) {
          continue;
        }
        // For async qBittorrent adds, the tracking record may have been created
        // with the correlation tag as a temporary downloadHash (the real hash
        // wasn't known upfront). Resolve it now so we can match the torrent.
        if (
          download.downloadHash.startsWith("questarr-add-") &&
          !(await resolveAsyncTagDownload(download, downloader))
        ) {
          continue;
        }

        // Skip rows whose import is already in flight — an earlier tick's
        // processImport() is still extracting (large archives take minutes).
        // Re-invoking here would start a second extraction into the same
        // directory and clobber the in-flight one.
        if (importManager.isImportInFlight(download.id)) {
          igdbLogger.debug(
            { downloadId: download.id, status: download.status },
            "Skipping download — import already in progress"
          );
          continue;
        }

        // A mid-import status with no import running means the process stopped
        // (restart, crash) while importing. Nothing would ever pick the row up
        // again, so hand it to the user through Pending Imports.
        if (download.status === "unpacking" || download.status === "completed_pending_import") {
          await recoverInterruptedImport(download);
          continue;
        }

        // Match by hash/ID (handle case sensitivity just in case)
        let remoteDownload = activeDownloadMap.get(download.downloadHash.toLowerCase());

        // For Usenet clients (SABnzbd, NZBGet), getAllDownloads() only returns
        // queue items. Once a download finishes it moves to history and disappears
        // from the queue. Fall back to a direct per-item check so history items
        // are found before declaring the download missing.
        if (!remoteDownload) {
          let individualStatus: Awaited<ReturnType<typeof DownloaderManager.getDownloadStatus>>;
          try {
            // throwOnError so a transient fetch failure surfaces here distinctly
            // from a confirmed "not found" (a clean null) -- otherwise an
            // outage would look identical to genuine absence and could
            // eventually trip the miss-threshold fallback below, wrongly
            // marking an active download as failed.
            individualStatus = await DownloaderManager.getDownloadStatus(
              downloader,
              download.downloadHash,
              { throwOnError: true }
            );
          } catch (error) {
            igdbLogger.warn(
              { error, downloadId: download.id, downloadHash: download.downloadHash },
              "Individual download status lookup failed — skipping this cycle without counting a miss"
            );
            continue;
          }
          if (individualStatus) {
            remoteDownload = individualStatus;
          }
        }

        if (remoteDownload) {
          // Clear any previous miss count — download is alive.
          downloadMissCount.delete(download.id);
          lastSeenRemote.set(download.id, {
            progress: remoteDownload.progress,
            status: remoteDownload.status,
          });
          if (remoteDownload.status !== "error") {
            downloadErrorSince.delete(download.id);
          }

          igdbLogger.debug(
            {
              item: download.downloadTitle,
              status: remoteDownload.status,
              progress: remoteDownload.progress,
              dbStatus: download.status,
              dbHash: download.downloadHash,
              found: true,
            },
            "Checking download status"
          );

          // Check for completion — exclude post-processing statuses so usenet
          // downloads in "moving"/"unpacking" phase don't trigger import early.
          const isComplete =
            remoteDownload.status === "completed" ||
            remoteDownload.status === "seeding" ||
            (remoteDownload.progress >= 100 &&
              remoteDownload.status !== "unpacking" &&
              remoteDownload.status !== "repairing");

          if (isComplete) {
            await handleCompletedDownload(download, downloader, remoteDownload);
          } else {
            await syncRunningDownloadStatus(download, remoteDownload);
          }
        } else {
          // Download missing from downloader
          // NOTE: This could happen for several reasons:
          // 1. Download completed and was removed by the user
          // 2. Download failed and was manually removed
          // 3. Download was cancelled by the user
          // 4. Downloader was cleared/reset
          // 5. SABnzbd/usenet: brief transition window between queue and history
          // Currently, we assume completion, but this may not always be correct.
          // TODO: Consider adding a user preference to handle this scenario differently
          // (e.g., reset to "wanted" status, or require manual confirmation)

          // Guard against false "not found" during brief queue→history transitions
          // (common with SABnzbd post-processing). Only act after several consecutive misses.
          const misses = (downloadMissCount.get(download.id) ?? 0) + 1;
          downloadMissCount.set(download.id, misses);

          igdbLogger.debug(
            {
              downloadId: download.id,
              downloadHash: download.downloadHash,
              misses,
              threshold: DOWNLOAD_MISS_THRESHOLD,
            },
            "SABnzbd: download miss count"
          );

          if (misses < DOWNLOAD_MISS_THRESHOLD) {
            igdbLogger.warn(
              {
                gameId: download.gameId,
                downloadId: download.id,
                downloadTitle: download.downloadTitle,
                downloadHash: download.downloadHash,
                misses,
                threshold: DOWNLOAD_MISS_THRESHOLD,
              },
              "Download not found in downloader - will retry before marking as completed"
            );
            continue;
          }

          const lastSeen = lastSeenRemote.get(download.id);
          if (
            lastSeen &&
            (lastSeen.progress >= PROBABLY_FINISHED_PROGRESS ||
              PROBABLY_FINISHED_STATUSES.has(lastSeen.status))
          ) {
            // It was finished or nearly so: a client that drops jobs once they
            // complete (SABnzbd/NZBGet without history, qBittorrent removing at
            // ratio 0) did this, not a failure. Failing it would reset the game
            // to "wanted" and auto-search would grab the same release again.
            downloadMissCount.delete(download.id);
            lastSeenRemote.delete(download.id);
            await handleProbablyFinishedDisappearance(download, lastSeen.progress);
            continue;
          }

          // Threshold reached. A download disappearing from the downloader (queue and
          // history) is far more consistent with a failure that a cleanup script or the
          // user removed (e.g. SABnzbd repair failure, torrent client "remove on error")
          // than with a genuinely completed download vanishing — completed jobs normally
          // stay in history/queue until explicitly cleared. Treat it as failed rather than
          // assuming success, so the game isn't silently marked "owned" with nothing
          // actually downloaded.
          downloadMissCount.delete(download.id);
          await failDisappearedDownload(download);
        }
      }
    } catch (error) {
      igdbLogger.error({ error, downloaderId }, "Error checking downloader status");
      for (const dl of downloads) {
        downloadMissCount.delete(dl.id);
      }
    }
  }
}

/**
 * Whether the row is still there. The tick works on a snapshot taken before the downloader was
 * asked, so a link the user removed meanwhile must not be settled (and must not move the game's
 * status) by this pass.
 */
async function isStillTracked(download: GameDownload): Promise<boolean> {
  let current: GameDownload | undefined;
  try {
    current = await storage.getGameDownload(download.id);
  } catch (error) {
    // A failed read is not a confirmed removal: settle as before rather than drop the outcome.
    igdbLogger.warn(
      { err: error, downloadId: download.id },
      "Could not confirm the download link is still there; continuing"
    );
    return true;
  }
  if (current) return true;
  igdbLogger.info(
    { downloadId: download.id, gameId: download.gameId },
    "Download link was removed while its status was being checked; leaving the game alone"
  );
  return false;
}

/**
 * Fails a download that vanished from its client before completing, resets the game to
 * "wanted" unless a sibling download is still on its way, and notifies the user.
 */
async function failDisappearedDownload(download: GameDownload): Promise<void> {
  if (!(await isStillTracked(download))) return;
  // Fetch game info for better logging and notification
  const game = await storage.getGame(download.gameId);
  const gameTitle = game ? game.title : download.downloadTitle;

  igdbLogger.warn(
    {
      gameId: download.gameId,
      downloadId: download.id,
      downloadTitle: download.downloadTitle,
      gameTitle,
      downloadHash: download.downloadHash,
    },
    "Download not found in downloader - marking as failed. " +
      "This could indicate the download failed and was removed by the downloader " +
      "or a cleanup script, or was manually removed."
  );

  const missedSettings = await storage.getUserSettings(game?.userId ?? "");
  const missedPrefs = resolvePrefs(missedSettings);

  // Leave the game status alone while a sibling download is still in progress, as
  // on the async tag-resolution failure path above.
  const willResetGame = await shouldResetGameAfterFailure(download, game);

  const missedErrorMessage = willResetGame
    ? "Download disappeared from the downloader before completing. It may have " +
      'failed and been automatically removed; the game was reset to "wanted" so ' +
      "it can be re-searched. If it actually finished, you may need to import it manually."
    : "Download disappeared from the downloader before completing. It may have " +
      "failed and been automatically removed. If it actually finished, you may need " +
      "to import it manually.";

  await storage.updateGameDownloadStatus(download.id, "failed", missedErrorMessage);
  notifyUser("downloadUpdate", download.gameId);
  emitDownloadFailed(download, game, missedErrorMessage);

  await replayAfterMainFailure(storage, download);
  if (willResetGame) {
    await applyFailureStatus(storage, download, game);
  }

  if (missedPrefs.downloadFailed.inApp || missedPrefs.downloadFailed.apprise) {
    const notification = await storage.addNotification({
      type: "error",
      title: "Download Failed",
      message: `Download for "${gameTitle}" disappeared from the download client before completing and has been marked as failed. If it actually finished, you may need to import it manually.`,
      link: `modal:game:${download.gameId}`,
      userId: game?.userId ?? undefined,
    });
    if (missedPrefs.downloadFailed.inApp)
      notifyUser("notification", notification, notification.userId);
    if (missedPrefs.downloadFailed.apprise) void appriseClient.send(notification);
  }

  igdbLogger.info(
    { gameId: download.gameId, gameTitle, resetGameToWanted: willResetGame },
    willResetGame
      ? "Marked download as failed and reset game status to 'wanted' after it " +
          "disappeared from the downloader"
      : "Marked download as failed after it disappeared from the downloader " +
          "(game status left unchanged — an active sibling download or an " +
          "already-non-owned status)"
  );
}

/**
 * Handles a download the client reports as finished: starts the import pipeline when
 * post-processing is on (or flags it for manual review when no remote path is known),
 * otherwise marks it delivered, then notifies the frontend, webhook and user.
 */
async function handleCompletedDownload(
  download: GameDownload,
  downloader: Downloader,
  remoteDownload: DownloadStatus
): Promise<void> {
  if (!(await isStillTracked(download))) return;
  igdbLogger.info(
    {
      item: download.downloadTitle,
      status: remoteDownload.status,
      progress: remoteDownload.progress,
    },
    "Download completed"
  );

  // Fetch game title for notification
  const game = await storage.getGame(download.gameId);
  const gameTitle = game ? game.title : download.downloadTitle;
  const importConfig = await storage.getImportConfig(game?.userId ?? undefined);

  let shouldSendCompletionNotification = true;

  if (importConfig.enablePostProcessing && !remoteDownload.linkOnly) {
    const details = await DownloaderManager.getDownloadDetails(downloader, download.downloadHash);
    if (details?.downloadDir) {
      const remoteImportPath = resolveRemoteImportPath({
        ...details,
        downloadDir: details.downloadDir,
      });
      // Not awaited: an extraction can take many minutes, and this tick
      // still has other downloads to check. ImportManager tracks the
      // running import, which the next ticks skip.
      importManager.processImport(download.id, remoteImportPath).catch((error) => {
        igdbLogger.error(
          { error, downloadId: download.id, remoteImportPath },
          "Failed to start import pipeline after download completion"
        );
      });
    } else {
      shouldSendCompletionNotification = false;
      await storage.updateGameDownloadStatus(download.id, "manual_review_required");
      igdbLogger.warn(
        {
          downloadId: download.id,
          downloadHash: download.downloadHash,
          downloaderId: downloader.id,
        },
        "Download completed but no remote path was available for import"
      );
      try {
        const notification = await storage.addNotification({
          type: "warning",
          title: "Import needs attention",
          message: `"${gameTitle}" finished downloading but the file path could not be resolved from the download client. Check Settings → Path Mappings or trigger the import manually.`,
          link: "/downloads",
          userId: game?.userId ?? undefined,
        });
        notifyUser("notification", notification, notification.userId);
      } catch (notifErr) {
        igdbLogger.error(
          { notifErr, downloadId: download.id },
          "Failed to create path-unavailable notification"
        );
      }
    }
  } else {
    // Update DB - mark as completed
    await storage.updateGameDownloadStatus(
      download.id,
      "completed",
      undefined,
      // Only what the adapter reported: an answer without the flag (an error response, say)
      // leaves the mode unrecorded, and replay falls back to the downloader's setting.
      remoteDownload.linkOnly
    );
    // With post-processing on, the import records it once the files are in place
    // (a link-only download is never imported: the user fetches it from the link, so its
    // files are not installed and the installed-version baseline must stay where it is).
    if (!remoteDownload.linkOnly) {
      await recordDeliveredVersion(storage, download);
    } else {
      await replayAfterLinkOnlySettle(download);
    }

    // Update Game status to 'owned' (which means we have the files), unless
    // the user already moved it past that (e.g. an update for a game they're playing).
    await applyDeliveredStatus(storage, download, game);

    igdbLogger.info(
      { gameId: download.gameId, downloadId: download.id },
      "Updated game status to 'owned' after completion"
    );
  }

  // Notify frontend to refresh downloads for this game.
  // TODO: scope this to a per-user socket room once multi-user socket auth is wired up.
  notifyUser("downloadUpdate", download.gameId);

  // Send notification
  const message = `Download finished for ${gameTitle}`;
  // The webhook means "finished in the client": it does not depend on the in-app flag.
  emitDownloadCompleted(download, gameTitle, game?.userId);
  const dlSettings = await storage.getUserSettings(game?.userId ?? "");
  const dlPrefs = resolvePrefs(dlSettings);
  if (
    shouldSendCompletionNotification &&
    (dlPrefs.downloadCompleted.inApp || dlPrefs.downloadCompleted.apprise)
  ) {
    const notification = await storage.addNotification({
      type: "success",
      title: "Download Completed",
      message,
      link: `/games/${encodeURIComponent(download.gameId)}`,
      userId: game?.userId ?? undefined,
    });
    if (dlPrefs.downloadCompleted.inApp)
      notifyUser("notification", notification, notification.userId);
    if (dlPrefs.downloadCompleted.apprise) void appriseClient.send(notification);
  }
}

/**
 * Mirrors a still-running download's client state (downloading, paused, error) onto its
 * row and game. A client error is tolerated for a grace period on torrents, then fails the
 * download, notifies the user and resets the game unless another main release is in flight.
 */
async function syncRunningDownloadStatus(
  download: GameDownload,
  remoteDownload: DownloadStatus
): Promise<void> {
  // Sync download status with actual status from downloader
  let newDownloadStatus: "downloading" | "paused" | "failed" | "completed" = "downloading";
  let newGameStatus: "wanted" | "downloading" | "owned" = "downloading";
  let newErrorMessage: string | null = null;
  let isDefinitiveError = false;

  if (remoteDownload.status === "error") {
    const remoteError =
      remoteDownload.error?.trim() || "Aborted by downloader (no details provided)";
    const now = Date.now();
    const errorSince = downloadErrorSince.get(download.id) ?? now;
    downloadErrorSince.set(download.id, errorSince);
    const isTorrent = (remoteDownload.downloadType ?? download.downloadType) !== "usenet";

    if (isTorrent && now - errorSince < TORRENT_ERROR_GRACE_MS) {
      // Keep tracking it: the client may recover (tracker back, disk
      // remounted) and finish the download, which would never be
      // imported once the row is "failed". Show the error meanwhile.
      newDownloadStatus = download.status === "paused" ? "paused" : "downloading";
      newErrorMessage = remoteError;
      if (errorSince === now) {
        igdbLogger.warn(
          { title: download.downloadTitle, error: remoteError },
          "Download client reports an error — waiting to see if it clears"
        );
      }
    } else {
      downloadErrorSince.delete(download.id);
      newDownloadStatus = "failed";
      newGameStatus = "wanted"; // Reset to wanted on error
      newErrorMessage = remoteError;
      isDefinitiveError = true;
      igdbLogger.warn(
        { title: download.downloadTitle, error: newErrorMessage },
        "Download error detected"
      );
    }
  } else if (remoteDownload.status === "paused") {
    newDownloadStatus = "paused";
    newGameStatus = "downloading"; // Still consider it downloading (user can resume)
  } else if (remoteDownload.status === "downloading") {
    newDownloadStatus = "downloading";
    newGameStatus = "downloading";
  }

  const previousErrorMessage = download.errorMessage ?? null;
  const shouldUpdateStatus = download.status !== newDownloadStatus;
  // Only a pass that is about to write needs to know the link is still there.
  if ((shouldUpdateStatus || isDefinitiveError) && !(await isStillTracked(download))) return;
  const shouldUpdateErrorMessage = previousErrorMessage !== newErrorMessage;
  const shouldPersistDownloadUpdate = shouldUpdateStatus || shouldUpdateErrorMessage;

  // Only update if tracked status or error details changed.
  if (shouldPersistDownloadUpdate) {
    await storage.updateGameDownloadStatus(download.id, newDownloadStatus, newErrorMessage);
    igdbLogger.debug(
      {
        title: download.downloadTitle,
        oldStatus: download.status,
        newStatus: newDownloadStatus,
        oldErrorMessage: previousErrorMessage,
        newErrorMessage,
      },
      "Updated download status"
    );
    // Notify frontend to refresh downloads for this game.
    // TODO: scope this to a per-user socket room once multi-user socket auth is wired up.
    notifyUser("downloadUpdate", download.gameId);
  }

  if (isDefinitiveError && shouldPersistDownloadUpdate) {
    const game = await storage.getGame(download.gameId);
    const gameTitle = game?.title ?? download.downloadTitle;
    const settings = await storage.getUserSettings(game?.userId ?? "");
    const prefs = resolvePrefs(settings);
    const message = `Download aborted for "${gameTitle}": ${newErrorMessage}`;
    emitDownloadFailed(download, game, newErrorMessage ?? "Download aborted");

    if (prefs.downloadFailed.inApp || prefs.downloadFailed.apprise) {
      // A failing notification must not skip the game-status settlement below.
      try {
        const notification = await storage.addNotification({
          type: "error",
          title: "Download Aborted",
          message,
          link: `modal:game:${download.gameId}`,
          userId: game?.userId ?? undefined,
        });
        if (prefs.downloadFailed.inApp) {
          notifyUser("notification", notification, notification.userId);
        }
        if (prefs.downloadFailed.apprise) void appriseClient.send(notification);
      } catch (notifyError) {
        igdbLogger.warn(
          { err: notifyError, downloadId: download.id },
          "Failed to send download aborted notification"
        );
      }
    }
  }

  // Update game status
  // If we're about to reset to "wanted" (error case), check whether any
  // sibling download for the same game is still actively downloading.
  // If so, leave the game status as-is to avoid a false regression.
  let skipGameStatusUpdate = false;
  if (newGameStatus === "wanted") {
    // Only another main release still on its way keeps the status: a paused patch
    // has no bearing on whether the base game arrived.
    if (await hasMainReleaseInFlight(storage, download)) {
      skipGameStatusUpdate = true;
    }
  }

  if (newGameStatus === "wanted") await replayAfterMainFailure(storage, download);
  const game = await storage.getGame(download.gameId);
  if (
    !skipGameStatusUpdate &&
    game &&
    game.status !== newGameStatus &&
    !keepsStatusDuringDownloads(game.status)
  ) {
    if (newGameStatus === "wanted") {
      // A main release delivered meanwhile keeps the game owned instead.
      await applyFailureStatus(storage, download, game);
    } else {
      await storage.updateGameStatus(
        download.gameId,
        { status: newGameStatus },
        { preserveCurated: true }
      );
    }
    igdbLogger.debug(
      { gameId: download.gameId, oldStatus: game.status, newStatus: newGameStatus },
      "Updated game status"
    );
  }
}

/**
 * Hands a download whose import was cut short (the process stopped mid-import) to the
 * user: Pending Imports lists "manual_review_required" rows and lets them retry.
 */
async function recoverInterruptedImport(download: GameDownload): Promise<void> {
  igdbLogger.warn(
    { downloadId: download.id, status: download.status },
    "Import was interrupted before it finished — moving it to manual review"
  );
  await storage.updateGameDownloadStatus(
    download.id,
    "manual_review_required",
    "The import was interrupted before it finished (Questarr was probably restarted). " +
      "Review it to run the import again."
  );
  notifyUser("downloadUpdate", download.gameId);

  const game = await storage.getGame(download.gameId);
  try {
    const notification = await storage.addNotification({
      type: "warning",
      title: "Import needs attention",
      message: `The import of "${game?.title ?? download.downloadTitle}" was interrupted. Review it in Pending Imports to run it again.`,
      link: "/downloads",
      userId: game?.userId ?? undefined,
    });
    notifyUser("notification", notification, notification.userId);
  } catch (error) {
    igdbLogger.error(
      { error, downloadId: download.id },
      "Failed to create interrupted-import notification"
    );
  }
}

/**
 * A download that vanished from its client once finished (or nearly): with post-processing
 * the user imports it from Pending Imports; without it, it counts as completed, as a
 * finished download normally would. The game is never reset to "wanted".
 */
/** Download ids whose completion was already published, so a later poll can't repeat it. */
const completionEmitted = new Set<string>();

function emitDownloadCompleted(
  download: GameDownload,
  gameTitle: string,
  userId: string | null | undefined
): void {
  if (completionEmitted.has(download.id)) return;
  completionEmitted.add(download.id);
  emitWebhookEvent(
    "download.completed",
    {
      gameId: download.gameId,
      gameTitle,
      downloadId: download.id,
      downloadTitle: download.downloadTitle,
    },
    userId
  );
}

function emitDownloadFailed(
  download: GameDownload,
  game: { title: string; userId: string | null } | null | undefined,
  reason: string
): void {
  emitWebhookEvent(
    "download.failed",
    {
      gameId: download.gameId,
      gameTitle: game?.title ?? download.downloadTitle,
      downloadId: download.id,
      downloadTitle: download.downloadTitle,
      reason,
    },
    game?.userId
  );
}

/**
 * Whether a failed download should send its game back to "wanted": the game must still be
 * in a status the download had set, and no sibling download of it may still be in progress
 * (that would be a false regression).
 */
async function shouldResetGameAfterFailure(
  download: GameDownload,
  game: { status: string | null } | null | undefined
): Promise<boolean> {
  if (!game || game.status === "wanted" || keepsStatusDuringDownloads(game.status)) return false;
  const siblings = await storage.getDownloadsByGameId(download.gameId);
  return !siblings.some((s) => s.id !== download.id && ACTIVE_DOWNLOAD_STATUSES.has(s.status));
}

/**
 * Patches delivered locally while a link-only main was in flight waited for it: replay them now
 * that it settled, without taking the main's own version. The game is read again (an import may
 * have recorded the installed version meanwhile) and the replay only lands on a version that is
 * really installed, since a link-only main put nothing on disk. Best effort, with one retry for
 * a transient failure: the main row is already completed, so no later pass revisits it, and
 * library settlement must not wait on it.
 */
async function replayAfterLinkOnlySettle(download: GameDownload): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const settledGame = await storage.getGame(download.gameId);
      if (settledGame?.installedVersion?.trim()) {
        await replayAfterMainFailure(storage, download);
      }
      return;
    } catch (error) {
      igdbLogger.warn(
        { err: error, downloadId: download.id, gameId: download.gameId, attempt },
        "Could not replay patches after a link-only completion"
      );
    }
  }
}

async function handleProbablyFinishedDisappearance(
  download: GameDownload,
  lastProgress: number
): Promise<void> {
  if (!(await isStillTracked(download))) return;
  const game = await storage.getGame(download.gameId);
  const gameTitle = game?.title ?? download.downloadTitle;
  const importConfig = await storage.getImportConfig(game?.userId ?? undefined);

  igdbLogger.warn(
    { downloadId: download.id, gameId: download.gameId, lastProgress },
    "Download disappeared from the downloader after finishing — the client probably " +
      "removed it on completion"
  );

  if (!importConfig.enablePostProcessing) {
    // The delivery mode decides whether this job put files on disk. When it cannot be read, park
    // the row for review instead of guessing: completing it would either record a version for
    // files that were never fetched or drop the version of files that were, for good.
    let linkOnly: boolean;
    try {
      linkOnly = await readLinkOnlyMode(storage, download);
    } catch (error) {
      igdbLogger.warn(
        { err: error, downloadId: download.id, gameId: download.gameId },
        "Could not read the downloader mode for a vanished download; leaving it for review"
      );
      await storage.updateGameDownloadStatus(
        download.id,
        "manual_review_required",
        "The download client removed this download once it finished, and its delivery mode " +
          "could not be read. Review it to record the installed version."
      );
      notifyUser("downloadUpdate", download.gameId);
      emitDownloadCompleted(download, gameTitle, game?.userId);
      return;
    }
    // Store the mode this settlement acted on, so a later switch of the downloader's setting
    // cannot make replay treat the row differently from how its own version was handled here.
    await storage.updateGameDownloadStatus(download.id, "completed", undefined, linkOnly);
    // A link-only job that vanished was never fetched to disk: it must not move the
    // installed-version baseline, but the patches that waited for it can now replay.
    if (linkOnly) {
      await replayAfterLinkOnlySettle(download);
    } else {
      await recordDeliveredVersion(storage, download);
    }
    await applyDeliveredStatus(storage, download, game);
    notifyUser("downloadUpdate", download.gameId);
    emitDownloadCompleted(download, gameTitle, game?.userId);
    return;
  }

  await storage.updateGameDownloadStatus(
    download.id,
    "manual_review_required",
    "The download client removed this download once it finished, so its files could not " +
      "be located automatically. Review it and point the import at the downloaded files."
  );
  notifyUser("downloadUpdate", download.gameId);
  emitDownloadCompleted(download, gameTitle, game?.userId);
  try {
    const notification = await storage.addNotification({
      type: "warning",
      title: "Import needs attention",
      message: `"${gameTitle}" finished downloading but the download client removed it before Questarr could import it. Review it in Pending Imports and select the downloaded files.`,
      link: "/downloads",
      userId: game?.userId ?? undefined,
    });
    notifyUser("notification", notification, notification.userId);
  } catch (error) {
    igdbLogger.error(
      { error, downloadId: download.id },
      "Failed to create removed-on-completion notification"
    );
  }
}

/**
 * Whether this exact release was already grabbed for the game and failed. Auto-search
 * skips it so a release that keeps failing (or vanishing) isn't downloaded in a loop.
 */
async function releaseAlreadyFailedForGame(gameId: string, releaseTitle: string) {
  const key = normalizeTitle(releaseTitle);
  const downloads = await storage.getDownloadsByGameId(gameId);
  return downloads.some(
    (d) => FAILED_DOWNLOAD_STATUSES.has(d.status) && normalizeTitle(d.downloadTitle) === key
  );
}

/**
 * Statuses of a download nothing more will happen to. Any other one (downloading, paused,
 * unpacking, waiting for import or for a manual review) may still change what is installed, so
 * an automatic upgrade waits for it.
 */
const SETTLED_DOWNLOAD_STATUSES = new Set(["completed", "imported", ...FAILED_DOWNLOAD_STATUSES]);

/**
 * Whether the release was already sent to a downloader for the game, whatever became of it.
 * An automatic upgrade never takes the same release twice: when the installed version did not
 * move after a download (import off, version not detected), the next cycle would otherwise
 * prove it "newer" again and download it over and over.
 */
async function releaseAlreadyGrabbedForGame(gameId: string, releaseTitle: string) {
  const key = normalizeTitle(releaseTitle);
  const downloads = await storage.getDownloadsByGameId(gameId);
  return downloads.some((d) => normalizeTitle(d.downloadTitle) === key);
}

interface AutoUpgradeInput {
  game: Pick<Game, "id" | "title" | "installedVersion">;
  userId: string;
  /** Full releases and update patches auto-search may take, already filtered and de-duplicated. */
  mainItems: SearchItem[];
  updateItems: SearchItem[];
  indexerPriorityMap: Map<string, number>;
  platform: string | null;
  prefs: NotificationPreferences;
  /** The user's download rules (JSON), for the same-version swap settings. */
  downloadRules?: string | null;
}

/**
 * Score of the release that is installed, for a same-version swap: the last full release
 * downloaded for the game, as it scores in this very search. Reading it from the current
 * results keeps the comparison fair (same profile, same indexer data, same xREL state); a
 * release no longer listed has no known score, and then nothing is swapped.
 */
function installedReleaseScore(
  installedVersion: string | null | undefined,
  downloads: readonly Pick<GameDownload, "status" | "downloadTitle" | "category" | "addedAt">[],
  ranked: readonly SearchItem[]
): number | null {
  let installed: (typeof downloads)[number] | null = null;
  for (const download of downloads) {
    if (download.status !== "completed" && download.status !== "imported") continue;
    const category = download.category ?? categorizeDownload(download.downloadTitle).category;
    if (category !== "main") continue;
    // addedAt, not completedAt: the latter is cleared when a download becomes "imported".
    // Downloads come newest first, so the first one wins a tie.
    const at = download.addedAt?.getTime() ?? 0;
    if (installed === null || at > (installed.addedAt?.getTime() ?? 0)) installed = download;
  }
  if (!installed) return null;

  // A name that carries another version than the installed one is not what is on disk.
  const version = extractVersionFromReleaseName(installed.downloadTitle);
  if (version && installedVersion && compareVersions(version, installedVersion) !== 0) return null;

  const key = normalizeTitle(installed.downloadTitle);
  const listed = ranked.find((item) => normalizeTitle(item.title) === key);
  return listed?.evaluation?.score ?? null;
}

/** The release the "auto" policy would take for an owned game, or why it takes none. */
export async function decideAutoUpgrade({
  game,
  mainItems,
  updateItems,
  indexerPriorityMap,
  downloadRules,
}: Pick<
  AutoUpgradeInput,
  "game" | "mainItems" | "updateItems" | "indexerPriorityMap" | "downloadRules"
>): Promise<UpgradeDecision<SearchItem> & { installedScore?: number | null }> {
  const patches = new Set(updateItems);
  // No ranking without a score on every release: nothing is taken, the user is only notified.
  const ranked = rankAutoDownloadCandidates([...mainItems, ...updateItems], indexerPriorityMap);
  const swap = upgradeSwapRules(downloadRules ?? null);
  const installedScore =
    swap.cutoffScore === null
      ? null
      : installedReleaseScore(
          game.installedVersion,
          await storage.getDownloadsByGameId(game.id),
          ranked
        );
  const candidates = [];
  for (const item of ranked) {
    // A release that was grabbed before (failed or not) is not taken again; the next best one
    // may still qualify.
    if (await releaseAlreadyGrabbedForGame(game.id, item.title)) continue;
    candidates.push({
      item,
      title: item.title,
      category: patches.has(item) ? ("update" as const) : ("main" as const),
      score: item.evaluation?.score ?? 0,
    });
  }
  const decision = decideUpgrade(candidates, {
    installedVersion: game.installedVersion,
    installedScore,
    cutoffScore: swap.cutoffScore,
    minScoreGain: swap.minScoreGain,
    preferPatches: swap.preferPatches,
  });
  return { ...decision, installedScore };
}

/**
 * Shared by the upgrade grabs: the stored hold check (a release held once must not go through
 * on a later cycle when the AI check fails open), the download itself, and its tracking. A patch
 * is meant to be a patch, so only the other hold reasons apply to it. Returns the downloader's
 * name, or null when nothing was started.
 */
async function startHeldChecksGrab(input: {
  game: Pick<Game, "id" | "title">;
  item: SearchItem;
  platform: string | null;
  category: "main" | "update";
  label: string;
}): Promise<{ downloaderName: string | null } | null> {
  const { game, item, label } = input;
  const releaseKey = normalizeTitle(item.title);
  if (await storage.hasAiAutoDownloadHold(game.id, releaseKey)) {
    igdbLogger.debug(
      { gameTitle: game.title, releaseTitle: item.title },
      `${label} skipped: release already held for review`
    );
    return null;
  }
  const holdReason = await getAiAutoDownloadHoldReason(item, input.platform, game.title, {
    allowPatch: input.category === "update",
  });
  if (holdReason) {
    await storage.recordAiAutoDownloadHold({
      gameId: game.id,
      releaseTitle: releaseKey,
      reason: holdReason,
    });
    igdbLogger.info(
      { gameTitle: game.title, releaseTitle: item.title, reason: holdReason },
      `${label} held back for review`
    );
    return null;
  }

  const downloaders = await storage.getEnabledDownloaders();
  if (downloaders.length === 0) return null;
  const result = await DownloaderManager.addDownloadWithFallback(downloaders, {
    url: item.link,
    title: item.title,
    ...(item.downloadType === "usenet" ? { downloadType: "usenet" as const } : {}),
  });
  if (!result?.success || !result.id || !result.downloaderId) return null;

  try {
    await storage.addGameDownload({
      gameId: game.id,
      downloaderId: result.downloaderId,
      downloadHash: result.id,
      downloadTitle: item.title,
      status: "downloading",
      downloadType: item.downloadType,
      category: input.category,
    });
  } catch (error) {
    // An untracked job would be invisible to the "already grabbed" check and downloaded again
    // next cycle, so it is cancelled; the release is tried again then.
    const downloader = downloaders.find((d) => d.id === result.downloaderId);
    const removed = downloader
      ? await DownloaderManager.removeDownload(downloader, result.id, true)
      : { success: false, message: "downloader not found" };
    igdbLogger.error(
      { gameTitle: game.title, releaseTitle: item.title, error, cancelled: removed.success },
      `${label} could not be tracked, download cancelled`
    );
    return null;
  }
  return { downloaderName: downloaders.find((d) => d.id === result.downloaderId)?.name ?? null };
}

/** In-app and Apprise notification for a started upgrade grab; a failure is only logged. */
async function notifyGrabStarted(
  prefs: NotificationPreferences,
  userId: string,
  game: Pick<Game, "id" | "title">,
  title: string,
  message: string
): Promise<void> {
  if (!prefs.autoDownload.inApp && !prefs.autoDownload.apprise) return;
  try {
    const notification = await storage.addNotification({
      userId,
      type: "success",
      title,
      message,
      link: `/games/${encodeURIComponent(game.id)}`,
    });
    if (prefs.autoDownload.inApp) notifyUser("notification", notification, notification.userId);
    if (prefs.autoDownload.apprise) void appriseClient.send(notification);
  } catch (error) {
    igdbLogger.warn({ gameTitle: game.title, error }, "Failed to notify about the upgrade");
  }
}

/**
 * "auto" upgrade policy: downloads the release decideUpgrade picks for an owned game, records
 * why in Activity > History and notifies. Returns true when a download was started. The game
 * keeps its status: it is still owned while the newer version downloads.
 */
async function tryAutoUpgrade(input: AutoUpgradeInput): Promise<boolean> {
  const { game, userId, prefs } = input;
  const downloads = await storage.getDownloadsByGameId(game.id);
  if (downloads.some((d) => !SETTLED_DOWNLOAD_STATUSES.has(d.status))) {
    igdbLogger.debug({ gameTitle: game.title }, "Auto-upgrade waits: a download is in progress");
    return false;
  }

  const decision = await decideAutoUpgrade(input);
  if (decision.action !== "grab") {
    igdbLogger.debug(
      {
        gameTitle: game.title,
        reason: decision.code,
        skipped: decision.skipped.map(({ candidate, code }) => ({ title: candidate.title, code })),
      },
      "Auto-upgrade: no release taken"
    );
    return false;
  }

  const item = decision.candidate.item;
  const grab = await startHeldChecksGrab({
    game,
    item,
    platform: input.platform,
    category: decision.patch ? "update" : "main",
    label: "Auto-upgrade",
  });
  if (!grab) return false;
  const { downloaderName } = grab;

  const what = decision.patch ? "update patch" : "full release";
  const score = decision.candidate.score;
  const message =
    decision.kind === "quality"
      ? `Automatic upgrade to a better release of ${decision.toVersion} (score ${score}, installed release: ${decision.installedScore ?? "?"}): same version, and the installed release scores below your cutoff.`
      : `Automatic upgrade from ${decision.fromVersion} to ${decision.toVersion} (${what}, score ${score}): the release name carries a newer version than the installed one.`;
  try {
    await storage.addDownloadEvent({
      userId,
      gameId: game.id,
      gameTitle: game.title,
      eventType: "upgrade",
      releaseTitle: item.title,
      downloaderName,
      message,
    });
  } catch (error) {
    igdbLogger.warn({ gameTitle: game.title, error }, "Failed to record the upgrade in history");
  }

  // The download is started and tracked: a failed notification must not report otherwise.
  await notifyGrabStarted(
    prefs,
    userId,
    game,
    "Upgrade Started",
    decision.kind === "quality"
      ? `${game.title}: downloading a better-scored release of ${decision.toVersion}`
      : `${game.title}: downloading ${decision.toVersion} (installed: ${decision.fromVersion})`
  );

  igdbLogger.info(
    {
      gameTitle: game.title,
      releaseTitle: item.title,
      from: decision.fromVersion,
      to: decision.toVersion,
      patch: decision.patch,
      kind: decision.kind,
    },
    "Auto-upgraded an owned game"
  );
  return true;
}

/**
 * With "include updates automatically" on, the update patch that goes with a release just taken
 * for a wanted game: the newest one that provably starts from that release's version (so it
 * cannot break the install) and leads to a newer one. Same hold checks as any auto-grab.
 * Returns true when the patch download was started; a failure here never affects the main grab.
 */
async function tryGrabCompanionUpdate(input: {
  game: Pick<Game, "id" | "title">;
  userId: string;
  mainItem: SearchItem;
  updateItems: SearchItem[];
  platform: string | null;
  prefs: NotificationPreferences;
}): Promise<boolean> {
  const { game, userId, mainItem, updateItems, prefs } = input;
  const mainVersion = extractVersionFromReleaseName(mainItem.title);
  if (!mainVersion || updateItems.length === 0) return false;

  const candidates = [];
  for (const item of updateItems) {
    if (await releaseAlreadyGrabbedForGame(game.id, item.title)) continue;
    candidates.push({
      item,
      title: item.title,
      category: "update" as const,
      score: item.evaluation?.score ?? 0,
    });
  }
  const decision = decideUpgrade(candidates, { installedVersion: mainVersion });
  if (decision.action !== "grab") return false;

  const item = decision.candidate.item;
  const grab = await startHeldChecksGrab({
    game,
    item,
    platform: input.platform,
    category: "update",
    label: "Companion update",
  });
  if (!grab) return false;

  try {
    await storage.addDownloadEvent({
      userId,
      gameId: game.id,
      gameTitle: game.title,
      eventType: "upgrade",
      releaseTitle: item.title,
      downloaderName: grab.downloaderName,
      message: `Update patch taken with the release (${decision.fromVersion} to ${decision.toVersion}): "include updates automatically" is on.`,
    });
  } catch (error) {
    igdbLogger.warn({ gameTitle: game.title, error }, "Failed to record the companion update");
  }
  await notifyGrabStarted(
    prefs,
    userId,
    game,
    "Update Started",
    `${game.title}: also downloading the update to ${decision.toVersion}`
  );
  igdbLogger.info(
    { gameTitle: game.title, releaseTitle: item.title, to: decision.toVersion },
    "Took a matching update patch with the auto-downloaded release"
  );
  return true;
}

/**
 * Runs the scheduled auto-search for every user's wanted and owned games, applying the
 * user's release filters (global blacklist, preferred groups, platform, download rules)
 * before notifying or auto-downloading.
 */
export async function checkAutoSearch() {
  igdbLogger.debug("Checking auto-search for wanted games...");
  let usersSearched = 0;
  let usersOnCooldown = 0;
  let usersFailed = 0;
  let nextEligibleAt: number | null = null;

  try {
    // Get wanted games grouped by user directly from storage (optimized)
    const gamesByUser = await storage.getWantedGamesGroupedByUser();

    // Build an indexer-priority map once for the whole run so duplicate releases from
    // multiple indexers can be de-duplicated using the user-configured indexer order.
    const enabledIndexers = await storage.getEnabledIndexers();
    const indexerPriorityMap = new Map(enabledIndexers.map((idx) => [idx.id, idx.priority]));

    for (const [userId, userGames] of Array.from(gamesByUser.entries())) {
      try {
        const settings = await storage.getUserSettings(userId);

        // Skip if auto-search is disabled
        if (!settings || !settings.autoSearchEnabled) {
          continue;
        }

        const prefs = resolvePrefs(settings);

        // Check if enough time has passed since last search
        const lastSearch = settings.lastAutoSearch
          ? new Date(settings.lastAutoSearch).getTime()
          : 0;
        const timeSinceLastSearch = Date.now() - lastSearch;
        const intervalMs = settings.searchIntervalHours * 60 * 60 * 1000;

        if (timeSinceLastSearch < intervalMs) {
          usersOnCooldown++;
          const eligibleAt = lastSearch + intervalMs;
          nextEligibleAt =
            nextEligibleAt === null ? eligibleAt : Math.min(nextEligibleAt, eligibleAt);
          continue;
        }
        usersSearched++;

        // Games are already filtered for wanted and not hidden by the storage query
        const wantedGames = userGames;
        const OWNED_STATUSES_ARRAY = Array.from(OWNED_STATUSES);
        const ownedGames = await storage.getUserGames(userId, false, OWNED_STATUSES_ARRAY);

        if (wantedGames.length === 0 && ownedGames.length === 0) {
          igdbLogger.debug({ userId }, "No wanted or owned games found");
          // Update last search time even if no games found, to avoid checking again too soon
          await storage.updateUserSettings(userId, { lastAutoSearch: new Date() });
          continue;
        }

        igdbLogger.info(
          { userId, gameCount: wantedGames.length },
          "Starting auto-search for wanted games"
        );

        let gamesWithResults = 0;

        const preferredGroups = parseJsonStringArray(settings.preferredReleaseGroups);
        const preferredPlatform = settings.preferredPlatform ?? null;
        const blacklistTerms = parseJsonStringArray(settings.releaseNameBlacklist);

        // Release scoring replaces the title match and the preferred-groups filter. If the
        // profile cannot be loaded, this cycle falls back to the previous behavior.
        let scoring: AutoSearchScoring | undefined;
        try {
          scoring = {
            config: await loadScoringConfig(userId),
            preferredPlatform,
            ...(xrelEnabledFor(settings) ? { xrelTypes: xrelTypesFor(settings) } : {}),
            // the previous cycle's result must stay usable, even with an interval above 24 h:
            // interval + the hourly tick + the run time of a long cycle, and no older
            xrelStaleMaxAgeMs: Math.max(24, settings.searchIntervalHours + 6) * 60 * 60 * 1000,
          };
        } catch (error) {
          igdbLogger.warn({ userId, error }, "Release scoring unavailable, using legacy filters");
        }

        for (const game of wantedGames) {
          try {
            // Skip unreleased games if configured to do so
            if (!settings.autoSearchUnreleased && game.releaseStatus !== "released") {
              igdbLogger.debug(
                { gameTitle: game.title, status: game.releaseStatus },
                "Skipping auto-search for unreleased game"
              );
              continue;
            }

            // Skip games that are not playable on Linux, if the user asked for that
            if (
              isLinuxAutoSearchPolicy(settings.linuxAutoSearchPolicy) &&
              shouldSkipForLinux(game, settings.linuxAutoSearchPolicy)
            ) {
              igdbLogger.debug(
                { gameTitle: game.title, policy: settings.linuxAutoSearchPolicy },
                "Skipping auto-search for game not playable on Linux"
              );
              continue;
            }

            const effectivePlatform = resolveGamePlatformPreference(game, preferredPlatform);
            // Apply platform filter first (strict), then preferred groups filter, then
            // de-duplicate releases that appear on multiple indexers (keep highest-priority indexer).
            const selectMainItems = (items: SearchItem[]) => {
              const platformFiltered = applyPreferredPlatformFilter(items, effectivePlatform);
              const groupFiltered = scoring
                ? narrowToPreferredGroupFormat(platformFiltered, scoring)
                : applyPreferredGroupsFilter(
                    platformFiltered,
                    preferredGroups,
                    settings.filterByPreferredGroups ?? false
                  );
              return deduplicateByTitle(groupFiltered, indexerPriorityMap);
            };
            const searchResult = await searchAndCategorizeItemsForGame(
              game,
              settings.downloadRules,
              indexerPriorityMap,
              blacklistTerms,
              scoring
                ? {
                    ...scoring,
                    includeAmbiguous: true,
                    ...(settings.autoDownloadEnabled ? { deferOnXrelUnavailable: true } : {}),
                  }
                : scoring,
              (categorized) => {
                const main = selectMainItems(categorized.mainItems);
                // A grab needs a clear match: an ambiguous one alone must not stop the paging
                return scoring && settings.autoDownloadEnabled
                  ? main.some(
                      (item) => item.evaluation && isAutoEligible(item.evaluation, scoring.config)
                    )
                  : main.length > 0;
              }
            );
            if (searchResult === AUTO_SEARCH_DEFERRED) continue;
            if (!searchResult) {
              // No results at all (zero results or all blacklisted) — clear the badge
              await storage.updateGameSearchResultsAvailable(game.id, false);
              continue;
            }

            // Snapshot pre-cycle availability (fetched before any writes this cycle) to gate
            // notifications on the false→true transition instead of firing every cycle.
            const wasAvailable = game.searchResultsAvailable;

            const mainItems = selectMainItems(searchResult.mainItems);

            // Handle main items
            if (mainItems.length === 0) {
              // Results found by indexers but none survive user's filters — clear the flag
              await storage.updateGameSearchResultsAvailable(game.id, false);
              continue;
            }

            gamesWithResults++;
            // Always mark as available when filtered results exist
            await storage.updateGameSearchResultsAvailable(game.id, true);

            // The release auto-download may take: the only one left, or, when the user opted
            // in, the best-scored of several that has not already failed for this game.
            // Ambiguous matches (unconfirmed group suffix) count for the badge, never for a grab.
            const autoPool = scoring
              ? mainItems.filter(
                  (item) => item.evaluation && isAutoEligible(item.evaluation, scoring.config)
                )
              : mainItems;
            let autoCandidate: SearchItem | undefined =
              autoPool.length === 1 ? autoPool[0] : undefined;
            // Set when every ranked release already failed and the user was not asked yet.
            let exhaustedSignature: string | undefined;
            if (
              autoPool.length > 1 &&
              scoring &&
              settings.autoDownloadEnabled &&
              autoPickBestEnabled(settings.downloadRules)
            ) {
              const ranked = rankAutoDownloadCandidates(autoPool, indexerPriorityMap);
              for (const candidate of ranked) {
                if (!(await releaseAlreadyFailedForGame(game.id, candidate.title))) {
                  autoCandidate = candidate;
                  break;
                }
              }
              // Every candidate already failed: nothing is picked, so the user is asked to choose.
              // Once per set of releases, also when the game already had results (a pick from
              // an earlier cycle that failed since), which the availability transition misses.
              if (!autoCandidate && ranked.length > 0) {
                const signature = picksSignature(ranked);
                if (exhaustedPicks.get(game.id) !== signature) exhaustedSignature = signature;
              }
              if (autoCandidate) {
                igdbLogger.info(
                  {
                    gameTitle: game.title,
                    releaseTitle: autoCandidate.title,
                    score: autoCandidate.evaluation?.score,
                    candidates: mainItems.length,
                  },
                  "Picked the best-scored release among several for auto-download"
                );
              }
            }

            if (autoCandidate) {
              // A single release, or the pick among several
              if (settings.autoDownloadEnabled) {
                // Auto-download if enabled
                const item = autoCandidate;

                if (item) {
                  // Keyed by the same normalized title used to de-duplicate candidates
                  // above (deduplicateByTitle) -- not the raw title -- so a hold set from
                  // one indexer's exact title formatting is still found when a later
                  // cycle returns the same release from a different indexer.
                  const releaseKey = normalizeTitle(item.title);
                  // Held releases are re-checked against storage, not re-analyzed: this
                  // both prevents a later cycle from silently auto-downloading a release
                  // flagged for review (a stale/differently-scored AI response would
                  // otherwise let it through) and avoids a repeat paid TypeSafe call for
                  // the same release every cycle.
                  const alreadyFailed = await releaseAlreadyFailedForGame(game.id, item.title);
                  const alreadyHeld =
                    !alreadyFailed && (await storage.hasAiAutoDownloadHold(game.id, releaseKey));
                  const aiHoldReason =
                    alreadyFailed || alreadyHeld
                      ? null
                      : await getAiAutoDownloadHoldReason(item, effectivePlatform, game.title);

                  if (alreadyFailed) {
                    igdbLogger.info(
                      { gameTitle: game.title, releaseTitle: item.title },
                      "Skipping auto-download: this release already failed for this game"
                    );
                  } else if (alreadyHeld) {
                    igdbLogger.debug(
                      { gameTitle: game.title },
                      "Skipping auto-download: release already held for AI review"
                    );
                  } else if (aiHoldReason) {
                    const isNewHold = await storage.recordAiAutoDownloadHold({
                      gameId: game.id,
                      releaseTitle: releaseKey,
                      reason: aiHoldReason,
                    });
                    igdbLogger.info(
                      { gameTitle: game.title, reason: aiHoldReason },
                      "Held back auto-download for AI review"
                    );
                    // Notify on the hold itself (not the game's general availability
                    // transition) so a release flagged for review is never silently
                    // dropped just because the game already had other results earlier.
                    // Wrapped separately from the hold recording above: the hold must
                    // stick even if sending the notification fails, and a failure here
                    // must not throw into the outer per-game catch -- that would abort
                    // this cycle without ever retrying (a later cycle just sees
                    // alreadyHeld and skips straight past the notification).
                    if (
                      isNewHold &&
                      (prefs.multipleResults.inApp || prefs.multipleResults.apprise)
                    ) {
                      try {
                        const notification = await storage.addNotification({
                          userId,
                          type: "info",
                          title: "Release Flagged for Review",
                          message: `${game.title}: ${aiHoldReason}. Please review and choose.`,
                          link: `modal:game:${game.id}`,
                        });
                        if (prefs.multipleResults.inApp)
                          notifyUser("notification", notification, notification.userId);
                        if (prefs.multipleResults.apprise) void appriseClient.send(notification);
                      } catch (error) {
                        igdbLogger.warn(
                          { gameTitle: game.title, error },
                          "Failed to send AI hold review notification"
                        );
                      }
                    }
                  } else {
                    const downloaders = await storage.getEnabledDownloaders();

                    if (downloaders.length > 0) {
                      try {
                        const result = await DownloaderManager.addDownloadWithFallback(
                          downloaders,
                          {
                            url: item.link,
                            title: item.title,
                            ...(item.downloadType === "usenet"
                              ? { downloadType: "usenet" as const }
                              : {}),
                          }
                        );

                        if (result && result.success && result.id && result.downloaderId) {
                          // Track download
                          await storage.addGameDownload({
                            gameId: game.id,
                            downloaderId: result.downloaderId,
                            downloadHash: result.id,
                            downloadTitle: item.title,
                            status: "downloading",
                            downloadType: item.downloadType,
                            category: "main",
                          });

                          // Update game status
                          // Guarded: the user may have curated this game while the
                          // indexer and downloader calls above were in flight.
                          await storage.updateGameStatus(
                            game.id,
                            { status: "downloading" },
                            { preserveCurated: true }
                          );

                          // Notify success
                          const groupSuffix = item.group ? ` [${item.group}]` : "";
                          if (prefs.autoDownload.inApp || prefs.autoDownload.apprise) {
                            // The download is started and tracked: a failed notification must
                            // neither report otherwise nor skip the matching update below.
                            try {
                              const notification = await storage.addNotification({
                                userId,
                                type: "success",
                                title: "Download Started",
                                message: `Started downloading ${game.title}${groupSuffix} via ${item.downloadType === "usenet" ? "Usenet" : "Torrent"}`,
                                link: `/games/${encodeURIComponent(game.id)}`,
                              });
                              if (prefs.autoDownload.inApp)
                                notifyUser("notification", notification, notification.userId);
                              if (prefs.autoDownload.apprise) void appriseClient.send(notification);
                            } catch (error) {
                              igdbLogger.warn(
                                { gameTitle: game.title, error },
                                "Failed to notify about the started download"
                              );
                            }
                          }

                          igdbLogger.info(
                            {
                              gameTitle: game.title,
                              type: item.downloadType,
                              trust: item.trust?.level,
                              trustReasons: item.trust?.reasons.map((reason) => reason.code),
                            },
                            "Auto-downloaded result"
                          );

                          if (autoIncludeUpdatesEnabled(settings.downloadRules)) {
                            try {
                              await tryGrabCompanionUpdate({
                                game,
                                userId,
                                mainItem: item,
                                updateItems: deduplicateByTitle(
                                  scoring
                                    ? applyPreferredPlatformFilter(
                                        searchResult.updateItems,
                                        effectivePlatform
                                      ).filter(
                                        (update) =>
                                          update.evaluation &&
                                          isAutoEligible(update.evaluation, scoring.config)
                                      )
                                    : applyPreferredGroupsFilter(
                                        applyPreferredPlatformFilter(
                                          searchResult.updateItems,
                                          effectivePlatform
                                        ),
                                        preferredGroups,
                                        settings.filterByPreferredGroups ?? false
                                      ),
                                  indexerPriorityMap
                                ),
                                platform: effectivePlatform,
                                prefs,
                              });
                            } catch (error) {
                              igdbLogger.warn(
                                { gameTitle: game.title, error },
                                "Failed to take the matching update"
                              );
                            }
                          }
                        }
                      } catch (error) {
                        igdbLogger.error(
                          { gameTitle: game.title, error },
                          "Failed to auto-download"
                        );
                      }
                    }
                  }
                }
              } else {
                // Just notify about availability (only on the false→true transition)
                if (!wasAvailable && (prefs.gameAvailable.inApp || prefs.gameAvailable.apprise)) {
                  const notification = await storage.addNotification({
                    userId,
                    type: "success",
                    title: "Game Available",
                    message: `${game.title} is now available for download`,
                    link: `modal:game:${game.id}`,
                  });
                  if (prefs.gameAvailable.inApp)
                    notifyUser("notification", notification, notification.userId);
                  if (prefs.gameAvailable.apprise) void appriseClient.send(notification);
                }
              }
            } else if (
              mainItems.length === 1 &&
              !wasAvailable &&
              (prefs.gameAvailable.inApp || prefs.gameAvailable.apprise)
            ) {
              // a lone ambiguous match: nothing is taken, but the game does have a result
              const notification = await storage.addNotification({
                userId,
                type: "success",
                title: "Game Available",
                message: `${game.title} is now available for download`,
                link: `modal:game:${game.id}`,
              });
              if (prefs.gameAvailable.inApp)
                notifyUser("notification", notification, notification.userId);
              if (prefs.gameAvailable.apprise) void appriseClient.send(notification);
            } else if (
              mainItems.length > 1 &&
              (!wasAvailable || exhaustedSignature !== undefined) &&
              (prefs.multipleResults.inApp || prefs.multipleResults.apprise)
            ) {
              // Multiple results found, notify user to choose
              const notification = await storage.addNotification({
                userId,
                type: "info",
                title: "Multiple Results Found",
                message: `${mainItems.length} result(s) found for ${game.title}. Please review and choose.`,
                link: `modal:game:${game.id}`,
              });
              // Recorded once the notification is saved, so a failed write asks again next cycle.
              if (exhaustedSignature !== undefined) {
                exhaustedPicks.set(game.id, exhaustedSignature);
              }
              if (prefs.multipleResults.inApp)
                notifyUser("notification", notification, notification.userId);
              if (prefs.multipleResults.apprise) void appriseClient.send(notification);
            }
          } catch (error) {
            igdbLogger.error({ gameTitle: game.title, error }, "Error searching for game");
          }
        }

        // Search owned games for update packs only.
        for (const game of ownedGames) {
          try {
            // "off": the user doesn't want update/pack tracking for this game, so don't search
            // and clear any badge left from before the policy changed.
            const upgradePolicy = resolveUpgradePolicy(game.upgradePolicy, settings.upgradePolicy);
            if (upgradePolicy === "off") {
              if (
                game.searchResultsAvailable ||
                game.updateSearchResultsAvailable ||
                game.packsSearchResultsAvailable
              ) {
                await storage.updateGameSearchResultsByCategory(game.id, {
                  updates: false,
                  packs: false,
                });
              }
              continue;
            }

            // Skip unreleased games if configured to do so
            if (!settings.autoSearchUnreleased && game.releaseStatus !== "released") {
              continue;
            }

            const searchResult = await searchAndCategorizeItemsForGame(
              game,
              settings.downloadRules,
              indexerPriorityMap,
              blacklistTerms,
              // "auto" may grab, so like auto-download it waits while xREL cannot be checked.
              scoring && upgradePolicy === "auto"
                ? { ...scoring, deferOnXrelUnavailable: true }
                : scoring
            );
            if (searchResult === AUTO_SEARCH_DEFERRED) continue;
            if (!searchResult) {
              await storage.updateGameSearchResultsAvailable(game.id, false);
              continue;
            }

            const wasUpdateAvailable = game.updateSearchResultsAvailable;
            const wasPacksAvailable = game.packsSearchResultsAvailable;

            const effectivePlatform = resolveGamePlatformPreference(game, preferredPlatform);
            const selectReleases = (items: SearchItem[]) => {
              const platformFiltered = applyPreferredPlatformFilter(items, effectivePlatform);
              return scoring
                ? platformFiltered
                : applyPreferredGroupsFilter(
                    platformFiltered,
                    preferredGroups,
                    settings.filterByPreferredGroups ?? false
                  );
            };
            const groupFilteredUpdate = selectReleases(searchResult.updateItems);
            // Drop update releases whose version is provably not newer than the one the user
            // has installed, so a game already on v1.5 isn't flagged for a v1.4 patch.
            const versionFilteredUpdate = groupFilteredUpdate.filter((item) =>
              isReleasePossiblyNewer(item.title, game.installedVersion)
            );
            const updateItems = deduplicateByTitle(versionFilteredUpdate, indexerPriorityMap);

            // Many games are only re-released in full at a newer version, without a patch. A full
            // release is listed for every owned game, so unlike a patch it must prove it is newer.
            const newerFullReleases = deduplicateByTitle(
              selectReleases(searchResult.mainItems).filter((item) => {
                const version = extractVersionFromReleaseName(item.title);
                return (compareVersions(version, game.installedVersion) ?? 0) > 0;
              }),
              indexerPriorityMap
            );
            const availableUpdates = updateItems.length + newerFullReleases.length;

            // Packs/add-ons are content for owned games, surfaced like updates.
            const platformFilteredPacks = applyPreferredPlatformFilter(
              searchResult.packsItems,
              effectivePlatform
            );
            const groupFilteredPacks = scoring
              ? platformFilteredPacks
              : applyPreferredGroupsFilter(
                  platformFilteredPacks,
                  preferredGroups,
                  settings.filterByPreferredGroups ?? false
                );
            const packsItems = deduplicateByTitle(groupFilteredPacks, indexerPriorityMap);

            // The search can take a while: re-read the policy so an opt-out saved meanwhile
            // is not undone by this (now stale) result.
            const [freshGame, freshSettings] = await Promise.all([
              storage.getGame(game.id),
              storage.getUserSettings(userId),
            ]);
            const freshPolicy = freshGame
              ? resolveUpgradePolicy(freshGame.upgradePolicy, freshSettings?.upgradePolicy)
              : upgradePolicy;
            if (freshPolicy === "off") continue;

            await storage.updateGameSearchResultsByCategory(game.id, {
              updates: availableUpdates > 0,
              packs: packsItems.length > 0,
            });

            // "auto": take a provably newer version by itself. It needs the scoring profile
            // (the releases it may take are the ones the profile accepts); anything it does
            // not take is still flagged below, as with "notify".
            let upgraded = false;
            // Both: only a search that started under "auto" waited for the xREL nuke check, so
            // a policy switched to "auto" meanwhile takes effect at the next cycle.
            if (upgradePolicy === "auto" && freshPolicy === "auto" && scoring) {
              try {
                upgraded = await tryAutoUpgrade({
                  game: freshGame ?? game,
                  userId,
                  mainItems: deduplicateByTitle(
                    applyPreferredPlatformFilter(searchResult.mainItems, effectivePlatform),
                    indexerPriorityMap
                  ),
                  updateItems,
                  indexerPriorityMap,
                  platform: effectivePlatform,
                  prefs,
                  downloadRules: (freshSettings ?? settings).downloadRules,
                });
              } catch (error) {
                igdbLogger.error({ gameTitle: game.title, error }, "Failed to auto-upgrade");
              }
            }

            // Keep availability badges current even when this status is muted.
            if (
              (game.status === "shelved" && prefs.gameUpdates.includeShelved === false) ||
              (game.status === "completed" && prefs.gameUpdates.includeCompleted === false)
            ) {
              continue;
            }

            if (
              !upgraded &&
              availableUpdates > 0 &&
              !wasUpdateAvailable &&
              (prefs.gameUpdates.inApp || prefs.gameUpdates.apprise)
            ) {
              const notification = await storage.addNotification({
                userId,
                type: "info",
                title: "Game Updates Available",
                message: `${availableUpdates} update(s) found for ${game.title}`,
                link: `modal:game:${game.id}`,
              });
              if (prefs.gameUpdates.inApp)
                notifyUser("notification", notification, notification.userId);
              if (prefs.gameUpdates.apprise) void appriseClient.send(notification);
            }

            if (
              packsItems.length > 0 &&
              !wasPacksAvailable &&
              (prefs.gameUpdates.inApp || prefs.gameUpdates.apprise)
            ) {
              const notification = await storage.addNotification({
                userId,
                type: "info",
                title: "Game Packs Available",
                message: `${packsItems.length} pack/add-on result(s) found for ${game.title}`,
                link: `modal:game:${game.id}`,
              });
              if (prefs.gameUpdates.inApp)
                notifyUser("notification", notification, notification.userId);
              if (prefs.gameUpdates.apprise) void appriseClient.send(notification);
            }
          } catch (error) {
            igdbLogger.error(
              { gameTitle: game.title, error },
              "Error searching for owned game updates"
            );
          }
        }

        igdbLogger.info(
          { userId, wantedGames: wantedGames.length, gamesWithResults },
          "Completed auto-search"
        );

        // Update last search time
        await storage.updateUserSettings(userId, { lastAutoSearch: new Date() });
      } catch (error) {
        usersFailed++;
        igdbLogger.error({ userId, error }, "Error processing auto-search for user");
      }
    }
    // Every user was held back by their own "Search interval" setting, so no indexer was
    // queried. Report that instead of a plain success.
    if (
      usersSearched === 0 &&
      usersFailed === 0 &&
      usersOnCooldown > 0 &&
      nextEligibleAt !== null
    ) {
      return {
        skipped: true,
        message: formatAutoSearchCooldownMessage(nextEligibleAt),
      };
    }
    return undefined;
  } catch (error) {
    igdbLogger.error({ error }, "Error in checkAutoSearch");
    // Let the task registry record the run as failed.
    throw error;
  }
}

function formatAutoSearchCooldownMessage(nextEligibleAt: number): string {
  // An absolute time stays correct however long the message is displayed afterwards.
  const dueAt = new Date(nextEligibleAt).toISOString().slice(0, 16).replace("T", " ");
  return `No indexer was queried: every user's Search interval (Settings) has not elapsed yet. The next search is due after ${dueAt} UTC.`;
}

type XrelLatestRelease = Awaited<ReturnType<typeof xrelClient.getLatestReleases>>["list"][number];

function preprocessXrelReleases(releases: XrelLatestRelease[]) {
  return releases.map((rel) => {
    const extTitleNorm = rel.ext_info?.title ? normalizeTitle(rel.ext_info.title) : null;
    const dirNorm = normalizeTitle(cleanReleaseName(rel.dirname));
    const extRegex =
      extTitleNorm && extTitleNorm.length >= 5
        ? new RegExp(`\\b${extTitleNorm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")
        : null;
    return {
      rel,
      extTitleNorm,
      dirNorm,
      dirLower: rel.dirname.toLowerCase().replace(/[._-]/g, " "),
      extRegex,
    };
  });
}

export async function checkXrelReleases() {
  igdbLogger.debug("Checking xREL.to for wanted games...");

  try {
    const baseUrl =
      (await storage.getSystemConfig("xrel_api_base"))?.trim() ||
      process.env.XREL_API_BASE ||
      DEFAULT_XREL_BASE;

    // Fetch latest releases once to compare against all wanted games (better performance)
    const { list: latestReleases } = await xrelClient.getLatestReleases({
      perPage: 100,
      baseUrl,
    });

    if (latestReleases.length === 0) {
      igdbLogger.debug("No latest releases found on xREL.to, skipping check.");
      return;
    }

    // ⚡ Bolt: Pre-process releases once to avoid redundant normalization in the nested loop
    const processedReleases = preprocessXrelReleases(latestReleases);
    const allGames = await storage.getAllGames();
    const wantedGames = allGames
      .filter((g) => g.userId && g.status === "wanted" && !g.hidden)
      .map((g) => ({
        game: g,
        normalized: normalizeTitle(g.title),
      }));

    if (wantedGames.length === 0) {
      return;
    }

    // Cache user settings to avoid redundant DB hits
    const userSettingsCache = new Map();

    for (const { game, normalized } of wantedGames) {
      try {
        const userId = game.userId!;
        if (!userSettingsCache.has(userId)) {
          const settings = await storage.getUserSettings(userId);
          userSettingsCache.set(userId, settings);
        }
        const settings = userSettingsCache.get(userId);
        const scene = settings?.xrelSceneReleases !== false;
        const p2p = settings?.xrelP2pReleases === true;

        // Filter releases for this game based on user preferences and title match
        const matchingReleases = processedReleases.filter((pr) => {
          if (pr.rel.source === "scene" && !scene) return false;
          if (pr.rel.source === "p2p" && !p2p) return false;

          // 1. Pre-processed normalized match
          if (pr.extTitleNorm === normalized || pr.dirNorm === normalized) return true;

          // 2. Fallback to shared matching logic for fuzzy/word-based (still benefits from less cleaning)
          if (releaseMatchesGame(pr.rel.dirname, game.title)) return true;
          if (pr.rel.ext_info?.title && releaseMatchesGame(pr.rel.ext_info.title, game.title))
            return true;

          return false;
        });

        for (const { rel } of matchingReleases) {
          const already = await storage.hasXrelNotifiedRelease(game.id, rel.id);
          if (already) continue;

          await storage.addXrelNotifiedRelease({
            gameId: game.id,
            xrelReleaseId: rel.id,
          });

          const message = `${game.title} is listed on xREL.to: ${rel.dirname}`;
          const xrelPrefs = resolvePrefs(userSettingsCache.get(userId));
          if (xrelPrefs.xrelRelease.inApp) {
            const notification = await storage.addNotification({
              userId,
              type: "info",
              title: "Available on xREL.to",
              message,
              link: `modal:game:${game.id}`,
            });
            notifyUser("notification", notification, notification.userId);
            if (xrelPrefs.xrelRelease.apprise) void appriseClient.send(notification);
          }
          igdbLogger.info(
            { gameTitle: game.title, dirname: rel.dirname },
            "xREL notification sent"
          );
        }
      } catch (error) {
        igdbLogger.warn({ gameTitle: game.title, error }, "xREL match failed for game");
      }
    }
  } catch (error) {
    igdbLogger.error({ error }, "Error in checkXrelReleases");
    // Let the task registry record the run as failed.
    throw error;
  }
}

let steamWishlistCheckInProgress = false;

/** True when auto-sync is enabled and the configured interval has elapsed since the last sync. */
function isSteamSyncDue(
  settings:
    | {
        steamSyncEnabled: boolean;
        lastSteamSync: Date | string | null;
        steamSyncIntervalHours: number;
      }
    | undefined
): boolean {
  if (!settings?.steamSyncEnabled) return false;
  const lastSync = settings.lastSteamSync ? new Date(settings.lastSteamSync).getTime() : 0;
  const intervalMs = settings.steamSyncIntervalHours * 60 * 60 * 1000;
  return Date.now() - lastSync >= intervalMs;
}

export async function checkSteamWishlist() {
  if (steamWishlistCheckInProgress) {
    igdbLogger.debug("Skipping Steam Wishlist auto-sync check — previous run still in progress");
    return;
  }

  steamWishlistCheckInProgress = true;
  try {
    igdbLogger.debug("Checking Steam Wishlist auto-sync for all users...");
    const users = await storage.getAllUsers();
    for (const user of users) {
      if (!user.steamId64) continue;

      try {
        const settings = await storage.getUserSettings(user.id);
        if (!isSteamSyncDue(settings)) continue;

        igdbLogger.info({ userId: user.id }, "Running scheduled Steam Wishlist sync");
        const result = await syncUserSteamWishlist(user.id, "system");
        if (result && result.success) {
          await storage.updateUserSettings(user.id, { lastSteamSync: new Date() });
        }
      } catch (error) {
        igdbLogger.error({ userId: user.id, error }, "Error during scheduled Steam Wishlist sync");
      }
    }
  } catch (error) {
    igdbLogger.error({ error }, "Failed scheduled Steam Wishlist auto-sync check");
    // Let the task registry record the run as failed.
    throw error;
  } finally {
    steamWishlistCheckInProgress = false;
  }
}

const MAX_STEAM_SYNC_FAILURES = 3;

interface SteamSyncGameSet {
  currentGames: Game[];
  ownedIgdbIds: Set<number>;
  ownedSteamAppIds: Set<number>;
}

/** Link existing games that match by IGDB ID but are missing their Steam App ID. */
async function linkExistingGamesToSteam(
  pendingSteamAppIds: number[],
  steamToIgdbMap: Map<number, number>,
  { currentGames, ownedIgdbIds }: SteamSyncGameSet
): Promise<Set<number>> {
  const newIgdbIdsToFetch = new Set<number>();
  const currentGamesByIgdbId = new Map(
    currentGames.filter((g) => g.igdbId != null).map((g) => [g.igdbId as number, g])
  );

  for (const steamAppId of pendingSteamAppIds) {
    const igdbId = steamToIgdbMap.get(steamAppId);
    if (igdbId == null) {
      igdbLogger.debug({ steamAppId }, "No IGDB ID found for Steam App ID");
      continue;
    }

    if (ownedIgdbIds.has(igdbId)) {
      const existing = currentGamesByIgdbId.get(igdbId);
      if (existing && !existing.steamAppId) {
        await storage.updateGame(existing.id, { steamAppId });
      }
    } else {
      newIgdbIdsToFetch.add(igdbId);
    }
  }

  return newIgdbIdsToFetch;
}

/** Fetch details from IGDB and add new games to the user's library. */
async function addNewSteamWishlistGames(
  userId: string,
  pendingSteamAppIds: number[],
  steamToIgdbMap: Map<number, number>,
  newIgdbIds: Set<number>,
  ownedIgdbIds: Set<number>
) {
  const addedGames: { title: string; igdbId: number; steamAppId: number; gameId: string }[] = [];

  const gameDetailsList = await igdbClient.getGamesByIds(Array.from(newIgdbIds));
  const gameDetailsMap = new Map(gameDetailsList.map((g) => [g.id, g]));

  for (const steamAppId of pendingSteamAppIds) {
    const igdbId = steamToIgdbMap.get(steamAppId);
    if (igdbId == null || ownedIgdbIds.has(igdbId)) continue;

    const gameDetails = gameDetailsMap.get(igdbId);
    if (!gameDetails) continue;

    const formatted = igdbClient.formatGameData(gameDetails);
    const game = await storage.addGame({
      userId,
      title: formatted.title as string,
      igdbId: formatted.igdbId as number,
      steamAppId: steamAppId,
      status: "wanted",
      coverUrl: formatted.coverUrl as string,
      summary: formatted.summary as string,
      releaseDate: formatted.releaseDate as string,
      rating: formatted.rating as number | null,
      platforms: formatted.platforms as string[],
      genres: formatted.genres as string[],
      themes: formatted.themes as string[],
      gameModes: formatted.gameModes as string[],
      ageRatings: formatted.ageRatings as string[],
      isAdultContent: formatted.isAdultContent as boolean,
      isAgeRestricted: formatted.isAgeRestricted as boolean,
      developers: formatted.developers as string[],
      publishers: formatted.publishers as string[],
      screenshots: formatted.screenshots as string[],
      videos: formatted.videos as Array<{ name: string; videoId: string }>,
      source: "steam",
      hidden: false,
      releaseStatus: formatted.isReleased ? "released" : undefined,
    });
    addedGames.push({
      title: formatted.title as string,
      igdbId: formatted.igdbId as number,
      steamAppId,
      gameId: game.id,
    });
  }

  return addedGames;
}

async function importPendingSteamGames(
  userId: string,
  pendingSteamAppIds: number[],
  gameSet: SteamSyncGameSet
): Promise<{
  addedGames: { title: string; igdbId: number; steamAppId: number; gameId: string }[];
  failedSteamAppIds: number[];
}> {
  if (pendingSteamAppIds.length === 0) return { addedGames: [], failedSteamAppIds: [] };

  const steamToIgdbMap = await igdbClient.getGameIdsBySteamAppIds(pendingSteamAppIds);
  const failedSteamAppIds = pendingSteamAppIds.filter((id) => !steamToIgdbMap.has(id));
  const newIgdbIds = await linkExistingGamesToSteam(pendingSteamAppIds, steamToIgdbMap, gameSet);
  if (newIgdbIds.size === 0) return { addedGames: [], failedSteamAppIds };

  const addedGames = await addNewSteamWishlistGames(
    userId,
    pendingSteamAppIds,
    steamToIgdbMap,
    newIgdbIds,
    gameSet.ownedIgdbIds
  );
  return { addedGames, failedSteamAppIds };
}

export async function syncUserSteamWishlist(
  userId: string,
  triggeredBy: "manual" | "system" = "system"
) {
  let steamSyncFailures = 0;
  let taskId: string | undefined;

  try {
    const user = await storage.getUser(userId);
    if (!user || !user.steamId64) return;

    const settings = await storage.getUserSettings(userId);
    steamSyncFailures = settings?.steamSyncFailures ?? 0;

    if (steamSyncFailures >= MAX_STEAM_SYNC_FAILURES) {
      const message =
        "Steam wishlist sync is temporarily disabled after repeated failures. " +
        "Please verify Steam profile visibility and try again later.";
      igdbLogger.warn({ userId, steamSyncFailures }, message);
      return { success: false, message };
    }

    const task = await storage.createImportTask({
      userId,
      taskType: "steam_wishlist",
      triggeredBy,
    });
    taskId = task.id;
    await storage.startImportTask(taskId);
    notifyUser("importTaskUpdate", { taskId, status: "in_progress" });

    igdbLogger.info({ userId, steamId: user.steamId64 }, "Syncing Steam Wishlist");

    const wishlistGames = await steamService.getWishlist(user.steamId64);

    if (steamSyncFailures > 0) {
      await storage.updateUserSettings(userId, { steamSyncFailures: 0 });
    }

    const currentGames = await storage.getUserGames(userId, true);
    const gameSet: SteamSyncGameSet = {
      currentGames,
      ownedIgdbIds: new Set(
        currentGames.filter((g) => g.igdbId != null).map((g) => g.igdbId as number)
      ),
      ownedSteamAppIds: new Set(
        currentGames.filter((g) => g.steamAppId != null).map((g) => g.steamAppId as number)
      ),
    };

    const pendingSteamAppIds = wishlistGames
      .filter((sg) => !gameSet.ownedSteamAppIds.has(sg.steamAppId))
      .map((sg) => sg.steamAppId);

    const skippedCount = wishlistGames.length - pendingSteamAppIds.length;

    const { addedGames, failedSteamAppIds } = await importPendingSteamGames(
      userId,
      pendingSteamAppIds,
      gameSet
    );

    const importItems = [
      ...addedGames.map((g) => ({
        taskId: taskId!,
        itemName: `Steam App ${g.steamAppId}`,
        result: "added" as const,
        gameId: g.gameId,
        gameTitle: g.title,
      })),
      ...failedSteamAppIds.map((id) => ({
        taskId: taskId!,
        itemName: `Steam App ${id}`,
        result: "failed" as const,
        errorMessage: "No IGDB match found",
      })),
    ];
    if (importItems.length > 0) {
      await storage.addImportTaskItemsBatch(importItems);
    }

    const finalStatus = failedSteamAppIds.length > 0 ? "completed_with_errors" : "completed";

    await storage.updateImportTask(taskId, {
      status: finalStatus,
      completedAt: new Date(),
      totalItems: wishlistGames.length,
      addedItems: addedGames.length,
      skippedItems: skippedCount,
      failedItems: failedSteamAppIds.length,
    });
    notifyUser("importTaskUpdate", { taskId, status: finalStatus });

    const steamPrefs = resolvePrefs(settings);
    if (addedGames.length > 0 && steamPrefs.steamSync.inApp) {
      const notification = await storage.addNotification({
        userId,
        type: "success",
        title: "Steam Wishlist Synced",
        message: `Successfully added ${addedGames.length} games from your Steam Wishlist.`,
        link: "/wishlist",
      });
      notifyUser("notification", notification, notification.userId);
      if (steamPrefs.steamSync.apprise) void appriseClient.send(notification);
    }

    return { success: true, addedCount: addedGames.length, games: addedGames };
  } catch (error) {
    const nextSteamSyncFailures = steamSyncFailures + 1;
    await storage.updateUserSettings(userId, { steamSyncFailures: nextSteamSyncFailures });
    igdbLogger.error({ userId, error }, "Steam Sync Failed");
    const errMessage = error instanceof Error ? error.message : "Unknown error";

    if (taskId) {
      await storage
        .updateImportTask(taskId, {
          status: "failed",
          completedAt: new Date(),
          errorMessage: errMessage,
        })
        .catch(() => undefined);
      notifyUser("importTaskUpdate", { taskId, status: "failed" });
    }

    return { success: false, message: errMessage };
  }
}
