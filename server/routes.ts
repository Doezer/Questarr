import { guardedIndexerSearch } from "./search-guard.js";
import { isSameProwlarrUrl } from "../shared/prowlarr-url.js";
import {
  igdbCategoryForStoredCategory,
  igdbContentSlotCategory,
  resolveIgdbContentSlotCategory,
} from "../shared/igdb-content.js";
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import { body, param } from "express-validator";
import { createServer, type Server } from "http";
import { storage, type IStorage } from "./storage.js";
import { stripUndefined } from "./object-utils.js";
import { normalizeDownloadHash, normalizeTrackedKey } from "./download-hash.js";
import { igdbClient } from "./igdb.js";
import type { IGDBGame } from "./igdb.js";
import { dialect, pingDatabase } from "./db.js";
import { createDatabaseBackup, DatabaseBackupUnsupportedError } from "./database-backup.js";
import {
  insertGameSchema,
  insertGameDownloadSchema,
  updateGameStatusSchema,
  updateGameHiddenSchema,
  updateGameUserRatingSchema,
  updateGameFinishBySchema,
  updateGameInstalledVersionSchema,
  updateGameTargetPlatformSchema,
  insertIndexerSchema,
  insertDownloaderSchema,
  insertNotificationSchema,
  updateUserSettingsSchema,
  updatePasswordSchema,
  passwordPolicySchema,
  insertRssFeedSchema,
  insertReleaseBlacklistSchema,
  insertGameFileSchema,
  importTransferModeSchema,
  isUserCuratedGameStatus,
  claimDownloadRequestSchema,
  insertRootFolderSchema,
  updateRootFolderSchema,
  type Config,
  type Game,
  type Indexer,
  type Downloader,
  type InsertImportTaskItem,
  type ScannedGameFile,
  type GameFileCategory,
  updateGameUpgradePolicySchema,
  resolveUpgradePolicy,
  OWNED_GAME_STATUSES,
} from "../shared/schema.js";
import { isLinkOnlyDownloader, isUsenetDownloaderType } from "../shared/downloader-types.js";
import { parseJsonObject } from "../shared/json-object-utils.js";
import { torznabClient } from "./torznab.js";
import { newznabClient, type NewznabResult } from "./newznab.js";
import { rssService } from "./rss.js";
import { DownloaderManager } from "./downloaders.js";
import { cancelStagingJobs, setStagingBlocked } from "./downloaders/debrid-staging.js";

const stagingModeQueue = new Map<string, Promise<void>>();

function applyStagingMode(saved: Downloader): Promise<void> {
  const downloaderId = saved.id;
  const run = (stagingModeQueue.get(downloaderId) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      // If the re-read fails, fall back to the mode this request just saved.
      const current = await storage.getDownloader(downloaderId).catch(() => saved);
      if (!current) return;
      if (isLinkOnlyDownloader(current)) await cancelStagingJobs(downloaderId);
      else setStagingBlocked(downloaderId, false);
    });
  stagingModeQueue.set(downloaderId, run);
  void run
    .finally(() => {
      if (stagingModeQueue.get(downloaderId) === run) stagingModeQueue.delete(downloaderId);
    })
    .catch(() => undefined);
  return run;
}
import {
  DOWNLOADER_DEBUG_LOGGING_CONFIG_KEY,
  isDownloaderDebugLoggingEnabled,
  setCachedDownloaderDebugLogging,
} from "./downloaders/debug-logging.js";
import { z } from "zod";
import { routesLogger } from "./logger.js";
import { getPendingReport, sendPendingReport } from "./error-telemetry.js";
import { buildDiagnosticsSnapshot, formatDiagnosticsBlock } from "./diagnostics.js";
import { SCAN_MAX_FILES, SCAN_TIME_BUDGET_MS } from "./scan-limits.js";
import {
  igdbRateLimiter,
  sensitiveEndpointLimiter,
  authRateLimiter,
  scanRateLimiter,
  validateRequest,
  sanitizeSearchQuery,
  sanitizeGameId,
  sanitizeDownloadId,
  sanitizeIgdbId,
  sanitizeGameStatus,
  sanitizeGameData,
  sanitizeIndexerData,
  sanitizeIndexerUpdateData,
  sanitizeDownloaderData,
  sanitizeDownloaderTestData,
  sanitizeProwlarrSyncData,
  sanitizeDownloaderUpdateData,
  sanitizeDownloaderDownloadData,
  sanitizeIndexerSearchQuery,
  sanitizeGameStatusParam,
  sanitizeMatchAndAddTitle,
  sanitizeNexusModsGameDomainQuery,
  sanitizeNexusModsTrendingModsQuery,
  sanitizeRootFolderData,
  sanitizeRootFolderUpdateData,
  sanitizeRootFolderId,
  sanitizeLibraryScanData,
  sanitizeExternalGameImportData,
  sanitizeUnmatchedMatchData,
  sanitizeUnmatchedIgnoreData,
  sanitizeIgnoredId,
  sanitizeUnmatchedSearchData,
  integrationRateLimiter,
} from "./middleware.js";
import { config as appConfig } from "./config.js";
import { configLoader } from "./config-loader.js";
import { notificationUrl } from "./notification-links.js";
import { assessLibraryTarget } from "./library-path.js";
import { replacePathPrefix } from "./library-migration.js";
import { assertWithinRoots, isSensitivePath } from "./path-security.js";
import { prowlarrClient } from "./prowlarr.js";
import {
  loadProwlarrSyncSettings,
  saveProwlarrSyncSettings,
  revokeProwlarrHttpOptIn,
} from "./prowlarr-settings.js";
import { isSafeUrl, safeFetch, resolveSafeAddress, normalizeHostname } from "./ssrf.js";
import {
  hashPassword,
  comparePassword,
  generateToken,
  authenticateToken,
  optionalAuthenticateToken,
  authenticateApiKeyOrToken,
} from "./auth.js";
import { setAuthCookies, clearAuthCookies, csrfProtection } from "./security.js";
import { nexusmodsClient } from "./nexusmods.js";
import { getSteamApiKeySource, saveSteamApiKey } from "./steam-api-key.js";
import {
  typesafeClient,
  TYPESAFE_URL_CONFIG_KEY,
  TYPESAFE_KEY_CONFIG_KEY,
  TYPESAFE_MODEL_CONFIG_KEY,
} from "./typesafe.js";
import { encryptCredential } from "./credential-crypto.js";
import {
  appriseClient,
  isAppriseConfigured,
  isSafeAppriseDestination,
  normalizeAppriseMode,
  readAppriseSettings,
} from "./apprise.js";
import {
  readVirusTotalSettings,
  readClamAvSettings,
  checkVirusTotalHash,
  testClamAvConnectivity,
} from "./security-scan.js";

// SHA-256 of the standard EICAR antivirus test file — a publicly known,
// non-sensitive constant that VirusTotal has scanned so many times it is
// guaranteed to return a verdict, giving a stable way to confirm an API key
// authenticates without needing a real sample or hardcoding it in a URL path.
const EICAR_TEST_FILE_SHA256 = "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f";
import multer from "multer";
import path from "path";
import fs from "fs";
import fsExtra from "fs-extra";
import { readLastLogLines } from "./log-file.js";

// Root directory for the file system browser; restrict browsing to this tree
const FILE_BROWSER_ROOT = fs.realpathSync(process.cwd());

/**
 * Resolves a user-supplied path against FILE_BROWSER_ROOT, following symlinks, and
 * returns the canonical path only if it stays inside the root (null otherwise). For a
 * path that doesn't fully exist yet, the nearest existing ancestor is canonicalized and
 * the missing components re-appended, so a symlinked directory anywhere along the way
 * can't point a not-yet-created file outside the root.
 */
async function resolveCanonicalWithinFileBrowserRoot(input: string): Promise<string | null> {
  const resolved = path.resolve(FILE_BROWSER_ROOT, input);
  // Lexical check first, inline and gating the realpath() below, so CodeQL's
  // path-injection analysis sees the filesystem call as guarded.
  const lexical = path.relative(FILE_BROWSER_ROOT, resolved);
  if (lexical === ".." || lexical.startsWith(".." + path.sep) || path.isAbsolute(lexical)) {
    return null;
  }

  // Walk up to the nearest existing ancestor, remembering the missing components.
  const missing: string[] = [];
  let existing = resolved;
  let canonicalBase: string | null = null;
  while (canonicalBase === null) {
    try {
      canonicalBase = await fs.promises.realpath(existing);
    } catch (error) {
      const parent = path.dirname(existing);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === existing) throw error;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }

  // Containment re-checked inline on the canonical path (not via a helper) so CodeQL
  // sees the value handed to validateCertFiles() as guarded.
  const canonical = path.join(canonicalBase, ...missing);
  const relative = path.relative(FILE_BROWSER_ROOT, canonical);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    return null;
  }
  return canonical;
}

type IgdbConfigSource = "env" | "database" | undefined;

interface IgdbConfigStatus {
  configured: boolean;
  source: IgdbConfigSource;
}

/**
 * Whether IGDB credentials are configured (DB takes precedence over env vars),
 * and which source they came from. Shared between the authenticated
 * GET /api/config endpoint and the unauthenticated GET /api/auth/status
 * endpoint (which needs just this boolean to drive the setup wizard, without
 * exposing anything else config-related pre-login).
 */
async function getIgdbConfigStatus(): Promise<IgdbConfigStatus> {
  const dbClientId = await storage.getSystemConfig("igdb.clientId");
  const dbClientSecret = await storage.getSystemConfig("igdb.clientSecret");

  if (dbClientId && dbClientSecret) {
    return { configured: true, source: "database" };
  }
  if (appConfig.igdb.isConfigured) {
    return { configured: true, source: "env" };
  }
  return { configured: false, source: undefined };
}

// ── Default-deny API auth boundary ─────────────────────────────────────────
// Every /api/* route requires authentication unless explicitly allowlisted
// here. This is intentionally an allowlist (not a denylist of "routes that
// need auth") so that a new route added without updating this list fails
// safe -- it requires a token by default rather than accidentally becoming
// public. Paths are relative to the "/api" mount point (no leading "/api").
export const PUBLIC_API_ROUTES = new Set<string>([
  "GET /auth/status", // setup-wizard / login-page bootstrap check, runs pre-login
  "POST /auth/setup", // creates the first user; there is no user/token yet
  "POST /auth/setup/test-igdb", // "Test connection" button on the setup wizard, runs pre-login
  "POST /auth/login", // issues the token; obviously can't require one
  "GET /health", // liveness probe (docker/compose healthcheck, DAST workflow)
  "GET /ready", // readiness probe (db/IGDB connectivity), no sensitive data
]);

function isPublicApiRequest(req: Request): boolean {
  if (req.method === "OPTIONS") return true;
  return PUBLIC_API_ROUTES.has(`${req.method.toUpperCase()} ${req.path}`);
}

/** Paths under the /api mount that accept an integration API key as well as a JWT. */
function isIntegrationApiRequest(req: Request): boolean {
  return req.path === "/integration" || req.path.startsWith("/integration/");
}

// Routes that must always run, even with a missing/expired/invalid token,
// but should still pick up req.user/req.authSource when the token IS valid
// (so e.g. csrfProtection still enforces the CSRF check for a cookie-backed
// caller). Logout is the motivating case: JWTs are stateless, so the only
// server-side effect is clearing the auth/CSRF cookies, and a user stuck
// with an expired cookie must still be able to do that -- hard-rejecting
// the request at the boundary would leave the stale cookies in the browser.
const SOFT_AUTH_API_ROUTES = new Set<string>(["POST /auth/logout"]);

function isSoftAuthApiRequest(req: Request): boolean {
  return SOFT_AUTH_API_ROUTES.has(`${req.method.toUpperCase()} ${req.path}`);
}

/**
 * Default-deny gate for the entire /api surface: anything not explicitly
 * allowlisted above requires a valid token. Mounted before any /api route is
 * registered so it always runs first, regardless of whether an individual
 * route handler also happens to apply authenticateToken itself.
 */
export function requireAuthenticationForApi(req: Request, res: Response, next: NextFunction) {
  if (isPublicApiRequest(req)) {
    return next();
  }
  // The integration surface is the one place that also accepts a long-lived
  // API key, for machine clients (the Playnite extension, scripts) that cannot
  // run the interactive login flow. Everything else — key management included —
  // stays JWT-only, so a leaked key can never mint or revoke another one.
  if (isIntegrationApiRequest(req)) {
    return authenticateApiKeyOrToken(req, res, next);
  }
  // Configuration endpoints for deployment automation: JWT, or an API key whose
  // scope is exactly `admin` (`all` does not imply it). Any other key is refused.
  if (isAdminApiRoute(req.method, req.path)) {
    return authenticateApiKeyOrToken(req, res, (err?: unknown) => {
      if (err) return next(err);
      if (req.apiKeyId && req.apiKeyScope !== "admin") {
        return res
          .status(403)
          .json({ error: "API key scope does not allow this route", code: "API_KEY_SCOPE_DENIED" });
      }
      return next();
    });
  }
  if (isSoftAuthApiRequest(req)) {
    return optionalAuthenticateToken(req, res, next);
  }
  void authenticateToken(req, res, next);
}

// Configure multer for memory storage
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  },
});
import {
  searchAllIndexers,
  classifySearchResults,
  type SearchItem,
  filterBlacklistedReleases,
  filterByReleaseNameBlacklist,
} from "./search.js";
import { xrelClient, DEFAULT_XREL_BASE, ALLOWED_XREL_DOMAINS } from "./xrel.js";
import {
  normalizeTitle,
  cleanReleaseName,
  releaseMatchesGame,
  strictMatchTitle,
  parseReleaseMetadata,
  resolveGamePlatformPreference,
  matchesPlatformFilter,
  parseJsonStringArray,
  CANONICAL_PLATFORMS,
} from "../shared/title-utils.js";
import { categorizeDownload, type DownloadCategory } from "../shared/download-categorizer.js";
import { SUPPORT_WORKER_ORIGIN } from "../shared/support-config.js";
import type { XrelGameStatus } from "../shared/xrel-types.js";
import { ZipArchive } from "archiver";
import helmet from "helmet";
import { steamRoutes } from "./steam-routes.js";
import { steamLibraryRoutes } from "./steam-library-routes.js";
import { steamPlaytimeRoutes } from "./steam-playtime-routes.js";
import { steamAchievementsRoutes } from "./steam-achievements-routes.js";
import { retroAchievementsRoutes } from "./retroachievements-routes.js";
import { psnRoutes } from "./psn-routes.js";
import { xboxRoutes } from "./xbox-routes.js";
import { playniteSyncRoutes } from "./playnite-sync-routes.js";
import { releaseScoringRoutes } from "./release-scoring-routes.js";
import { classificationCandidatesRoutes } from "./classification-candidates-routes.js";
import { classificationSettingsRoutes } from "./classification-settings-routes.js";
import {
  isResultEligible,
  loadScoringConfig,
  trustFor,
  type ScoringConfig,
} from "./release-scoring-service.js";
import {
  getXrelPredb,
  INTERACTIVE_LOOKUP_TIMEOUT_MS,
  xrelTypesFor,
  type XrelPredbTypes,
} from "./xrel-predb.js";
import { evaluateReleases } from "../shared/release-scoring.js";
import { buildTasteProfile, rankRecommendations, topFeatures } from "../shared/recommendations.js";
import {
  MAX_RECOMMENDATIONS,
  getCachedRecommendations,
  recommendationLibrarySignature,
} from "./recommendations-cache.js";
import { collectionRoutes } from "./collection-routes.js";
import { gameJournalRoutes, screenshotDirForGame } from "./game-journal-routes.js";
import { playSessionRoutes } from "./play-session-routes.js";
import { backlogRoutes } from "./backlog-routes.js";
import { questRoutes } from "./quest-routes.js";
import { default as tagRoutes } from "./tag-routes.js";
import {
  getContentFilterFlags,
  isContentFiltered,
  excludeFilteredContent,
} from "./content-filter.js";
import { normalizeInitialReleaseStatus } from "./game-status.js";
import { quickAddGameByTitle } from "./game-quick-add.js";
import { importRouter } from "./routes/import.js";
import { rommRouter } from "./routes/romm.js";
import { libraryMigrationRouter } from "./routes/library-migration.js";
import { importTasksRouter } from "./routes/import-tasks.js";
import { systemRouter } from "./routes/system.js";
import { setupChecksRouter } from "./routes/setup-checks.js";
import { setupWizardRouter, SETUP_WIZARD_KEY } from "./routes/setup-wizard.js";
import { backupsRouter } from "./routes/backups.js";
import { importManager } from "./services/index.js";
import { isSupportedManualImportFile } from "./services/ImportManager.js";
import { activityRouter } from "./routes/activity.js";
import { realDebridRouter } from "./routes/realdebrid.js";
import { ddlRouter } from "./routes/ddl.js";
import { pcgamingwikiRouter } from "./pcgamingwiki-router.js";
import {
  listExternalGames,
  previewLibraryTransfer,
  transferExternalGame,
  LibraryTransferError,
  type LibraryTransferMode,
} from "./library-transfer.js";
import { probeRootFolder, isWithinDeletableRootFolder, isStrictlyInside } from "./root-folders.js";
import {
  scanRootFolderById,
  rescanRootFolderById,
  scanAllEnabledRootFolders,
  backfillGameFilesForGame,
  getAllScanProgress,
  getAllUnmatched,
  matchUnmatchedFolder,
  ignoreUnmatchedFolder,
  searchUnmatchedFolder,
} from "./library-scanner.js";
import {
  getLibraryRescanIntervalMinutes,
  setLibraryRescanIntervalMinutes,
  LIBRARY_RESCAN_INTERVALS_MINUTES,
} from "./library-rescan.js";
import { integrationRouter } from "./routes/integration.js";
import { apiKeysRouter } from "./routes/api-keys.js";
import { webhooksRouter } from "./routes/webhooks.js";
import { isAdminApiRoute } from "./admin-api-routes.js";

// Cache-Control header values for IGDB discovery endpoints
const CC_IGDB_METADATA = "public, max-age=86400, stale-while-revalidate=3600";
// An empty metadata list means IGDB is unconfigured or unreachable; don't let browsers keep it
const CC_NO_STORE = "no-store";
// Adult-content filtering makes game-list responses vary per user, so they must not be shared-cacheable
const CC_IGDB_GAME_LIST_PRIVATE = "private, max-age=3600, stale-while-revalidate=600";

// ⚡ Bolt: Simple in-memory cache implementation to avoid external dependencies
// Caches storage info for 30 seconds to prevent spamming downloaders
const storageCache = {
  data: null as unknown,
  expiry: 0,
  ttl: 30 * 1000, // 30 seconds in milliseconds
};

// Display placeholder returned in place of a stored secret; sending it back
// unchanged on a PATCH means "keep the existing value" instead of overwriting
// it. This is a UI marker, not a real credential -- deliberately not named
// with a credential-like word (secret/password/token/key), since it's a
// literal compared directly against submitted field values.
const REDACTED_PLACEHOLDER = "********";

// Whether a submitted field value is the unchanged-placeholder marker rather
// than a real secret the caller wants to save.
function isUnchangedSentinel(value: unknown): boolean {
  return value === REDACTED_PLACEHOLDER;
}

// Applies a partial VirusTotal settings update, returning an error message for
// the caller to respond with, or null once every provided field was persisted.
async function applyVirusTotalSettingsUpdate(
  update:
    | {
        enabled?: boolean;
        apiKey?: string;
        threshold?: number;
        blockUnknownHashes?: boolean;
      }
    | undefined,
  storage: IStorage
): Promise<string | null> {
  if (!update) return null;
  const { enabled, apiKey, threshold, blockUnknownHashes } = update;

  if (enabled !== undefined) {
    await storage.setSystemConfig("security.vt.enabled", String(!!enabled));
  }
  if (apiKey !== undefined && !isUnchangedSentinel(apiKey)) {
    if (typeof apiKey !== "string" || !/^[A-Za-z0-9]{0,128}$/.test(apiKey)) {
      return "Invalid VirusTotal API key format";
    }
    await storage.setSystemConfig("security.vt.apiKey", apiKey.trim());
  }
  if (threshold !== undefined) {
    if (typeof threshold !== "number" || !Number.isInteger(threshold) || threshold < 0) {
      return "Threshold must be a non-negative integer";
    }
    await storage.setSystemConfig("security.vt.threshold", String(threshold));
  }
  if (blockUnknownHashes !== undefined) {
    await storage.setSystemConfig("security.vt.blockUnknownHashes", String(!!blockUnknownHashes));
  }

  return null;
}

// Applies a partial ClamAV settings update, returning an error message for the
// caller to respond with, or null once every provided field was persisted.
async function applyClamAvSettingsUpdate(
  update: { enabled?: boolean; host?: string; port?: number } | undefined,
  storage: IStorage
): Promise<string | null> {
  if (!update) return null;
  const { enabled, host, port } = update;

  if (enabled !== undefined) {
    await storage.setSystemConfig("security.clamav.enabled", String(!!enabled));
  }
  if (host !== undefined) {
    if (typeof host !== "string" || host.trim().length > 255) {
      return "Invalid ClamAV host";
    }
    await storage.setSystemConfig("security.clamav.host", host.trim());
  }
  if (port !== undefined) {
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
      return "Port must be between 1 and 65535";
    }
    await storage.setSystemConfig("security.clamav.port", String(port));
  }

  return null;
}

// Validates that a Discord webhook URL uses HTTPS and points at a genuine
// Discord webhook endpoint. Checking hostname/pathname/protocol on the parsed
// URL (rather than a string prefix) prevents bypasses via the userinfo
// component (e.g. "https://discord.com@evil.com/...").
function isValidDiscordWebhook(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === "discord.com" || url.hostname === "discordapp.com") &&
      url.pathname.startsWith("/api/webhooks/")
    );
  } catch {
    return false;
  }
}

// Twitch Client IDs/Secrets are alphanumeric tokens (currently 30 characters); the range is
// intentionally loose so a length tweak on Twitch's side doesn't start rejecting valid values,
// while still catching obvious mistakes (pasted whitespace, truncated copy, stray punctuation).
const IGDB_CREDENTIAL_FORMAT = /^[A-Za-z0-9]{20,40}$/;

/** Cheap client-id/secret shape check, so an obvious typo is rejected before any network call. */
function validateIgdbCredentialFormat(
  clientId: string,
  clientSecret: string
): { error: string } | null {
  if (!IGDB_CREDENTIAL_FORMAT.test(clientId)) {
    return { error: "Client ID doesn't look valid — check for extra spaces or a partial copy." };
  }
  if (!IGDB_CREDENTIAL_FORMAT.test(clientSecret)) {
    return {
      error: "Client Secret doesn't look valid — check for extra spaces or a partial copy.",
    };
  }
  return null;
}

/**
 * Masks an indexer's API key before exposing its configuration.
 *
 * @param indexer - The indexer configuration to sanitize
 * @returns The indexer with its API key replaced by a redaction placeholder when configured
 */
function maskIndexer(indexer: Indexer): Indexer {
  return indexer.apiKey ? { ...indexer, apiKey: REDACTED_PLACEHOLDER } : indexer;
}

// The SABnzbd archive password lives inside the free-form `settings` JSON blob
// (alongside qBittorrent's initialState etc.), so it needs its own mask/restore
/**
 * Masks the archive password in serialized downloader settings.
 *
 * @param settingsJson - The serialized downloader settings, or `null`
 * @returns The settings with the archive password redacted, or the original value when no archive password is configured
 */
function maskDownloaderSettings(settingsJson: string | null): string | null {
  const settings = parseJsonObject(settingsJson);
  if (!settings.archivePassword) return settingsJson;
  return JSON.stringify({ ...settings, archivePassword: REDACTED_PLACEHOLDER });
}

/**
 * Masks sensitive credentials in a downloader configuration.
 *
 * @param downloader - The downloader configuration whose credentials should be masked
 * @returns A downloader configuration with its password and archive password redacted
 */
function maskDownloader(downloader: Downloader): Downloader {
  const masked = downloader.password
    ? { ...downloader, password: REDACTED_PLACEHOLDER }
    : downloader;
  const maskedSettings = maskDownloaderSettings(masked.settings);
  return maskedSettings !== masked.settings ? { ...masked, settings: maskedSettings } : masked;
}

/**
 * Sends a bad-request response containing a message and Zod validation issues.
 *
 * @param res - The response used to send the error
 * @param error - The Zod validation error containing issue details
 * @param message - The error message included in the response
 * @returns The configured response
 */
function respondWithZodError(res: Response, error: z.ZodError, message: string): Response {
  return res.status(400).json({ error: message, details: error.issues });
}

/**
 * Builds a handler for a PATCH that sets one per-user field on a game: parses the body with
 * `schema`, applies it through `update` (scoped to the authenticated user) and returns the
 * updated game, or 404 when the game isn't the user's.
 */
function patchOwnGameField<T>(
  schema: z.ZodType<T>,
  update: (id: string, userId: string, body: T) => Promise<Game | undefined>,
  labels: { invalid: string; log: string; failure: string }
) {
  return async (req: Request, res: Response) => {
    try {
      const { id } = req.params as { id: string };
      const updatedGame = await update(id, req.user!.id, schema.parse(req.body));
      if (!updatedGame) {
        return res.status(404).json({ error: "Game not found" });
      }
      return res.json(updatedGame);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return respondWithZodError(res, error, labels.invalid);
      }
      routesLogger.error({ error }, labels.log);
      return res.status(500).json({ error: labels.failure });
    }
  };
}

// Helper to parse category query param which might be string, array, or comma-separated
export function parseCategories(input: unknown): string[] | undefined {
  if (!input) return undefined;

  // If array, flatten and filter
  if (Array.isArray(input)) {
    return input.map(String).filter((c) => c.trim().length > 0);
  }

  // If string, split by comma
  if (typeof input === "string") {
    return input
      .split(",")
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
  }

  return undefined;
}

// Helper to validate setup credentials, keeping the /api/auth/setup handler's own
// cognitive complexity low
export function validateSetupCredentials(
  username: unknown,
  password: unknown
): { error: string } | { username: string; password: string } {
  if (!username || !password) {
    return { error: "Username and password required" };
  }

  if (typeof username !== "string" || typeof password !== "string") {
    return { error: "Username and password must be strings" };
  }

  const trimmedUsername = username.trim();
  const trimmedPassword = password.trim();

  if (trimmedUsername.length < 3) {
    return { error: "Username must be at least 3 characters" };
  }

  const passwordCheck = passwordPolicySchema.safeParse(trimmedPassword);
  if (!passwordCheck.success) {
    return { error: passwordCheck.error.issues[0]?.message ?? "Invalid password" };
  }

  if (trimmedUsername.length > 50) {
    return { error: "Username must be at most 50 characters" };
  }

  return { username: trimmedUsername, password: trimmedPassword };
}

// Helper to save IGDB credentials provided during setup, if they're valid. Kept separate
// from the /api/auth/setup handler for the same reason as validateSetupCredentials above:
// keeping the handler's own cognitive complexity low.
async function saveIgdbCredentialsIfProvided(
  igdbClientId: unknown,
  igdbClientSecret: unknown
): Promise<{ error: string } | null> {
  if (
    typeof igdbClientId !== "string" ||
    typeof igdbClientSecret !== "string" ||
    igdbClientId.trim().length === 0 ||
    igdbClientSecret.trim().length === 0
  ) {
    return null;
  }

  const trimmedClientId = igdbClientId.trim();
  const trimmedClientSecret = igdbClientSecret.trim();
  const formatError = validateIgdbCredentialFormat(trimmedClientId, trimmedClientSecret);
  if (formatError) {
    return formatError;
  }

  await storage.setSystemConfig("igdb.clientId", trimmedClientId);
  await storage.setSystemConfig("igdb.clientSecret", trimmedClientSecret);
  routesLogger.info("IGDB credentials saved during setup");
  return null;
}

/**
 * Attaches a release scoring evaluation to every result and sorts by it (accepted first, then
 * score). Rejected releases stay in the list so the UI can show why. The wanted game is the
 * requested gameId when it is the user's own, else the query text. Scoring is best effort: on
 * failure the results come back unscored.
 */
async function scoreManualSearchResults(
  items: SearchItem[],
  userId: string | undefined,
  ownGame: Awaited<ReturnType<typeof storage.getGame>>,
  query: string,
  preferredPlatform: string | null,
  xrelTypes: XrelPredbTypes,
  blacklisted: Set<string> = new Set(),
  // the simpler query variant that produced the results: releases are named after it, so the
  // title match is made against it instead of the game's full title
  fallbackTitle?: string
): Promise<{ items: SearchItem[]; config?: ScoringConfig }> {
  if (!userId || items.length === 0) return { items };
  try {
    const config = await loadScoringConfig(userId);
    const platform = ownGame
      ? resolveGamePlatformPreference(ownGame, preferredPlatform)
      : preferredPlatform;
    const gameTitle = fallbackTitle ?? ownGame?.title ?? query;
    // the remake lookup shares the xREL time budget and runs beside it; unknown keeps today's scoring
    const remakeLookup = ownGame?.igdbId
      ? Promise.race([
          igdbClient.hasRemake(ownGame.igdbId),
          new Promise<undefined>((resolve) =>
            setTimeout(() => resolve(undefined), INTERACTIVE_LOOKUP_TIMEOUT_MS)
          ),
        ])
      : Promise.resolve(undefined);
    // a slow xREL must not hold up the result list; the lookup finishes in the background
    let xrelUnavailable = false;
    const [hasOwnRemake, xrelReleases] = await Promise.all([
      remakeLookup,
      getXrelPredb(gameTitle, xrelTypes, {
        timeoutMs: INTERACTIVE_LOOKUP_TIMEOUT_MS,
        onUnavailable: () => {
          xrelUnavailable = true;
        },
      }),
    ]);
    const scored = evaluateReleases(
      items,
      {
        gameTitle,
        platform,
        ...(xrelReleases ? { xrelReleases } : {}),
        ...(xrelUnavailable ? { xrelUnavailable } : {}),
        ...(hasOwnRemake !== undefined ? { hasOwnRemake } : {}),
      },
      config.profile,
      config.formats
    ).map(({ item, evaluation }) => {
      const isBlacklisted = blacklisted.has(item.title);
      return {
        ...item,
        evaluation,
        trust: trustFor(evaluation, item.size, config, isBlacklisted),
        ...(isBlacklisted ? { blacklisted: true } : {}),
      };
    });
    return { items: scored, config };
  } catch (error) {
    // safe: unscored items are still valid results, the client shows them without badges.
    // Without a verdict a blacklisted release would look like any other, so it stays hidden.
    routesLogger.warn({ error }, "Release scoring failed, returning unscored results");
    return { items: filterBlacklistedReleases(items, blacklisted) };
  }
}

/**
 * Handles an aggregated indexer search request. Results are filtered by the requesting user's
 * global release-name blacklist and, when a gameId is given, that game's blacklist, before AI
 * enrichment. A canonical game-title search also refreshes the game's availability badge.
 */
async function handleAggregatedIndexerSearch(req: Request, res: Response) {
  try {
    const { query, category, cat } = req.query;
    // Use validated values from middleware (already converted to integers by .toInt())
    const limit = (req.query.limit as unknown as number) || 50;
    const offset = (req.query.offset as unknown as number) || 0;

    const categories = parseCategories(category || cat);

    routesLogger.info(
      { query, categories, limit, offset },
      "Handling aggregated indexer search request"
    );

    if (!query || typeof query !== "string") {
      return res.status(400).json({ error: "Search query required" });
    }

    // Sent by the continuation pages of a search that fell back on a simpler query: the title
    // that query was derived from, which the results are still scored against.
    const requestedTitle =
      typeof req.query.title === "string" && req.query.title.trim()
        ? req.query.title.trim()
        : undefined;

    // A browser that goes away (new keystroke, closed dialog) stops its indexer requests
    const searchAbort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) searchAbort.abort();
    });

    const { items, total, errors, queryUsed } = await searchAllIndexers({
      query: query.trim(),
      category: categories,
      limit,
      offset,
      fallback: true,
      signal: searchAbort.signal,
      // identical searches within a few minutes come from memory; ?refresh=true forces indexers
      cache: req.query.refresh !== "true",
    });

    // Nobody waits for the answer and the results are incomplete: do not score them or
    // update the game's search-results flag from an aborted search.
    if (searchAbort.signal.aborted) return;

    // Global release-name blacklist (case-insensitive substring match) applies to every
    // search regardless of gameId, so it's resolved and applied up front.
    const gameId = req.query.gameId as string | undefined;
    let filteredItems = items;
    let userSettings: Awaited<ReturnType<typeof storage.getUserSettings>> | undefined;
    let ownGame: Awaited<ReturnType<typeof storage.getGame>> = undefined;
    if (req.user) {
      userSettings = await storage.getUserSettings(req.user.id);
      const blacklistTerms = parseJsonStringArray(userSettings?.releaseNameBlacklist);
      filteredItems = filterByReleaseNameBlacklist(items, blacklistTerms);
    }

    // The game's own blacklist keeps its releases in the list: the trust verdict marks them
    // risky instead of hiding them (the global release-name blacklist still hides)
    let gameBlacklist = new Set<string>();
    if (gameId && req.user) {
      const game = await storage.getGame(gameId);
      if (game && game.userId === req.user.id) {
        gameBlacklist = await storage.getReleaseBlacklistSet(gameId);

        ownGame = game;
      }
    }

    const { items: scoredItems, config: scoringConfig } = await scoreManualSearchResults(
      filteredItems,
      req.user?.id,
      ownGame,
      query.trim(),
      userSettings?.preferredPlatform ?? null,
      xrelTypesFor(userSettings),
      gameBlacklist,
      queryUsed || requestedTitle
        ? strictMatchTitle(queryUsed ? (ownGame?.title ?? query.trim()) : (requestedTitle ?? ""))
        : undefined
    );
    // releases the scoring failure path dropped count as blacklisted, like the global ones
    const blacklistedCount = items.length - scoredItems.length;

    // Update the "has results" flag only for canonical game-title searches so that
    // partial/custom user-typed queries in the download dialog don't flip the badge
    // based on a transient, narrow result set. Runs async to avoid blocking the response.
    // Same rule as the auto-search badge: an accepted release whose title matches, even when
    // its group suffix is not a known one.
    if (ownGame && normalizeTitle(query.trim()) === normalizeTitle(ownGame.title)) {
      // the game's own target platform wins over the account default, as in the scoring above
      const preferredPlatform = resolveGamePlatformPreference(
        ownGame,
        userSettings?.preferredPlatform ?? null
      );
      const usable = scoredItems.filter(
        ({ evaluation, blacklisted }) =>
          !blacklisted && (evaluation && scoringConfig ? isResultEligible(evaluation) : true)
      );
      const platformFiltered = preferredPlatform
        ? usable.filter((item) => {
            const { platform } = parseReleaseMetadata(item.title);
            return matchesPlatformFilter(platform, preferredPlatform);
          })
        : usable;
      storage
        .updateGameSearchResultsAvailable(ownGame.id, platformFiltered.length > 0)
        .catch((err) => routesLogger.warn({ err }, "Failed to update searchResultsAvailable"));
    }

    const enrichedItems = await classifySearchResults(
      scoredItems,
      ownGame
        ? resolveGamePlatformPreference(ownGame, userSettings?.preferredPlatform ?? null)
        : (userSettings?.preferredPlatform ?? null),
      ownGame?.title ?? query.trim()
    );

    return res.json({
      items: enrichedItems,
      total,
      offset,
      ...(queryUsed ? { queryUsed } : {}),
      ...(blacklistedCount > 0 ? { blacklistedCount } : {}),
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) {
    console.error("Error searching indexers:", error);
    return res.status(500).json({ error: "Failed to search indexers" });
  }
}

/**
 * Validates and sanitizes pagination parameters from query string.
 * @param query - The query parameters object
 * @returns Validated limit and offset values
 */
function isUsenetProtocol(protocol: string): boolean {
  return protocol === "newznab" || protocol === "g4u";
}

function validatePaginationParams(query: { limit?: string; offset?: string }): {
  limit: number;
  offset: number;
} {
  const limit = Math.min(Math.max(1, Number.parseInt(query.limit as string, 10) || 20), 100);
  const offset = Math.max(0, Number.parseInt(query.offset as string, 10) || 0);
  return { limit, offset };
}

/**
 * Resolves the encrypted TypeSafe API key to persist for a settings update: encrypts a
 * newly supplied key, or reuses the already-stored encrypted key when none is supplied
 * (e.g. the user is only changing the URL or model). Returns null when no key was
 * supplied and none is stored yet -- the caller should treat that as "key required".
 */
async function resolveTypesafeApiKey(
  trimmedNewKey: string
): Promise<{ trimmedNewKey: string; encryptedKey: string } | null> {
  if (trimmedNewKey) {
    return { trimmedNewKey, encryptedKey: (await encryptCredential(trimmedNewKey)) ?? "" };
  }
  const storedEncryptedKey = await storage.getSystemConfig(TYPESAFE_KEY_CONFIG_KEY);
  return storedEncryptedKey ? { trimmedNewKey: "", encryptedKey: storedEncryptedKey } : null;
}

/** Filters an already-fetched list of library games according to the user's content-filter preferences. */
async function applyContentFilter<T>(userId: string, games: T[]): Promise<T[]> {
  const flags = await getContentFilterFlags(userId);
  return excludeFilteredContent(games, flags);
}

// Cap how much we over-fetch from IGDB to backfill items dropped by content filtering
const MAX_CONTENT_FILTER_FETCH_LIMIT = 100;

/**
 * Fetches games from IGDB via `fetchGames`, formats them, and applies the user's content-filter
 * preferences, over-fetching when either filter is active so the response still has up to `limit`
 * items instead of silently returning fewer than requested.
 */
async function fetchFilteredIgdbGames(
  userId: string,
  limit: number,
  fetchGames: (fetchLimit: number) => Promise<IGDBGame[]>
): Promise<Record<string, unknown>[]> {
  const flags = await getContentFilterFlags(userId);
  const filteringActive = flags.hideAdultContent || flags.hideAgeRestrictedContent;
  const fetchLimit = filteringActive ? Math.min(limit * 2, MAX_CONTENT_FILTER_FETCH_LIMIT) : limit;
  const igdbGames = await fetchGames(fetchLimit);
  const formattedGames = igdbGames.map((game) => igdbClient.formatGameData(game));
  return filteringActive
    ? excludeFilteredContent(formattedGames, flags).slice(0, limit)
    : formattedGames;
}

/** Registers a simple `?limit=` IGDB list endpoint (popular/recent/upcoming), adult-filtered and privately cached. */
function registerIgdbListRoute(
  app: Express,
  path: string,
  errorLabel: string,
  fetchGames: (fetchLimit: number) => Promise<IGDBGame[]>
) {
  app.get(path, igdbRateLimiter, async (req, res) => {
    try {
      const { limit } = req.query;
      const parsed = typeof limit === "string" ? parseInt(limit, 10) : NaN;
      const limitNum = Number.isNaN(parsed) || parsed < 1 ? 20 : Math.min(parsed, 100);

      const formattedGames = await fetchFilteredIgdbGames(req.user!.id, limitNum, fetchGames);

      res.set("Cache-Control", CC_IGDB_GAME_LIST_PRIVATE);
      res.json(formattedGames);
    } catch (error) {
      routesLogger.error({ error }, `error fetching ${errorLabel}`);
      res.status(500).json({ error: `Failed to fetch ${errorLabel}` });
    }
  });
}

/** Registers a `:param`-scoped, `limit`/`offset`-paginated IGDB list endpoint (genre/platform), adult-filtered and privately cached. */
function registerIgdbParamListRoute(
  app: Express,
  path: string,
  paramName: string,
  errorLabel: string,
  fetchGames: (paramValue: string, fetchLimit: number, offset: number) => Promise<IGDBGame[]>
) {
  app.get(path, igdbRateLimiter, async (req, res) => {
    try {
      const paramValue = req.params[paramName] as string | undefined;
      const { limit, offset } = validatePaginationParams(
        req.query as { limit?: string; offset?: string }
      );

      if (!paramValue || paramValue.length > 100) {
        return res.status(400).json({ error: `Invalid ${paramName} parameter` });
      }

      const formattedGames = await fetchFilteredIgdbGames(req.user!.id, limit, (fetchLimit) =>
        fetchGames(paramValue, fetchLimit, offset)
      );

      res.set("Cache-Control", CC_IGDB_GAME_LIST_PRIVATE);
      return res.json(formattedGames);
    } catch (error) {
      routesLogger.error({ error }, `error fetching games by ${errorLabel}`);
      return res.status(500).json({ error: `Failed to fetch games by ${errorLabel}` });
    }
  });
}

/**
 * Registers application middleware and API routes, then creates the HTTP server.
 *
 * @param app - The Express application to configure
 * @returns The configured HTTP server
 */
/** Mount authenticated API routers and initialize the services they share before listening. */
export async function registerRoutes(app: Express): Promise<Server> {
  // Express 5 parses `req.query` simply by default and re-parses it on every access, so
  // express-validator sanitizers (toInt/toBoolean) would write to a throwaway object. Keep the
  // Express 4 behaviour: extended parsing, parsed once per request into a writable property.
  app.set("query parser", "extended");
  app.use((req, _res, next) => {
    Object.defineProperty(req, "query", {
      value: req.query,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    next();
  });

  // 🛡️ Sentinel: Add security headers with Helmet
  // Configured to allow Vite/React (unsafe-inline/eval) in dev, and IGDB images everywhere
  const scriptSrc = ["'self'"];
  const connectSrc = [
    "'self'",
    "https://raw.githubusercontent.com",
    "https://api.github.com",
    SUPPORT_WORKER_ORIGIN,
  ];

  if (!appConfig.server.isProduction) {
    scriptSrc.push("'unsafe-inline'", "'unsafe-eval'");
    connectSrc.push("ws:", "wss:");
  }

  const isSslEnabled = appConfig.ssl.enabled && !!appConfig.ssl.certPath && !!appConfig.ssl.keyPath;

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          ...(helmet.contentSecurityPolicy.getDefaultDirectives() as Record<
            string,
            Iterable<string> | null
          >),
          "script-src": scriptSrc,
          "img-src": [
            "'self'",
            "data:",
            "https://images.igdb.com",
            // YouTube thumbnails for IGDB videos
            "https://i.ytimg.com",
            "https://staticdelivery.nexusmods.com",
            // Steam achievement icons (GetSchemaForGame), served from Steam's CDN
            "https://steamcdn-a.akamaihd.net",
            "https://cdn.akamai.steamstatic.com",
            "https://shared.cloudflare.steamstatic.com",
          ],
          "connect-src": connectSrc,
          // IGDB trailers play in a privacy-enhanced YouTube embed (loaded only on click)
          "frame-src": ["'self'", "https://www.youtube-nocookie.com"],
          // Narrower than helmet's defaults (which allow any "https:" origin): fonts and
          // styles are all self-hosted (@fontsource-variable, Tailwind), so there's no
          // third-party font/style CDN to allow for.
          "font-src": ["'self'", "data:"],
          "style-src": ["'self'", "'unsafe-inline'"],
          "upgrade-insecure-requests": isSslEnabled ? [] : null,
        },
      },
      hsts: isSslEnabled,
      crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    })
  );
  // Permissions-Policy: helmet dropped built-in support (spec churn), so set it directly.
  // Questarr uses none of these browser APIs; deny them by default for every response.
  app.use((_req, res, next) => {
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()"
    );
    next();
  });
  // Explicit robots.txt so well-behaved crawlers stay out even before
  // fetching any other page (belt-and-suspenders alongside the X-Robots-Tag
  // header set in app.ts). Registered here, after helmet(), so it still gets
  // the same security headers as every other response.
  app.get("/robots.txt", (_req, res) => {
    res.type("text/plain").send("User-agent: *\nDisallow: /\n");
  });
  // Default-deny auth boundary for the whole /api surface. Mounted before any
  // /api route (including the routers below) is registered, so every /api/*
  // request is required to authenticate unless explicitly allowlisted above.
  app.use("/api", requireAuthenticationForApi);
  // CSRF protection for cookie-authenticated requests. Must run after the
  // auth boundary above so req.authSource is already populated.
  app.use("/api", csrfProtection);

  // Use Steam Routes
  app.use(steamRoutes);
  app.use(steamLibraryRoutes);
  app.use(steamPlaytimeRoutes);
  app.use(steamAchievementsRoutes);
  app.use(retroAchievementsRoutes);
  app.use(psnRoutes);
  app.use(xboxRoutes);
  app.use(playniteSyncRoutes);
  app.use(releaseScoringRoutes);
  app.use(classificationCandidatesRoutes);
  app.use(classificationSettingsRoutes);
  app.use(gameJournalRoutes);
  app.use(playSessionRoutes);
  app.use(backlogRoutes);
  app.use(questRoutes);
  app.use(collectionRoutes);
  app.use(tagRoutes);
  // Use PCGamingWiki Routes
  app.use(pcgamingwikiRouter);

  // ── Server logs ──────────────────────────────────────────────────────────────

  app.get("/api/logs", authenticateToken, async (req, res) => {
    try {
      const rawLimit =
        typeof req.query.limit === "string" ? Number.parseInt(req.query.limit, 10) : 1000;
      const limit = Number.isNaN(rawLimit) || rawLimit < 1 ? 1000 : Math.min(rawLimit, 5000);

      const logPath = path.resolve(process.cwd(), "server.log");

      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(logPath);
      } catch {
        return res.json({ lines: [] });
      }

      if (stat.size === 0) {
        return res.json({ lines: [] });
      }

      const lines = await readLastLogLines(logPath, limit);

      return res.json({ lines });
    } catch (error) {
      routesLogger.error({ error }, "Failed to read server log file");
      return res.status(500).json({ error: "Failed to read log file" });
    }
  });

  // Secret-free configuration summary + error digest, attached to "Send Logs"
  // submissions (see server/diagnostics.ts). Returns the rendered text block.
  app.get("/api/diagnostics", authenticateToken, async (req, res) => {
    try {
      const logPath = path.resolve(process.cwd(), "server.log");
      const logLines = await readLastLogLines(logPath, 1000).catch(() => [] as string[]);
      const snapshot = await buildDiagnosticsSnapshot({ logLines, userId: req.user!.id });
      return res.json({ report: formatDiagnosticsBlock(snapshot) });
    } catch (error) {
      routesLogger.error({ error }, "Failed to build diagnostics snapshot");
      return res.status(500).json({ error: "Failed to build diagnostics" });
    }
  });

  // Auth Routes
  app.get("/api/auth/status", async (_req, res) => {
    try {
      const userCount = await storage.countUsers();
      const hasUsers = userCount > 0;
      // Also surface IGDB configured-status here (not just hasUsers) so the
      // unauthenticated setup wizard can decide whether to ask for IGDB
      // credentials without needing to call the authenticated /api/config
      // endpoint pre-login. This route stays on the public allowlist even
      // after setup completes (existing sessions re-check it), so once a
      // user exists, omit the igdb field entirely rather than leaving IGDB
      // configuration status queryable by any anonymous caller forever.
      if (!hasUsers) {
        const igdb = await getIgdbConfigStatus();
        return res.json({ hasUsers, igdb });
      }
      return res.json({ hasUsers });
    } catch (error) {
      routesLogger.error({ error }, "Failed to check setup status");
      return res.status(500).json({ error: "Failed to check setup status" });
    }
  });

  app.post("/api/auth/setup", authRateLimiter, async (req, res) => {
    try {
      // Atomic setup check and creation
      const userCount = await storage.countUsers();
      if (userCount > 0) {
        return res.status(403).json({ error: "Setup already completed" });
      }

      const { username, password, igdbClientId, igdbClientSecret } = req.body;

      const validated = validateSetupCredentials(username, password);
      if ("error" in validated) {
        return res.status(400).json({ error: validated.error });
      }
      const { username: trimmedUsername, password: trimmedPassword } = validated;

      // Validate IGDB credential format before creating the user account: rejecting it after
      // the account exists would leave the caller stuck (setup can't be re-run once a user
      // exists), so a bad format -- an incomplete pair, or a non-string value, all of which
      // saveIgdbCredentialsIfProvided would otherwise silently discard below -- must fail fast,
      // before anything is persisted.
      const igdbClientIdSupplied = igdbClientId !== undefined && igdbClientId !== null;
      const igdbClientSecretSupplied = igdbClientSecret !== undefined && igdbClientSecret !== null;
      if (
        (igdbClientIdSupplied && typeof igdbClientId !== "string") ||
        (igdbClientSecretSupplied && typeof igdbClientSecret !== "string")
      ) {
        return res.status(400).json({ error: "IGDB Client ID and Client Secret must be strings" });
      }

      const trimmedIgdbClientId = typeof igdbClientId === "string" ? igdbClientId.trim() : "";
      const trimmedIgdbClientSecret =
        typeof igdbClientSecret === "string" ? igdbClientSecret.trim() : "";
      const hasIgdbClientId = trimmedIgdbClientId.length > 0;
      const hasIgdbClientSecret = trimmedIgdbClientSecret.length > 0;

      if (hasIgdbClientId !== hasIgdbClientSecret) {
        return res
          .status(400)
          .json({ error: "Both IGDB Client ID and Client Secret are required together" });
      }

      if (hasIgdbClientId && hasIgdbClientSecret) {
        const formatError = validateIgdbCredentialFormat(
          trimmedIgdbClientId,
          trimmedIgdbClientSecret
        );
        if (formatError) {
          return res.status(400).json(formatError);
        }
      }

      // Create first user
      // Create first user atomically
      const passwordHash = await hashPassword(trimmedPassword);

      let user;
      try {
        user = await storage.registerSetupUser({ username: trimmedUsername, passwordHash });
      } catch (error) {
        if (error instanceof Error && error.message === "Setup already completed") {
          return res.status(403).json({ error: "Setup already completed" });
        }
        throw error;
      }

      const token = await generateToken(user);

      // Save IGDB creds if provided (format already validated above).
      await saveIgdbCredentialsIfProvided(igdbClientId, igdbClientSecret);
      // A brand-new install goes through the setup wizard next (older installs are only offered it).
      // Not fatal: the account already exists, so a failure here must not hide that from the caller.
      try {
        await storage.setSystemConfig(SETUP_WIZARD_KEY, "pending");
      } catch (error) {
        routesLogger.warn({ error }, "could not mark the setup wizard as pending");
      }

      routesLogger.info({ username: trimmedUsername }, "Initial setup completed");
      // Cookie-based auth is the primary mechanism for browser clients (see
      // server/security.ts); the token is also still returned in the body
      // for backward compatibility with any non-browser/bearer-only client.
      setAuthCookies(req, res, token);
      return res.json({ token, user: { id: user.id, username: user.username } });
    } catch (error) {
      routesLogger.error(
        {
          error,
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
        "Setup failed"
      );
      return res.status(500).json({ error: "Setup failed. Please try again." });
    }
  });

  // "Test connection" button on the setup wizard. Public (no user/token exists yet), but only
  // does anything before setup completes, so it can't become a standing unauthenticated
  // Twitch-credential probe once the instance is in normal use.
  app.post("/api/auth/setup/test-igdb", authRateLimiter, async (req, res) => {
    try {
      const userCount = await storage.countUsers();
      if (userCount > 0) {
        return res.status(403).json({ success: false, error: "Setup already completed" });
      }

      const { clientId, clientSecret } = req.body;
      if (typeof clientId !== "string" || typeof clientSecret !== "string") {
        return res
          .status(400)
          .json({ success: false, error: "Client ID and Client Secret are required" });
      }

      const trimmedClientId = clientId.trim();
      const trimmedClientSecret = clientSecret.trim();
      const formatError = validateIgdbCredentialFormat(trimmedClientId, trimmedClientSecret);
      if (formatError) {
        return res.status(400).json({ success: false, ...formatError });
      }

      const result = await igdbClient.testCredentials(trimmedClientId, trimmedClientSecret);
      return res.status(result.success ? 200 : 400).json(result);
    } catch (error) {
      routesLogger.error({ error }, "Failed to test IGDB credentials during setup");
      return res.status(500).json({ success: false, error: "Failed to test IGDB credentials" });
    }
  });

  app.post("/api/auth/login", authRateLimiter, async (req, res) => {
    const { username, password } = req.body;

    if (typeof username !== "string" || typeof password !== "string") {
      return res
        .status(400)
        .json({ error: "Username and password are required and must be strings" });
    }

    const trimmedUsername = username.trim();
    const trimmedPassword = password.trim();
    const user = await storage.getUserByUsername(trimmedUsername);

    // Backward-compatible check: try the raw password first (for accounts created before
    // trimming was introduced), then fall back to the trimmed value.
    let passwordMatches = false;
    if (user) {
      passwordMatches = await comparePassword(password, user.passwordHash);
      if (!passwordMatches && trimmedPassword !== password) {
        passwordMatches = await comparePassword(trimmedPassword, user.passwordHash);
      }
    }

    if (!user || !passwordMatches) {
      routesLogger.warn(
        { username: trimmedUsername, ip: req.ip, requestId: res.locals.requestId },
        "Failed login attempt"
      );
      return res.status(401).json({ error: "Invalid username or password" });
    }

    // Auto-migrate orphan games to this user on login
    // This handles the transition from single-user to multi-user
    await storage.assignOrphanGamesToUser(user.id);

    const token = await generateToken(user);
    // Cookie-based auth is the primary mechanism for browser clients (see
    // server/security.ts); the token is also still returned in the body
    // for backward compatibility with any non-browser/bearer-only client.
    setAuthCookies(req, res, token);
    return res.json({ token, user: { id: user.id, username: user.username } });
  });

  app.get("/api/auth/me", authenticateToken, (req, res) => {
    const user = req.user!;
    res.json({ id: user.id, username: user.username, steamId64: user.steamId64 });
  });

  // Logout must be idempotent: an expired/invalid/missing session cookie
  // must still be cleared, otherwise the browser keeps a stale cookie
  // forever. It's a SOFT_AUTH_API_ROUTES entry (see requireAuthenticationForApi
  // above), which already ran optionalAuthenticateToken for this request --
  // req.authSource is populated when a valid cookie is present, so
  // csrfProtection (mounted before route registration) still enforces the
  // CSRF check for cookie-authenticated callers. JWTs are stateless, so
  // there's nothing to invalidate server-side beyond clearing the cookies.
  app.post("/api/auth/logout", (req, res) => {
    clearAuthCookies(req, res);
    res.json({ success: true });
  });

  app.patch("/api/auth/password", authenticateToken, sensitiveEndpointLimiter, async (req, res) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const userId = (req as any).user.id;
      const { currentPassword, newPassword } = updatePasswordSchema.parse(req.body);

      const user = await storage.getUser(userId);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      if (!(await comparePassword(currentPassword, user.passwordHash))) {
        return res.status(401).json({ error: "Incorrect current password" });
      }

      const newPasswordHash = await hashPassword(newPassword);
      await storage.updateUserPassword(userId, newPasswordHash);

      routesLogger.info({ userId }, "User password updated");
      return res.json({ success: true, message: "Password updated successfully" });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return respondWithZodError(res, error, "Invalid password data");
      }
      routesLogger.error({ error }, "Failed to update password");
      return res.status(500).json({ error: "Failed to update password" });
    }
  });

  // Health check endpoint
  app.get("/api/health", async (_req, res) => {
    // 🛡️ Sentinel: Harden health check endpoint.
    // This liveness probe only confirms the server is responsive.
    // For readiness checks (e.g., database connectivity), use the /api/ready endpoint.
    res.status(200).json({ status: "ok" });
  });

  // SSL Settings - Get
  app.get("/api/settings/ssl", authenticateToken, async (_req, res) => {
    try {
      const sslConfig = configLoader.getSslConfig();

      let certInfo = undefined;
      if (sslConfig.certPath) {
        try {
          const { getCertInfo } = await import("./ssl.js");
          const info = await getCertInfo(sslConfig.certPath);
          if (info.valid) {
            certInfo = {
              subject: info.subject,
              issuer: info.issuer,
              validFrom: info.validFrom,
              validTo: info.validTo,
              selfSigned: info.selfSigned,
            };
          }
        } catch (error) {
          routesLogger.warn({ error }, "Failed to get certificate info");
        }
      }

      res.json({ ...sslConfig, certInfo });
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch SSL settings");
      res.status(500).json({ error: "Failed to fetch SSL settings" });
    }
  });

  // SSL Settings - Update
  app.patch("/api/settings/ssl", authenticateToken, sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { enabled, port, certPath, keyPath, redirectHttp } = req.body;

      // Basic validation
      if (typeof enabled !== "boolean")
        return res.status(400).json({ error: "Invalid 'enabled' value" });
      if (typeof port !== "number") return res.status(400).json({ error: "Invalid 'port' value" });

      if (
        (certPath !== undefined && typeof certPath !== "string") ||
        (keyPath !== undefined && typeof keyPath !== "string")
      ) {
        return res.status(400).json({ error: "Invalid certificate or key path" });
      }

      // Security check for file paths: canonical (symlink-resolved) and inside the root.
      let resolvedCertPath: string | undefined = certPath;
      let resolvedKeyPath: string | undefined = keyPath;
      if (certPath) {
        const canonical = await resolveCanonicalWithinFileBrowserRoot(certPath);
        if (!canonical) {
          return res.status(403).json({ error: "Access to cert path is not allowed" });
        }
        resolvedCertPath = canonical;
      }
      if (keyPath) {
        const canonical = await resolveCanonicalWithinFileBrowserRoot(keyPath);
        if (!canonical) {
          return res.status(403).json({ error: "Access to key path is not allowed" });
        }
        resolvedKeyPath = canonical;
      }

      // Validate if enabling SSL
      if (enabled) {
        if (certPath && keyPath) {
          // Validate the same canonical paths that were checked above and get saved below.
          const { validateCertFiles } = await import("./ssl.js"); // Dynamic import to avoid circular deps if any
          const { valid, error } = await validateCertFiles(
            resolvedCertPath as string,
            resolvedKeyPath as string
          );
          if (!valid) {
            return res.status(400).json({ error: `Invalid SSL configuration: ${error}` });
          }
        } else {
          // If enabling but paths not provided in body, check if they exist in current config or are being set?
          // Actually, if they are undefined in body, we might be keeping existing ones.
          // But simpler to just require them if they are changing.
          // If they are missing in body, let's look up current config
          const current = configLoader.getSslConfig();
          // current.certPath/keyPath were already root-contained when they were saved,
          // so only the newly supplied (resolved) values need the same treatment here.
          const effectiveCert = certPath ? resolvedCertPath : current.certPath;
          const effectiveKey = keyPath ? resolvedKeyPath : current.keyPath;

          if (!effectiveCert || !effectiveKey) {
            return res
              .status(400)
              .json({ error: "Certificate and key paths are required to enable SSL" });
          }

          const { validateCertFiles } = await import("./ssl.js");
          const { valid, error } = await validateCertFiles(effectiveCert, effectiveKey);
          if (!valid) {
            return res.status(400).json({ error: `Invalid SSL configuration: ${error}` });
          }
        }
      }

      await configLoader.saveConfig({
        ssl: {
          enabled,
          port,
          certPath: resolvedCertPath,
          keyPath: resolvedKeyPath,
          redirectHttp,
        },
      });

      routesLogger.info("SSL settings updated");
      return res.json({ success: true, message: "SSL settings updated. Restart required." });
    } catch (error) {
      routesLogger.error({ error }, "Failed to update SSL settings");
      return res.status(500).json({ error: "Failed to update SSL settings" });
    }
  });

  // Generate Self-Signed Cert
  app.post(
    "/api/settings/ssl/generate",
    authenticateToken,
    sensitiveEndpointLimiter,
    async (_req, res) => {
      try {
        const { generateSelfSignedCert } = await import("./ssl.js");
        const { certPath, keyPath } = await generateSelfSignedCert();

        // Automatically update config to use these
        const currentSsl = configLoader.getSslConfig();
        await configLoader.saveConfig({
          ssl: {
            ...currentSsl,
            certPath,
            keyPath,
          },
        });

        routesLogger.info("Generated self-signed certificate");
        res.json({ success: true, message: "Certificate generated", certPath, keyPath });
      } catch (error) {
        routesLogger.error({ error }, "Failed to generate certificate");
        res.status(500).json({ error: "Failed to generate certificate" });
      }
    }
  );

  // Upload Certificate and Key
  app.post(
    "/api/settings/ssl/upload",
    authenticateToken,
    sensitiveEndpointLimiter,
    upload.fields([
      { name: "cert", maxCount: 1 },
      { name: "key", maxCount: 1 },
    ]),
    async (req, res) => {
      try {
        const files = req.files as { [fieldname: string]: Express.Multer.File[] };
        const certFile = files["cert"]?.[0];
        const keyFile = files["key"]?.[0];

        if (!certFile || !keyFile) {
          return res
            .status(400)
            .json({ error: "Both certificate and private key files are required" });
        }

        const { ensureSslDir } = await import("./ssl.js");
        await ensureSslDir();

        const sslDir = path.join(configLoader.getConfigDir(), "ssl");
        const certPath = path.join(sslDir, "uploaded.crt");
        const keyPath = path.join(sslDir, "uploaded.key");

        // Simple validation: Check if they look like PEM files
        const certContent = certFile.buffer.toString("utf8");
        const keyContent = keyFile.buffer.toString("utf8");

        if (!certContent.includes("BEGIN CERTIFICATE")) {
          return res.status(400).json({ error: "Invalid certificate file format (PEM expected)" });
        }
        if (!keyContent.includes("PRIVATE KEY")) {
          return res.status(400).json({ error: "Invalid private key file format (PEM expected)" });
        }

        await fs.promises.writeFile(certPath, certContent);
        await fs.promises.writeFile(keyPath, keyContent);

        // Validate the uploaded files specifically
        const { validateCertFiles } = await import("./ssl.js");
        const { valid, error } = await validateCertFiles(certPath, keyPath);

        if (!valid) {
          // Cleanup invalid files
          await fs.promises.unlink(certPath).catch(() => {});
          await fs.promises.unlink(keyPath).catch(() => {});
          return res.status(400).json({ error: `Uploaded certificate/key are invalid: ${error}` });
        }

        // Update config to use uploaded files
        const currentSsl = configLoader.getSslConfig();
        await configLoader.saveConfig({
          ssl: {
            ...currentSsl,
            certPath,
            keyPath,
          },
        });

        routesLogger.info("Uploaded SSL certificate and key");
        return res.json({
          success: true,
          message: "Certificate uploaded successfully",
          certPath,
          keyPath,
        });
      } catch (error) {
        routesLogger.error({ error }, "Failed to upload certificate");
        return res.status(500).json({ error: "Failed to upload certificate" });
      }
    }
  );

  // File System Browser
  app.get(
    "/api/system/filesystem",
    authenticateToken,
    sensitiveEndpointLimiter,
    async (req, res) => {
      try {
        // Treat the query path as relative to the FILE_BROWSER_ROOT
        const rawPath = req.query.path;

        // Normalize and validate the user-controlled path input.
        // Ensure we are working with a single string value to avoid
        // type confusion when multiple "path" parameters are supplied.
        let queryPath: string;
        if (rawPath == null) {
          queryPath = ".";
        } else if (typeof rawPath === "string") {
          queryPath = rawPath;
        } else if (Array.isArray(rawPath) && typeof rawPath[0] === "string") {
          // Use the first provided value if multiple are supplied
          queryPath = rawPath[0];
        } else {
          return res.status(400).json({ error: "Invalid path parameter" });
        }

        // Basic validation of user-controlled path input before resolving.
        // Disallow NUL bytes and absolute paths; traversal outside the root
        // is prevented by the subsequent normalizedRoot checks.
        if (queryPath.includes("\0")) {
          return res.status(403).json({ error: "Access to this path is not allowed" });
        }
        if (path.isAbsolute(queryPath)) {
          return res.status(403).json({ error: "Access to this path is not allowed" });
        }

        // Resolve against the root and normalize
        // nosemgrep: javascript.express.security.audit.express-path-join-resolve-traversal.express-path-join-resolve-traversal -- result is checked against FILE_BROWSER_ROOT below, both lexically and again after realpath(), before any filesystem read
        const resolvedPath = path.resolve(FILE_BROWSER_ROOT, queryPath);

        const normalizedRoot = FILE_BROWSER_ROOT.endsWith(path.sep)
          ? FILE_BROWSER_ROOT
          : FILE_BROWSER_ROOT + path.sep;

        if (resolvedPath !== FILE_BROWSER_ROOT && !resolvedPath.startsWith(normalizedRoot)) {
          return res.status(403).json({ error: "Access to this path is not allowed" });
        }

        // Resolve any symbolic links
        let currentPath: string;
        try {
          currentPath = await fs.promises.realpath(resolvedPath);
        } catch (error) {
          const fsError = error as NodeJS.ErrnoException;
          if (fsError.code === "ENOENT") {
            return res.status(404).json({ error: "Path not found" });
          }
          throw error;
        }

        if (currentPath !== FILE_BROWSER_ROOT && !currentPath.startsWith(normalizedRoot)) {
          return res.status(403).json({ error: "Access to this path is not allowed" });
        }

        // Basic security check: ensure path exists
        if (!fs.existsSync(currentPath)) {
          return res.status(404).json({ error: "Path not found" });
        }

        const stats = await fs.promises.stat(currentPath);
        if (!stats.isDirectory()) {
          return res.status(400).json({ error: "Path is not a directory" });
        }

        const entries = await fs.promises.readdir(currentPath, { withFileTypes: true });

        const files = await Promise.all(
          entries.map(async (entry) => {
            const fullPath = path.join(currentPath, entry.name);
            let isDirectory = entry.isDirectory();
            // Handle symbolic links
            if (entry.isSymbolicLink()) {
              try {
                const stat = await fs.promises.stat(fullPath);
                isDirectory = stat.isDirectory();
              } catch {
                isDirectory = false; // Broken link or permission denied
              }
            }

            const relativePath = path.relative(FILE_BROWSER_ROOT, fullPath);

            return {
              name: entry.name,
              path: relativePath,
              isDirectory,
              size: 0,
            };
          })
        );

        // Sort directories first
        files.sort((a, b) => {
          if (a.isDirectory === b.isDirectory) {
            return a.name.localeCompare(b.name);
          }
          return a.isDirectory ? -1 : 1;
        });
        const parentPath = path.dirname(currentPath);
        const parentRelativePath = path.relative(FILE_BROWSER_ROOT, parentPath);

        // Only return parent if it's different (not root)
        const parent =
          parentPath !== currentPath
            ? {
                name: "..",
                path: parentRelativePath,
                isDirectory: true,
                size: 0,
              }
            : null;
        const currentRelativePath = path.relative(FILE_BROWSER_ROOT, currentPath);

        return res.json({
          path: currentRelativePath,
          parent,
          files,
        });
      } catch (error) {
        routesLogger.error({ error }, "Failed to list directory");
        return res.status(500).json({ error: "Failed to list directory" });
      }
    }
  );

  // Configuration endpoint - read-only access to key settings. Requires
  // authentication (enforced by the default-deny API auth boundary below);
  // the unauthenticated setup flow instead uses the `igdb` field on
  // GET /api/auth/status, which exposes only the configured/source booleans.
  app.get("/api/config", sensitiveEndpointLimiter, async (_req, res) => {
    try {
      // 🛡️ Sentinel: Harden config endpoint to prevent information disclosure.
      // Only expose boolean flags indicating if services are configured, not
      // sensitive details like database URLs or partial API keys.
      // clientId is intentionally omitted here; use the authenticated
      // GET /api/settings/igdb endpoint to retrieve it.
      const { configured: isConfigured, source } = await getIgdbConfigStatus();

      const xrelApiBase =
        (await storage.getSystemConfig("xrel_api_base"))?.trim() ||
        process.env.XREL_API_BASE ||
        DEFAULT_XREL_BASE;

      const config: Config = {
        igdb: {
          configured: isConfigured,
          source,
        },
        xrel: { apiBase: xrelApiBase },
        database: {
          dialect,
          backupSupported: dialect === "sqlite",
        },
      };
      res.json(config);
    } catch (error) {
      routesLogger.error({ error }, "error fetching config");
      res.status(500).json({ error: "Failed to fetch configuration" });
    }
  });

  // Mount Feature Routers. No per-mount authenticateToken here: the
  // default-deny boundary (requireAuthenticationForApi, mounted above
  // before any /api route is registered) already authenticates every
  // request to these paths -- none of them are in PUBLIC_API_ROUTES.
  // Repeating the check here bought no additional protection (it re-runs
  // the identical jwt.verify + storage.getUser after the same middleware
  // already accepted the request) while doubling the per-request auth cost.
  app.use("/api/imports", importRouter);
  app.use("/api/settings/romm", rommRouter);
  app.use("/api/library/migration", libraryMigrationRouter);

  app.post(
    "/api/library/backup",
    authenticateToken,
    sensitiveEndpointLimiter,
    async (_req: Request, res: Response) => {
      try {
        const backupPath = await createDatabaseBackup("sqlite-backup");
        return res.json({ success: true, backupPath });
      } catch (error) {
        if (error instanceof DatabaseBackupUnsupportedError) {
          return res.status(501).json({ error: error.message });
        }
        routesLogger.error({ error }, "Failed to backup database");
        return res.status(500).json({ error: "Failed to backup database" });
      }
    }
  );
  app.use("/api/import-tasks", importTasksRouter);
  app.use("/api/system/backups", backupsRouter);
  app.use("/api/system/setup-checks", setupChecksRouter);
  app.use("/api/system/setup-wizard", setupWizardRouter);
  app.use("/api/system", systemRouter);
  app.use("/api/activity", activityRouter);
  app.use("/api/downloaders/:id/realdebrid", realDebridRouter);
  app.use("/api/games/:gameId/ddl", ddlRouter);
  // Authenticated by the /api gate above (JWT or integration API key); same
  // reasoning as the mounts above.
  app.use("/api/integration", integrationRateLimiter, integrationRouter);
  app.use("/api/api-keys", apiKeysRouter);
  app.use("/api/webhooks", webhooksRouter);

  // Last-used Prowlarr sync settings, to prefill the sync dialog. The stored
  // API key never leaves the server: only the redaction placeholder does.
  app.get("/api/indexers/prowlarr/settings", async (_req, res, next) => {
    try {
      const saved = await loadProwlarrSyncSettings();
      if (!saved) return res.json(null);
      return res.json({
        url: saved.url,
        apiKey: REDACTED_PLACEHOLDER,
        allowInsecureLan: saved.allowInsecureLan,
        priority: saved.priority ?? null,
        categories: saved.categories,
      });
    } catch (error) {
      return next(error);
    }
  });

  // Sync indexers from Prowlarr
  app.post(
    "/api/indexers/prowlarr/sync",
    sensitiveEndpointLimiter,
    sanitizeProwlarrSyncData,
    validateRequest,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { url, allowInsecureLan, priority, categories } = req.body;
        let { apiKey } = req.body;

        if (!url || !apiKey) {
          return res.status(400).json({ error: "URL and API Key are required" });
        }

        // The prefilled dialog sends the placeholder for "use the saved key".
        // It is only honoured for the saved URL, so the stored key can never
        // be sent to a different host.
        if (isUnchangedSentinel(apiKey)) {
          const saved = await loadProwlarrSyncSettings();
          if (!saved?.apiKey || !isSameProwlarrUrl(saved.url, url)) {
            return res.status(400).json({ error: "Enter the Prowlarr API key again for this URL" });
          }
          apiKey = saved.apiKey;
        }

        // Revocation is local: it must also work when DNS validation fails.
        if (allowInsecureLan === false) await revokeProwlarrHttpOptIn(url);

        if (!(await isSafeUrl(url))) {
          return res.status(400).json({ error: "Invalid or unsafe URL" });
        }

        const indexers = await prowlarrClient.getIndexers(url, apiKey, {
          allowInsecureLan,
          priority,
          categories,
        });

        // ⚡ Bolt: Use batched sync method to handle all indexers in a single transaction
        const results = await storage.syncIndexers(indexers);

        // Remembering the dialog is a convenience: a failure here must not
        // report a sync that already happened as failed.
        try {
          await saveProwlarrSyncSettings({
            url,
            apiKey,
            allowInsecureLan: allowInsecureLan === true,
            priority,
            categories: categories ?? [],
          });
        } catch (error) {
          routesLogger.warn({ error }, "failed to save Prowlarr sync settings");
        }

        return res.json({
          success: true,
          message: `Synced indexers from Prowlarr: ${results.added} added, ${results.updated} updated`,
          results,
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  app.get("/api/ready", async (_req, res) => {
    // Report each dependency separately so an updater can tell a local
    // database/migration failure (roll back) from an IGDB outage (wait). The
    // overall status stays "error"/503 when either fails, which is what the
    // Helm readiness probe and Docker healthchecks already rely on.
    const checks: { database: "ok" | "error"; igdb: "ok" | "error" } = {
      database: "ok",
      igdb: "ok",
    };

    // Check database connectivity
    try {
      await pingDatabase();
    } catch (error) {
      routesLogger.error({ error }, "database health check failed");
      checks.database = "error";
    }

    // Check IGDB API connectivity
    try {
      // Try to get popular games with a minimal limit to test connectivity
      await igdbClient.getPopularGames(1);
    } catch (error) {
      routesLogger.error({ error }, "igdb health check failed");
      checks.igdb = "error";
    }

    const isHealthy = checks.database === "ok" && checks.igdb === "ok";
    res.status(isHealthy ? 200 : 503).json({ status: isHealthy ? "ok" : "error", checks });
  });

  // Lightweight dashboard stats for external status widgets (Homepage, Homarr, Organizr, etc.)
  app.get("/api/status", authenticateToken, async (req, res) => {
    try {
      const status = await storage.getDashboardStatus(req.user!.id);
      // User-specific data: never let a shared/browser cache reuse this across accounts.
      res.set("Cache-Control", "no-store");
      res.json(status);
    } catch (error) {
      routesLogger.error({ error }, "Failed to get dashboard status");
      res.status(500).json({ error: "Failed to get dashboard status" });
    }
  });

  // Game collection routes

  // Get all games in collection
  app.get("/api/games", async (req, res) => {
    try {
      const { search, includeHidden, status } = req.query;

      const userId = req.user!.id;
      const showHidden = includeHidden === "true";

      let games;
      if (search && typeof search === "string" && search.trim()) {
        games = await storage.searchUserGames(userId, search.trim(), showHidden);
      } else {
        let statuses: string[] | undefined;
        if (status) {
          const statusValues = Array.isArray(status) ? status : [status];
          statuses = statusValues
            .flatMap((s) => String(s).split(","))
            .map((s) => s.trim())
            .filter((s) => s.length > 0);
          if (statuses.length === 0) {
            statuses = undefined;
          }
        }

        games = await storage.getUserGames(userId, showHidden, statuses);
      }

      games = await applyContentFilter(userId, games);

      res.json(games);
    } catch (error) {
      routesLogger.error({ error }, "error fetching games");
      res.status(500).json({ error: "Failed to fetch games" });
    }
  });

  // Get games by status
  app.get(
    "/api/games/status/:status",
    sanitizeGameStatusParam,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { status } = req.params as { status: string };
        const { includeHidden } = req.query;

        const userId = req.user!.id;
        const showHidden = includeHidden === "true";

        let games = await storage.getUserGamesByStatus(userId, status, showHidden);
        games = await applyContentFilter(userId, games);
        res.json(games);
      } catch (error) {
        routesLogger.error({ error }, "error fetching games by status");
        res.status(500).json({ error: "Failed to fetch games" });
      }
    }
  );

  // Search user's collection
  app.get(
    "/api/games/search",
    sanitizeSearchQuery,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { q, includeHidden } = req.query;

        const userId = req.user!.id;
        const showHidden = includeHidden === "true";

        if (!q || typeof q !== "string") {
          return res.status(400).json({ error: "Search query required" });
        }
        let games = await storage.searchUserGames(userId, q, showHidden);
        games = await applyContentFilter(userId, games);
        return res.json(games);
      } catch (error) {
        routesLogger.error({ error }, "error searching games");
        return res.status(500).json({ error: "Failed to search games" });
      }
    }
  );

  // Add game to collection
  app.post(
    "/api/games",
    sensitiveEndpointLimiter,
    sanitizeGameData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        routesLogger.debug({ body: req.body }, "received game data");

        const userId = req.user!.id;
        const gameData = insertGameSchema.parse({ ...req.body, userId });

        const userGames = await storage.getUserGames(userId, true); // Check against all games including hidden
        const existingGame = userGames.find((g) =>
          gameData.igdbId != null
            ? g.igdbId === gameData.igdbId
            : g.title.toLowerCase() === gameData.title.toLowerCase()
        );

        if (existingGame) {
          return res.status(409).json({ error: "Game already in collection", game: existingGame });
        }

        // Avoid a misleading release notification for games already released at add time.
        const normalizedGameData = normalizeInitialReleaseStatus(gameData);
        const game = await storage.addGame(normalizedGameData);
        return res.status(201).json(game);
      } catch (error) {
        if (error instanceof z.ZodError) {
          routesLogger.warn({ errors: error.issues }, "validation error");
          return respondWithZodError(res, error, "Invalid game data");
        }
        routesLogger.error({ error }, "error adding game");
        return res.status(500).json({ error: "Failed to add game" });
      }
    }
  );

  // Update game status
  app.patch(
    "/api/games/:id/status",
    sensitiveEndpointLimiter,
    sanitizeGameId,
    sanitizeGameStatus,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const userId = req.user!.id;
        const statusUpdate = updateGameStatusSchema.parse(req.body);

        if (!(await resolveOwnedGame(id, userId, res))) return;

        const updatedGame = await storage.updateGameStatus(id, statusUpdate);
        if (!updatedGame) {
          return res.status(404).json({ error: "Game not found" });
        }

        return res.json(updatedGame);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid status data");
        }
        routesLogger.error({ error }, "error updating game status");
        return res.status(500).json({ error: "Failed to update game status" });
      }
    }
  );

  // Update game visibility (hidden status)
  app.patch(
    "/api/games/:id/hidden",
    sensitiveEndpointLimiter,
    sanitizeGameId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const userId = req.user!.id;
        const { hidden } = updateGameHiddenSchema.parse(req.body);

        if (!(await resolveOwnedGame(id, userId, res))) return;

        const updatedGame = await storage.updateGameHidden(id, hidden);
        if (!updatedGame) {
          return res.status(404).json({ error: "Game not found" });
        }

        return res.json(updatedGame);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid hidden data");
        }
        routesLogger.error({ error }, "error updating game visibility");
        return res.status(500).json({ error: "Failed to update game visibility" });
      }
    }
  );

  // Update personal user rating (0.5–10 in 0.5 increments, or null to clear)
  app.patch(
    "/api/games/:id/user-rating",
    sensitiveEndpointLimiter,
    sanitizeGameId,
    validateRequest,
    patchOwnGameField(
      updateGameUserRatingSchema,
      (id, userId, { userRating }) => storage.updateGameUserRating(id, userId, userRating),
      {
        invalid: "Invalid user rating data",
        log: "error updating game user rating",
        failure: "Failed to update user rating",
      }
    )
  );

  // Personal "finish by" target day (YYYY-MM-DD), or null to clear it.
  app.patch(
    "/api/games/:id/finish-by",
    sensitiveEndpointLimiter,
    sanitizeGameId,
    validateRequest,
    patchOwnGameField(
      updateGameFinishBySchema,
      (id, userId, { finishBy }) => storage.updateGameFinishBy(id, userId, finishBy),
      {
        invalid: "Invalid finish-by date",
        log: "error updating game finish-by date",
        failure: "Failed to update the finish-by date",
      }
    )
  );

  // Set the version of the game the user has installed (free text), or null to clear it.
  // Used to skip "update available" notifications for releases that aren't newer.
  app.patch(
    "/api/games/:id/installed-version",
    sensitiveEndpointLimiter,
    sanitizeGameId,
    validateRequest,
    patchOwnGameField(
      updateGameInstalledVersionSchema,
      async (id, userId, { installedVersion }) => {
        const game = await storage.updateGameInstalledVersion(id, userId, installedVersion);
        // Lets the user's other tabs refresh their games query, which is otherwise never stale.
        if (game) (await import("./socket.js")).notifyUser("gameUpdated", game.id);
        return game;
      },
      {
        invalid: "Invalid installed version data",
        log: "error updating game installed version",
        failure: "Failed to update installed version",
      }
    )
  );

  // Set how this game reacts to newer versions (off / notify), or null to follow the account default.
  app.patch(
    "/api/games/:id/upgrade-policy",
    sensitiveEndpointLimiter,
    sanitizeGameId,
    validateRequest,
    patchOwnGameField(
      updateGameUpgradePolicySchema,
      async (id, userId, { upgradePolicy }) => {
        let game = await storage.updateGameUpgradePolicy(id, userId, upgradePolicy);
        if (game) {
          // Auto-search's own cleanup only runs while it is enabled, so drop stale badges now.
          const settings = await storage.getUserSettings(userId);
          if (
            OWNED_GAME_STATUSES.has(game.status) &&
            resolveUpgradePolicy(game.upgradePolicy, settings?.upgradePolicy) === "off" &&
            (game.searchResultsAvailable ||
              game.updateSearchResultsAvailable ||
              game.packsSearchResultsAvailable)
          ) {
            await storage.updateGameSearchResultsByCategory(game.id, {
              updates: false,
              packs: false,
            });
            game = {
              ...game,
              searchResultsAvailable: false,
              updateSearchResultsAvailable: false,
              packsSearchResultsAvailable: false,
            };
          }
          (await import("./socket.js")).notifyUser("gameUpdated", game.id);
        }
        return game;
      },
      {
        invalid: "Invalid upgrade policy data",
        log: "error updating game upgrade policy",
        failure: "Failed to update upgrade policy",
      }
    )
  );

  // Update the per-game download target, or clear it to use the account default.
  app.patch(
    "/api/games/:id/target-platform",
    sensitiveEndpointLimiter,
    sanitizeGameId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const userId = req.user!.id;
        const target = updateGameTargetPlatformSchema.parse(req.body);

        if (!(await resolveOwnedGame(id, userId, res))) return;

        const updatedGame = await storage.updateGame(id, target);
        if (!updatedGame) {
          return res.status(404).json({ error: "Game not found" });
        }

        return res.json(updatedGame);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid target platform data");
        }
        routesLogger.error({ error }, "error updating game target platform");
        return res.status(500).json({ error: "Failed to update target platform" });
      }
    }
  );

  const gameExpansionSchema = z.object({
    id: z.number(),
    name: z.string(),
    coverUrl: z.string(),
    releaseDate: z.string(),
    category: z.enum(["main", "update", "dlc", "extra", "packs"]),
    gameType: z.number().optional(),
    igdbCategory: z.number().int().optional(),
    isAdultContent: z.boolean().optional(),
    isAgeRestricted: z.boolean().optional(),
    igdbUrl: z.string().optional(),
  });

  // Refresh metadata for all games
  app.post("/api/games/refresh-metadata", igdbRateLimiter, async (req, res) => {
    try {
      const userId = req.user!.id;
      const userGames = await storage.getUserGames(userId, true);

      routesLogger.info({ userId, gameCount: userGames.length }, "starting metadata refresh");

      // ⚡ Bolt: Optimize metadata refresh by fetching all games in batches
      // instead of sequential 1-by-1 requests.
      const igdbIds = userGames
        .map((g) => g.igdbId)
        .filter((id): id is number => id !== null && id !== undefined);

      // Fetch all updated game data from IGDB in parallel/batches
      const igdbGames = igdbIds.length > 0 ? await igdbClient.getGamesByIds(igdbIds) : [];
      const igdbGameMap = new Map(igdbGames.map((g) => [g.id, g]));

      let updatedCount = 0;
      let errorCount = 0;

      // Process updates in batches to avoid overwhelming the database
      // ⚡ Bolt: Use a larger batch size since we are now using a single transaction per batch
      const BATCH_SIZE = 50;
      for (let i = 0; i < userGames.length; i += BATCH_SIZE) {
        const chunk = userGames.slice(i, i + BATCH_SIZE);
        const updates: { id: string; data: Partial<Game> }[] = [];

        for (const game of chunk) {
          if (!game.igdbId) continue;

          try {
            const igdbGame = igdbGameMap.get(game.igdbId);
            if (igdbGame) {
              const updatedData = igdbClient.formatGameData(igdbGame);
              updates.push({
                id: game.id,
                data: {
                  publishers: updatedData.publishers as string[],
                  developers: updatedData.developers as string[],
                  summary: updatedData.summary as string,
                  rating: updatedData.rating as number | null,
                  genres: updatedData.genres as string[],
                  themes: updatedData.themes as string[],
                  gameModes: updatedData.gameModes as string[],
                  isAdultContent: updatedData.isAdultContent as boolean,
                  isAgeRestricted: updatedData.isAgeRestricted as boolean,
                  platforms: updatedData.platforms as string[],
                  coverUrl: updatedData.coverUrl as string,
                  screenshots: updatedData.screenshots as string[],
                  videos: updatedData.videos as Array<{ name: string; videoId: string }>,
                  releaseDate: updatedData.releaseDate as string,
                  earlyAccess: updatedData.earlyAccess as boolean,
                  igdbWebsites: z
                    .array(z.object({ url: z.string(), category: z.number() }))
                    .catch([])
                    .parse(updatedData.igdbWebsites),
                  expansions: gameExpansionSchema.array().catch([]).parse(updatedData.expansions),
                  aggregatedRating: (updatedData.aggregatedRating as number | undefined) ?? null,
                },
              });
            }
          } catch (error) {
            routesLogger.error(
              { gameId: game.id, error },
              "failed to prepare metadata update for game"
            );
            errorCount++;
          }
        }

        if (updates.length > 0) {
          try {
            await storage.updateGamesBatch(updates);
            updatedCount += updates.length;
          } catch (error) {
            routesLogger.error({ error }, "failed to execute batch update");
            errorCount += updates.length;
          }
        }
      }

      routesLogger.info({ userId, updatedCount, errorCount }, "metadata refresh completed");

      res.json({
        success: true,
        message: `Successfully refreshed metadata for ${updatedCount} games.${errorCount > 0 ? ` Failed for ${errorCount} games.` : ""}`,
        updatedCount,
        errorCount,
      });
    } catch (error) {
      routesLogger.error({ error }, "error refreshing metadata");
      res.status(500).json({ error: "Failed to refresh metadata" });
    }
  });

  // Check library health: drifted paths, orphaned folders, and backfill game_files
  app.post("/api/games/library-health-check", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const userId = req.user!.id;
      const userGames = await storage.getUserGames(userId, true);
      const config = await storage.getImportConfig(userId);
      const resolvedRoot = path.resolve(config.libraryRoot);

      const gamesWithPath = userGames.filter(
        (g): g is typeof g & { libraryPath: string } => !!g.libraryPath
      );
      const driftedChecks = await Promise.all(
        gamesWithPath.map(async (game) => ({
          game,
          exists: await fsExtra.pathExists(game.libraryPath),
        }))
      );
      const drifted = driftedChecks
        .filter(({ exists }) => !exists)
        .map(({ game }) => ({ id: game.id, title: game.title, libraryPath: game.libraryPath }));

      const knownPaths = new Set(gamesWithPath.map((g) => path.resolve(g.libraryPath)));
      const orphaned: Array<{ path: string }> = [];

      if (await fsExtra.pathExists(resolvedRoot)) {
        let platformDirs: string[] = [];
        try {
          platformDirs = (await fsExtra.readdir(resolvedRoot, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
        } catch (dirError) {
          routesLogger.warn(
            { dirError, resolvedRoot },
            "failed to read library root during health check"
          );
        }

        for (const platformDir of platformDirs) {
          const platformPath = path.join(resolvedRoot, platformDir);
          try {
            const children = await fsExtra.readdir(platformPath);
            for (const child of children) {
              const childPath = path.resolve(path.join(platformPath, child));
              if (!knownPaths.has(childPath)) {
                orphaned.push({ path: childPath });
              }
            }
          } catch (dirError) {
            routesLogger.warn(
              { dirError, platformPath },
              "failed to read platform dir during health check"
            );
          }
        }
      }

      let backfilledGames = 0;
      let backfilledFiles = 0;
      for (const game of userGames) {
        try {
          const filesAdded = await backfillGameFilesForGame(game, resolvedRoot);
          if (filesAdded > 0) {
            backfilledGames++;
            backfilledFiles += filesAdded;
          }
        } catch (error) {
          routesLogger.warn(
            { error, gameId: game.id, libraryPath: game.libraryPath },
            "failed to backfill game files during library health check"
          );
        }
      }

      if (backfilledGames > 0) {
        routesLogger.info(
          { backfilledGames, backfilledFiles },
          "library health check backfilled game files"
        );
      }

      res.json({ drifted, orphaned, libraryRoot: resolvedRoot, backfilledGames, backfilledFiles });
    } catch (error) {
      routesLogger.error({ error }, "error running library health check");
      res.status(500).json({ error: "Failed to run library health check" });
    }
  });

  // ==========================================================================
  // Root folders — extra directories scanned (read-only discovery) for games
  // already on disk outside the configured library root, e.g. an older
  // library or a secondary drive. Separate from the library root used by the
  // download-import pipeline.
  // ==========================================================================

  // Fire-and-forget; progress is available via GET /api/library/scan/status.
  // `queueIfRunning` is for settings changes: a scan already running for the
  // folder still uses its old path, so another one is queued behind it.
  const startRootFolderScan = (
    rootFolderId: string,
    userId: string,
    { queueIfRunning = false }: { queueIfRunning?: boolean } = {}
  ): void => {
    const scan = queueIfRunning ? rescanRootFolderById : scanRootFolderById;
    scan(rootFolderId, userId).catch((err) =>
      routesLogger.error({ err }, "scanRootFolderById crashed")
    );
  };

  app.get("/api/root-folders", authenticateToken, async (_req: Request, res: Response) => {
    try {
      const folders = await storage.getAllRootFolders();
      res.json(folders);
    } catch (error) {
      routesLogger.error({ error }, "error listing root folders");
      res.status(500).json({ error: "Failed to list root folders" });
    }
  });

  app.post(
    "/api/root-folders",
    authenticateToken,
    sensitiveEndpointLimiter,
    sanitizeRootFolderData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const data = insertRootFolderSchema.parse(req.body);
        // Canonicalize before the uniqueness check and probe so equivalent
        // paths (`/mnt/games`, `/mnt/games/.`, `/mnt/other/../games`) can't
        // bypass the unique-path constraint and get scanned as duplicates.
        // nosemgrep: javascript.express.security.audit.express-path-join-resolve-traversal.express-path-join-resolve-traversal -- root folders are intentionally arbitrary admin-supplied absolute paths (same trust level as the existing libraryRoot/downloadPath config), not a filename joined onto a fixed destination directory to be escaped
        data.path = path.resolve(data.path);

        const existing = await storage.getRootFolderByPath(data.path);
        if (existing) {
          return res.status(409).json({ error: "A root folder with this path already exists" });
        }

        const probe = await probeRootFolder(data.path);
        if (!probe.accessible) {
          return res.status(400).json({
            error: "Path is not accessible",
            details: probe.error ?? "Path must exist and be a readable directory",
          });
        }

        const folder = await storage.addRootFolder(data);
        const withHealth = await storage.updateRootFolderHealth(folder.id, {
          accessible: probe.accessible,
          diskFreeBytes: probe.diskFreeBytes,
          diskTotalBytes: probe.diskTotalBytes,
        });

        // Scan right away so games already in the folder show up without a
        // separate "Scan" click. Fire-and-forget, like POST /api/library/scan.
        if (folder.enabled) startRootFolderScan(folder.id, req.user!.id, { queueIfRunning: true });

        return res.status(201).json(withHealth ?? folder);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid root folder data");
        }
        routesLogger.error({ error }, "error creating root folder");
        return res.status(500).json({ error: "Failed to create root folder" });
      }
    }
  );

  app.patch(
    "/api/root-folders/:id",
    authenticateToken,
    sensitiveEndpointLimiter,
    sanitizeRootFolderId,
    sanitizeRootFolderUpdateData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const updates = updateRootFolderSchema.parse(req.body);
        const before = await storage.getRootFolder(id);
        if (!before) return res.status(404).json({ error: "Root folder not found" });
        // Rescan when a folder is switched on or pointed at a new path, so the
        // Discover list reflects what is on disk there without a manual scan.
        const shouldScan = (folder: { enabled: boolean; path: string }) =>
          folder.enabled && (!before.enabled || folder.path !== before.path);

        if (updates.path) {
          // Same canonicalization as the create route — resolve before the
          // uniqueness check and probe so equivalent paths can't collide.
          // nosemgrep: javascript.express.security.audit.express-path-join-resolve-traversal.express-path-join-resolve-traversal -- same as the create route: an arbitrary admin-supplied absolute path, not a filename joined onto a fixed destination
          updates.path = path.resolve(updates.path);
          const clash = await storage.getRootFolderByPath(updates.path);
          if (clash && clash.id !== id) {
            return res.status(409).json({ error: "Another root folder already uses this path" });
          }

          // Re-probe on every path change so stale health from the old path
          // is never carried over onto the new one.
          const probe = await probeRootFolder(updates.path);
          if (!probe.accessible) {
            return res.status(400).json({
              error: "Path is not accessible",
              details: probe.error ?? "Path must exist and be a readable directory",
            });
          }
          const folder = await storage.updateRootFolder(id, updates);
          if (!folder) return res.status(404).json({ error: "Root folder not found" });
          const withHealth = await storage.updateRootFolderHealth(folder.id, {
            accessible: probe.accessible,
            diskFreeBytes: probe.diskFreeBytes,
            diskTotalBytes: probe.diskTotalBytes,
          });
          if (shouldScan(folder)) {
            startRootFolderScan(folder.id, req.user!.id, { queueIfRunning: true });
          }
          return res.json(withHealth ?? folder);
        }

        const folder = await storage.updateRootFolder(id, updates);
        if (!folder) return res.status(404).json({ error: "Root folder not found" });
        if (shouldScan(folder)) {
          startRootFolderScan(folder.id, req.user!.id, { queueIfRunning: true });
        }
        return res.json(folder);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid root folder data");
        }
        routesLogger.error({ error }, "error updating root folder");
        return res.status(500).json({ error: "Failed to update root folder" });
      }
    }
  );

  app.delete(
    "/api/root-folders/:id",
    authenticateToken,
    sensitiveEndpointLimiter,
    sanitizeRootFolderId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const success = await storage.removeRootFolder(id);
        if (!success) return res.status(404).json({ error: "Root folder not found" });
        return res.status(204).send();
      } catch (error) {
        routesLogger.error({ error }, "error deleting root folder");
        return res.status(500).json({ error: "Failed to delete root folder" });
      }
    }
  );

  // Force-refresh accessibility + disk stats for one root folder.
  app.post(
    "/api/root-folders/:id/health-check",
    authenticateToken,
    sensitiveEndpointLimiter,
    sanitizeRootFolderId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const folder = await storage.getRootFolder(id);
        if (!folder) return res.status(404).json({ error: "Root folder not found" });

        const probe = await probeRootFolder(folder.path);
        const updated = await storage.updateRootFolderHealth(folder.id, {
          accessible: probe.accessible,
          diskFreeBytes: probe.diskFreeBytes,
          diskTotalBytes: probe.diskTotalBytes,
        });
        return res.json({ ...updated, error: probe.error ?? null });
      } catch (error) {
        routesLogger.error({ error }, "error running root folder health check");
        return res.status(500).json({ error: "Failed to run health check" });
      }
    }
  );

  // ==========================================================================
  // Library scanner — scans configured root folders for games not yet
  // tracked in Questarr and matches them against IGDB.
  // ==========================================================================

  app.post(
    "/api/library/scan",
    authenticateToken,
    sensitiveEndpointLimiter,
    sanitizeLibraryScanData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const userId = req.user!.id;
        const { rootFolderId } = (req.body ?? {}) as { rootFolderId?: string };
        if (rootFolderId) {
          const folder = await storage.getRootFolder(rootFolderId);
          if (!folder) return res.status(404).json({ error: "Root folder not found" });
          startRootFolderScan(rootFolderId, userId);
          return res.status(202).json({ accepted: true, rootFolderId });
        }
        scanAllEnabledRootFolders(userId).catch((err) =>
          routesLogger.error({ err }, "scanAllEnabledRootFolders crashed")
        );
        return res.status(202).json({ accepted: true, rootFolderId: null });
      } catch (error) {
        routesLogger.error({ error }, "error starting library scan");
        return res.status(500).json({ error: "Failed to start library scan" });
      }
    }
  );

  app.get("/api/library/scan/schedule", authenticateToken, async (_req: Request, res: Response) => {
    try {
      res.json({ intervalMinutes: await getLibraryRescanIntervalMinutes() });
    } catch (error) {
      routesLogger.error({ error }, "error reading library rescan schedule");
      res.status(500).json({ error: "Failed to read rescan schedule" });
    }
  });

  app.put("/api/library/scan/schedule", authenticateToken, async (req: Request, res: Response) => {
    try {
      const minutes = Number((req.body ?? {}).intervalMinutes);
      if (!(LIBRARY_RESCAN_INTERVALS_MINUTES as readonly number[]).includes(minutes)) {
        return res.status(400).json({ error: "Invalid rescan interval" });
      }
      await setLibraryRescanIntervalMinutes(minutes);
      return res.json({ intervalMinutes: minutes });
    } catch (error) {
      routesLogger.error({ error }, "error saving library rescan schedule");
      return res.status(500).json({ error: "Failed to save rescan schedule" });
    }
  });

  app.get("/api/library/scan/status", authenticateToken, async (_req: Request, res: Response) => {
    try {
      res.json(getAllScanProgress());
    } catch (error) {
      routesLogger.error({ error }, "error reading scan status");
      res.status(500).json({ error: "Failed to read scan status" });
    }
  });

  app.get(
    "/api/library/scan/unmatched",
    authenticateToken,
    async (_req: Request, res: Response) => {
      try {
        res.json(getAllUnmatched());
      } catch (error) {
        routesLogger.error({ error }, "error reading unmatched list");
        res.status(500).json({ error: "Failed to read unmatched list" });
      }
    }
  );

  app.post(
    "/api/library/scan/unmatched/search",
    authenticateToken,
    igdbRateLimiter,
    sanitizeUnmatchedSearchData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { rootFolderId, folderName, query } = req.body as {
          rootFolderId: string;
          folderName: string;
          query: string;
        };
        res.json(await searchUnmatchedFolder(rootFolderId, folderName, query));
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        routesLogger.error({ error }, "error searching IGDB for unmatched folder");
        const notFound = msg === "No matching unmatched entry for this root folder";
        res.status(notFound ? 404 : 500).json({ error: notFound ? msg : "IGDB search failed" });
      }
    }
  );

  // Games found in a root folder, with what an "Import into library" would do.
  app.get("/api/library/external-games", authenticateToken, async (req: Request, res: Response) => {
    try {
      res.json(await listExternalGames(req.user!.id));
    } catch (error) {
      routesLogger.error({ error }, "error listing external games");
      res.status(500).json({ error: "Failed to list games in root folders" });
    }
  });

  app.get(
    "/api/library/external-games/:id/preview",
    authenticateToken,
    sanitizeGameId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        return res.json(await previewLibraryTransfer(id, req.user!.id));
      } catch (error) {
        if (error instanceof LibraryTransferError) {
          return res.status(error.status).json({ error: error.message });
        }
        routesLogger.error({ error }, "error previewing library transfer");
        return res.status(500).json({ error: "Failed to preview the transfer" });
      }
    }
  );

  app.post(
    "/api/library/external-games/:id/import",
    authenticateToken,
    sensitiveEndpointLimiter,
    sanitizeGameId,
    sanitizeExternalGameImportData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const { mode } = (req.body ?? {}) as { mode?: LibraryTransferMode };
        return res.json(await transferExternalGame(id, mode ?? "copy", req.user!.id));
      } catch (error) {
        if (error instanceof LibraryTransferError) {
          return res.status(error.status).json({ error: error.message });
        }
        routesLogger.error({ error }, "error importing external game into the library");
        return res.status(500).json({ error: "Failed to import the game" });
      }
    }
  );

  app.post(
    "/api/library/scan/unmatched/match",
    authenticateToken,
    sensitiveEndpointLimiter,
    sanitizeUnmatchedMatchData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { rootFolderId, folderName, igdbId } = req.body as {
          rootFolderId: string;
          folderName: string;
          igdbId: number;
        };
        const result = await matchUnmatchedFolder(rootFolderId, folderName, igdbId, req.user!.id);
        res.json(result);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        routesLogger.error({ error }, "error resolving unmatched folder");
        // matchUnmatchedFolder throws these two plain-Error messages for the
        // "client asked to match something that no longer exists" cases —
        // report them as 404s rather than 500s; everything else (IGDB
        // lookup failure, filesystem error) stays a 500.
        const notFound =
          msg === "Root folder not found" ||
          msg === "No matching unmatched entry for this root folder";
        res.status(notFound ? 404 : 500).json({ error: msg });
      }
    }
  );

  app.post(
    "/api/library/scan/unmatched/ignore",
    authenticateToken,
    sanitizeUnmatchedIgnoreData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { rootFolderId, folderName } = req.body as {
          rootFolderId: string;
          folderName: string;
        };
        await ignoreUnmatchedFolder(rootFolderId, folderName);
        res.json({ success: true });
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        routesLogger.error({ error }, "error ignoring unmatched folder");
        const notFound = msg === "No matching unmatched entry for this root folder";
        res
          .status(notFound ? 404 : 500)
          .json({ error: notFound ? msg : "Failed to ignore folder" });
      }
    }
  );

  app.get("/api/library/scan/ignored", authenticateToken, async (_req: Request, res: Response) => {
    try {
      res.json(await storage.getIgnoredScanFolders());
    } catch (error) {
      routesLogger.error({ error }, "error listing ignored folders");
      res.status(500).json({ error: "Failed to list ignored folders" });
    }
  });

  // Un-ignoring queues a rescan of that root folder so the folder comes back
  // to Needs Review without a manual scan.
  app.delete(
    "/api/library/scan/ignored/:id",
    authenticateToken,
    sanitizeIgnoredId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const removed = await storage.removeIgnoredScanFolder(req.params.id as string);
        if (!removed) {
          res.status(404).json({ error: "Ignored folder not found" });
          return;
        }
        startRootFolderScan(removed.rootFolderId, req.user!.id, { queueIfRunning: true });
        res.json({ success: true });
      } catch (error) {
        routesLogger.error({ error }, "error un-ignoring folder");
        res.status(500).json({ error: "Failed to remove ignored folder" });
      }
    }
  );

  // Remove game from collection
  type FileDeletionResult =
    | { deleted: true; path: string | null }
    | {
        deleted: false;
        reason:
          "outside-library-root" | "library-root" | "shared-platform-directory" | "delete-failed";
        path: string;
      };

  app.delete(
    "/api/games/:id",
    sensitiveEndpointLimiter,
    sanitizeGameId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const userId = req.user!.id;
        const deleteFiles = req.query.deleteFiles === "true";

        const game = await resolveOwnedGame(id, userId, res);
        if (!game) return;

        let fileDeletion: FileDeletionResult | null = null;

        if (deleteFiles) {
          if (game.libraryPath) {
            const config = await storage.getImportConfig(game.userId ?? undefined);
            const resolvedRoot = path.resolve(config.libraryRoot);
            const targetSafety = assessLibraryTarget(resolvedRoot, game.libraryPath);
            const resolvedTarget = targetSafety.resolvedTarget;
            // Strictly inside: a libraryPath that IS the library root (e.g. a
            // manual import confirmed straight into it) must never let one
            // game's deletion wipe every other game's files with it.
            const insideRoot = targetSafety.safe && isStrictlyInside(resolvedRoot, resolvedTarget);
            // Games discovered by the root-folder scanner live outside the
            // configured library root by design. Allow deleting their files
            // too, but only when the user has explicitly opted that specific
            // root folder in to deletion — discovery itself never does.
            const canDelete = targetSafety.safe
              ? insideRoot
              : targetSafety.reason === "outside-library-root" &&
                (await isWithinDeletableRootFolder(resolvedTarget));

            if (canDelete) {
              try {
                await fsExtra.remove(resolvedTarget);
                fileDeletion = { deleted: true, path: game.libraryPath };
              } catch (fileError) {
                routesLogger.warn(
                  { fileError, gameId: id, libraryPath: game.libraryPath },
                  "failed to delete library files for game"
                );
                fileDeletion = { deleted: false, reason: "delete-failed", path: game.libraryPath };
              }
            } else {
              routesLogger.warn(
                { gameId: id, libraryPath: game.libraryPath },
                "skipped deleting library files: path outside configured library root"
              );
              fileDeletion = {
                deleted: false,
                reason: targetSafety.safe ? "outside-library-root" : targetSafety.reason,
                path: game.libraryPath,
              };
            }
          } else {
            fileDeletion = { deleted: true, path: null };
          }
        }

        const success = await storage.removeGame(id);

        if (!success) {
          return res.status(404).json({ error: "Game not found" });
        }

        // Journal screenshots aren't part of the library/download files handled
        // above -- clean up their directory separately so they don't linger on
        // disk after the game (and its DB rows, via ON DELETE cascade) is gone.
        await fs.promises
          .rm(screenshotDirForGame(id), { recursive: true, force: true })
          .catch((error) => {
            routesLogger.warn({ error, gameId: id }, "Failed to remove screenshot directory");
          });

        return res.status(200).json({ success: true, fileDeletion });
      } catch (error) {
        routesLogger.error({ error }, "error removing game");
        return res.status(500).json({ error: "Failed to remove game" });
      }
    }
  );

  // Get downloads for a specific game
  app.get(
    "/api/games/:id/downloads",
    sanitizeGameId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const userId = req.user!.id;
        const game = await resolveOwnedGame(id, userId, res);
        if (!game) return;
        const downloads = await storage.getDownloadsByGameId(id);
        res.json(downloads);
      } catch (error) {
        routesLogger.error({ error }, "error fetching game downloads");
        res.status(500).json({ error: "Failed to fetch game downloads" });
      }
    }
  );

  // ── Release Blacklist routes ──

  /** Resolves a game by id and verifies ownership; sends 404/403 and returns null on failure. */
  async function resolveOwnedGame(
    gameId: string,
    userId: string,
    res: Response
  ): Promise<Awaited<ReturnType<typeof storage.getGame>> | null> {
    const game = await storage.getGame(gameId);
    if (!game) {
      res.status(404).json({ error: "Game not found" });
      return null;
    }
    if (game.userId !== userId) {
      res.status(403).json({ error: "Forbidden" });
      return null;
    }
    return game;
  }

  // Add release to blacklist for a specific game
  app.post(
    "/api/games/:gameId/blacklist",
    authenticateToken,
    async (req: Request, res: Response) => {
      try {
        const { gameId } = req.params as { gameId: string };
        const userId = req.user!.id;

        if (!(await resolveOwnedGame(gameId, userId, res))) return;

        const parsed = insertReleaseBlacklistSchema.safeParse({ ...req.body, gameId });
        if (!parsed.success) {
          return respondWithZodError(res, parsed.error, "Invalid data");
        }
        const { releaseTitle } = parsed.data;
        if (!releaseTitle || releaseTitle.length > 500) {
          return res.status(400).json({ error: "releaseTitle required (max 500 chars)" });
        }

        const entry = await storage.addReleaseBlacklist(parsed.data);
        // Best-effort: a blacklisted release is filtered out of search entirely, so any
        // pending AI review hold for it is now moot. Never let this fail the blacklist
        // request itself. Holds are keyed by normalized title (see cron.ts), so clear
        // using the same normalization rather than the raw releaseTitle.
        storage.clearAiAutoDownloadHold(gameId, normalizeTitle(releaseTitle)).catch((error) => {
          routesLogger.warn({ error, gameId }, "Failed to clear AI auto-download hold");
        });
        return res.status(201).json(entry);
      } catch (error) {
        routesLogger.error({ error }, "error adding to blacklist");
        return res.status(500).json({ error: "Failed to add to blacklist" });
      }
    }
  );

  // List blacklisted releases for a game
  app.get(
    "/api/games/:gameId/blacklist",
    authenticateToken,
    async (req: Request, res: Response) => {
      try {
        const { gameId } = req.params as { gameId: string };
        const userId = req.user!.id;

        if (!(await resolveOwnedGame(gameId, userId, res))) return;

        const entries = await storage.getReleaseBlacklist(gameId);
        res.json(entries);
      } catch (error) {
        routesLogger.error({ error }, "error listing blacklist");
        res.status(500).json({ error: "Failed to list blacklist" });
      }
    }
  );

  // Remove a blacklist entry
  app.delete(
    "/api/games/:gameId/blacklist/:id",
    authenticateToken,
    async (req: Request, res: Response) => {
      try {
        const { gameId, id } = req.params as { gameId: string; id: string };
        const userId = req.user!.id;

        if (!(await resolveOwnedGame(gameId, userId, res))) return;

        const deleted = await storage.removeReleaseBlacklist(id, gameId);
        if (!deleted) return res.status(404).json({ error: "Blacklist entry not found" });
        return res.status(204).send();
      } catch (error) {
        routesLogger.error({ error }, "error removing from blacklist");
        return res.status(500).json({ error: "Failed to remove from blacklist" });
      }
    }
  );

  // List all blacklisted releases across all user's games (for Settings page)
  app.get("/api/blacklist", authenticateToken, async (req: Request, res: Response) => {
    try {
      const userId = req.user!.id;
      const entries = await storage.getAllReleaseBlacklists(userId);
      res.json(entries);
    } catch (error) {
      routesLogger.error({ error }, "error listing all blacklists");
      res.status(500).json({ error: "Failed to list blacklists" });
    }
  });
  const gameIdParamValidation = [
    param("gameId").trim().isUUID().withMessage("Invalid game ID format"),
  ];
  const gameFileIdParamValidation = [
    param("id").trim().isUUID().withMessage("Invalid game file ID format"),
  ];
  const gameFileBodyValidation = [
    body("gameId").trim().isUUID().withMessage("Invalid game ID format"),
    body("downloadId")
      .optional({ nullable: true })
      .trim()
      .isUUID()
      .withMessage("Invalid download ID format"),
    body("category")
      .trim()
      .isIn(["main", "dlc", "update", "extra"])
      .withMessage("Invalid game file category"),
    body("igdbContentId")
      .optional({ nullable: true })
      .isInt({ min: 1 })
      .withMessage("Invalid IGDB content ID")
      .toInt(),
  ];

  // A missing path, a path that isn't a directory, or a symlink cycle are expected
  // conditions for a stale/misconfigured library path — treat them as "nothing here".
  // Anything else (EACCES, EPERM, other I/O failures) is a real failure and should
  // surface as a 500 rather than silently reporting an empty or partial scan.
  const isExpectedFsError = (error: unknown): boolean =>
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "");
  const realpathOrNull = async (target: string): Promise<string | null> => {
    try {
      return await fs.promises.realpath(target);
    } catch (error) {
      if (isExpectedFsError(error)) return null;
      throw error;
    }
  };
  const isContained = (candidate: string, root: string) =>
    candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
  /**
   * Canonical library root and game folder for a game, or null when the game has no
   * folder or its folder resolves outside the configured library root.
   */
  const resolveGameScanRoots = async (
    game: { libraryPath?: string | null },
    userId: string
  ): Promise<{ libraryRoot: string; scanRoot: string } | null> => {
    if (!game.libraryPath) return null;
    const importConfig = await storage.getImportConfig(userId);
    const targetSafety = assessLibraryTarget(importConfig.libraryRoot, game.libraryPath);
    if (!targetSafety.safe) return null;
    const libraryRoot = await realpathOrNull(importConfig.libraryRoot);
    const scanRoot = await realpathOrNull(targetSafety.resolvedTarget);
    if (!libraryRoot || !scanRoot || !isContained(scanRoot, libraryRoot)) return null;
    return { libraryRoot, scanRoot };
  };

  app.get(
    "/api/games/:gameId/library-path-status",
    authenticateToken,
    gameIdParamValidation,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const gameId = (req.params as { gameId: string }).gameId;
        const game = await resolveOwnedGame(gameId, req.user!.id, res);
        if (!game) return;
        if (!game.libraryPath) {
          return res.json({ state: "unset", libraryPath: null, pathType: null, browsePath: null });
        }

        const storedPath = path.resolve(game.libraryPath);
        const trackedFiles = await storage.getGameFiles(game.id);
        const storedPathIsFile = trackedFiles.some(
          (file) => path.resolve(file.filePath) === storedPath
        );

        try {
          const stats = await fs.promises.stat(game.libraryPath);
          const pathType = stats.isFile() ? "file" : "directory";
          return res.json({
            state: "available",
            libraryPath: game.libraryPath,
            pathType,
            browsePath: pathType === "file" ? path.dirname(game.libraryPath) : game.libraryPath,
          });
        } catch (error) {
          if (!isExpectedFsError(error)) throw error;
          const pathType = storedPathIsFile ? "file" : "directory";
          return res.json({
            state: "missing",
            libraryPath: game.libraryPath,
            pathType,
            browsePath: path.dirname(game.libraryPath),
          });
        }
      } catch (error) {
        routesLogger.error({ error }, "error checking game library path");
        return res.status(500).json({ error: "Failed to check game library path" });
      }
    }
  );

  app.post(
    "/api/games/:gameId/library-path-repair",
    authenticateToken,
    sensitiveEndpointLimiter,
    gameIdParamValidation,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const body = z
          .object({
            action: z.enum(["create", "relocate"]),
            path: z.string().trim().min(1).optional(),
          })
          .parse(req.body);
        if (body.action === "relocate" && !body.path) {
          return res.status(400).json({ error: "Choose an existing folder" });
        }

        const gameId = (req.params as { gameId: string }).gameId;
        const game = await resolveOwnedGame(gameId, req.user!.id, res);
        if (!game) return;
        if (!game.libraryPath) {
          return res.status(409).json({ error: "Game does not have a saved library path" });
        }
        let currentPathMissing = false;
        try {
          await fs.promises.stat(game.libraryPath);
        } catch (error) {
          if (!isExpectedFsError(error)) throw error;
          currentPathMissing = true;
        }
        if (!currentPathMissing) {
          return res.status(409).json({ error: "Game library path is already available" });
        }

        const config = await storage.getImportConfig(req.user!.id);
        const libraryRoot = path.resolve(config.libraryRoot || "/data");
        const rootFolders = await storage.getEnabledRootFolders();
        const allowedRoots = [
          libraryRoot,
          ...rootFolders.map((folder) => path.resolve(folder.path)),
        ];
        const trackedFiles = await storage.getGameFiles(game.id);
        const storedPath = path.resolve(game.libraryPath);
        const storedPathIsFile = trackedFiles.some(
          (file) => path.resolve(file.filePath) === storedPath
        );
        if (body.action === "create" && storedPathIsFile) {
          return res.status(409).json({
            error:
              "A missing game file cannot be recreated as a folder. Relocate the game to the folder containing that file.",
          });
        }
        const targetPath = body.action === "create" ? storedPath : path.resolve(body.path!);

        if (await isSensitivePath(targetPath)) {
          return res.status(400).json({ error: "Access to this path is not allowed" });
        }
        await assertWithinRoots(
          targetPath,
          allowedRoots,
          "Game folder must be inside the configured library or an enabled root folder"
        );
        const targetSafety = assessLibraryTarget(libraryRoot, targetPath);
        if (!targetSafety.safe && targetSafety.reason !== "outside-library-root") {
          return res.status(400).json({ error: "A game folder cannot be the library root" });
        }
        if (allowedRoots.some((root) => path.resolve(root) === targetPath)) {
          return res.status(400).json({ error: "Choose a folder inside a configured root" });
        }

        if (body.action === "create") {
          await fsExtra.mkdir(targetPath, { recursive: true });
          return res.json({ state: "available", libraryPath: targetPath, action: "created" });
        }

        const newGamePath = storedPathIsFile
          ? path.join(targetPath, path.basename(storedPath))
          : targetPath;
        const targetStats = await fs.promises.stat(newGamePath).catch(() => null);
        const targetHasExpectedType = storedPathIsFile
          ? targetStats?.isFile()
          : targetStats?.isDirectory();
        if (!targetHasExpectedType) {
          return res.status(400).json({
            error: storedPathIsFile
              ? "The selected folder does not contain the tracked game file"
              : "Relocation target must be an existing folder",
          });
        }
        const userGames = await storage.getUserGames(req.user!.id, true);
        const canonicalNewGamePath = await fs.promises.realpath(newGamePath);
        for (const candidate of userGames) {
          if (candidate.id === game.id || !candidate.libraryPath) continue;
          try {
            const canonicalCandidatePath = await fs.promises.realpath(candidate.libraryPath);
            if (canonicalCandidatePath === canonicalNewGamePath) {
              return res.status(409).json({ error: "Another game already uses that folder" });
            }
          } catch (error) {
            if (isExpectedFsError(error)) continue;
            throw error;
          }
        }

        const changes = [
          {
            kind: "game" as const,
            id: game.id,
            oldPath: game.libraryPath,
            newPath: newGamePath,
          },
          ...trackedFiles.flatMap((file) => {
            const newPath = replacePathPrefix(
              file.filePath,
              storedPathIsFile ? path.dirname(game.libraryPath!) : game.libraryPath!,
              targetPath
            );
            return newPath
              ? [{ kind: "file" as const, id: file.id, oldPath: file.filePath, newPath }]
              : [];
          }),
        ];
        await storage.updateLibraryPathsBatch(changes);
        return res.json({ state: "available", libraryPath: newGamePath, action: "relocated" });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid library path repair request");
        }
        if (error instanceof Error && error.message.includes("configured library")) {
          return res.status(400).json({ error: error.message });
        }
        routesLogger.error({ error }, "error repairing game library path");
        return res.status(500).json({ error: "Failed to repair game library path" });
      }
    }
  );

  // Recursively scan a game library folder. This endpoint is read-only; imports are handled separately.
  // The walk is bounded (file count + wall-clock budget) and rate-limited per user,
  // since a very large library tree can otherwise exhaust filesystem I/O and memory.
  app.get(
    "/api/games/:gameId/files",
    authenticateToken,
    scanRateLimiter,
    gameIdParamValidation,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { gameId } = req.params as { gameId: string };
        const game = await resolveOwnedGame(gameId, req.user!.id, res);
        if (!game) return;

        const roots = await resolveGameScanRoots(game, req.user!.id);
        if (!roots) return res.json({ files: [], truncated: false });
        const { libraryRoot, scanRoot } = roots;

        const categoryDirs = new Set<DownloadCategory>(["dlc", "update", "extra", "packs"]);
        const isCategoryDirName = (name: string): name is DownloadCategory =>
          categoryDirs.has(name as DownloadCategory);
        // "packs" is recognized as a category-inheriting folder name, but game_files only
        // persists the four categories the UI groups by ("main" | "dlc" | "update" | "extra").
        // Normalize it (and the same category from filename-based categorizeDownload
        // matches) to "extra" so scan results are always postable via POST /api/game-files.
        const normalizeCategory = (category: DownloadCategory): GameFileCategory =>
          category === "packs" ? "extra" : category;
        const files: ScannedGameFile[] = [];
        let truncated = false;
        const deadline = Date.now() + SCAN_TIME_BUDGET_MS;
        const walk = async (dir: string, inheritedCategory?: DownloadCategory): Promise<void> => {
          if (truncated) return;
          const canonicalDir = await realpathOrNull(dir);
          if (!canonicalDir || !isContained(canonicalDir, libraryRoot)) return;
          let entries: fs.Dirent[];
          try {
            entries = await fs.promises.readdir(canonicalDir, { withFileTypes: true });
          } catch (error) {
            if (isExpectedFsError(error)) return;
            throw error;
          }
          for (const entry of entries) {
            // Stop traversing once a budget is exceeded; `truncated` short-circuits
            // every pending recursion level on the way back up the tree.
            if (truncated || files.length >= SCAN_MAX_FILES || Date.now() >= deadline) {
              truncated = true;
              return;
            }
            const fullPath = path.join(canonicalDir, entry.name);
            if (entry.isDirectory()) {
              const lowerName = entry.name.toLowerCase();
              const nextCategory = isCategoryDirName(lowerName) ? lowerName : inheritedCategory;
              await walk(fullPath, nextCategory);
              continue;
            }
            if (!entry.isFile()) continue;
            const canonicalFile = await realpathOrNull(fullPath);
            if (!canonicalFile || !isContained(canonicalFile, libraryRoot)) continue;
            let stat: Awaited<ReturnType<typeof fs.promises.stat>>;
            try {
              stat = await fs.promises.stat(canonicalFile);
            } catch (error) {
              if (isExpectedFsError(error)) continue;
              throw error;
            }
            const category = normalizeCategory(
              inheritedCategory ?? categorizeDownload(path.parse(entry.name).name).category
            );
            files.push({ name: entry.name, path: canonicalFile, category, size: stat.size });
          }
        };
        let scanStat: Awaited<ReturnType<typeof fs.promises.stat>>;
        try {
          scanStat = await fs.promises.stat(scanRoot);
        } catch (error) {
          if (isExpectedFsError(error)) return res.json({ files: [], truncated: false });
          throw error;
        }
        if (scanStat.isFile()) {
          const name = path.basename(scanRoot);
          files.push({
            name,
            path: scanRoot,
            category: normalizeCategory(categorizeDownload(path.parse(name).name).category),
            size: scanStat.size,
          });
        } else if (scanStat.isDirectory()) {
          await walk(scanRoot);
        }
        // A category the user picked by hand wins over the folder/filename guess.
        // Reuse this read for persisted IGDB associations too, so the live scan
        // does not need a second storage query per file.
        const trackedFiles = await storage.getGameFiles(gameId);
        const trackedByPath = new Map(trackedFiles.map((f) => [f.filePath, f]));
        const overrides = new Map(
          trackedFiles.filter((f) => f.categoryOverridden).map((f) => [f.filePath, f.category])
        );
        for (const file of files) {
          const override = overrides.get(file.path);
          if (override) file.category = override;
          file.tracked = trackedByPath.has(file.path);
          file.igdbContentId = trackedByPath.get(file.path)?.igdbContentId ?? null;
        }
        return res.json({ files, truncated });
      } catch (error) {
        routesLogger.error({ error }, "error scanning game files");
        return res.status(500).json({ error: "Failed to scan game files" });
      }
    }
  );

  // Override the category of a file found by the library scan. The file stays where it
  // is on disk; the choice is stored in game_files and applied by later scans.
  app.patch(
    "/api/games/:gameId/files/category",
    authenticateToken,
    gameIdParamValidation,
    body("path").isString().notEmpty().withMessage("File path is required"),
    body("category")
      .isIn(["main", "dlc", "update", "extra"])
      .withMessage("Invalid game file category"),
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { gameId } = req.params as { gameId: string };
        const { path: requestedPath, category } = req.body as {
          path: string;
          category: GameFileCategory;
        };
        const game = await resolveOwnedGame(gameId, req.user!.id, res);
        if (!game) return;

        const roots = await resolveGameScanRoots(game, req.user!.id);
        if (!roots) {
          return res.status(404).json({ error: "File not found in this game's folder" });
        }
        // Check containment on the resolved string before touching the filesystem, then
        // again on the real path so a symlink can't lead outside the game's folder.
        const resolvedPath = path.resolve(roots.scanRoot, requestedPath);
        if (!resolvedPath.startsWith(roots.scanRoot + path.sep)) {
          return res.status(404).json({ error: "File not found in this game's folder" });
        }
        const filePath = await realpathOrNull(resolvedPath);
        if (!filePath || !isContained(filePath, roots.scanRoot)) {
          return res.status(404).json({ error: "File not found in this game's folder" });
        }
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) {
          return res.status(404).json({ error: "File not found in this game's folder" });
        }

        const existing = (await storage.getGameFiles(gameId)).find((f) => f.filePath === filePath);
        if (existing) {
          await storage.updateGameFileCategory(existing.id, category);
          if (existing.category !== category && existing.igdbContentId != null) {
            await storage.updateGameFileContentId(existing.id, null);
          }
        } else {
          const created = await storage.addGameFile({
            gameId,
            downloadId: null,
            originalName: path.basename(filePath),
            storedName: path.basename(filePath),
            category,
            filePath,
            fileSize: stat.size,
          });
          await storage.updateGameFileCategory(created.id, category);
        }
        return res.json({ path: filePath, category });
      } catch (error) {
        routesLogger.error({ error }, "error updating game file category");
        return res.status(500).json({ error: "Failed to update file category" });
      }
    }
  );

  // Get game files for a specific game, grouped by category
  type ContentItem = {
    id: number;
    name: string;
    summary: string | null;
    category: GameFileCategory | "packs";
    coverUrl: string | null;
    releaseDate: string | null;
    rating: number | null;
    aggregatedRating: number | null;
    gameType: number | undefined;
    igdbCategory: number | null;
  };
  type ContentVideo = { videoId: string; name: string };

  const contentCategoryMatchesFile = (
    contentCategory: ContentItem["category"],
    fileCategory: GameFileCategory
  ): boolean => {
    if (contentCategory === "update") return fileCategory === "update";
    if (contentCategory === "dlc") return fileCategory === "dlc";
    if (contentCategory === "packs" || contentCategory === "extra") {
      return fileCategory === "extra";
    }
    return false;
  };

  const normalizeIgdbCoverUrl = (url?: string): string | null => {
    if (!url) return null;
    return `${url.startsWith("//") ? "https:" : ""}${url.replace("t_thumb", "t_cover_big")}`;
  };

  const getContentItemsForGame = async (
    game: Game,
    userId: string
  ): Promise<{ items: ContentItem[]; videos: ContentVideo[] }> => {
    const byId = new Map<number, ContentItem>();
    const videos: ContentVideo[] = [];
    const filterFlags = await getContentFilterFlags(userId);
    for (const item of game.expansions ?? []) {
      if (!Number.isInteger(item.id) || item.id <= 0) continue;
      if (isContentFiltered(item, filterFlags)) continue;
      const cachedIgdbCategory =
        item.igdbCategory ?? item.gameType ?? igdbCategoryForStoredCategory(item.category);
      byId.set(item.id, {
        id: item.id,
        name: item.name,
        summary: null,
        category: igdbContentSlotCategory(cachedIgdbCategory),
        coverUrl: item.coverUrl || null,
        releaseDate: item.releaseDate || null,
        rating: null,
        aggregatedRating: null,
        gameType: item.gameType,
        igdbCategory: cachedIgdbCategory,
      });
    }

    if (!game.igdbId) return { items: Array.from(byId.values()), videos };
    try {
      const { base, editions, expandedGames, parentGames } = await igdbClient.getGameEditions(
        game.igdbId,
        { includeLegacyContent: true }
      );
      for (const video of base?.videos ?? []) {
        if (typeof video.video_id === "string" && /^[A-Za-z0-9_-]{6,20}$/.test(video.video_id)) {
          videos.push({ videoId: video.video_id, name: video.name ?? "" });
        }
      }
      const liveGroups = [
        ...(base?.expansions ?? []).map((item) => ({ item, fallbackCategory: 2 })),
        ...(base?.dlcs ?? []).map((item) => ({ item, fallbackCategory: 1 })),
        ...(base?.standalone_expansions ?? []).map((item) => ({ item, fallbackCategory: 4 })),
        ...(expandedGames ?? base?.expanded_games ?? [])
          .filter((item) => item.category !== 10 && item.category !== 11)
          .map((item) => ({ item, fallbackCategory: 10 })),
        ...(parentGames ?? []).map((item) => ({ item, fallbackCategory: undefined })),
        // Keep versioned editions visible as generic content too; their
        // version_parent relationship is useful content coverage even when
        // they are not linked through an add-on field.
        ...editions.map((item) => ({ item, fallbackCategory: 10 })),
      ];
      for (const { item, fallbackCategory } of liveGroups) {
        if (!Number.isInteger(item.id) || item.id <= 0) continue;
        if (isContentFiltered(igdbClient.contentFlags(item), filterFlags)) {
          byId.delete(item.id);
          continue;
        }
        const cached = byId.get(item.id);
        const igdbCategory =
          item.category ?? item.game_type ?? cached?.igdbCategory ?? fallbackCategory;
        const contentCategory = resolveIgdbContentSlotCategory({
          liveCategory: item.category,
          liveGameType: item.game_type,
          cachedIgdbCategory: cached?.igdbCategory,
          fallbackIgdbCategory: fallbackCategory,
        });
        const liveCoverUrl = normalizeIgdbCoverUrl(item.cover?.url);
        const liveReleaseDate = item.first_release_date
          ? new Date(item.first_release_date * 1000).toISOString().slice(0, 10)
          : null;
        byId.set(item.id, {
          id: item.id,
          name: item.name || cached?.name || "Unknown content",
          summary: item.summary ?? cached?.summary ?? null,
          category: contentCategory,
          coverUrl: liveCoverUrl ?? cached?.coverUrl ?? null,
          releaseDate: liveReleaseDate ?? cached?.releaseDate ?? null,
          rating: item.rating ?? cached?.rating ?? null,
          aggregatedRating: item.aggregated_rating ?? cached?.aggregatedRating ?? null,
          gameType: item.game_type ?? cached?.gameType,
          igdbCategory: igdbCategory ?? null,
        });
      }
    } catch (error) {
      routesLogger.warn({ error, igdbId: game.igdbId }, "Failed to fetch IGDB game content");
    }
    return { items: Array.from(byId.values()), videos };
  };

  const validateDownloadContentTarget = async (
    game: Game,
    userId: string,
    releaseCategory: string | undefined,
    igdbContentId: number | undefined
  ): Promise<string | null> => {
    if (igdbContentId == null) return null;
    if (releaseCategory == null) {
      return "Release category is required when linking a download to IGDB content";
    }

    const { items } = await getContentItemsForGame(game, userId);
    const selectedContent = items.find((item) => item.id === igdbContentId);
    if (!selectedContent) return "IGDB content entry does not belong to this game's content";
    if (selectedContent.category !== releaseCategory) {
      return "Release category does not match IGDB content";
    }
    return null;
  };

  app.get(
    "/api/games/:gameId/content",
    authenticateToken,
    gameIdParamValidation,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { gameId } = req.params as { gameId: string };
        const userId = req.user!.id;

        const game = await resolveOwnedGame(gameId, userId, res);
        if (!game) return;

        const gameFiles = await storage.getGameFiles(gameId);
        const userGames = await storage.getUserGames(userId);
        const existingFilePaths = new Set<string>();
        await Promise.all(
          gameFiles.map(async (file) => {
            try {
              const stats = await fs.promises.stat(file.filePath);
              if (stats.isFile()) existingFilePaths.add(path.resolve(file.filePath));
            } catch (error) {
              if (!isExpectedFsError(error)) throw error;
            }
          })
        );
        const relatedGamesByIgdbId = new Map(
          userGames
            .filter((userGame) => userGame.igdbId != null)
            .map((userGame) => [userGame.igdbId!, userGame] as const)
        );

        const toFileResponse = (file: (typeof gameFiles)[number]) => ({
          id: file.id,
          originalName: file.originalName,
          storedName: file.storedName,
          downloadId: file.downloadId,
          fileSize: file.fileSize,
          igdbContentId: file.igdbContentId,
          createdAt: file.createdAt,
          exists: existingFilePaths.has(path.resolve(file.filePath)),
        });

        // A file linked to a specific IGDB item belongs only to that item. In
        // particular, a generic update must never become the file for an IGDB
        // expansion merely because both happen to use the same broad category.
        const { items: contentItems, videos: liveVideos } = await getContentItemsForGame(
          game,
          userId
        );
        const knownContentIds = new Set(contentItems.map((item) => item.id));
        const isKnownLinkedFile = (file: (typeof gameFiles)[number]) => {
          if (file.igdbContentId == null || !knownContentIds.has(file.igdbContentId)) {
            return false;
          }
          const contentItem = contentItems.find((item) => item.id === file.igdbContentId);
          return (
            contentItem != null && contentCategoryMatchesFile(contentItem.category, file.category)
          );
        };

        const baseFiles = gameFiles.filter(
          (file) => file.category === "main" && !isKnownLinkedFile(file)
        );
        const slots = [
          {
            category: "main" as const,
            label: "Main Game",
            igdbId: game.igdbId ?? null,
            igdbCategory: 0,
            coverUrl: game.coverUrl ?? null,
            present: baseFiles.some((file) => existingFilePaths.has(path.resolve(file.filePath))),
            files: baseFiles.map(toFileResponse),
          },
          ...contentItems.map((item) => {
            const files = gameFiles
              .filter(
                (file) =>
                  file.igdbContentId === item.id &&
                  contentCategoryMatchesFile(item.category, file.category)
              )
              .map(toFileResponse);
            return {
              category: item.category,
              label: item.name,
              summary: item.summary,
              igdbId: item.id,
              coverUrl: item.coverUrl ?? null,
              releaseDate: item.releaseDate ?? null,
              rating: item.rating ?? null,
              aggregatedRating: item.aggregatedRating ?? null,
              igdbCategory: item.igdbCategory,
              gameId: relatedGamesByIgdbId.get(item.id)?.id,
              // `present` describes files on disk. `gameId` separately indicates
              // that the related content is already in this user's library.
              present: files.some((file) => file.exists),
              files,
            };
          }),
          ...(
            [
              { category: "dlc", label: "Unmatched DLC & Expansions" },
              { category: "update", label: "Unmatched Updates & Patches" },
              { category: "extra", label: "Extras" },
            ] as const
          ).map(({ category, label }) => {
            const files = gameFiles
              .filter((file) => file.category === category && !isKnownLinkedFile(file))
              .map(toFileResponse);
            return { category, label, present: files.some((file) => file.exists), files };
          }),
        ];

        let videos: ContentVideo[] = liveVideos;
        if (videos.length === 0 && Array.isArray(game.videos)) {
          videos = game.videos;
        }
        videos = videos.filter(
          (video): video is { videoId: string; name: string } =>
            typeof video?.videoId === "string" && /^[A-Za-z0-9_-]{6,20}$/.test(video.videoId)
        );

        res.json({ slots, videos });
      } catch (error) {
        routesLogger.error({ error }, "error fetching game content");
        res.status(500).json({ error: "Failed to fetch game content" });
      }
    }
  );

  // Match or unlink a persisted file against one specific IGDB content item.
  // This is deliberately file-scoped: the caller must already know the file id,
  // and ownership is checked through the parent game before any mutation.
  app.patch(
    "/api/game-files/:id/content",
    authenticateToken,
    gameFileIdParamValidation,
    body("igdbContentId")
      .optional({ nullable: true })
      .isInt({ min: 1 })
      .withMessage("Invalid IGDB content ID")
      .toInt(),
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const gameFile = await storage.getGameFile(id);
        if (!gameFile) {
          return res.status(404).json({ error: "Game file not found" });
        }
        const game = await resolveOwnedGame(gameFile.gameId, req.user!.id, res);
        if (!game) return;

        const igdbContentId =
          req.body.igdbContentId == null ? null : Number(req.body.igdbContentId);
        if (igdbContentId != null) {
          const { items: contentItems } = await getContentItemsForGame(game, req.user!.id);
          const matched = contentItems.find((item) => item.id === igdbContentId);
          if (!matched) {
            return res.status(400).json({ error: "IGDB content does not belong to this game" });
          }
          if (!contentCategoryMatchesFile(matched.category, gameFile.category)) {
            return res.status(400).json({ error: "File category does not match IGDB content" });
          }
        }
        const updated = await storage.updateGameFileContentId(id, igdbContentId);
        if (!updated) {
          return res.status(404).json({ error: "Game file not found" });
        }
        return res.json({
          id: updated.id,
          gameId: updated.gameId,
          igdbContentId: updated.igdbContentId,
        });
      } catch (error) {
        routesLogger.error({ error }, "error updating game file content association");
        return res.status(500).json({ error: "Failed to update game file content association" });
      }
    }
  );

  // Platform choices are exposed only for standalone manual import. Game Details
  // imports pass their locked game/slot context instead.
  app.get("/api/platform-folders", authenticateToken, (_req: Request, res: Response) => {
    return res.json([...CANONICAL_PLATFORMS]);
  });

  app.post("/api/import/manual/scan", authenticateToken, async (req: Request, res: Response) => {
    try {
      const scanPath = z.object({ path: z.string().min(1) }).parse(req.body).path;
      await importManager.validateManualImportSource(scanPath, req.user!.id);
      const stats = await fs.promises.stat(scanPath);
      const entries = stats.isDirectory()
        ? await fs.promises.readdir(scanPath, { withFileTypes: true })
        : [
            {
              name: path.basename(scanPath),
              isFile: () => true,
              isDirectory: () => false,
            } as fs.Dirent,
          ];
      const files: Array<{ name: string; path: string; size: number; isDirectory: false }> = [];
      let truncated = false;
      for (const entry of entries) {
        if (files.length >= SCAN_MAX_FILES) {
          truncated = true;
          break;
        }
        if (!entry.isFile()) continue;
        if (!isSupportedManualImportFile(entry.name)) continue;
        const absolutePath = stats.isDirectory() ? path.join(scanPath, entry.name) : scanPath;
        try {
          const fileStats = await fs.promises.stat(absolutePath);
          if (!fileStats.isFile()) continue;
          files.push({
            name: entry.name,
            path: absolutePath,
            size: fileStats.size,
            isDirectory: false,
          });
        } catch (error) {
          if (isExpectedFsError(error)) continue;
          throw error;
        }
      }
      return res.json({ files, truncated });
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues });
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return res.status(400).json({ error: "Selected path does not exist" });
      }
      if (code === "EACCES" || code === "EPERM") {
        return res.status(403).json({ error: "Selected path is not readable" });
      }
      if (message === "Refusing to process a sensitive system path") {
        return res.status(400).json({ error: message });
      }
      if (message === "Refusing to process Questarr app data") {
        return res.status(400).json({ error: message });
      }
      if (message === "Manual import source must be inside a configured source root") {
        return res.status(400).json({ error: message });
      }
      routesLogger.error({ error }, "error scanning for manual import");
      return res.status(500).json({ error: "Failed to scan path" });
    }
  });

  app.post(
    "/api/games/:gameId/manual-import",
    authenticateToken,
    gameIdParamValidation,
    validateRequest,
    async (req: Request, res: Response) => {
      let transferredResult: Awaited<ReturnType<typeof importManager.manualImportFile>> | null =
        null;
      let transferredSourcePath: string | null = null;
      let trackedSourceId: string | null = null;
      let trackedSourcePath: string | null = null;
      let trackedSourceCategory: GameFileCategory | null = null;
      let trackedSourceCategoryOverridden = false;
      let trackedSourceContentId: number | null = null;
      let trackedSourceContentCaptured = false;
      let createdGameFileId: string | null = null;
      try {
        const body = z
          .object({
            filePath: z.string().min(1),
            category: z.enum(["main", "dlc", "update", "extra", "packs"]),
            platformDir: z.string().trim().min(1).optional(),
            targetDir: z.string().trim().min(1).optional(),
            transferMode: importTransferModeSchema.optional(),
            scanDisk: z.boolean().optional(),
            igdbContentId: z.number().int().positive().optional(),
          })
          .parse(req.body);
        const { gameId } = req.params as { gameId: string };
        const game = await resolveOwnedGame(gameId, req.user!.id, res);
        if (!game) return;

        if (body.igdbContentId != null) {
          const { items: contentItems } = await getContentItemsForGame(game, req.user!.id);
          if (!contentItems.some((item) => item.id === body.igdbContentId)) {
            return res.status(400).json({ error: "IGDB content does not belong to this game" });
          }
          const matched = contentItems.find((item) => item.id === body.igdbContentId)!;
          const storedCategory: GameFileCategory =
            body.category === "packs" ? "extra" : body.category;
          const categoryMatches = contentCategoryMatchesFile(matched.category, storedCategory);
          if (!categoryMatches) {
            return res.status(400).json({ error: "File category does not match IGDB content" });
          }
        }

        if (body.scanDisk && body.transferMode && body.transferMode !== "move") {
          return res.status(400).json({ error: "Scan Disk imports must use move transfer mode" });
        }

        if (game.libraryPath) {
          const config = await storage.getImportConfig(req.user!.id);
          const targetSafety = assessLibraryTarget(config.libraryRoot, game.libraryPath);
          // Extra root folders are allowed by the current import workflow; for
          // paths under the configured library root, reject the root itself and
          // shared platform directories as game targets.
          if (!targetSafety.safe && targetSafety.reason !== "outside-library-root") {
            return res.status(409).json({
              error: "Game library path is unsafe and requires repair",
              reason: targetSafety.reason,
            });
          }
        }

        if (body.targetDir && !game.libraryPath) {
          return res.status(409).json({ error: "Game does not have a library path" });
        }
        if (body.targetDir && game.libraryPath) {
          const expected = path.resolve(game.libraryPath);
          const requested = path.resolve(body.targetDir);
          const expectedStats = await fs.promises.stat(expected).catch(() => null);
          const expectedDir = expectedStats?.isDirectory() ? expected : path.dirname(expected);
          if (requested !== expectedDir) {
            return res.status(400).json({ error: "targetDir must match the game's library path" });
          }
        }

        let matchedDownloadId: string | null = null;
        try {
          const [downloads, downloaders] = await Promise.all([
            storage.getDownloadsByGameId(game.id),
            storage.getAllDownloaders(),
          ]);
          const sourcePath = path.resolve(body.filePath);
          for (const download of downloads) {
            if (!download.downloaderId || !download.downloadHash) continue;
            const downloader = downloaders.find((item) => item.id === download.downloaderId);
            if (!downloader) continue;
            const details = await DownloaderManager.getDownloadDetails(
              downloader,
              download.downloadHash
            );
            const roots = [details?.contentPath, details?.downloadDir].filter(
              (root): root is string => typeof root === "string" && root.length > 0
            );
            if (
              roots.some((root) => {
                const relative = path.relative(path.resolve(root), sourcePath);
                return (
                  (relative === "" || !relative.startsWith(`..${path.sep}`)) &&
                  !path.isAbsolute(relative)
                );
              })
            ) {
              matchedDownloadId = download.id;
              break;
            }
          }
        } catch {
          // Download association is optional; the file import itself remains valid.
        }

        const result = await importManager.manualImportFile(body.filePath, game, {
          category: body.category,
          platformDir: body.platformDir,
          targetDir: body.targetDir,
          transferMode: body.transferMode,
          scanDisk: body.scanDisk,
        });
        transferredResult = result;
        transferredSourcePath = body.filePath;
        const category: GameFileCategory = body.category === "packs" ? "extra" : body.category;
        const originalName = path.basename(body.filePath);
        const trackedFiles = await storage.getGameFiles(game.id);
        const sourcePath = path.resolve(body.filePath);
        const existingSource = trackedFiles.find(
          (file) => path.resolve(file.filePath) === sourcePath
        );
        if (existingSource) {
          trackedSourceId = existingSource.id;
          trackedSourcePath = existingSource.filePath;
          trackedSourceCategory = existingSource.category;
          trackedSourceCategoryOverridden = existingSource.categoryOverridden;
          trackedSourceContentId = existingSource.igdbContentId;
          trackedSourceContentCaptured = true;
        }
        const existing = trackedFiles.find(
          (file) => path.resolve(file.filePath) === path.resolve(result.newPath)
        );
        if (existing && existing.id !== existingSource?.id) {
          throw new Error("That destination file is already tracked");
        }

        const reuseSourceRecord = existingSource != null && result.modeUsed === "move";
        const gameFile =
          reuseSourceRecord && existingSource
            ? ((await storage.updateGameFilePath(existingSource.id, result.newPath)) ??
              existingSource)
            : await storage.addGameFile({
                gameId: game.id,
                originalName,
                storedName: originalName,
                category,
                filePath: result.newPath,
                fileSize: result.fileSize,
                downloadId: matchedDownloadId,
                ...(body.igdbContentId != null ? { igdbContentId: body.igdbContentId } : {}),
              });
        createdGameFileId = reuseSourceRecord ? null : gameFile.id;
        await storage.updateGameFileCategory(gameFile.id, category);
        if (
          existingSource &&
          existingSource.category !== category &&
          existingSource.igdbContentId != null &&
          body.igdbContentId == null
        ) {
          await storage.updateGameFileContentId(gameFile.id, null);
        }
        if (body.igdbContentId != null) {
          await storage.updateGameFileContentId(gameFile.id, body.igdbContentId);
        }
        const storedGameFile = (await storage.getGameFile(gameFile.id)) ?? gameFile;
        await importManager.setLibraryPathOnce(game, result.destDir);
        if (game.status !== "owned" && !isUserCuratedGameStatus(game.status)) {
          await storage.updateGameStatus(game.id, { status: "owned" }, { preserveCurated: true });
        }

        return res.status(201).json({
          success: true,
          gameFile: { ...storedGameFile, categoryOverridden: true },
          destDir: result.destDir,
          modeUsed: result.modeUsed,
        });
      } catch (error) {
        if (trackedSourceId && trackedSourcePath) {
          await storage
            .updateGameFilePath(trackedSourceId, trackedSourcePath)
            .catch((restoreError) =>
              routesLogger.error(
                { error: restoreError, gameFileId: trackedSourceId },
                "failed to restore tracked manual-import path"
              )
            );
          if (trackedSourceCategory) {
            await storage
              .updateGameFileCategory(
                trackedSourceId,
                trackedSourceCategory,
                trackedSourceCategoryOverridden
              )
              .catch((restoreError) =>
                routesLogger.error(
                  { error: restoreError, gameFileId: trackedSourceId },
                  "failed to restore tracked manual-import category"
                )
              );
          }
          if (trackedSourceContentCaptured) {
            await storage
              .updateGameFileContentId(trackedSourceId, trackedSourceContentId)
              .catch((restoreError) =>
                routesLogger.error(
                  { error: restoreError, gameFileId: trackedSourceId },
                  "failed to restore tracked manual-import content association"
                )
              );
          }
        }
        if (createdGameFileId) {
          await storage.removeGameFile(createdGameFileId).catch(() => undefined);
        }
        if (transferredResult && transferredSourcePath) {
          await importManager
            .rollbackManualImport(
              transferredSourcePath,
              transferredResult.newPath,
              transferredResult.modeUsed
            )
            .catch((rollbackError) =>
              routesLogger.error({ error: rollbackError }, "failed to roll back manual import")
            );
        }
        if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues });
        const message = error instanceof Error ? error.message : String(error);
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          return res
            .status(400)
            .json({ error: "Selected file or game library path does not exist" });
        }
        if (code === "EACCES" || code === "EPERM") {
          return res.status(403).json({ error: "Selected file or destination is not accessible" });
        }
        if (message.includes("already exists") || message.includes("already tracked")) {
          return res.status(409).json({ error: message });
        }
        if (message === "Game library path does not exist") {
          return res.status(409).json({ error: message });
        }
        if (
          message === "Manual import source must be inside a configured source root" ||
          message === "Refusing to process Questarr app data" ||
          message === "Unsupported manual import file type" ||
          message === "Scan Disk source must be inside the game's library path" ||
          message === "Scan Disk imports require an existing game library path"
        ) {
          return res.status(400).json({ error: message });
        }
        routesLogger.error({ error }, "error in manual import");
        return res.status(500).json({ error: "Failed to import file", details: message });
      }
    }
  );

  // Get game files by download
  app.get(
    "/api/game-files/by-download/:downloadId",
    authenticateToken,
    sanitizeDownloadId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { downloadId } = req.params as { downloadId: string };
        const download = await storage.getGameDownload(downloadId, req.user!.id);
        if (!download) {
          return res.status(404).json({ error: "Download not found" });
        }
        const files = await storage.getGameFilesByDownload(downloadId);
        return res.json(files);
      } catch (error) {
        routesLogger.error({ error }, "error fetching game files by download");
        return res.status(500).json({ error: "Failed to fetch game files" });
      }
    }
  );

  // Create a game file record
  app.post(
    "/api/game-files",
    authenticateToken,
    gameFileBodyValidation,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const parsed = insertGameFileSchema.parse(req.body);
        const game = await resolveOwnedGame(parsed.gameId, req.user!.id, res);
        if (!game) return;
        if (parsed.downloadId) {
          const download = await storage.getGameDownload(parsed.downloadId, req.user!.id);
          if (!download || download.gameId !== parsed.gameId) {
            return res.status(404).json({ error: "Download not found for game" });
          }
        }
        if (parsed.igdbContentId != null) {
          const { items: contentItems } = await getContentItemsForGame(game, req.user!.id);
          const matched = contentItems.find((item) => item.id === parsed.igdbContentId);
          if (!matched) {
            return res.status(400).json({ error: "IGDB content does not belong to this game" });
          }
          if (!contentCategoryMatchesFile(matched.category, parsed.category)) {
            return res.status(400).json({ error: "File category does not match IGDB content" });
          }
        }
        const importConfig = await storage.getImportConfig(req.user!.id);
        const targetSafety = assessLibraryTarget(importConfig.libraryRoot, parsed.filePath);
        if (!targetSafety.safe) {
          return res.status(400).json({ error: "Game file path must be inside the game library" });
        }
        const libraryRoot = await realpathOrNull(importConfig.libraryRoot);
        const filePath = await realpathOrNull(targetSafety.resolvedTarget);
        if (!libraryRoot || !filePath || !isContained(filePath, libraryRoot)) {
          return res.status(400).json({ error: "Game file path must be inside the game library" });
        }
        const fileStat = await fs.promises.stat(filePath);
        if (!fileStat.isFile()) {
          return res.status(400).json({ error: "Game file path must point to a file" });
        }
        const gameFile = await storage.addGameFile({ ...parsed, filePath });
        return res.status(201).json(gameFile);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid game file data");
        }
        routesLogger.error({ error }, "error creating game file");
        return res.status(500).json({ error: "Failed to create game file" });
      }
    }
  );

  // Delete a game file record
  app.delete(
    "/api/game-files/:id",
    authenticateToken,
    gameFileIdParamValidation,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const gameFile = await storage.getGameFile(id);
        if (!gameFile) {
          return res.status(404).json({ error: "Game file not found" });
        }
        if (!(await resolveOwnedGame(gameFile.gameId, req.user!.id, res))) return;
        const deleted = await storage.removeGameFile(id);
        if (!deleted) {
          return res.status(404).json({ error: "Game file not found" });
        }
        return res.json({ success: true });
      } catch (error) {
        routesLogger.error({ error }, "error deleting game file");
        return res.status(500).json({ error: "Failed to delete game file" });
      }
    }
  );

  // IGDB discovery routes

  app.post(
    "/api/igdb/clear-cache",
    sensitiveEndpointLimiter,
    async (_req: Request, res: Response) => {
      const cleared = igdbClient.clearAllCache();
      return res.json({ success: true, cleared });
    }
  );

  // Search IGDB for games
  app.get(
    "/api/igdb/search",
    igdbRateLimiter,
    sanitizeSearchQuery,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { q, limit, includeUndated, platform, year } = req.query;
        if (!q || typeof q !== "string") {
          return res.status(400).json({ error: "Search query required" });
        }

        const parsedLimit =
          typeof limit === "number"
            ? limit
            : typeof limit === "string"
              ? Number.parseInt(limit, 10)
              : NaN;
        const limitNum =
          Number.isNaN(parsedLimit) || parsedLimit < 1 ? 20 : Math.min(parsedLimit, 100);
        const searchOptions = {
          ...(typeof includeUndated === "boolean"
            ? { includeUndated, undatedFirst: includeUndated }
            : {}),
          ...(typeof platform === "number" ? { platformId: platform } : {}),
          ...(typeof year === "number" ? { releaseYear: year } : {}),
        };
        const formattedGames = await fetchFilteredIgdbGames(req.user!.id, limitNum, (fetchLimit) =>
          igdbClient.searchGames(q, fetchLimit, searchOptions)
        );

        res.set("Cache-Control", CC_IGDB_GAME_LIST_PRIVATE);
        return res.json(formattedGames);
      } catch (error) {
        routesLogger.error({ error }, "error searching IGDB");
        return res.status(500).json({ error: "Failed to search games" });
      }
    }
  );

  // New discover endpoint for personalized recommendations
  app.get("/api/games/discover", igdbRateLimiter, async (req, res) => {
    try {
      const rawLimit = req.query.limit;
      const parsedLimit = typeof rawLimit === "string" ? parseInt(rawLimit, 10) : NaN;
      const limit = Number.isNaN(parsedLimit) || parsedLimit < 1 ? 20 : Math.min(parsedLimit, 100);
      const userId = req.user!.id;

      // Get user's current games for recommendations
      const userGames = await storage.getUserGames(userId, true);
      const recommendationSeeds = userGames.map((g) => ({
        genres: g.genres || undefined,
        platforms: g.platforms || undefined,
        igdbId: g.igdbId ?? undefined,
      }));

      const formattedGames = await fetchFilteredIgdbGames(userId, limit, (fetchLimit) =>
        igdbClient.getRecommendations(recommendationSeeds, fetchLimit)
      );

      res.set("Cache-Control", CC_IGDB_GAME_LIST_PRIVATE);
      res.json(formattedGames);
    } catch (error) {
      routesLogger.error({ error }, "error getting game recommendations");
      res.status(500).json({ error: "Failed to get recommendations" });
    }
  });

  // Library-driven recommendations ("Recommended for you"), each with the reasons behind it.
  app.get("/api/games/recommendations", igdbRateLimiter, async (req, res) => {
    try {
      const rawLimit = req.query.limit;
      const parsedLimit = typeof rawLimit === "string" ? Number.parseInt(rawLimit, 10) : Number.NaN;
      const limit = Number.isNaN(parsedLimit) || parsedLimit < 1 ? 20 : Math.min(parsedLimit, 50);
      const userId = req.user!.id;

      const userGames = await storage.getUserGames(userId, true);
      const profile = buildTasteProfile(
        userGames
          .filter((g) => !g.hidden)
          .map((g) => ({
            igdbId: g.igdbId,
            title: g.title,
            status: g.status,
            userRating: g.userRating,
            genres: g.genres,
            themes: g.themes,
            developers: g.developers,
            gameModes: g.gameModes,
          }))
      );
      // Nothing to learn from yet: the Discover page keeps its generic rows.
      if (profile.empty) {
        res.set("Cache-Control", CC_NO_STORE);
        return res.json([]);
      }

      // Every game already in the library (owned, wishlisted or hidden) is never recommended.
      const excludeIgdbIds = new Set<number>();
      for (const g of userGames) if (g.igdbId != null) excludeIgdbIds.add(g.igdbId);

      const signature = recommendationLibrarySignature(userGames);
      const formatted = await getCachedRecommendations(userId, signature, async () => {
        const candidates = await igdbClient.getRecommendationCandidates({
          anchorIgdbIds: profile.anchors.map((a) => a.igdbId),
          genres: topFeatures(profile, "genres", 3),
          themes: topFeatures(profile, "themes", 3),
          developers: topFeatures(profile, "developers", 3),
          excludeIgdbIds: [...excludeIgdbIds],
        });
        const similarTo = new Map(candidates.map((c) => [c.game.id, c.similarTo]));
        const ranked = rankRecommendations(
          candidates.map(({ game }) => ({
            igdbId: game.id,
            title: game.name,
            genres: game.genres?.map((x) => x.name),
            themes: game.themes?.map((x) => x.name),
            developers: game.involved_companies
              ?.filter((c) => c.developer)
              .map((c) => c.company.name),
            gameModes: game.game_modes?.map((x) => x.name),
            aggregatedRating: game.aggregated_rating,
            similarToIgdbIds: similarTo.get(game.id),
            game,
          })),
          profile,
          { excludeIgdbIds, limit: MAX_RECOMMENDATIONS }
        );
        return ranked.map(({ candidate, recommendation }) => ({
          ...igdbClient.formatGameData(candidate.game),
          recommendation,
        }));
      });

      const flags = await getContentFilterFlags(userId);
      const visible = excludeFilteredContent(formatted, flags).slice(0, limit);
      res.set("Cache-Control", CC_NO_STORE);
      return res.json(visible);
    } catch (error) {
      routesLogger.error({ error }, "error getting library recommendations");
      return res.status(500).json({ error: "Failed to get recommendations" });
    }
  });

  // Get popular games
  registerIgdbListRoute(app, "/api/igdb/popular", "popular games", (fetchLimit) =>
    igdbClient.getPopularGames(fetchLimit)
  );

  // Get recent releases
  registerIgdbListRoute(app, "/api/igdb/recent", "recent releases", (fetchLimit) =>
    igdbClient.getRecentReleases(fetchLimit)
  );

  // Get upcoming releases
  registerIgdbListRoute(app, "/api/igdb/upcoming", "upcoming releases", (fetchLimit) =>
    igdbClient.getUpcomingReleases(fetchLimit)
  );

  // Get games by genre
  registerIgdbParamListRoute(
    app,
    "/api/igdb/genre/:genre",
    "genre",
    "genre",
    (genre, fetchLimit, offset) => igdbClient.getGamesByGenre(genre, fetchLimit, offset)
  );

  // Get games by platform
  registerIgdbParamListRoute(
    app,
    "/api/igdb/platform/:platform",
    "platform",
    "platform",
    (platform, fetchLimit, offset) => igdbClient.getGamesByPlatform(platform, fetchLimit, offset)
  );

  // Get one game from the collection (the game details page opens straight from a URL).
  // Registered after /api/games/discover so that literal path is never read as an id.
  app.get(
    "/api/games/:id",
    sanitizeGameId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const game = await resolveOwnedGame(id, req.user!.id, res);
        if (!game) return;
        // Same rule as the library list: a hidden category is not reachable by a bookmarked URL.
        const filterFlags = await getContentFilterFlags(req.user!.id);
        if (isContentFiltered(game, filterFlags)) {
          return res.status(404).json({ error: "Game not found" });
        }
        return res.json(game);
      } catch (error) {
        routesLogger.error({ error }, "error fetching game");
        return res.status(500).json({ error: "Failed to fetch game" });
      }
    }
  );

  // Get available genres (for UI dropdowns/filters)
  app.get("/api/igdb/genres", igdbRateLimiter, async (_req, res) => {
    try {
      const genres = await igdbClient.getGenres();
      res.set("Cache-Control", genres.length > 0 ? CC_IGDB_METADATA : CC_NO_STORE);
      res.json(genres);
    } catch (error) {
      console.error("Error fetching genres:", error);
      res.status(500).json({ error: "Failed to fetch genres" });
    }
  });

  // Get available platforms (for UI dropdowns/filters)
  app.get("/api/igdb/platforms", igdbRateLimiter, async (_req, res) => {
    try {
      const platforms = await igdbClient.getPlatforms();
      res.set("Cache-Control", platforms.length > 0 ? CC_IGDB_METADATA : CC_NO_STORE);
      res.json(platforms);
    } catch (error) {
      console.error("Error fetching platforms:", error);
      res.status(500).json({ error: "Failed to fetch platforms" });
    }
  });

  // Get game details by IGDB ID
  app.get(
    "/api/igdb/game/:id",
    igdbRateLimiter,
    sanitizeIgdbId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const igdbId = parseInt(id);

        if (isNaN(igdbId)) {
          return res.status(400).json({ error: "Invalid game ID" });
        }

        const igdbGame = await igdbClient.getGameById(igdbId);
        if (!igdbGame) {
          return res.status(404).json({ error: "Game not found" });
        }

        const formattedGame = igdbClient.formatGameData(igdbGame);
        const timeToBeat = (await igdbClient.getTimeToBeats([igdbId])).get(igdbId);
        if (timeToBeat) {
          formattedGame.timeToBeatHastily = timeToBeat.hastily ?? null;
          formattedGame.timeToBeatNormally = timeToBeat.normally ?? null;
          formattedGame.timeToBeatCompletely = timeToBeat.completely ?? null;
        }
        res.set("Cache-Control", CC_IGDB_GAME_LIST_PRIVATE);
        const filterFlags = await getContentFilterFlags(req.user!.id);
        if (
          isContentFiltered(
            formattedGame as { isAdultContent?: boolean; isAgeRestricted?: boolean },
            filterFlags
          )
        ) {
          return res.status(404).json({ error: "Game not found" });
        }
        return res.json(formattedGame);
      } catch (error) {
        routesLogger.error({ error }, "error fetching game details");
        return res.status(500).json({ error: "Failed to fetch game details" });
      }
    }
  );

  // Indexer management routes

  // Get all indexers
  app.get("/api/indexers", async (_req, res) => {
    try {
      const indexers = await storage.getAllIndexers();
      res.json(indexers.map(maskIndexer));
    } catch (error) {
      routesLogger.error({ error }, "error fetching indexers");
      res.status(500).json({ error: "Failed to fetch indexers" });
    }
  });

  // Get enabled indexers only
  app.get("/api/indexers/enabled", async (_req, res) => {
    try {
      const indexers = await storage.getEnabledIndexers();
      res.json(indexers.map(maskIndexer));
    } catch (error) {
      routesLogger.error({ error }, "error fetching enabled indexers");
      res.status(500).json({ error: "Failed to fetch enabled indexers" });
    }
  });

  // Aggregated search across all enabled indexers
  app.get(
    "/api/indexers/search",
    optionalAuthenticateToken,
    sanitizeIndexerSearchQuery,
    validateRequest,
    handleAggregatedIndexerSearch
  );

  // Get single indexer
  app.get("/api/indexers/:id", async (req, res) => {
    try {
      const { id } = req.params as { id: string };
      const indexer = await storage.getIndexer(id);
      if (!indexer) {
        return res.status(404).json({ error: "Indexer not found" });
      }
      return res.json(maskIndexer(indexer));
    } catch (error) {
      routesLogger.error({ error }, "error fetching indexer");
      return res.status(500).json({ error: "Failed to fetch indexer" });
    }
  });

  // Add new indexer
  app.post(
    "/api/indexers",
    sensitiveEndpointLimiter,
    sanitizeIndexerData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const indexerData = insertIndexerSchema.parse(req.body);

        if (!(await isSafeUrl(indexerData.url))) {
          return res.status(400).json({ error: "Invalid or unsafe URL" });
        }

        const indexer = await storage.addIndexer(indexerData);
        return res.status(201).json(maskIndexer(indexer));
      } catch (error) {
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid indexer data");
        }
        routesLogger.error({ error }, "error adding indexer");
        return res.status(500).json({ error: "Failed to add indexer" });
      }
    }
  );

  // Update indexer
  app.patch(
    "/api/indexers/:id",
    sensitiveEndpointLimiter,
    sanitizeIndexerUpdateData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const updates = { ...req.body }; // Partial updates

        if (updates.url && !(await isSafeUrl(updates.url))) {
          return res.status(400).json({ error: "Invalid or unsafe URL" });
        }

        // A masked sentinel means "keep the existing API key unchanged".
        if (isUnchangedSentinel(updates.apiKey)) {
          delete updates.apiKey;
        }

        const indexer = await storage.updateIndexer(id, updates);
        if (!indexer) {
          return res.status(404).json({ error: "Indexer not found" });
        }
        return res.json(maskIndexer(indexer));
      } catch (error) {
        routesLogger.error({ error }, "error updating indexer");
        return res.status(500).json({ error: "Failed to update indexer" });
      }
    }
  );

  // Delete indexer
  app.delete("/api/indexers/:id", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { id } = req.params as { id: string };
      const success = await storage.removeIndexer(id);
      if (!success) {
        return res.status(404).json({ error: "Indexer not found" });
      }
      return res.status(204).send();
    } catch (error) {
      routesLogger.error({ error }, "error deleting indexer");
      return res.status(500).json({ error: "Failed to delete indexer" });
    }
  });

  // Downloader management routes

  // Get all downloaders
  // Verbose debug logging of full downloader responses (qBittorrent, Transmission,
  // rTorrent, Deluge, Synology, sabnzbd, nzbget). Off by default - meant to be
  // toggled on temporarily while diagnosing a downloader integration issue.
  app.get("/api/downloaders/debug-logging", async (_req, res) => {
    try {
      res.json({ enabled: isDownloaderDebugLoggingEnabled() });
    } catch (error) {
      routesLogger.error({ error }, "error fetching downloader debug logging setting");
      res.status(500).json({ error: "Failed to fetch downloader debug logging setting" });
    }
  });

  app.put(
    "/api/downloaders/debug-logging",
    body("enabled").isBoolean({ strict: true }).withMessage("enabled must be a boolean"),
    validateRequest,
    async (req, res) => {
      try {
        const { enabled } = req.body as { enabled: boolean };
        await storage.setSystemConfig(
          DOWNLOADER_DEBUG_LOGGING_CONFIG_KEY,
          enabled ? "true" : "false"
        );
        setCachedDownloaderDebugLogging(enabled);
        routesLogger.info({ enabled }, "Downloader debug logging setting updated");
        res.json({ enabled });
      } catch (error) {
        routesLogger.error({ error }, "error updating downloader debug logging setting");
        res.status(500).json({ error: "Failed to update downloader debug logging setting" });
      }
    }
  );

  app.get("/api/downloaders", async (_req, res) => {
    try {
      const downloaders = await storage.getAllDownloaders();
      res.json(downloaders.map(maskDownloader));
    } catch (error) {
      routesLogger.error({ error }, "error fetching downloaders");
      res.status(500).json({ error: "Failed to fetch downloaders" });
    }
  });

  // Get enabled downloaders only
  app.get("/api/downloaders/enabled", async (_req, res) => {
    try {
      const downloaders = await storage.getEnabledDownloaders();
      res.json(downloaders.map(maskDownloader));
    } catch (error) {
      routesLogger.error({ error }, "error fetching enabled downloaders");
      res.status(500).json({ error: "Failed to fetch enabled downloaders" });
    }
  });

  // Get free space for all enabled downloaders
  app.get("/api/downloaders/storage", async (_req, res) => {
    try {
      // ⚡ Bolt: Check cache first
      if (storageCache.data && Date.now() < storageCache.expiry) {
        return res.json(storageCache.data);
      }

      // Link-only downloaders keep nothing on this server, so there is no space to report.
      const enabledDownloaders = (await storage.getEnabledDownloaders()).filter(
        (downloader) => !isLinkOnlyDownloader(downloader)
      );
      routesLogger.debug(
        { count: enabledDownloaders.length },
        "fetching storage info for downloaders"
      );
      // ⚡ Bolt: Fetch storage info from all downloaders in parallel
      const storageInfo = await Promise.all(
        enabledDownloaders.map(async (downloader) => {
          try {
            const freeSpace = await DownloaderManager.getFreeSpace(downloader);
            routesLogger.debug({ name: downloader.name, freeSpace }, "retrieved free space");
            return {
              downloaderId: downloader.id,
              downloaderName: downloader.name,
              freeSpace,
            };
          } catch (error) {
            routesLogger.error(
              { downloaderName: downloader.name, error },
              "error getting free space"
            );
            return {
              downloaderId: downloader.id,
              downloaderName: downloader.name,
              freeSpace: 0,
              error: appConfig.server.isProduction
                ? "Internal Server Error"
                : error instanceof Error
                  ? error.message
                  : "Unknown error",
            };
          }
        })
      );

      // ⚡ Bolt: Cache the result
      storageCache.data = storageInfo;
      storageCache.expiry = Date.now() + storageCache.ttl;

      return res.json(storageInfo);
    } catch (error) {
      routesLogger.error({ error }, "error getting all storage info");
      return res.status(500).json({ error: "Failed to get storage info" });
    }
  });

  // Get single downloader
  app.get("/api/downloaders/:id", async (req, res) => {
    try {
      const { id } = req.params as { id: string };
      const downloader = await storage.getDownloader(id);
      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }
      return res.json(maskDownloader(downloader));
    } catch (error) {
      routesLogger.error({ error }, "error fetching downloader");
      return res.status(500).json({ error: "Failed to fetch downloader" });
    }
  });

  // Add new downloader
  app.post(
    "/api/downloaders",
    sensitiveEndpointLimiter,
    sanitizeDownloaderData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const downloaderData = insertDownloaderSchema.parse(req.body);

        if (!(await isSafeUrl(downloaderData.url))) {
          return res.status(400).json({ error: "Invalid or unsafe URL" });
        }

        const downloader = await storage.addDownloader(downloaderData);
        return res.status(201).json(maskDownloader(downloader));
      } catch (error) {
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid downloader data");
        }
        routesLogger.error({ error }, "error adding downloader");
        return res.status(500).json({ error: "Failed to add downloader" });
      }
    }
  );

  // Update downloader
  app.patch(
    "/api/downloaders/:id",
    sensitiveEndpointLimiter,
    sanitizeDownloaderUpdateData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const updates = { ...req.body }; // Partial updates

        if (updates.url && !(await isSafeUrl(updates.url))) {
          return res.status(400).json({ error: "Invalid or unsafe URL" });
        }

        // A masked sentinel means "keep the existing password unchanged".
        if (isUnchangedSentinel(updates.password)) {
          delete updates.password;
        }

        // Same masked-sentinel handling for the archive password nested inside
        // `settings` -- restore the stored value instead of overwriting it with
        // the redaction placeholder the UI echoes back unchanged.
        if (typeof updates.settings === "string") {
          const incomingSettings = parseJsonObject(updates.settings);
          if (isUnchangedSentinel(incomingSettings.archivePassword)) {
            const existing = await storage.getDownloader(id);
            const existingPassword = parseJsonObject(existing?.settings).archivePassword;
            if (existingPassword) {
              incomingSettings.archivePassword = existingPassword;
            } else {
              delete incomingSettings.archivePassword;
            }
            updates.settings = JSON.stringify(incomingSettings);
          }
        }

        const downloader = await storage.updateDownloader(id, updates);
        if (!downloader) {
          return res.status(404).json({ error: "Downloader not found" });
        }
        // Switched to link-only: copies still running would keep filling the staging folder.
        // Effects run one at a time per downloader and follow the latest saved mode, so
        // overlapping PATCH requests cannot leave the staging block out of step with it.
        try {
          await applyStagingMode(downloader);
        } catch (error) {
          routesLogger.error({ error, downloaderId: downloader.id }, "staging mode update failed");
        }
        return res.json(maskDownloader(downloader));
      } catch (error) {
        routesLogger.error({ error }, "error updating downloader");
        return res.status(500).json({ error: "Failed to update downloader" });
      }
    }
  );

  // Delete downloader
  app.delete("/api/downloaders/:id", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { id } = req.params as { id: string };
      const success = await storage.removeDownloader(id);
      if (!success) {
        return res.status(404).json({ error: "Downloader not found" });
      }
      return res.status(204).send();
    } catch (error) {
      routesLogger.error({ error }, "error deleting downloader");
      return res.status(500).json({ error: "Failed to delete downloader" });
    }
  });

  // Torznab search routes

  // Search for games using configured indexers (alias for /api/indexers/search)
  app.get(
    "/api/search",
    optionalAuthenticateToken,
    sanitizeIndexerSearchQuery,
    validateRequest,
    handleAggregatedIndexerSearch
  );

  // Test indexer connection with provided configuration (doesn't require saving first)
  app.post("/api/indexers/test", async (req, res) => {
    try {
      const {
        name,
        url,
        apiKey,
        protocol,
        enabled,
        priority,
        categories,
        rssEnabled,
        autoSearchEnabled,
        allowInsecureLan,
        timeoutSeconds,
      } = req.body;

      if (!url || !apiKey) {
        return res.status(400).json({ error: "URL and API key are required" });
      }

      if (!(await isSafeUrl(url))) {
        return res.status(400).json({ error: "Invalid or unsafe URL" });
      }

      const resolvedProtocol: string = protocol || "torznab";

      // Create a temporary indexer object for testing
      const tempIndexer: Indexer = {
        id: "test",
        name: name || "Test Connection",
        url,
        apiKey,
        protocol: resolvedProtocol,
        enabled: enabled ?? true,
        priority: priority ?? 1,
        categories: categories || [],
        rssEnabled: rssEnabled ?? true,
        autoSearchEnabled: autoSearchEnabled ?? true,
        // Mirror the form's opt-in, or testing a plain-HTTP LAN indexer always
        // fails with 401 because the key is withheld.
        allowInsecureLan: allowInsecureLan === true,
        timeoutSeconds:
          Number.isInteger(timeoutSeconds) && timeoutSeconds >= 1 && timeoutSeconds <= 300
            ? timeoutSeconds
            : null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const client = isUsenetProtocol(resolvedProtocol) ? newznabClient : torznabClient;
      const result = await client.testConnection(tempIndexer);
      return res.json(result);
    } catch (error) {
      routesLogger.error({ error }, "error testing indexer");
      return res.status(500).json({
        error: "Failed to test indexer connection",
      });
    }
  });

  // Test existing indexer connection by ID
  app.post("/api/indexers/:id/test", async (req, res) => {
    try {
      const { id } = req.params as { id: string };
      const indexer = await storage.getIndexer(id);

      if (!indexer) {
        return res.status(404).json({ error: "Indexer not found" });
      }

      const testClient = isUsenetProtocol(indexer.protocol) ? newznabClient : torznabClient;
      const result = await testClient.testConnection(indexer);
      return res.json(result);
    } catch (error) {
      routesLogger.error({ error }, "error testing indexer");
      return res.status(500).json({
        error: "Failed to test indexer connection",
      });
    }
  });

  // Get available categories from an indexer
  app.get("/api/indexers/:id/categories", async (req, res) => {
    try {
      const { id } = req.params as { id: string };
      const indexer = await storage.getIndexer(id);

      if (!indexer) {
        return res.status(404).json({ error: "Indexer not found" });
      }

      const categoriesClient = isUsenetProtocol(indexer.protocol) ? newznabClient : torznabClient;
      const categories = await categoriesClient.getCategories(indexer);
      return res.json(categories);
    } catch (error) {
      routesLogger.error({ error }, "error getting categories");
      return res.status(500).json({ error: "Failed to get categories" });
    }
  });

  // Search specific indexer
  app.get(
    "/api/indexers/:id/search",
    sanitizeIndexerSearchQuery,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const { query, category, cat, limit = 50, offset = 0 } = req.query;

        if (!query || typeof query !== "string") {
          return res.status(400).json({ error: "Search query required" });
        }

        const indexer = await storage.getIndexer(id);
        if (!indexer) {
          return res.status(404).json({ error: "Indexer not found" });
        }

        const trimmedQuery = query.trim();
        const isG4u = indexer.protocol === "g4u";
        const searchParams = {
          query: isG4u ? trimmedQuery.replace(/ /g, ".") : trimmedQuery,
          category: parseCategories(category || cat),
          limit: parseInt(limit as string) || 50,
          offset: parseInt(offset as string) || 0,
        };

        // Through the guard so a 429 from this endpoint starts (and respects) the indexer's cooldown.
        const results = await guardedIndexerSearch<
          NewznabResult[] | Awaited<ReturnType<typeof torznabClient.searchGames>>
        >(
          indexer.id,
          JSON.stringify([
            searchParams.query,
            searchParams.category,
            searchParams.limit,
            searchParams.offset,
          ]),
          {},
          (signal) =>
            isUsenetProtocol(indexer.protocol)
              ? newznabClient.search(indexer, searchParams, signal)
              : torznabClient.searchGames(indexer, searchParams, signal)
        );
        return res.json(results);
      } catch (error) {
        routesLogger.error({ error }, "error searching specific indexer");
        return res.status(500).json({ error: "Failed to search indexer" });
      }
    }
  );

  // Downloader integration routes

  // Test downloader connection with provided configuration (doesn't require saving first)
  app.post(
    "/api/downloaders/test",
    sanitizeDownloaderTestData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const {
          type,
          url,
          port,
          useSsl,
          urlPath,
          username,
          password,
          downloadPath,
          category,
          label,
          addStopped,
          removeCompleted,
          postImportCategory,
          settings,
          allowSelfSignedCertificate,
          allowInsecureLan,
        } = req.body;

        // Check for SSRF
        if (!(await isSafeUrl(url))) {
          return res.status(400).json({ error: "Invalid or unsafe URL" });
        }

        // Create a temporary downloader object for testing
        const tempDownloader: Downloader = {
          id: "test",
          name: "Test Connection",
          type,
          url,
          port: port || null,
          useSsl: useSsl ?? false,
          urlPath: urlPath || null,
          username: username || null,
          password: password || null,
          enabled: true,
          priority: 1,
          downloadPath: downloadPath || null,
          category: category || null,
          label: label || "Questarr",
          addStopped: addStopped ?? false,
          removeCompleted: removeCompleted ?? false,
          postImportCategory: postImportCategory || null,
          settings: settings || null,
          allowSelfSignedCertificate: allowSelfSignedCertificate ?? false,
          allowInsecureLan: allowInsecureLan === true,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        const result = await DownloaderManager.testDownloader(tempDownloader);
        return res.json(result);
      } catch (error) {
        routesLogger.error({ error }, "error testing downloader");
        return res.status(500).json({
          error: "Failed to test downloader connection",
        });
      }
    }
  );

  // Test existing downloader connection by ID
  app.post("/api/downloaders/:id/test", async (req, res) => {
    try {
      const { id } = req.params as { id: string };
      const downloader = await storage.getDownloader(id);

      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }

      const result = await DownloaderManager.testDownloader(downloader);
      return res.json(result);
    } catch (error) {
      routesLogger.error({ error }, "error testing downloader");
      return res.status(500).json({
        error: "Failed to test downloader connection",
      });
    }
  });

  // Add download to downloader
  app.post(
    "/api/downloaders/:id/downloads",
    sensitiveEndpointLimiter,
    sanitizeDownloaderDownloadData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const {
          url,
          title,
          category,
          downloadPath,
          priority,
          downloadType,
          password,
          gameId,
          releaseCategory,
          igdbContentId,
        } = req.body;

        if (!url || !title) {
          return res.status(400).json({ error: "URL and title are required" });
        }

        const trackedGame =
          gameId && releaseCategory != null
            ? await resolveOwnedGame(gameId, req.user!.id, res)
            : undefined;
        if (gameId && releaseCategory != null && !trackedGame) return;
        if (igdbContentId != null) {
          if (!trackedGame) {
            return res.status(400).json({ error: "IGDB content requires a linked game download" });
          }
          const contentError = await validateDownloadContentTarget(
            trackedGame,
            req.user!.id,
            releaseCategory,
            igdbContentId
          );
          if (contentError) return res.status(400).json({ error: contentError });
        }

        const downloader = await storage.getDownloader(id);
        if (!downloader) {
          return res.status(404).json({ error: "Downloader not found" });
        }

        if (!downloader.enabled) {
          return res.status(400).json({ error: "Downloader is disabled" });
        }

        const result = await DownloaderManager.addDownload(downloader, {
          url,
          title,
          category,
          downloadPath,
          priority,
          downloadType,
          password,
        });

        if (trackedGame && result.success) {
          const rawDownloadHash = result.id ?? result.correlationTag;
          const downloadHash = rawDownloadHash
            ? normalizeDownloadHash(rawDownloadHash)
            : rawDownloadHash;
          if (downloadHash) {
            try {
              await storage.addGameDownload({
                gameId: trackedGame.id,
                downloaderId: id,
                downloadHash,
                downloadTitle: title,
                status: "downloading",
                downloadType: downloadType || "torrent",
                category: releaseCategory,
                igdbContentId: igdbContentId ?? null,
              });
              await storage.updateGameStatus(
                trackedGame.id,
                { status: "downloading" },
                { preserveCurated: true }
              );
              await storage.updateGameSearchResultsAvailable(trackedGame.id, false);
            } catch (error) {
              routesLogger.error(
                { error, gameId: trackedGame.id },
                "Failed to link direct download to game"
              );
            }
          }
        }

        return res.json(result);
      } catch (error) {
        routesLogger.error({ error }, "error adding download");
        return res.status(500).json({
          error: "Failed to add download",
        });
      }
    }
  );

  // Get all downloads from a downloader
  app.get("/api/downloaders/:id/downloads", async (req, res) => {
    try {
      const { id } = req.params as { id: string };
      const downloader = await storage.getDownloader(id);

      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }

      const downloads = await DownloaderManager.getAllDownloads(downloader);
      return res.json(downloads);
    } catch (error) {
      routesLogger.error({ error }, "error getting downloads");
      return res.status(500).json({ error: "Failed to get downloads" });
    }
  });

  // Get specific download status
  app.get("/api/downloaders/:id/downloads/:downloadId", async (req, res) => {
    try {
      const { id, downloadId } = req.params as { id: string; downloadId: string };
      const downloader = await storage.getDownloader(id);

      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }

      const download = await DownloaderManager.getDownloadStatus(downloader, downloadId);
      if (!download) {
        return res.status(404).json({ error: "Download not found" });
      }

      return res.json(download);
    } catch (error) {
      routesLogger.error({ error }, "error getting download status");
      return res.status(500).json({ error: "Failed to get download status" });
    }
  });

  // Get detailed download information (files, trackers, etc.)
  app.get("/api/downloaders/:id/downloads/:downloadId/details", async (req, res) => {
    try {
      const { id, downloadId } = req.params as { id: string; downloadId: string };
      const downloader = await storage.getDownloader(id);

      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }

      const details = await DownloaderManager.getDownloadDetails(downloader, downloadId);
      if (!details) {
        return res.status(404).json({ error: "Download not found" });
      }

      return res.json(details);
    } catch (error) {
      console.error("Error getting download details:", error);
      return res.status(500).json({ error: "Failed to get download details" });
    }
  });

  // A fresh download link for a finished link-only download (e.g. TorBox). Requested on
  // demand, never stored: such links are short-lived.
  app.get("/api/downloaders/:id/downloads/:downloadId/link", async (req, res) => {
    try {
      const { id, downloadId } = req.params as { id: string; downloadId: string };
      const downloader = await storage.getDownloader(id);

      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }
      if (!isLinkOnlyDownloader(downloader)) {
        return res.status(400).json({ error: "This downloader does not provide download links" });
      }

      const url = await DownloaderManager.getRemoteDownloadUrl(downloader, downloadId);
      if (!url) {
        return res.status(404).json({ error: "No download link is available yet" });
      }
      res.setHeader("Cache-Control", "no-store");
      return res.json({ url });
    } catch (error) {
      routesLogger.error({ error }, "error getting download link");
      return res.status(500).json({ error: "Failed to get download link" });
    }
  });

  // Pause download
  app.post("/api/downloaders/:id/downloads/:downloadId/pause", async (req, res) => {
    try {
      const { id, downloadId } = req.params as { id: string; downloadId: string };
      const downloader = await storage.getDownloader(id);

      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }

      const result = await DownloaderManager.pauseDownload(downloader, downloadId);
      return res.json(result);
    } catch (error) {
      routesLogger.error({ error }, "error pausing download");
      return res.status(500).json({
        error: "Failed to pause download",
      });
    }
  });

  // Resume download
  app.post("/api/downloaders/:id/downloads/:downloadId/resume", async (req, res) => {
    try {
      const { id, downloadId } = req.params as { id: string; downloadId: string };
      const downloader = await storage.getDownloader(id);

      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }

      const result = await DownloaderManager.resumeDownload(downloader, downloadId);
      return res.json(result);
    } catch (error) {
      routesLogger.error({ error }, "error resuming download");
      return res.status(500).json({
        error: "Failed to resume download",
      });
    }
  });

  // Remove download
  app.delete("/api/downloaders/:id/downloads/:downloadId", async (req, res) => {
    try {
      const { id, downloadId } = req.params as { id: string; downloadId: string };
      const { deleteFiles = false } = req.query;

      const downloader = await storage.getDownloader(id);
      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }

      const result = await DownloaderManager.removeDownload(
        downloader,
        downloadId,
        deleteFiles === "true"
      );

      return res.json(result);
    } catch (error) {
      routesLogger.error({ error }, "error removing download");
      return res.status(500).json({
        error: "Failed to remove download",
      });
    }
  });

  // Get aggregated downloads from all enabled downloaders
  app.get("/api/downloads", async (_req, res) => {
    try {
      const enabledDownloaders = await storage.getEnabledDownloaders();
      const [trackedKeys, gameStatuses] = await Promise.all([
        storage.getTrackedDownloadKeys(),
        storage.getTrackedDownloadGameStatuses().catch((err) => {
          routesLogger.error({ err }, "Failed to fetch tracked download game statuses");
          return new Map<string, string>();
        }),
      ]);
      // ⚡ Bolt: Fetch downloads from all downloaders in parallel to reduce latency.
      const results = await Promise.all(
        enabledDownloaders.map(async (downloader) => {
          try {
            const downloads = await DownloaderManager.getAllDownloads(downloader);
            return {
              success: true as const,
              data: downloads.map((download) => {
                const keyNormal = `${downloader.id}:${download.id}`;
                const keyLower = `${downloader.id}:${download.id.toLowerCase()}`;
                return {
                  ...download,
                  downloaderId: downloader.id,
                  downloaderName: downloader.name,
                  trackedByQuestarr: trackedKeys.has(keyNormal) || trackedKeys.has(keyLower),
                  gameStatus: gameStatuses.get(keyNormal) ?? gameStatuses.get(keyLower),
                  downloaderCategory: downloader.category ?? undefined,
                };
              }),
            };
          } catch (error) {
            return {
              success: false as const,
              downloader,
              error,
            };
          }
        })
      );

      const allDownloads = results.flatMap((r) => (r.success ? r.data : []));
      const errors = results
        .filter((r): r is { success: false; downloader: Downloader; error: unknown } => !r.success)
        .map(({ downloader, error }) => {
          const errorMessage = error instanceof Error ? error.message : "Unknown error";
          routesLogger.error({ downloaderName: downloader.name, error }, "error getting downloads");
          return {
            downloaderId: downloader.id,
            downloaderName: downloader.name,
            error: appConfig.server.isProduction ? "Internal Server Error" : errorMessage,
          };
        });

      res.json({
        downloads: allDownloads,
        errors,
      });
    } catch (error) {
      routesLogger.error({ error }, "error getting all downloads");
      res.status(500).json({ error: "Failed to get downloads" });
    }
  });

  app.get("/api/downloads/summary", authenticateToken, async (req, res) => {
    try {
      const summary = await storage.getDownloadSummaryByGame(req.user!.id);
      res.json(summary);
    } catch (error) {
      routesLogger.error({ module: "routes", error }, "Failed to get download summary");
      res.status(500).json({ error: "Failed to get download summary" });
    }
  });

  // Scan all downloads and return those not yet linked to any game, grouped by base title with library matches
  app.get("/api/downloads/scan", authenticateToken, async (req, res) => {
    try {
      const userId = req.user!.id;
      const enabledDownloaders = await storage.getEnabledDownloaders();
      const rawTrackedKeys = await storage.getTrackedDownloadKeys();
      // Normalise torrent hashes so case differences in stored vs. live hashes never cause
      // false "untracked" results, while leaving case-sensitive Usenet ids untouched.
      const trackedKeys = new Set(Array.from(rawTrackedKeys).map(normalizeTrackedKey));

      // Fetch downloads from all downloaders in parallel
      const allDownloads: Array<{
        downloaderId: string;
        downloaderName: string;
        downloadId: string;
        downloadHash: string;
        downloadTitle: string;
        status: string;
        downloadType: "torrent" | "usenet";
      }> = [];

      await Promise.all(
        enabledDownloaders.map(async (downloader) => {
          try {
            const downloads = await DownloaderManager.getAllDownloads(downloader);
            for (const d of downloads) {
              const key = `${downloader.id}:${normalizeDownloadHash(d.id)}`;
              if (!trackedKeys.has(key)) {
                allDownloads.push({
                  downloaderId: downloader.id,
                  downloaderName: downloader.name,
                  downloadId: d.id,
                  downloadHash: normalizeDownloadHash(d.id),
                  downloadTitle: d.name,
                  status: d.status,
                  downloadType: d.downloadType ?? "torrent",
                });
              }
            }
          } catch (error) {
            routesLogger.warn(
              { error, downloaderName: downloader.name },
              "Failed to fetch downloads from downloader during scan, skipping."
            );
          }
        })
      );

      // Categorize and group by normalized base title
      type DownloadScanItem = (typeof allDownloads)[0] & {
        category: string;
        categoryConfidence: number;
      };
      const groupMap = new Map<string, { baseTitle: string; downloads: DownloadScanItem[] }>();

      for (const d of allDownloads) {
        const { category, confidence } = categorizeDownload(d.downloadTitle);
        const baseTitle = normalizeTitle(cleanReleaseName(d.downloadTitle));
        const key = baseTitle || normalizeTitle(d.downloadTitle);

        if (!groupMap.has(key)) {
          groupMap.set(key, { baseTitle: key, downloads: [] });
        }
        groupMap.get(key)!.downloads.push({ ...d, category, categoryConfidence: confidence });
      }

      // Try to match each group against user's library
      const userGames = await storage.getUserGames(userId, false);

      // Pre-calculate cleaned download titles and normalised game titles to avoid
      // redundant string operations inside the O(N×M) matching loop.
      const normalizedGameTitles = userGames.map((game) => ({
        game,
        normTitle: normalizeTitle(game.title),
      }));

      const groups = Array.from(groupMap.values()).map((group) => {
        const cleanedDlTitles = group.downloads.map((d) => cleanReleaseName(d.downloadTitle));

        // Find best library match using any download in the group
        let libraryMatch: { game: (typeof userGames)[0]; confidence: number } | null = null;

        outer: for (const { game } of normalizedGameTitles) {
          for (const dlTitle of cleanedDlTitles) {
            if (releaseMatchesGame(dlTitle, game.title)) {
              libraryMatch = { game, confidence: 0.9 };
              break outer;
            }
          }
        }

        return {
          baseTitle: group.baseTitle,
          downloads: group.downloads,
          libraryMatch: libraryMatch
            ? { game: libraryMatch.game, confidence: libraryMatch.confidence }
            : null,
        };
      });

      res.json({ groups });
    } catch (error) {
      routesLogger.error({ error }, "error scanning downloads");
      res.status(500).json({ error: "Failed to scan downloads" });
    }
  });

  // Status a freshly linked download is stored with. A finished download claimed while
  // post-processing is on must stay "downloading": the status tracker only polls that status,
  // and its completion path is what runs the import. Storing "completed" here would leave the
  // files in the client's folder with no import ever started (no game_files, nothing in the
  // library folder).
  const resolveClaimedDownloadStatus = (
    currentStatus: string | undefined,
    enablePostProcessing: boolean
  ): "completed" | "downloading" | "paused" => {
    if (currentStatus === "completed" || currentStatus === "seeding") {
      return enablePostProcessing ? "downloading" : "completed";
    }
    return currentStatus === "paused" ? "paused" : "downloading";
  };

  // Claim (link) a download client entry to a game in the library
  app.post("/api/downloads/claim", authenticateToken, async (req, res) => {
    try {
      const userId = req.user!.id;

      const parsed = claimDownloadRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return respondWithZodError(res, parsed.error, "Invalid request");
      }
      const {
        downloaderId,
        downloadHash,
        downloadTitle,
        currentStatus,
        category,
        gameId,
        newGame,
      } = parsed.data;

      if (!gameId && !newGame) {
        return res.status(400).json({ error: "Provide either gameId or newGame" });
      }

      // Prevent duplicate: reject if this download is already linked to any game
      const trackedKeys = new Set(
        Array.from(await storage.getTrackedDownloadKeys()).map(normalizeTrackedKey)
      );
      if (trackedKeys.has(`${downloaderId}:${normalizeDownloadHash(downloadHash)}`)) {
        return res.status(409).json({ error: "This download is already linked to a game" });
      }

      // Determine download status for gameDownloads record
      const importConfig = await storage.getImportConfig(userId);
      const downloadStatus = resolveClaimedDownloadStatus(
        currentStatus,
        importConfig.enablePostProcessing
      );

      let resolvedGameId: string | undefined = undefined;

      if (gameId) {
        const existing = await storage.getGame(gameId);
        if (!existing || existing.userId !== userId) {
          return res.status(404).json({ error: "Game not found" });
        }
        resolvedGameId = gameId;

        // Update game status if this is the main download
        if (category === "main") {
          const targetStatus = downloadStatus === "completed" ? "owned" : "downloading";
          if (
            (targetStatus === "downloading" && existing.status === "wanted") ||
            (targetStatus === "owned" &&
              (existing.status === "wanted" || existing.status === "downloading"))
          ) {
            await storage.updateGameStatus(existing.id, { status: targetStatus });
          }
        }
      } else {
        // Avoid duplicates: reuse an existing library entry for the same IGDB game
        if (newGame!.igdbId != null) {
          const existing = await storage.getGameByIgdbId(newGame!.igdbId);
          if (existing && existing.userId === userId) {
            resolvedGameId = existing.id;
            if (category === "main") {
              const targetStatus = downloadStatus === "completed" ? "owned" : "downloading";
              if (
                (targetStatus === "downloading" && existing.status === "wanted") ||
                (targetStatus === "owned" &&
                  (existing.status === "wanted" || existing.status === "downloading"))
              ) {
                await storage.updateGameStatus(existing.id, { status: targetStatus });
              }
            }
          }
        }

        if (!resolvedGameId) {
          // Determine initial game status
          const initialGameStatus =
            category === "main"
              ? downloadStatus === "completed"
                ? "owned"
                : "downloading"
              : "wanted";

          const game = await storage.addGame(
            normalizeInitialReleaseStatus(
              insertGameSchema.parse({
                ...newGame,
                userId,
                status: initialGameStatus,
              })
            )
          );
          resolvedGameId = game.id;
        }
      }

      const downloader = await storage.getDownloader(downloaderId);
      if (!downloader) {
        return res.status(404).json({ error: "Downloader not found" });
      }

      await storage.addGameDownload(
        insertGameDownloadSchema.parse({
          gameId: resolvedGameId!,
          downloaderId,
          downloadHash: normalizeDownloadHash(downloadHash),
          downloadTitle,
          downloadType: isUsenetDownloaderType(downloader.type) ? "usenet" : "torrent",
          status: downloadStatus,
          category,
        })
      );

      // Clear stale "search results available" flag now that the game has a linked download
      await storage.updateGameSearchResultsAvailable(resolvedGameId, false);

      return res.json({ success: true, gameId: resolvedGameId });
    } catch (error) {
      routesLogger.error({ error }, "error claiming download");
      return res.status(500).json({ error: "Failed to claim download" });
    }
  });

  // Batch-claim multiple unlinked downloads in a single tracked import task
  app.post("/api/downloads/claim-batch", authenticateToken, async (req, res) => {
    const userId = req.user!.id;
    const rawItems = req.body?.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return res.status(400).json({ error: "items must be a non-empty array" });
    }

    const parsedItems: (typeof claimDownloadRequestSchema._output)[] = [];
    for (const raw of rawItems) {
      const parsed = claimDownloadRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return respondWithZodError(res, parsed.error, "Invalid item in batch");
      }
      parsedItems.push(parsed.data);
    }

    const task = await storage.createImportTask({
      userId,
      taskType: "bulk_add",
      triggeredBy: "manual",
    });
    await storage.startImportTask(task.id);
    (await import("./socket.js")).notifyUser("importTaskUpdate", {
      taskId: task.id,
      status: "in_progress",
    });

    const trackedKeys = new Set(
      Array.from(await storage.getTrackedDownloadKeys()).map(normalizeTrackedKey)
    );
    let addedCount = 0;
    let failedCount = 0;
    const taskItemsToInsert: InsertImportTaskItem[] = [];
    const igdbIdToGameId = new Map<number, string>();
    const importConfig = await storage.getImportConfig(userId);

    for (const item of parsedItems) {
      const key = `${item.downloaderId}:${normalizeDownloadHash(item.downloadHash)}`;
      if (trackedKeys.has(key)) {
        taskItemsToInsert.push({
          taskId: task.id,
          itemName: item.downloadTitle,
          result: "skipped",
          errorMessage: "Already linked",
        });
        continue;
      }
      try {
        const downloadStatus = resolveClaimedDownloadStatus(
          item.currentStatus,
          importConfig.enablePostProcessing
        );

        let resolvedGameId: string | undefined;

        if (item.gameId) {
          const existing = await storage.getGame(item.gameId);
          if (!existing || existing.userId !== userId) {
            taskItemsToInsert.push({
              taskId: task.id,
              itemName: item.downloadTitle,
              result: "failed",
              errorMessage: "Game not found",
            });
            failedCount++;
            continue;
          }
          resolvedGameId = item.gameId;
          if (item.category === "main") {
            const targetStatus = downloadStatus === "completed" ? "owned" : "downloading";
            if (
              (targetStatus === "downloading" && existing.status === "wanted") ||
              (targetStatus === "owned" &&
                (existing.status === "wanted" || existing.status === "downloading"))
            ) {
              await storage.updateGameStatus(existing.id, { status: targetStatus });
            }
          }
        } else if (item.newGame) {
          if (item.newGame.igdbId != null) {
            const cached = igdbIdToGameId.get(item.newGame.igdbId);
            if (cached) {
              resolvedGameId = cached;
            } else {
              const existing = await storage.getGameByIgdbId(item.newGame.igdbId);
              if (existing && existing.userId === userId) {
                resolvedGameId = existing.id;
                igdbIdToGameId.set(item.newGame.igdbId, existing.id);
                if (item.category === "main") {
                  const targetStatus = downloadStatus === "completed" ? "owned" : "downloading";
                  if (
                    (targetStatus === "downloading" && existing.status === "wanted") ||
                    (targetStatus === "owned" &&
                      (existing.status === "wanted" || existing.status === "downloading"))
                  ) {
                    await storage.updateGameStatus(existing.id, { status: targetStatus });
                  }
                }
              }
            }
          }
          if (!resolvedGameId) {
            const initialStatus =
              item.category === "main"
                ? downloadStatus === "completed"
                  ? "owned"
                  : "downloading"
                : "wanted";
            const game = await storage.addGame(
              normalizeInitialReleaseStatus(
                insertGameSchema.parse({ ...item.newGame, userId, status: initialStatus })
              )
            );
            resolvedGameId = game.id;
            if (item.newGame.igdbId != null) {
              igdbIdToGameId.set(item.newGame.igdbId, game.id);
            }
          }
        }

        if (!resolvedGameId) {
          taskItemsToInsert.push({
            taskId: task.id,
            itemName: item.downloadTitle,
            result: "failed",
            errorMessage: "Could not resolve game",
          });
          failedCount++;
          continue;
        }

        const downloader = await storage.getDownloader(item.downloaderId);
        if (!downloader) {
          taskItemsToInsert.push({
            taskId: task.id,
            itemName: item.downloadTitle,
            result: "failed",
            errorMessage: "Downloader not found",
          });
          failedCount++;
          continue;
        }

        await storage.addGameDownload(
          insertGameDownloadSchema.parse({
            gameId: resolvedGameId,
            downloaderId: item.downloaderId,
            downloadHash: normalizeDownloadHash(item.downloadHash),
            downloadTitle: item.downloadTitle,
            downloadType: isUsenetDownloaderType(downloader.type) ? "usenet" : "torrent",
            status: downloadStatus,
            category: item.category,
          })
        );
        await storage.updateGameSearchResultsAvailable(resolvedGameId, false);

        trackedKeys.add(key);
        taskItemsToInsert.push({
          taskId: task.id,
          itemName: item.downloadTitle,
          result: "added",
          gameId: resolvedGameId,
        });
        addedCount++;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : "Unknown error";
        taskItemsToInsert.push({
          taskId: task.id,
          itemName: item.downloadTitle,
          result: "failed",
          errorMessage: errMsg,
        });
        failedCount++;
      }
    }

    await storage.addImportTaskItemsBatch(taskItemsToInsert);
    const skippedCount = parsedItems.length - addedCount - failedCount;
    const finalStatus = failedCount > 0 ? "completed_with_errors" : "completed";
    await storage.updateImportTask(task.id, {
      status: finalStatus,
      completedAt: new Date(),
      totalItems: parsedItems.length,
      addedItems: addedCount,
      skippedItems: skippedCount,
      failedItems: failedCount,
    });
    (await import("./socket.js")).notifyUser("importTaskUpdate", {
      taskId: task.id,
      status: finalStatus,
    });

    return res.json({ success: true, taskId: task.id, addedCount, failedCount, skippedCount });
  });

  // Remove a linked download record from a game
  app.delete(
    "/api/games/:id/downloads/:downloadId",
    sanitizeGameId,
    sanitizeDownloadId,
    validateRequest,
    authenticateToken,
    async (req: Request, res: Response) => {
      try {
        const { id, downloadId } = req.params as { id: string; downloadId: string };
        const userId = req.user!.id;
        const game = await storage.getGame(id);
        if (!game || game.userId !== userId) {
          return res.status(404).json({ error: "Game not found" });
        }
        const removed = await storage.removeGameDownload(downloadId, id);
        if (!removed) {
          return res.status(404).json({ error: "Download record not found" });
        }
        return res.json({ success: true });
      } catch (error) {
        routesLogger.error({ error }, "error removing game download");
        return res.status(500).json({ error: "Failed to remove download" });
      }
    }
  );

  // Add download to best available downloader
  app.post(
    "/api/downloads",
    sensitiveEndpointLimiter,
    sanitizeDownloaderDownloadData,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const {
          url,
          title,
          category,
          downloadPath,
          priority,
          gameId,
          downloadType,
          password,
          releaseCategory,
          igdbContentId,
        } = req.body;

        if (!url || !title) {
          return res.status(400).json({ error: "URL and title are required" });
        }

        // gameId comes from the request body, so verify ownership before
        // touching the downloader: otherwise a user who knows another user's
        // game UUID could link a download to that game and flip its status.
        const ownedGame = gameId ? await resolveOwnedGame(gameId, req.user!.id, res) : undefined;
        if (gameId && !ownedGame) return;
        if (igdbContentId != null) {
          if (!ownedGame) {
            return res.status(400).json({ error: "IGDB content requires a linked game download" });
          }
          const contentError = await validateDownloadContentTarget(
            ownedGame,
            req.user!.id,
            releaseCategory,
            igdbContentId
          );
          if (contentError) return res.status(400).json({ error: contentError });
        }

        const enabledDownloaders = await storage.getEnabledDownloaders();
        if (enabledDownloaders.length === 0) {
          return res.status(400).json({ error: "No downloaders configured" });
        }

        // Try downloaders by priority order with automatic fallback
        const result = await DownloaderManager.addDownloadWithFallback(enabledDownloaders, {
          url,
          title,
          category,
          downloadPath,
          priority,
          downloadType,
          password,
        });

        if (result && result.success === false) {
          // All downloaders failed, return 500 error
          return res.status(500).json(result);
        }

        // If gameId is provided, track this download and update game status.
        // For async qBittorrent adds (pending_count with no hash yet), the
        // downloader returns a correlationTag we use as a temporary downloadHash
        // so the tracking record exists upfront. The cron resolves the real hash.
        const rawDownloadHash = result.id ?? result.correlationTag;
        const downloadHash = rawDownloadHash
          ? normalizeDownloadHash(rawDownloadHash)
          : rawDownloadHash;
        if (gameId && result.success) {
          // The user just reviewed and chose this release directly, so any AI hold on it
          // is resolved -- independent of whether the tracking writes below succeed, so a
          // failure there can't leave a stale hold blocking auto-download for up to 7 days.
          // Best-effort: never fail the request over this. Holds are keyed by normalized
          // title (see cron.ts), so clear using the same normalization.
          storage.clearAiAutoDownloadHold(gameId, normalizeTitle(title)).catch((error) => {
            routesLogger.warn({ error, gameId }, "Failed to clear AI auto-download hold");
          });
        }
        if (gameId && result.success && downloadHash && result.downloaderId) {
          try {
            await storage.addGameDownload({
              gameId,
              downloaderId: result.downloaderId,
              downloadHash,
              downloadTitle: title,
              status: "downloading",
              downloadType: downloadType || "torrent",
              category: releaseCategory ?? null,
              igdbContentId: igdbContentId ?? null,
            });

            // An update/DLC grabbed for a game the user is playing (or has
            // finished/shelved) must not knock it out of that status. The
            // guard is part of the UPDATE, so a status picked mid-request holds.
            await storage.updateGameStatus(
              gameId,
              { status: "downloading" },
              { preserveCurated: true }
            );
            await storage.updateGameSearchResultsAvailable(gameId, false);
          } catch (error) {
            routesLogger.error({ error, gameId }, "Failed to link download to game");
            // We don't fail the whole request since the download was added successfully
          }
        }

        return res.json(result);
      } catch (error) {
        routesLogger.error({ error }, "error adding download");
        return res.status(500).json({
          error: "Failed to add download",
        });
      }
    }
  );

  // Download bundle of downloads as ZIP
  app.post("/api/downloads/bundle", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { downloads } = req.body;
      if (!downloads || !Array.isArray(downloads)) {
        return res.status(400).json({ error: "No downloads provided" });
      }

      const archive = new ZipArchive({ zlib: { level: 9 } });

      res.attachment("download-bundle.zip");
      archive.pipe(res);

      // ⚡ Bolt: Fetch all downloads in parallel to significantly reduce wait time
      // for the user compared to sequential processing.
      // We process in chunks to prevent overwhelming external servers or our own network.
      const CONCURRENCY_LIMIT = 5;
      for (let i = 0; i < downloads.length; i += CONCURRENCY_LIMIT) {
        const chunk = downloads.slice(i, i + CONCURRENCY_LIMIT);
        await Promise.all(
          chunk.map(async (download: { link: string; title: string; downloadType?: string }) => {
            try {
              if (!(await isSafeUrl(download.link))) {
                return console.warn(`Skipping unsafe URL in bundle: ${download.link}`);
              }

              const response = await safeFetch(download.link);
              if (response.ok) {
                const buffer = await response.arrayBuffer();
                // Try to detect if it's a usenet item based on title or link if downloadType not present
                const isUsenet =
                  download.downloadType === "usenet" ||
                  download.link.includes("newznab") ||
                  download.title.toLowerCase().includes(".nzb");
                const extension = isUsenet ? "nzb" : "torrent";
                const filename = `${download.title.replace(/[<>:"/\\|?*]/g, "_")}.${extension}`;
                archive.append(Buffer.from(buffer), { name: filename });
              }
            } catch (error) {
              // download.title is user/indexer-controlled; keep it out of the format-string
              // position (console.error runs util.format on its first argument, so a title
              // containing "%s" etc. would otherwise consume `error` as a substitution).
              console.error("Error adding to bundle:", download.title, error);
            }
          })
        );
      }

      await archive.finalize();

      return;
    } catch (error) {
      console.error("Error creating bundle:", error);
      return res.status(500).json({ error: "Failed to create bundle" });
    }
  });

  // Notification routes
  app.get("/api/notifications", authenticateToken, async (req, res) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;
      const notifications = await storage.getNotifications(req.user!.id, limit);
      res.json(notifications);
    } catch (error) {
      routesLogger.error({ error }, "error fetching notifications");
      res.status(500).json({ error: "Failed to fetch notifications" });
    }
  });

  app.get("/api/notifications/unread-count", authenticateToken, async (req, res) => {
    try {
      const count = await storage.getUnreadNotificationsCount(req.user!.id);
      res.json({ count });
    } catch (error) {
      routesLogger.error({ error }, "error fetching unread count");
      res.status(500).json({ error: "Failed to fetch unread count" });
    }
  });

  app.post("/api/notifications", authenticateToken, validateRequest, async (req, res) => {
    try {
      const notificationData = insertNotificationSchema.parse({
        ...req.body,
        userId: req.user!.id,
      });
      const notification = await storage.addNotification(notificationData);

      // Notify via WebSocket
      // dynamic import to avoid circular dependency issues if they exist,
      // or just import it at top if safe.
      // Ideally notifications are triggered by events, not by API, but this is good for testing.
      const { notifyUser } = await import("./socket.js");
      notifyUser("notification", notification, notification.userId);
      void appriseClient.send(notification);

      return res.status(201).json(notification);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return respondWithZodError(res, error, "Invalid notification data");
      }
      routesLogger.error({ error }, "error adding notification");
      return res.status(500).json({ error: "Failed to add notification" });
    }
  });

  app.put("/api/notifications/:id/read", authenticateToken, async (req, res) => {
    try {
      const { id } = req.params as { id: string };
      const notification = await storage.markNotificationAsRead(id, req.user!.id);
      if (!notification) {
        return res.status(404).json({ error: "Notification not found" });
      }
      return res.json(notification);
    } catch (error) {
      routesLogger.error({ error }, "error marking notification as read");
      return res.status(500).json({ error: "Failed to mark notification as read" });
    }
  });

  app.put("/api/notifications/read-all", authenticateToken, async (req, res) => {
    try {
      await storage.markAllNotificationsAsRead(req.user!.id);
      res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "error marking all notifications as read");
      res.status(500).json({ error: "Failed to mark all notifications as read" });
    }
  });

  app.delete("/api/notifications", authenticateToken, async (req, res) => {
    try {
      await storage.deleteReadNotifications(req.user!.id);
      res.status(204).send();
    } catch (error) {
      routesLogger.error({ error }, "error clearing notifications");
      res.status(500).json({ error: "Failed to clear notifications" });
    }
  });

  // ── Automatic error-telemetry routes ────────────────────────────────────────
  // Backs the consent flow opened from an "error-detected" notification's link
  // (`error-report:<reportId>`), see SendErrorReportDialog and error-telemetry.ts.
  // Reports are scoped to the authenticated user: getPendingReport/sendPendingReport
  // only return a report that belongs to req.user!.id.

  const telemetryReportIdValidation = [
    param("reportId").trim().isUUID().withMessage("Invalid report ID format"),
  ];

  app.get(
    "/api/telemetry/pending/:reportId",
    authenticateToken,
    telemetryReportIdValidation,
    validateRequest,
    (req: Request, res: Response) => {
      const { reportId } = req.params as { reportId: string };
      const report = getPendingReport(reportId, req.user!.id);
      if (!report) {
        return res.status(404).json({ error: "This report is no longer available." });
      }
      return res.json({
        lineCount: report.lineCount,
        appVersion: report.appVersion,
        platform: report.platform,
        timestamp: report.timestamp,
      });
    }
  );

  app.post(
    "/api/telemetry/pending/:reportId/send",
    authenticateToken,
    telemetryReportIdValidation,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { reportId } = req.params as { reportId: string };
        const result = await sendPendingReport(reportId, req.user!.id);
        if (!result.ok) {
          return res.status(422).json({ error: result.message });
        }
        return res.json({ code: result.code, issueNumber: result.issueNumber });
      } catch (error) {
        routesLogger.error({ error }, "error sending pending telemetry report");
        return res.status(500).json({ error: "Failed to send diagnostic report" });
      }
    }
  );

  // IGDB Configuration endpoint
  app.get("/api/settings/igdb", sensitiveEndpointLimiter, async (_req, res) => {
    try {
      const dbClientId = await storage.getSystemConfig("igdb.clientId");
      const dbClientSecret = await storage.getSystemConfig("igdb.clientSecret");

      let clientId: string | undefined;
      let source: "env" | "database" | undefined;

      if (dbClientId && dbClientSecret) {
        clientId = dbClientId;
        source = "database";
      } else if (appConfig.igdb.isConfigured) {
        clientId = appConfig.igdb.clientId;
        source = "env";
      }

      res.json({
        configured: !!(dbClientId && dbClientSecret) || appConfig.igdb.isConfigured,
        source,
        clientId,
      });
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch IGDB credentials");
      res.status(500).json({ error: "Failed to fetch IGDB credentials" });
    }
  });

  app.post("/api/settings/igdb", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { clientId, clientSecret } = req.body;

      if (typeof clientId !== "string" || !clientId.trim()) {
        return res.status(400).json({ error: "Client ID is required" });
      }
      if (clientSecret !== undefined && typeof clientSecret !== "string") {
        return res.status(400).json({ error: "Client Secret must be a string" });
      }

      // Whether it's safe to omit clientSecret and keep the existing one: only when a DB
      // secret already exists to pair with the (possibly updated) DB clientId. An
      // env-only-configured instance has no DB secret to pair with, so saving just a new
      // clientId here would leave a DB clientId with no DB secret -- getCredentials() only
      // uses DB creds when BOTH are present together, so it would silently fall back to the
      // full env pair (including the old env clientId), making this update a silent no-op.
      const dbSecret = await storage.getSystemConfig("igdb.clientSecret");
      const canOmitSecret = !!dbSecret;

      const isMaskedValue = isUnchangedSentinel(clientSecret);
      const hasNewSecret = !!clientSecret && !isMaskedValue;

      if (!canOmitSecret && !hasNewSecret) {
        return res.status(400).json({ error: "Client Secret is required" });
      }

      const trimmedClientId = clientId.trim();
      const formatError = validateIgdbCredentialFormat(
        trimmedClientId,
        hasNewSecret ? clientSecret.trim() : "x".repeat(30) // skip re-checking an unchanged stored secret
      );
      if (formatError) {
        return res.status(400).json(formatError);
      }

      await storage.setSystemConfig("igdb.clientId", trimmedClientId);

      if (hasNewSecret) {
        await storage.setSystemConfig("igdb.clientSecret", clientSecret.trim());
      }

      routesLogger.info("IGDB credentials updated via settings");
      return res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "Failed to update IGDB credentials");
      return res.status(500).json({ error: "Failed to update IGDB credentials" });
    }
  });

  // Verifies a Client ID/Secret pair against Twitch/IGDB before the user saves it, so a typo
  // or expired secret is caught immediately instead of surfacing later as a failed search.
  // clientSecret may be the masked placeholder, meaning "use the already-saved secret".
  app.post("/api/settings/igdb/test", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { clientId, clientSecret } = req.body;

      if (typeof clientId !== "string" || !clientId.trim()) {
        return res.status(400).json({ success: false, error: "Client ID is required" });
      }

      let secretToTest: string;
      if (isUnchangedSentinel(clientSecret)) {
        const dbSecret = await storage.getSystemConfig("igdb.clientSecret");
        secretToTest = dbSecret ?? appConfig.igdb.clientSecret ?? "";
        if (!secretToTest) {
          return res.status(400).json({ success: false, error: "Client Secret is required" });
        }
      } else if (typeof clientSecret === "string" && clientSecret.trim()) {
        secretToTest = clientSecret.trim();
      } else {
        return res.status(400).json({ success: false, error: "Client Secret is required" });
      }

      const trimmedClientId = clientId.trim();
      const formatError = validateIgdbCredentialFormat(trimmedClientId, secretToTest);
      if (formatError) {
        return res.status(400).json({ success: false, ...formatError });
      }

      const result = await igdbClient.testCredentials(trimmedClientId, secretToTest);
      return res.status(result.success ? 200 : 400).json(result);
    } catch (error) {
      routesLogger.error({ error }, "Failed to test IGDB credentials");
      return res.status(500).json({ success: false, error: "Failed to test IGDB credentials" });
    }
  });

  app.get("/api/settings/discord", sensitiveEndpointLimiter, async (_req, res) => {
    try {
      const webhookUrl = await storage.getSystemConfig("discord.webhookUrl");
      const isConfigured = !!(webhookUrl && webhookUrl.length > 0);
      res.json({
        configured: isConfigured,
        webhookUrl: isConfigured ? REDACTED_PLACEHOLDER : undefined,
      });
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch Discord settings");
      res.status(500).json({ error: "Failed to fetch Discord settings" });
    }
  });

  // Exposes only whether a Steam Web API key is configured server-side (and where it comes
  // from), so the client can conditionally show the achievements section in the game details
  // Journal tab and the Steam settings without ever seeing the key itself.
  app.get("/api/settings/steam", sensitiveEndpointLimiter, async (_req, res) => {
    try {
      res.json({
        apiKeyConfigured: appConfig.steam.isConfigured,
        source: await getSteamApiKeySource(),
      });
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch Steam settings");
      res.status(500).json({ error: "Failed to fetch Steam settings" });
    }
  });

  // Save the Steam Web API key in Settings (it overrides STEAM_API_KEY); an empty value removes it.
  app.post("/api/settings/steam", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { apiKey } = req.body as { apiKey?: unknown };
      if (typeof apiKey !== "string") {
        return res.status(400).json({ error: "apiKey must be a string" });
      }
      const trimmed = apiKey.trim();
      if (trimmed && !/^[A-Za-z0-9]{16,128}$/.test(trimmed)) {
        return res.status(400).json({
          error: "That does not look like a Steam Web API key (letters and digits only).",
        });
      }
      await saveSteamApiKey(trimmed || null);
      routesLogger.info("Steam API key updated via settings");
      return res.json({
        apiKeyConfigured: appConfig.steam.isConfigured,
        source: await getSteamApiKeySource(),
      });
    } catch (error) {
      routesLogger.error({ error }, "Failed to update Steam settings");
      return res.status(500).json({ error: "Failed to update Steam settings" });
    }
  });

  app.post("/api/settings/discord", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { webhookUrl } = req.body as { webhookUrl?: string };

      // A masked sentinel means "keep the existing webhook URL unchanged".
      if (isUnchangedSentinel(webhookUrl)) {
        return res.json({ success: true });
      }

      if (webhookUrl && !isValidDiscordWebhook(webhookUrl)) {
        return res.status(400).json({ error: "Invalid Discord webhook URL" });
      }
      await storage.setSystemConfig("discord.webhookUrl", webhookUrl?.trim() ?? "");
      return res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "Failed to update Discord settings");
      return res.status(500).json({ error: "Failed to update Discord settings" });
    }
  });

  // Apprise settings
  app.get("/api/settings/apprise", async (_req, res) => {
    try {
      const settings = await readAppriseSettings(storage);
      res.json({
        configured: isAppriseConfigured(settings),
        // Whether alerts can carry an absolute link back to this instance (needs APP_URL).
        contextLinksEnabled:
          notificationUrl("/", appConfig.server.appUrl, appConfig.server.basePath) !== null,
        mode: settings.mode,
        apiUrl: settings.apiUrl,
        key: settings.key,
        urls: settings.urls,
        username: settings.username ?? "",
        // Based on the stored value, not the decrypted one: CLI mode never decrypts the
        // password, and the masked field must still round-trip when switching back to API.
        password: (await storage.getSystemConfig("apprise.password")) ? REDACTED_PLACEHOLDER : "",
      });
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch Apprise settings");
      res.status(500).json({ error: "Failed to fetch Apprise settings" });
    }
  });

  app.post("/api/settings/apprise", async (req, res) => {
    try {
      const { apiUrl, key, urls, username, password } = req.body as {
        mode?: string;
        apiUrl?: string;
        key?: string;
        urls?: string;
        username?: string;
        password?: string;
      };
      const mode = normalizeAppriseMode(
        typeof req.body?.mode === "string" ? req.body.mode : undefined
      );

      if (
        typeof req.body?.mode === "string" &&
        req.body.mode !== "api" &&
        req.body.mode !== "cli"
      ) {
        return res.status(400).json({ error: "Invalid Apprise mode" });
      }

      if (
        (apiUrl !== undefined && typeof apiUrl !== "string") ||
        (key !== undefined && typeof key !== "string") ||
        (urls !== undefined && typeof urls !== "string") ||
        (username !== undefined && typeof username !== "string") ||
        (password !== undefined && typeof password !== "string")
      ) {
        return res.status(400).json({ error: "Invalid request payload types" });
      }

      // HTTP Basic Auth splits on the first colon, and apprise-api rejects one in APPRISE_USER.
      if (username?.includes(":")) {
        return res.status(400).json({ error: "Username cannot contain a colon" });
      }

      if (mode === "api") {
        if (!apiUrl || apiUrl.trim().length === 0) {
          return res.status(400).json({ error: "API URL is required in API mode" });
        }
        if (!key?.trim() && !urls?.trim()) {
          return res.status(400).json({ error: "Provide a config key or notification URLs" });
        }
      } else if (!urls || urls.trim().length === 0) {
        return res.status(400).json({ error: "Notification URLs are required in CLI mode" });
      }

      if (apiUrl?.trim()) {
        const trimmedUrl = apiUrl.trim();
        let parsed: URL;
        try {
          parsed = new URL(trimmedUrl);
        } catch {
          return res.status(400).json({ error: "API URL is not a valid URL" });
        }
        if (!["http:", "https:"].includes(parsed.protocol)) {
          return res.status(400).json({ error: "API URL must use http:// or https://" });
        }
        if (!(await isSafeUrl(parsed.href, { allowPrivate: true }))) {
          return res.status(400).json({ error: "Invalid or unsafe API URL" });
        }
      }
      if (urls?.trim()) {
        for (const line of urls.split(/\r?\n/)) {
          const entry = line.trim();
          if (!entry || entry.startsWith("#")) continue;
          if (!(await isSafeAppriseDestination(entry))) {
            return res.status(400).json({ error: "Invalid or unsafe notification URL" });
          }
        }
      }
      await storage.setSystemConfig("apprise.mode", mode);
      if (apiUrl !== undefined) {
        await storage.setSystemConfig("apprise.apiUrl", apiUrl.trim());
      }
      if (key !== undefined) {
        await storage.setSystemConfig("apprise.key", key.trim());
      }
      if (urls !== undefined) {
        await storage.setSystemConfig("apprise.urls", urls.trim());
      }
      if (username !== undefined) {
        await storage.setSystemConfig("apprise.username", username.trim());
      }
      if (password !== undefined && !isUnchangedSentinel(password)) {
        await storage.setSystemConfig("apprise.password", await encryptCredential(password));
      }

      appriseClient.configure(await readAppriseSettings(storage));
      return res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "Failed to update Apprise settings");
      return res.status(500).json({ error: "Failed to update Apprise settings" });
    }
  });

  app.post("/api/settings/apprise/test", async (_req, res) => {
    try {
      const result = await appriseClient.test();
      if (result.success) {
        res.json({ success: true });
      } else {
        res.status(502).json({ error: result.error ?? "Failed to reach Apprise server" });
      }
    } catch (error) {
      routesLogger.error({ error }, "Apprise test failed");
      res.status(500).json({ error: "Apprise test failed" });
    }
  });

  // Security & Scanning settings (Settings > Post-Processing > Security & Scanning)
  app.get("/api/settings/security-scan", sensitiveEndpointLimiter, async (_req, res) => {
    try {
      const [vt, clamav] = await Promise.all([
        readVirusTotalSettings(storage),
        readClamAvSettings(storage),
      ]);
      res.json({
        virusTotal: {
          enabled: vt.enabled,
          apiKey: vt.apiKey ? REDACTED_PLACEHOLDER : "",
          threshold: vt.threshold,
          blockUnknownHashes: vt.blockUnknownHashes,
        },
        clamav: {
          enabled: clamav.enabled,
          host: clamav.host ?? "",
          port: clamav.port,
        },
      });
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch security scan settings");
      res.status(500).json({ error: "Failed to fetch security scan settings" });
    }
  });

  app.post("/api/settings/security-scan", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const body = req.body as {
        virusTotal?: {
          enabled?: boolean;
          apiKey?: string;
          threshold?: number;
          blockUnknownHashes?: boolean;
        };
        clamav?: { enabled?: boolean; host?: string; port?: number };
      };

      const vtError = await applyVirusTotalSettingsUpdate(body.virusTotal, storage);
      if (vtError) {
        return res.status(400).json({ error: vtError });
      }

      const clamAvError = await applyClamAvSettingsUpdate(body.clamav, storage);
      if (clamAvError) {
        return res.status(400).json({ error: clamAvError });
      }

      return res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "Failed to update security scan settings");
      return res.status(500).json({ error: "Failed to update security scan settings" });
    }
  });

  app.post("/api/settings/security-scan/test", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { provider } = req.body as { provider?: string };

      if (provider === "virustotal") {
        const vt = await readVirusTotalSettings(storage);
        if (!vt.apiKey) {
          return res.status(400).json({ error: "No VirusTotal API key configured" });
        }
        // Looks up a fixed, publicly known hash rather than an account-info
        // endpoint keyed by the API key itself — that would put the secret in
        // the URL path, where it can end up in proxy or access logs.
        const verdict = await checkVirusTotalHash(EICAR_TEST_FILE_SHA256, vt.apiKey);
        if (verdict.status === "error") {
          return res.status(502).json({ error: verdict.error });
        }
        return res.json({ success: true });
      }

      if (provider === "clamav") {
        const clamav = await readClamAvSettings(storage);
        if (!clamav.host) {
          return res.status(400).json({ error: "No ClamAV host configured" });
        }
        try {
          const { address } = await resolveSafeAddress(normalizeHostname(clamav.host), true);
          const result = await testClamAvConnectivity(address, clamav.port);
          if (result.success) return res.json({ success: true });
          return res.status(502).json({ error: result.error ?? "ClamAV test failed" });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return res.status(502).json({ error: message });
        }
      }

      return res.status(400).json({ error: "Unknown provider" });
    } catch (error) {
      routesLogger.error({ error }, "Security scan provider test failed");
      return res.status(500).json({ error: "Security scan provider test failed" });
    }
  });

  // User Settings routes
  app.get("/api/settings", async (req, res) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const userId = (req as any).user.id;
      let settings = await storage.getUserSettings(userId);

      // Create default settings if they don't exist
      if (!settings) {
        settings = await storage.createUserSettings({ userId });
      }

      res.json(settings);
    } catch (error) {
      routesLogger.error({ error }, "error fetching settings");
      res.status(500).json({ error: "Failed to fetch settings" });
    }
  });

  app.patch("/api/settings", async (req, res, next) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const userId = (req as any).user.id;

      // Validate the request body
      const updates = updateUserSettingsSchema.parse(req.body);

      let settings = await storage.getUserSettings(userId);

      if (!settings) {
        // Create with updates if doesn't exist
        settings = await storage.createUserSettings({ userId, ...updates });
      } else {
        settings = await storage.updateUserSettings(userId, updates);
      }

      if (!settings) {
        return res.status(404).json({ error: "Settings not found" });
      }

      // Auto-search's own cleanup only runs while it is enabled, so drop the update/pack badges
      // of games that now follow an account default of "off" right away.
      if (updates.upgradePolicy === "off") {
        const userGames = await storage.getUserGames(userId, true, Array.from(OWNED_GAME_STATUSES));
        for (const game of userGames) {
          if (
            (game.searchResultsAvailable ||
              game.updateSearchResultsAvailable ||
              game.packsSearchResultsAvailable) &&
            resolveUpgradePolicy(game.upgradePolicy, settings.upgradePolicy) === "off"
          ) {
            await storage.updateGameSearchResultsByCategory(game.id, {
              updates: false,
              packs: false,
            });
          }
        }
      }

      return res.json(settings);
    } catch (error) {
      if (error instanceof z.ZodError) {
        routesLogger.error({ error: error.issues }, "validation error in settings update");
        return respondWithZodError(res, error, "Invalid settings data");
      }
      return next(error);
    }
  });

  // xREL.to settings (API base URL in system config; scene/p2p in user settings)
  app.patch("/api/settings/xrel", async (req, res, next) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const userId = (req as any).user.id;
      const body = req.body as {
        apiBase?: string;
        xrelSceneReleases?: boolean;
        xrelP2pReleases?: boolean;
      };

      if (typeof body.apiBase !== "undefined") {
        const v = typeof body.apiBase === "string" ? body.apiBase.trim() : "";
        if (v !== "") {
          if (!/^https?:\/\/[^\s]+$/i.test(v)) {
            return res.status(400).json({
              error: "Invalid API base URL",
              message: "Must be a valid URL (e.g. https://xrel-api.nfos.to or https://api.xrel.to)",
            });
          }

          if (!(await isSafeUrl(v))) {
            return res.status(400).json({
              error: "Unsafe API base URL",
              message: "The provided URL is not allowed for security reasons.",
            });
          }

          try {
            const url = new URL(v);
            if (!ALLOWED_XREL_DOMAINS.includes(url.hostname)) {
              return res.status(400).json({
                error: "Unauthorized xREL API domain",
                message: `The provided domain is not in the allowed list: ${ALLOWED_XREL_DOMAINS.join(", ")}`,
              });
            }
          } catch {
            return res.status(400).json({
              error: "Invalid API base URL",
              message: "The provided string is not a valid URL.",
            });
          }
        }
        await storage.setSystemConfig("xrel_api_base", v);
      }

      if (
        typeof body.xrelSceneReleases === "boolean" ||
        typeof body.xrelP2pReleases === "boolean"
      ) {
        const updates: Record<string, boolean> = {};
        if (typeof body.xrelSceneReleases === "boolean")
          updates.xrelSceneReleases = body.xrelSceneReleases;
        if (typeof body.xrelP2pReleases === "boolean")
          updates.xrelP2pReleases = body.xrelP2pReleases;
        await storage.updateUserSettings(userId, updates);
      }

      const apiBase =
        (await storage.getSystemConfig("xrel_api_base"))?.trim() ||
        process.env.XREL_API_BASE ||
        DEFAULT_XREL_BASE;
      const settings = await storage.getUserSettings(userId);
      return res.json({
        success: true,
        xrel: { apiBase },
        settings: settings
          ? {
              xrelSceneReleases: settings.xrelSceneReleases,
              xrelP2pReleases: settings.xrelP2pReleases,
            }
          : undefined,
      });
    } catch (error) {
      return next(error);
    }
  });

  // xREL.to API proxy (rate-limited on xREL side; base URL from app settings)
  app.get("/api/xrel/latest", async (req, res, next) => {
    try {
      const page = req.query.page ? parseInt(String(req.query.page), 10) : 1;
      const baseUrl =
        (await storage.getSystemConfig("xrel_api_base"))?.trim() ||
        process.env.XREL_API_BASE ||
        DEFAULT_XREL_BASE;

      // Use getLatestGames which handles pagination correctly across game-filtered results
      const result = await xrelClient.getLatestGames({
        page,
        perPage: 20,
        baseUrl,
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const userId = (req as any).user.id;
      const userGames = await storage.getUserGames(userId);
      const wantedGames = userGames.filter((g) => g.status === "wanted");

      // Mark releases that match a wanted game
      // ⚡ Bolt: Optimize matching for large collections by pre-processing wanted games
      // and using a Set for O(1) exact-match lookups.
      const wantedGamesLookup = wantedGames.map((g) => {
        const norm = normalizeTitle(g.title);
        return {
          game: g,
          normalized: norm,
          regex:
            norm.length >= 5
              ? new RegExp(`\\b${norm.replace(/[.*+?^${}()|[\\]/g, "\\$&")}\\b`, "i")
              : null,
          words: norm.split(" ").filter((w: string) => w.length > 2),
        };
      });
      // Map normalized title -> Game
      const gamesMap = new Map<string, Game>();
      wantedGamesLookup.forEach((gl) => gamesMap.set(gl.normalized, gl.game));

      // Collect potential titles for batch matching
      const candidatesToMatch = new Set<string>();

      const listWithMatches = result.list.map((rel) => {
        const relExtTitleNorm = rel.ext_info?.title ? normalizeTitle(rel.ext_info.title) : null;
        const relDirCleaned = cleanReleaseName(rel.dirname);
        const relDirNorm = normalizeTitle(relDirCleaned);

        let matchedGame: Game | undefined;

        // Fast path: Exact normalized match
        if (relExtTitleNorm && gamesMap.has(relExtTitleNorm)) {
          matchedGame = gamesMap.get(relExtTitleNorm);
        } else if (gamesMap.has(relDirNorm)) {
          matchedGame = gamesMap.get(relDirNorm);
        }

        if (!matchedGame) {
          // Slow path: Fuzzy matching (inclusion, word-based)
          const relDirLower = rel.dirname.toLowerCase().replace(/[._-]/g, " ");
          const relExtRegex =
            relExtTitleNorm && relExtTitleNorm.length >= 5
              ? new RegExp(`\\b${relExtTitleNorm.replace(/[.*+?^${}()|[\\]/g, "\\$&")}\\b`, "i")
              : null;

          const found = wantedGamesLookup.find((gl) => {
            if (relExtTitleNorm) {
              if (gl.regex && gl.regex.test(relExtTitleNorm)) return true;
              if (relExtRegex && relExtRegex.test(gl.normalized)) return true;
            }
            if (gl.regex && gl.regex.test(relDirNorm)) return true;
            if (gl.words.length > 0 && gl.words.every((word: string) => relDirLower.includes(word)))
              return true;
            return false;
          });
          matchedGame = found?.game;
        }

        // If still no match, prepare for IGDB search
        if (!matchedGame) {
          // User feedback: xREL title is often "Indie-Spiele", so rely on dirname
          const title = cleanReleaseName(rel.dirname);
          if (title.length > 2) {
            candidatesToMatch.add(title);
          }
        }

        return {
          ...rel,
          libraryStatus: matchedGame?.status,
          gameId: matchedGame?.id,
          // Keep isWanted for backward compatibility
          isWanted: matchedGame?.status === "wanted",
        };
      });

      // Batch search IGDB for unmatched titles
      const candidatesArray = Array.from(candidatesToMatch);
      // routesLogger.debug({ count: candidatesArray.length, candidates: candidatesArray }, "Batch searching IGDB");

      const igdbMatches = await igdbClient.batchSearchGames(candidatesArray);

      if (igdbMatches.size > 0) {
        routesLogger.debug(
          {
            count: igdbMatches.size,
            matches: Array.from(igdbMatches.entries()).map(([k, v]) => `${k} => ${v?.name}`),
          },
          "IGDB Matches found"
        );
      }

      // Attach IGDB match candidates to results
      const finallist = listWithMatches.map((item) => {
        if (item.libraryStatus) return item;

        const title = cleanReleaseName(item.dirname);
        const match = igdbMatches.get(title);

        if (match) {
          const formattedMatch = igdbClient.formatGameData(match);
          return {
            ...item,
            matchCandidate: formattedMatch,
          };
        }
        return item;
      });

      res.json({ ...result, list: finallist });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/xrel/search", async (req, res, next) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
      if (!q) {
        return res.status(400).json({ error: "Search query (q) required" });
      }
      const scene = req.query.scene !== "false" && req.query.scene !== "0";
      const p2p = req.query.p2p === "true" || req.query.p2p === "1";
      const limit = req.query.limit
        ? Math.min(100, Math.max(1, parseInt(String(req.query.limit), 10)))
        : 25;
      const baseUrl =
        (await storage.getSystemConfig("xrel_api_base"))?.trim() ||
        process.env.XREL_API_BASE ||
        DEFAULT_XREL_BASE;
      const list = await xrelClient.searchReleases(q, { scene, p2p, limit, baseUrl });
      return res.json({ results: list });
    } catch (error) {
      return next(error);
    }
  });

  // Known xREL crack status for a specific game in the user's collection --
  // which crack types (cracked, hypervisor bypass) have a matching release,
  // regardless of when. crackTypes is empty when xREL has no match yet.
  app.get(
    "/api/games/:id/xrel-status",
    sanitizeGameId,
    validateRequest,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        res.set("Cache-Control", "no-store");
        const { id } = req.params as { id: string };
        const userId = req.user!.id;
        const game = await resolveOwnedGame(id, userId, res);
        if (!game) return;

        const baseUrl =
          (await storage.getSystemConfig("xrel_api_base"))?.trim() ||
          process.env.XREL_API_BASE ||
          DEFAULT_XREL_BASE;

        const results = await xrelClient.searchReleases(game.title, {
          scene: true,
          p2p: true,
          limit: 25,
          baseUrl,
        });

        const matches = results.filter(
          (r) =>
            xrelClient.releaseMatchesGame(r.dirname, game.title) ||
            (r.ext_info?.title && xrelClient.titleMatches(r.ext_info.title, game.title))
        );

        const crackTypes = (["cracked", "hypervisor"] as const).filter((type) =>
          matches.some((r) => r.crackType === type)
        );

        const response: XrelGameStatus = { crackTypes };
        return res.json(response);
      } catch (error) {
        return next(error);
      }
    }
  );

  // Match and add game from name (Quick Add). Shares its search/filter/dedupe
  // logic with the integration API's POST /api/integration/games/request
  // (server/game-quick-add.ts) so the two entry points can't drift apart.
  app.post(
    "/api/games/match-and-add",
    sanitizeMatchAndAddTitle,
    validateRequest,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { title } = req.body;

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const userId = (req as any).user.id;

        const result = await quickAddGameByTitle(userId, title);

        switch (result.outcome) {
          case "not_found":
            return res.status(404).json({ error: "No game found on IGDB for this title" });
          case "duplicate":
            return res.status(409).json({ error: "Game already in collection", game: result.game });
          case "added":
            routesLogger.info(
              { userId, title: result.game.title, igdbId: result.game.igdbId },
              "Game quick-added from matching"
            );
            return res.status(201).json(result.game);
        }

        return;
      } catch (error) {
        return next(error);
      }
    }
  );

  // RSS Feeds Routes
  app.get("/api/rss/feeds", async (_req, res) => {
    try {
      const feeds = await storage.getAllRssFeeds();
      res.json(feeds);
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch RSS feeds");
      res.status(500).json({ error: "Failed to fetch RSS feeds" });
    }
  });

  app.post("/api/rss/feeds", async (req, res) => {
    try {
      const feedData = insertRssFeedSchema.parse(req.body);

      if (!(await isSafeUrl(feedData.url))) {
        return res.status(400).json({ error: "Invalid or unsafe URL" });
      }

      const feed = await storage.addRssFeed(feedData);
      // Trigger immediate refresh for new feed
      rssService.refreshFeed(feed).catch((err) => {
        routesLogger.error({ error: err }, "Initial RSS feed refresh failed");
      });
      return res.status(201).json(feed);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues });
      }
      // Fallback for when instanceof fails (e.g. different zod versions/contexts)
      if (
        error &&
        typeof error === "object" &&
        "name" in error &&
        (error as { name: string }).name === "ZodError" &&
        ("errors" in error || "issues" in error)
      ) {
        const zodErr = error as { errors?: unknown; issues?: unknown };
        return res.status(400).json({ error: zodErr.errors || zodErr.issues });
      }
      routesLogger.error({ error }, "Failed to add RSS feed");
      return res.status(500).json({ error: "Failed to add RSS feed" });
    }
  });

  app.put("/api/rss/feeds/:id", async (req, res) => {
    try {
      const updates = insertRssFeedSchema.partial().parse(req.body);

      if (updates.url && !(await isSafeUrl(updates.url))) {
        return res.status(400).json({ error: "Invalid or unsafe URL" });
      }

      const feed = await storage.updateRssFeed(req.params.id, stripUndefined(updates));
      if (!feed) {
        return res.status(404).json({ error: "Feed not found" });
      }
      return res.json(feed);
    } catch (error) {
      routesLogger.error({ error }, "Failed to update RSS feed");
      return res.status(500).json({ error: "Failed to update RSS feed" });
    }
  });

  app.delete("/api/rss/feeds/:id", async (req, res) => {
    try {
      const success = await storage.removeRssFeed(req.params.id);
      if (!success) {
        return res.status(404).json({ error: "Feed not found" });
      }
      return res.status(204).send();
    } catch (error) {
      routesLogger.error({ error }, "Failed to delete RSS feed");
      return res.status(500).json({ error: "Failed to delete RSS feed" });
    }
  });

  app.get("/api/rss/items", async (req, res) => {
    try {
      const limit = req.query.limit ? parseInt(String(req.query.limit)) : 100;
      const items = await storage.getAllRssFeedItems(limit);
      res.json(items);
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch RSS items");
      res.status(500).json({ error: "Failed to fetch RSS items" });
    }
  });

  app.post("/api/rss/refresh", async (_req, res) => {
    try {
      await rssService.refreshFeeds();
      res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "Failed to refresh RSS feeds");
      res.status(500).json({ error: "Failed to refresh RSS feeds" });
    }
  });

  app.post("/api/stats/discord-share", async (req, res) => {
    try {
      const webhookUrl = await storage.getSystemConfig("discord.webhookUrl");
      if (!webhookUrl) {
        return res.status(400).json({
          error: "Discord webhook not configured. Go to Settings → Services to set it up.",
        });
      }

      if (!isValidDiscordWebhook(webhookUrl)) {
        routesLogger.error(
          { webhookUrl },
          "Attempted to use an invalid Discord webhook URL for sharing."
        );
        return res.status(400).json({ error: "Invalid Discord webhook URL configured." });
      }

      const { image, message } = req.body as { image?: string; message?: string };
      if (!image) return res.status(400).json({ error: "No image data provided" });

      if (!/^data:image\/(png|jpeg|gif|webp);base64,/.test(image)) {
        return res
          .status(400)
          .json({ error: "Invalid image format. Only PNG, JPEG, GIF, and WebP are supported." });
      }

      const base64Data = image.split(",")[1];
      if (!base64Data) return res.status(400).json({ error: "Invalid image data" });

      const imageBuffer = Buffer.from(base64Data, "base64");
      const formData = new FormData();
      if (message) formData.append("content", message);
      formData.append("file", new Blob([imageBuffer], { type: "image/png" }), "questarr-stats.png");

      const discordRes = await safeFetch(webhookUrl, {
        method: "POST",
        body: formData,
        allowPrivate: false,
      });
      if (!discordRes.ok) {
        const errorText = await discordRes.text().catch(() => "Unknown Discord error");
        routesLogger.error(
          { status: discordRes.status, error: errorText },
          "Discord webhook request failed"
        );
        return res.status(502).json({ error: "Failed to post to Discord" });
      }

      return res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "Failed to share stats to Discord");
      return res.status(500).json({ error: "Failed to share stats to Discord" });
    }
  });

  // ── NexusMods settings ───────────────────────────────────────────────────────

  app.get("/api/settings/nexusmods", sensitiveEndpointLimiter, async (_req, res) => {
    try {
      const dbKey = await storage.getSystemConfig("nexusmods.apiKey");
      const configured = !!(dbKey && dbKey.length > 0) || nexusmodsClient.isConfigured();
      let source: "env" | "database" | undefined;
      if (dbKey && dbKey.length > 0) {
        source = "database";
      } else if (process.env.NEXUSMODS_API_KEY) {
        source = "env";
      }
      res.json({ configured, source });
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch NexusMods settings");
      res.status(500).json({ error: "Failed to fetch NexusMods settings" });
    }
  });

  app.post("/api/settings/nexusmods", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { apiKey } = req.body as { apiKey?: string };
      if (!apiKey || apiKey.trim().length === 0) {
        return res.status(400).json({ error: "API key is required" });
      }
      await storage.setSystemConfig("nexusmods.apiKey", apiKey.trim());
      nexusmodsClient.configure(apiKey.trim());
      routesLogger.info("NexusMods API key updated via settings");
      return res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "Failed to update NexusMods settings");
      return res.status(500).json({ error: "Failed to update NexusMods settings" });
    }
  });

  // ── TypeSafe (Jev) AI settings ────────────────────────────────────────────────

  app.get("/api/settings/typesafe", sensitiveEndpointLimiter, async (_req, res) => {
    try {
      const [dbUrl, dbKey, dbModel] = await Promise.all([
        storage.getSystemConfig(TYPESAFE_URL_CONFIG_KEY),
        storage.getSystemConfig(TYPESAFE_KEY_CONFIG_KEY),
        storage.getSystemConfig(TYPESAFE_MODEL_CONFIG_KEY),
      ]);
      const configured = !!(dbKey && dbKey.length > 0);
      res.json({
        configured,
        apiUrl: dbUrl && dbUrl.length > 0 ? dbUrl : undefined,
        model: dbModel && dbModel.length > 0 ? dbModel : undefined,
      });
    } catch (error) {
      routesLogger.error({ error }, "Failed to fetch TypeSafe settings");
      res.status(500).json({ error: "Failed to fetch TypeSafe settings" });
    }
  });

  app.post("/api/settings/typesafe", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { apiUrl, apiKey, model } = req.body as {
        apiUrl?: unknown;
        apiKey?: unknown;
        model?: unknown;
      };
      // apiKey is optional on an update: omitting it (e.g. to change only the URL or model)
      // reuses the already-stored encrypted key rather than forcing it to be re-entered.
      if (apiKey !== undefined && typeof apiKey !== "string") {
        return res.status(400).json({ error: "Invalid API key" });
      }
      if (apiUrl !== undefined && typeof apiUrl !== "string") {
        return res.status(400).json({ error: "Invalid API URL" });
      }
      if (model !== undefined && typeof model !== "string") {
        return res.status(400).json({ error: "Invalid model" });
      }

      const trimmedUrl = apiUrl?.trim() ?? "";
      if (trimmedUrl) {
        // TypeSafeClient always calls safeFetch with requireHttps -- reject anything that
        // would fail that check at save time rather than let every analysis call fail later.
        let parsed: URL;
        try {
          parsed = new URL(trimmedUrl);
        } catch {
          return res.status(400).json({ error: "Invalid or unsafe URL" });
        }
        if (parsed.protocol !== "https:" || !(await isSafeUrl(trimmedUrl))) {
          return res.status(400).json({ error: "API URL must be a safe HTTPS URL" });
        }
      }

      const resolvedKey = await resolveTypesafeApiKey(apiKey?.trim() ?? "");
      if (!resolvedKey) {
        return res.status(400).json({ error: "API key is required" });
      }

      const trimmedModel = model?.trim() ?? "";
      await storage.setSystemConfigBatch([
        { key: TYPESAFE_URL_CONFIG_KEY, value: trimmedUrl },
        { key: TYPESAFE_KEY_CONFIG_KEY, value: resolvedKey.encryptedKey },
        { key: TYPESAFE_MODEL_CONFIG_KEY, value: trimmedModel },
      ]);
      if (resolvedKey.trimmedNewKey) {
        typesafeClient.configure(
          trimmedUrl || null,
          resolvedKey.trimmedNewKey,
          trimmedModel || null
        );
      } else {
        // Reusing the stored key -- invalidate the in-memory cache so the next call reloads
        // and decrypts it (and picks up the new URL/model) from storage instead of retaining
        // stale values from before this save.
        typesafeClient.invalidate();
      }
      routesLogger.info("TypeSafe API settings updated");
      return res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "Failed to update TypeSafe settings");
      return res.status(500).json({ error: "Failed to update TypeSafe settings" });
    }
  });

  app.delete("/api/settings/typesafe", sensitiveEndpointLimiter, async (_req, res) => {
    try {
      await storage.setSystemConfigBatch([
        { key: TYPESAFE_URL_CONFIG_KEY, value: "" },
        { key: TYPESAFE_KEY_CONFIG_KEY, value: "" },
        { key: TYPESAFE_MODEL_CONFIG_KEY, value: "" },
      ]);
      typesafeClient.configure(null, null, null);
      routesLogger.info("TypeSafe API settings cleared");
      return res.json({ success: true });
    } catch (error) {
      routesLogger.error({ error }, "Failed to clear TypeSafe settings");
      return res.status(500).json({ error: "Failed to clear TypeSafe settings" });
    }
  });

  // ── NexusMods game lookup ─────────────────────────────────────────────────────

  app.get(
    "/api/nexusmods/game-domain",
    sanitizeNexusModsGameDomainQuery,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const title = (req.query.title as string).trim();
        if (!nexusmodsClient.isConfigured()) {
          return res.json({ configured: false, domain: null });
        }
        const domain = await nexusmodsClient.findGameDomain(title);
        return res.json({ configured: true, domain });
      } catch (error) {
        routesLogger.error({ error }, "Failed to look up NexusMods game domain");
        return res.status(500).json({ error: "Failed to look up NexusMods game domain" });
      }
    }
  );

  app.get(
    "/api/nexusmods/trending-mods",
    sanitizeNexusModsTrendingModsQuery,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const domain = (req.query.domain as string).trim();
        const limit = req.query.limit ? Number(req.query.limit) : 10;
        const mods = await nexusmodsClient.getTrendingMods(domain, limit);
        res.json(mods);
      } catch (error) {
        routesLogger.error({ error }, "Failed to fetch NexusMods trending mods");
        res.status(500).json({ error: "Failed to fetch NexusMods trending mods" });
      }
    }
  );

  // Unknown API paths must not fall through to the SPA catch-all, which would
  // answer them with index.html and a 200 that clients then fail to parse.
  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found" });
  });

  // Reverse-proxy subdirectory support: when QUESTARR_BASE_PATH is set
  // (e.g. "/Questarr"), mount the whole app under that prefix so it can be
  // served from https://host/Questarr/ without the reverse proxy needing to
  // rewrite the path. Health checks stay reachable at the unprefixed
  // /api/health too, since Docker/orchestrator healthchecks hit the
  // container directly rather than through the proxy.
  const basePath = appConfig.server.basePath;
  let rootApp: Express = app;
  if (basePath) {
    rootApp = express();
    rootApp.use(basePath, app);
    rootApp.get("/api/health", (_req, res) => {
      res.status(200).json({ status: "ok" });
    });
    rootApp.get("/", (_req, res) => {
      res.redirect(302, `${basePath}/`);
    });
  }

  const httpServer = createServer(rootApp);
  return httpServer;
}
