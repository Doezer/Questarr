import { randomUUID } from "node:crypto";
import { guardedIndexerSearch } from "./search-guard.js";
import { isSameProwlarrUrl } from "../shared/prowlarr-url.js";
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import { body, param } from "express-validator";
import { createServer, type Server } from "http";
import { storage, type IStorage } from "./storage.js";
import { stripUndefined } from "./object-utils.js";
import { normalizeDownloadHash, normalizeTrackedKey } from "./download-hash.js";
import { igdbClient } from "./igdb.js";
import type { IGDBGame, IGDBFranchiseGroup } from "./igdb.js";
import { pingDatabase } from "./db.js";
import {
  insertGameSchema,
  insertGameDownloadSchema,
  updateGameStatusSchema,
  updateGameHiddenSchema,
  updateGameUserRatingSchema,
  updateGameFinishBySchema,
  updateGameInstalledVersionSchema,
  updateGameTargetPlatformSchema,
  indexerProtocolProblem,
  insertIndexerSchema,
  insertDownloaderSchema,
  insertNotificationSchema,
  updateUserSettingsSchema,
  updatePasswordSchema,
  passwordPolicySchema,
  insertRssFeedSchema,
  insertReleaseBlacklistSchema,
  insertGameFileSchema,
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
import {
  isLinkOnlyDownloader,
  isTorBoxUsenetId,
  isUsenetDownloaderType,
} from "../shared/downloader-types.js";
import { parseJsonObject } from "../shared/json-object-utils.js";
import { torznabClient } from "./torznab.js";
import { newznabClient, type NewznabResult } from "./newznab.js";
import { catalogMatchesCategories, hydraClient } from "./hydra.js";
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
import { getLogFilePath } from "./log-path.js";
import { getPendingReport, sendPendingReport } from "./error-telemetry.js";
import { buildDiagnosticsSnapshot, formatDiagnosticsBlock } from "./diagnostics.js";
import { scanBudgets } from "./scan-limits.js";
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
import { prowlarrClient } from "./prowlarr.js";
import { ProwlarrRequestError } from "./prowlarr-errors.js";
import {
  loadProwlarrSyncSettings,
  saveProwlarrSyncSettings,
  revokeProwlarrHttpOptIn,
} from "./prowlarr-settings.js";
import {
  isSafeUrl,
  describeUnsafeUrl,
  safeFetch,
  resolveSafeAddress,
  normalizeHostname,
} from "./ssrf.js";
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
} from "../shared/title-utils.js";
import { categorizeDownload, type DownloadCategory } from "../shared/download-categorizer.js";
import { SUPPORT_WORKER_ORIGIN } from "../shared/support-config.js";
import type { XrelGameStatus } from "../shared/xrel-types.js";
import { ZipArchive } from "archiver";
import helmet from "helmet";
import { steamRoutes } from "./steam-routes.js";
import { wishlistRoutes } from "./wishlist-routes.js";
import { steamLibraryRoutes } from "./steam-library-routes.js";
import { itchLibraryRoutes } from "./itch-library-routes.js";
import { gogLibraryRoutes } from "./gog-library-routes.js";
import { steamPlaytimeRoutes } from "./steam-playtime-routes.js";
import { steamAchievementsRoutes } from "./steam-achievements-routes.js";
import { retroAchievementsRoutes } from "./retroachievements-routes.js";
import { psnRoutes } from "./psn-routes.js";
import { xboxRoutes } from "./xbox-routes.js";
import { gogRoutes } from "./gog-routes.js";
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
import { gameManualRoutes } from "./game-manual-routes.js";
import { gameBookletRoutes } from "./game-booklet-routes.js";
import { withGameMediaLock } from "./game-media-lock.js";
import { soundtrackRoutes } from "./soundtrack-routes.js";
import { radioRoutes } from "./radio-routes.js";
import { musicServerRoutes } from "./music-server-routes.js";
import { spotifyRoutes } from "./spotify-routes.js";
import { youtubeRoutes } from "./youtube-routes.js";
import { linuxCompatRoutes } from "./linux-compat-routes.js";
import { systemRequirementsRoutes } from "./system-requirements-routes.js";
import { playSessionRoutes } from "./play-session-routes.js";
import { backlogRoutes } from "./backlog-routes.js";
import { questRoutes } from "./quest-routes.js";
import { default as tagRoutes } from "./tag-routes.js";
import { default as hardwareProfileRoutes } from "./hardware-profile-routes.js";
import { default as plannedSessionRoutes } from "./planned-session-routes.js";
import {
  getContentFilterFlags,
  isContentFiltered,
  excludeFilteredContent,
} from "./content-filter.js";
import { normalizeInitialReleaseStatus } from "./game-status.js";
import { quickAddGameByTitle } from "./game-quick-add.js";
import { importRouter } from "./routes/import.js";
import { rommRouter } from "./routes/romm.js";
import { retromRouter } from "./routes/retrom.js";
import { mediaServersRouter } from "./routes/media-servers.js";
import { gaseousRouter } from "./routes/gaseous.js";
import { gameVaultRouter } from "./routes/gamevault.js";
import { lanCommanderRouter } from "./routes/lancommander.js";
import {
  PlatformRelocationError,
  previewPlatformRelocation,
  changeGameTargetPlatform,
} from "./platform-relocation.js";
import { importTasksRouter } from "./routes/import-tasks.js";
import { systemRouter } from "./routes/system.js";
import { setupChecksRouter } from "./routes/setup-checks.js";
import { setupWizardRouter, SETUP_WIZARD_KEY } from "./routes/setup-wizard.js";
import { backupsRouter } from "./routes/backups.js";
import { activityRouter } from "./routes/activity.js";
import { realDebridRouter } from "./routes/realdebrid.js";
import { ddlRouter } from "./routes/ddl.js";
import {
  listExternalGames,
  previewLibraryTransfer,
  transferExternalGame,
  LibraryTransferError,
  type LibraryTransferMode,
} from "./library-transfer.js";
import {
  probeRootFolder,
  isWithinDeletableRootFolder,
  isStrictlyInside,
  deletionStaysInRoot,
} from "./root-folders.js";
import {
  scanRootFolderById,
  rescanRootFolderById,
  scanAllEnabledRootFolders,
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
import { integrityRouter } from "./routes/integrity.js";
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
/**
 * Checks the certificate/key pair that is about to be saved when SSL is being enabled.
 *
 * `newCertPath` / `newKeyPath` are the canonical (root-contained) paths supplied in the request;
 * when one is missing the currently saved path is used instead (it was already root-contained
 * when it was saved). Returns the HTTP error to send, or null when the pair is valid.
 */
async function validateSslCertificatePair(
  newCertPath: string | undefined,
  newKeyPath: string | undefined
): Promise<{ status: number; error: string } | null> {
  let effectiveCert = newCertPath;
  let effectiveKey = newKeyPath;
  if (!newCertPath || !newKeyPath) {
    // Paths missing from the body are looked up in the current config.
    const current = configLoader.getSslConfig();
    effectiveCert = newCertPath || current.certPath;
    effectiveKey = newKeyPath || current.keyPath;
    if (!effectiveCert || !effectiveKey) {
      return { status: 400, error: "Certificate and key paths are required to enable SSL" };
    }
  }

  const { validateCertFiles } = await import("./ssl.js");
  const { valid, error } = await validateCertFiles(effectiveCert as string, effectiveKey as string);
  return valid ? null : { status: 400, error: `Invalid SSL configuration: ${error}` };
}

/**
 * Validates a user-supplied xREL API base URL: shape, SSRF safety, then the domain allow-list.
 * Returns the 400 response body, or null when the URL is acceptable.
 */
async function validateXrelApiBase(
  url: string
): Promise<{ error: string; message: string } | null> {
  if (!/^https?:\/\/[^\s]+$/i.test(url)) {
    return {
      error: "Invalid API base URL",
      message: "Must be a valid URL (e.g. https://xrel-api.nfos.to or https://api.xrel.to)",
    };
  }

  if (!(await isSafeUrl(url))) {
    return {
      error: "Unsafe API base URL",
      message: "The provided URL is not allowed for security reasons.",
    };
  }

  try {
    const parsed = new URL(url);
    if (!ALLOWED_XREL_DOMAINS.includes(parsed.hostname)) {
      return {
        error: "Unauthorized xREL API domain",
        message: `The provided domain is not in the allowed list: ${ALLOWED_XREL_DOMAINS.join(", ")}`,
      };
    }
  } catch {
    return {
      error: "Invalid API base URL",
      message: "The provided string is not a valid URL.",
    };
  }
  return null;
}

/**
 * Validates the optional IGDB credentials supplied during initial setup.
 *
 * Rejecting them after the account exists would leave the caller stuck (setup can't be re-run
 * once a user exists), so an incomplete pair, a non-string value, or a malformed id/secret --
 * all of which saveIgdbCredentialsIfProvided would otherwise silently discard -- must fail fast.
 * Returns the error body to send with a 400, or null when the credentials are absent or valid.
 */
function validateSetupIgdbCredentials(
  igdbClientId: unknown,
  igdbClientSecret: unknown
): { error: string } | null {
  const idSupplied = igdbClientId !== undefined && igdbClientId !== null;
  const secretSupplied = igdbClientSecret !== undefined && igdbClientSecret !== null;
  if (
    (idSupplied && typeof igdbClientId !== "string") ||
    (secretSupplied && typeof igdbClientSecret !== "string")
  ) {
    return { error: "IGDB Client ID and Client Secret must be strings" };
  }

  const trimmedId = typeof igdbClientId === "string" ? igdbClientId.trim() : "";
  const trimmedSecret = typeof igdbClientSecret === "string" ? igdbClientSecret.trim() : "";
  const hasId = trimmedId.length > 0;
  const hasSecret = trimmedSecret.length > 0;

  if (hasId !== hasSecret) {
    return { error: "Both IGDB Client ID and Client Secret are required together" };
  }
  return hasId ? validateIgdbCredentialFormat(trimmedId, trimmedSecret) : null;
}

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

type ManualSearchScoring = Awaited<ReturnType<typeof scoreManualSearchResults>>;

/**
 * Update the game's "has results" flag. Only called for canonical game-title searches, so
 * partial or custom queries in the download dialog don't flip the badge from a transient, narrow
 * result set. Runs async to avoid blocking the response. Same rule as the auto-search badge: an
 * accepted release whose title matches, even when its group suffix is not a known one.
 */
function updateSearchResultsBadge(
  ownGame: NonNullable<Awaited<ReturnType<typeof storage.getGame>>>,
  accountPlatform: string | null,
  scoredItems: ManualSearchScoring["items"],
  scoringConfig: ManualSearchScoring["config"]
): void {
  // the game's own target platform wins over the account default, as in the scoring above
  const preferredPlatform = resolveGamePlatformPreference(ownGame, accountPlatform);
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

/** The trimmed string, or undefined when the value is not a string or is blank. */
function nonBlankString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * What a manual search needs from the account: the global release-name blacklist (case-insensitive
 * substring match, applied to every search regardless of gameId, so resolved up front) and, for the
 * caller's own game, the game's own blacklist. The game's own blacklist keeps its releases in the
 * list: the trust verdict marks them risky instead of hiding them.
 */
async function loadManualSearchContext(
  user: Request["user"],
  gameId: string | undefined,
  items: SearchItem[]
) {
  let ownGame: Awaited<ReturnType<typeof storage.getGame>> = undefined;
  let gameBlacklist = new Set<string>();
  if (!user) {
    return {
      filteredItems: items,
      userSettings: undefined as Awaited<ReturnType<typeof storage.getUserSettings>> | undefined,
      ownGame,
      gameBlacklist,
    };
  }
  const userSettings = await storage.getUserSettings(user.id);
  const blacklistTerms = parseJsonStringArray(userSettings?.releaseNameBlacklist);
  const filteredItems = filterByReleaseNameBlacklist(items, blacklistTerms);
  if (gameId) {
    const game = await storage.getGame(gameId);
    if (game && game.userId === user.id) {
      gameBlacklist = await storage.getReleaseBlacklistSet(gameId);
      ownGame = game;
    }
  }
  return { filteredItems, userSettings, ownGame, gameBlacklist };
}

/** The single path string of a query value, "." when absent; undefined for anything else. */
function singleQueryPath(raw: unknown): string | undefined {
  if (raw == null) return ".";
  if (typeof raw === "string") return raw;
  // Use the first provided value if multiple are supplied
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0];
  return undefined;
}

/** Whether a directory entry is a directory, following symbolic links. */
async function direntIsDirectory(entry: fs.Dirent, fullPath: string): Promise<boolean> {
  if (!entry.isSymbolicLink()) return entry.isDirectory();
  try {
    return (await fs.promises.stat(fullPath)).isDirectory();
  } catch {
    return false; // Broken link or permission denied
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
    const requestedTitle = nonBlankString(req.query.title);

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

    const gameId = req.query.gameId as string | undefined;
    const { filteredItems, userSettings, ownGame, gameBlacklist } = await loadManualSearchContext(
      req.user,
      gameId,
      items
    );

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

    if (ownGame && normalizeTitle(query.trim()) === normalizeTitle(ownGame.title)) {
      updateSearchResultsBadge(
        ownGame,
        userSettings?.preferredPlatform ?? null,
        scoredItems,
        scoringConfig
      );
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

/** The client that tests an indexer and lists its categories, by protocol. */
function indexerClientFor(protocol: string): {
  testConnection(indexer: Indexer): Promise<{ success: boolean; message: string }>;
  getCategories(indexer: Indexer): Promise<{ id: string; name: string }[]>;
} {
  if (protocol === "hydra") return hydraClient;
  return isUsenetProtocol(protocol) ? newznabClient : torznabClient;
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

/**
 * Optional `?platform=` filter of the Discover rows. Only names in IGDB's (24h cached) platform
 * catalog are accepted, so callers cannot grow the shared IGDB response cache with arbitrary
 * keys. Returns `{ platform: undefined }` without the param and `{ invalid: true }` for an
 * unknown name.
 */
async function platformQueryParam(
  value: unknown
): Promise<{ platform?: string; invalid?: boolean }> {
  if (value === undefined || value === "") return {};
  if (typeof value !== "string" || value.length > 100) return { invalid: true };
  const known = await igdbClient.getPlatforms();
  return known.some((p) => p.name === value) ? { platform: value } : { invalid: true };
}

/** Registers a simple `?limit=` IGDB list endpoint (popular/recent/upcoming), adult-filtered and privately cached. */
function registerIgdbListRoute(
  app: Express,
  path: string,
  errorLabel: string,
  fetchGames: (fetchLimit: number, platform?: string) => Promise<IGDBGame[]>
) {
  app.get(path, igdbRateLimiter, async (req, res) => {
    try {
      const { limit } = req.query;
      const parsed = typeof limit === "string" ? parseInt(limit, 10) : NaN;
      const limitNum = Number.isNaN(parsed) || parsed < 1 ? 20 : Math.min(parsed, 100);

      const { platform, invalid } = await platformQueryParam(req.query.platform);
      if (invalid) return res.status(400).json({ error: "Invalid platform parameter" });

      const formattedGames = await fetchFilteredIgdbGames(req.user!.id, limitNum, (fetchLimit) =>
        fetchGames(fetchLimit, platform)
      );

      res.set("Cache-Control", CC_IGDB_GAME_LIST_PRIVATE);
      return res.json(formattedGames);
    } catch (error) {
      routesLogger.error({ error }, `error fetching ${errorLabel}`);
      return res.status(500).json({ error: `Failed to fetch ${errorLabel}` });
    }
  });
}

/** Formats IGDB game groups for the client and drops what the user's content filters hide. */
async function visibleGameGroups(userId: string, groups: IGDBFranchiseGroup[]) {
  const filterFlags = await getContentFilterFlags(userId);
  return groups
    .map((group) => ({
      name: group.name,
      games: group.games
        .map((g) => igdbClient.formatGameData(g))
        .filter(
          (g) =>
            !isContentFiltered(
              g as { isAdultContent?: boolean; isAgeRestricted?: boolean },
              filterFlags
            )
        ),
    }))
    .filter((group) => group.games.length > 0);
}

/** Registers a `:param`-scoped, `limit`/`offset`-paginated IGDB list endpoint (genre/platform), adult-filtered and privately cached. */
function registerIgdbParamListRoute(
  app: Express,
  path: string,
  paramName: string,
  errorLabel: string,
  fetchGames: (
    paramValue: string,
    fetchLimit: number,
    offset: number,
    platform?: string
  ) => Promise<IGDBGame[]>,
  cacheControl: string = CC_IGDB_GAME_LIST_PRIVATE,
  /** Whether this route honours the Discover `?platform=` filter (validated when it does). */
  supportsPlatform: boolean = false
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

      const { platform, invalid } = supportsPlatform
        ? await platformQueryParam(req.query.platform)
        : { platform: undefined, invalid: false };
      if (invalid) return res.status(400).json({ error: "Invalid platform parameter" });

      const formattedGames = await fetchFilteredIgdbGames(req.user!.id, limit, (fetchLimit) =>
        fetchGames(paramValue, fetchLimit, offset, platform)
      );

      res.set("Cache-Control", cacheControl);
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
async function testVirusTotalProvider(res: Response) {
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

async function testClamAvProvider(res: Response) {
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

type RootFolderPathCheck =
  | { probe: Awaited<ReturnType<typeof probeRootFolder>> }
  | { failure: { status: number; body: Record<string, string> } };

/** Checks that a new root folder path is free and readable; re-probes on every path change so
 * stale health from the old path is never carried over onto the new one. */
async function checkRootFolderPathChange(
  id: string,
  newPath: string
): Promise<RootFolderPathCheck> {
  const clash = await storage.getRootFolderByPath(newPath);
  if (clash && clash.id !== id) {
    return {
      failure: { status: 409, body: { error: "Another root folder already uses this path" } },
    };
  }
  const probe = await probeRootFolder(newPath);
  if (!probe.accessible) {
    return {
      failure: {
        status: 400,
        body: {
          error: "Path is not accessible",
          details: probe.error ?? "Path must exist and be a readable directory",
        },
      },
    };
  }
  return { probe };
}

/** A root folder is rescanned when it is switched on or pointed at a new path. */
function shouldRescanRootFolder(
  before: { enabled: boolean; path: string },
  after: { enabled: boolean; path: string }
): boolean {
  return after.enabled && (!before.enabled || after.path !== before.path);
}

/**
 * Lists library entries that no game owns. A folder directly under the root is a container
 * (usually the platform folder) only when it holds a tracked game, otherwise it is reported; inside a container an entry is skipped when a game owns it,
 * scanned further when it only holds tracked games ("{Platform}/{Year}/{Title}"), and reported
 * otherwise.
 */
async function findOrphanedLibraryPaths(
  resolvedRoot: string,
  knownPaths: Set<string>
): Promise<Array<{ path: string }>> {
  const orphaned: Array<{ path: string }> = [];
  const known = [...knownPaths];
  const holdsKnownGame = (dir: string) => known.some((p) => p.startsWith(dir + path.sep));

  const scan = async (container: string, levelsLeft: number) => {
    try {
      const children = await fsExtra.readdir(container, { withFileTypes: true });
      for (const child of children) {
        const childPath = path.resolve(path.join(container, child.name));
        if (knownPaths.has(childPath)) continue;
        if (child.isDirectory() && holdsKnownGame(childPath)) {
          // Too deep to look inside: it still holds a tracked game, so it is not an orphan.
          if (levelsLeft > 0) await scan(childPath, levelsLeft - 1);
        } else {
          orphaned.push({ path: childPath });
        }
      }
    } catch (dirError) {
      routesLogger.warn(
        { dirError, container },
        "failed to read library folder during health check"
      );
    }
  };

  let rootDirs: string[] = [];
  try {
    rootDirs = (await fsExtra.readdir(resolvedRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (dirError) {
    routesLogger.warn(
      { dirError, resolvedRoot },
      "failed to read library root during health check"
    );
  }

  for (const rootDir of rootDirs) {
    const rootDirPath = path.resolve(path.join(resolvedRoot, rootDir));
    // A pattern without {Platform}/ puts game folders straight under the root, so a root folder
    // is only a container when it holds a tracked game; otherwise it is an orphan itself.
    if (knownPaths.has(rootDirPath)) continue;
    if (holdsKnownGame(rootDirPath)) {
      await scan(rootDirPath, 3);
      continue;
    }
    // Leftover empty folders (e.g. an emptied platform folder) are not orphaned games.
    const entries = await fsExtra.readdir(rootDirPath).catch((dirError) => {
      routesLogger.warn(
        { dirError, rootDirPath },
        "failed to read library folder during health check"
      );
      return [] as string[];
    });
    if (entries.length > 0) orphaned.push({ path: rootDirPath });
  }
  return orphaned;
}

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
  // sdk.scdn.co serves Spotify's Web Playback SDK, loaded only once an account is connected.
  const scriptSrc = ["'self'", "https://sdk.scdn.co"];
  const connectSrc = [
    "'self'",
    "https://raw.githubusercontent.com",
    "https://api.github.com",
    SUPPORT_WORKER_ORIGIN,
    "https://api.spotify.com",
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
            // Spotify album art, shown with Spotify playback as its terms require
            "https://i.scdn.co",
          ],
          "connect-src": connectSrc,
          // IGDB trailers play in a privacy-enhanced YouTube embed (loaded only on click)
          "frame-src": ["'self'", "https://www.youtube-nocookie.com", "https://sdk.scdn.co"],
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
  app.use(wishlistRoutes);
  app.use(steamLibraryRoutes);
  app.use(itchLibraryRoutes);
  app.use(gogLibraryRoutes);
  app.use(steamPlaytimeRoutes);
  app.use(steamAchievementsRoutes);
  app.use(retroAchievementsRoutes);
  app.use(psnRoutes);
  app.use(xboxRoutes);
  app.use(gogRoutes);
  app.use(playniteSyncRoutes);
  app.use(releaseScoringRoutes);
  app.use(classificationCandidatesRoutes);
  app.use(classificationSettingsRoutes);
  app.use(gameJournalRoutes);
  app.use(gameManualRoutes);
  app.use(gameBookletRoutes);
  app.use(soundtrackRoutes);
  app.use(radioRoutes);
  app.use(musicServerRoutes);
  app.use(spotifyRoutes);
  app.use(youtubeRoutes);
  app.use(linuxCompatRoutes);
  app.use(systemRequirementsRoutes);
  app.use(playSessionRoutes);
  app.use(backlogRoutes);
  app.use(questRoutes);
  app.use(collectionRoutes);
  app.use(tagRoutes);
  app.use(hardwareProfileRoutes);
  app.use(plannedSessionRoutes);

  // ── Server logs ──────────────────────────────────────────────────────────────

  app.get("/api/logs", authenticateToken, async (req, res) => {
    try {
      const rawLimit =
        typeof req.query.limit === "string" ? Number.parseInt(req.query.limit, 10) : 1000;
      const limit = Number.isNaN(rawLimit) || rawLimit < 1 ? 1000 : Math.min(rawLimit, 5000);

      const logPath = getLogFilePath();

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
      const logPath = getLogFilePath();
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

      // Validate IGDB credential format before creating the user account (see
      // validateSetupIgdbCredentials): a bad format must fail fast, before anything is persisted.
      const igdbError = validateSetupIgdbCredentials(igdbClientId, igdbClientSecret);
      if (igdbError) {
        return res.status(400).json(igdbError);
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
      return res.json({
        token,
        user: { id: user.id, username: user.username, steamId64: user.steamId64 },
      });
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
    return res.json({
      token,
      user: { id: user.id, username: user.username, steamId64: user.steamId64 },
    });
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
      const resolvedCertPath = certPath
        ? await resolveCanonicalWithinFileBrowserRoot(certPath)
        : certPath;
      if (certPath && !resolvedCertPath) {
        return res.status(403).json({ error: "Access to cert path is not allowed" });
      }
      const resolvedKeyPath = keyPath
        ? await resolveCanonicalWithinFileBrowserRoot(keyPath)
        : keyPath;
      if (keyPath && !resolvedKeyPath) {
        return res.status(403).json({ error: "Access to key path is not allowed" });
      }

      if (enabled) {
        const sslError = await validateSslCertificatePair(
          certPath ? resolvedCertPath : undefined,
          keyPath ? resolvedKeyPath : undefined
        );
        if (sslError) {
          return res.status(sslError.status).json({ error: sslError.error });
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
        const queryPath = singleQueryPath(rawPath);
        if (queryPath === undefined) {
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
            const isDirectory = await direntIsDirectory(entry, fullPath);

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
  app.use("/api/settings/retrom", retromRouter);
  app.use("/api/settings/media-servers", mediaServersRouter);
  app.use("/api/settings/gaseous", gaseousRouter);
  app.use("/api/settings/gamevault", gameVaultRouter);
  app.use("/api/settings/lancommander", lanCommanderRouter);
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
  app.use("/api/integrity", integrityRouter);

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
          return res
            .status(400)
            .json({ error: `Invalid or unsafe URL: ${describeUnsafeUrl(url)}` });
        }

        let indexers;
        try {
          indexers = await prowlarrClient.getIndexers(url, apiKey, {
            allowInsecureLan,
            priority,
            categories,
          });
        } catch (error) {
          // A rejected key or an unreachable Prowlarr is the user's setup, not a crash of
          // ours: answer it here so it neither reads as a 500 nor reaches error telemetry.
          if (error instanceof ProwlarrRequestError) {
            routesLogger.warn({ status: error.status }, "Prowlarr refused the indexer sync");
            return res.status(error.isAuthFailure ? 400 : 502).json({ error: error.userMessage });
          }
          throw error;
        }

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
        const { relocateFiles, ...target } = updateGameTargetPlatformSchema.parse(req.body);

        if (!(await resolveOwnedGame(id, userId, res))) return;

        const { game: updatedGame, relocatedTo } = await changeGameTargetPlatform(
          id,
          userId,
          target,
          relocateFiles === true
        );

        return res.json({ ...updatedGame, relocatedTo });
      } catch (error) {
        if (error instanceof PlatformRelocationError) {
          return res.status(error.status).json({ error: error.message });
        }
        if (error instanceof z.ZodError) {
          return respondWithZodError(res, error, "Invalid target platform data");
        }
        routesLogger.error({ error }, "error updating game target platform");
        return res.status(500).json({ error: "Failed to update target platform" });
      }
    }
  );

  // What moving the game's files to another platform would do, without doing it.
  app.get(
    "/api/games/:id/platform-relocation",
    sanitizeGameId,
    validateRequest,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params as { id: string };
        const userId = req.user!.id;
        const raw = req.query.targetPlatformId;
        const targetPlatformId = raw === undefined || raw === "" ? null : Number(raw);
        if (targetPlatformId !== null && !Number.isInteger(targetPlatformId)) {
          return res.status(400).json({ error: "Invalid target platform" });
        }
        const game = await resolveOwnedGame(id, userId, res);
        if (!game) return;
        const proposal = await previewPlatformRelocation(game, userId, targetPlatformId);
        return res.json({
          proposal: proposal && {
            currentFolder: proposal.currentFolder,
            newFolder: proposal.newFolder,
            destinationExists: proposal.destinationExists,
          },
        });
      } catch (error) {
        routesLogger.error({ error }, "error previewing platform relocation");
        return res.status(500).json({ error: "Failed to preview the move" });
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
    igdbUrl: z.string().optional(),
  });

  /** Writes a batch of metadata updates; true when it succeeded (or was empty). */
  const applyMetadataBatch = async (updates: { id: string; data: Partial<Game> }[]) => {
    if (updates.length === 0) return true;
    try {
      await storage.updateGamesBatch(updates);
      return true;
    } catch (error) {
      routesLogger.error({ error }, "failed to execute batch update");
      return false;
    }
  };

  /** The metadata fields a refresh copies from IGDB onto a library game. */
  const metadataRefreshData = (
    igdbGame: Parameters<typeof igdbClient.formatGameData>[0]
  ): Partial<Game> => {
    const updatedData = igdbClient.formatGameData(igdbGame);
    return {
      publishers: updatedData.publishers as string[],
      developers: updatedData.developers as string[],
      summary: updatedData.summary as string,
      rating: updatedData.rating as number | null,
      genres: updatedData.genres as string[],
      themes: updatedData.themes as string[],
      gameModes: updatedData.gameModes as string[],
      // An empty list means IGDB has no supported rating: keep what is stored, as the
      // scheduled Game updates task does, so the two refresh paths cannot fight.
      ...((updatedData.ageRatings as string[] | undefined)?.length
        ? { ageRatings: updatedData.ageRatings as string[] }
        : {}),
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
    };
  };

  /** Builds the metadata updates for a chunk of games; `failed` counts games that threw. */
  const prepareMetadataUpdates = (
    chunk: Game[],
    igdbGameMap: Map<number, Parameters<typeof igdbClient.formatGameData>[0]>
  ) => {
    const updates: { id: string; data: Partial<Game> }[] = [];
    let failed = 0;
    for (const game of chunk) {
      if (!game.igdbId) continue;
      try {
        const igdbGame = igdbGameMap.get(game.igdbId);
        if (igdbGame) updates.push({ id: game.id, data: metadataRefreshData(igdbGame) });
      } catch (error) {
        routesLogger.error(
          { gameId: game.id, error },
          "failed to prepare metadata update for game"
        );
        failed++;
      }
    }
    return { updates, failed };
  };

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
        const { updates, failed } = prepareMetadataUpdates(chunk, igdbGameMap);
        errorCount += failed;

        if (await applyMetadataBatch(updates)) {
          updatedCount += updates.length;
        } else {
          errorCount += updates.length;
        }
      }

      routesLogger.info({ userId, updatedCount, errorCount }, "metadata refresh completed");

      // One signal for this user's other open tabs: the handler refetches every game query.
      if (updatedCount > 0) {
        (await import("./socket.js")).notifyUser("gameUpdated", "metadata-refresh", userId);
      }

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

  // Check library health: drifted libraryPaths and orphaned folders on disk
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
      const orphaned = (await fsExtra.pathExists(resolvedRoot))
        ? await findOrphanedLibraryPaths(resolvedRoot, knownPaths)
        : [];

      res.json({ drifted, orphaned, libraryRoot: resolvedRoot });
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
          shouldRescanRootFolder(before, folder);

        if (updates.path) {
          // Same canonicalization as the create route — resolve before the
          // uniqueness check and probe so equivalent paths can't collide.
          // nosemgrep: javascript.express.security.audit.express-path-join-resolve-traversal.express-path-join-resolve-traversal -- same as the create route: an arbitrary admin-supplied absolute path, not a filename joined onto a fixed destination
          updates.path = path.resolve(updates.path);
          const check = await checkRootFolderPathChange(id, updates.path);
          if ("failure" in check) return res.status(check.failure.status).json(check.failure.body);
          const { probe } = check;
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
    | { deleted: false; reason: "outside-library-root" | "delete-failed"; path: string };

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
            const resolvedTarget = path.resolve(game.libraryPath);
            // Strictly inside: a libraryPath that IS the library root (e.g. a
            // manual import confirmed straight into it) must never let one
            // game's deletion wipe every other game's files with it.
            const insideRoot =
              isStrictlyInside(resolvedRoot, resolvedTarget) &&
              (await deletionStaysInRoot(resolvedRoot, resolvedTarget));
            // Games discovered by the root-folder scanner live outside the
            // configured library root by design. Allow deleting their files
            // too, but only when the user has explicitly opted that specific
            // root folder in to deletion — discovery itself never does.
            const canDelete = insideRoot || (await isWithinDeletableRootFolder(resolvedTarget));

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
                reason: "outside-library-root",
                path: game.libraryPath,
              };
            }
          } else {
            fileDeletion = { deleted: true, path: null };
          }
        }

        // Journal screenshots and manuals aren't part of the library/download files handled
        // above. Under the game's media lock (so no in-flight upload can recreate the folder),
        // move the folder aside, delete the game row, then discard the folder. If the move fails
        // the request answers 500 and can be retried; if the row delete fails the folder is put
        // back, so keeping the game never loses its media.
        const removed = await withGameMediaLock(id, async () => {
          const mediaDir = screenshotDirForGame(id);
          const trashDir = `${mediaDir}.deleting-${randomUUID()}`;
          let movedAside = false;
          try {
            await fs.promises.rename(mediaDir, trashDir);
            movedAside = true;
          } catch (renameError) {
            if ((renameError as NodeJS.ErrnoException).code !== "ENOENT") throw renameError;
          }
          let success = false;
          try {
            success = await storage.removeGame(id);
          } finally {
            if (movedAside && !success) {
              await fs.promises.rename(trashDir, mediaDir).catch((restoreError: unknown) => {
                routesLogger.error(
                  { error: restoreError, gameId: id, trashDir },
                  "failed to restore game media after a failed deletion"
                );
              });
            }
          }
          let mediaCleanupFailed = false;
          if (movedAside && success) {
            // The row is already gone, so the answer must stay "deleted". A leftover folder is
            // logged and flagged in the response instead of turning the request into a failure.
            await fs.promises.rm(trashDir, { recursive: true, force: true }).catch((rmError) => {
              mediaCleanupFailed = true;
              routesLogger.error(
                { error: rmError, gameId: id, trashDir },
                "failed to discard game media after deletion; files remain on disk"
              );
            });
          }
          return { success, mediaCleanupFailed };
        });

        if (!removed.success) {
          return res.status(404).json({ error: "Game not found" });
        }

        return res.status(200).json({
          success: true,
          fileDeletion,
          ...(removed.mediaCleanupFailed ? { mediaCleanupFailed: true } : {}),
        });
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
  const readdirOrNull = async (dir: string): Promise<fs.Dirent[] | null> => {
    try {
      return await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (isExpectedFsError(error)) return null;
      throw error;
    }
  };
  const statOrNull = async (target: string) => {
    try {
      return await fs.promises.stat(target);
    } catch (error) {
      if (isExpectedFsError(error)) return null;
      throw error;
    }
  };
  const applyCategoryOverrides = async (files: ScannedGameFile[], gameId: string) => {
    const overrides = new Map(
      (await storage.getGameFiles(gameId))
        .filter((f) => f.categoryOverridden)
        .map((f) => [f.filePath, f.category])
    );
    for (const file of files) {
      const override = overrides.get(file.path);
      if (override) file.category = override;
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
    const libraryRoot = await realpathOrNull(importConfig.libraryRoot);
    const scanRoot = await realpathOrNull(game.libraryPath);
    if (!libraryRoot || !scanRoot || !isContained(scanRoot, libraryRoot)) return null;
    return { libraryRoot, scanRoot };
  };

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
        const deadline = Date.now() + scanBudgets.timeBudgetMs;
        const scanFileEntry = async (
          name: string,
          fullPath: string,
          inheritedCategory?: DownloadCategory
        ): Promise<ScannedGameFile | null> => {
          const canonicalFile = await realpathOrNull(fullPath);
          if (!canonicalFile || !isContained(canonicalFile, libraryRoot)) return null;
          const stat = await statOrNull(canonicalFile);
          if (!stat) return null;
          const category = normalizeCategory(
            inheritedCategory ?? categorizeDownload(path.parse(name).name).category
          );
          return { name, path: canonicalFile, category, size: stat.size };
        };
        const isOverBudget = () => files.length >= scanBudgets.maxFiles || Date.now() >= deadline;
        const walk = async (dir: string, inheritedCategory?: DownloadCategory): Promise<void> => {
          if (truncated) return;
          const canonicalDir = await realpathOrNull(dir);
          if (!canonicalDir || !isContained(canonicalDir, libraryRoot)) return;
          const entries = await readdirOrNull(canonicalDir);
          if (!entries) return;
          for (const entry of entries) {
            // Stop traversing once a budget is exceeded; `truncated` short-circuits
            // every pending recursion level on the way back up the tree.
            if (truncated || isOverBudget()) {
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
            const scanned = await scanFileEntry(entry.name, fullPath, inheritedCategory);
            if (scanned) files.push(scanned);
          }
        };
        await walk(scanRoot);
        // A category the user picked by hand wins over the folder/filename guess.
        await applyCategoryOverrides(files, gameId);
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

        const CATEGORIES = [
          { category: "main", label: "Main Game" },
          { category: "dlc", label: "DLC & Expansions" },
          { category: "update", label: "Updates & Patches" },
          { category: "extra", label: "Extras" },
        ] as const;

        const slots = CATEGORIES.map(({ category, label }) => {
          const files = gameFiles
            .filter((f) => f.category === category)
            .map((f) => ({
              id: f.id,
              originalName: f.originalName,
              storedName: f.storedName,
              downloadId: f.downloadId,
              fileSize: f.fileSize,
              createdAt: f.createdAt,
            }));
          return { category, label, present: files.length > 0, files };
        });

        res.json({ slots });
      } catch (error) {
        routesLogger.error({ error }, "error fetching game content");
        res.status(500).json({ error: "Failed to fetch game content" });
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
        const gameFile = await storage.addGameFile(parsed);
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
  registerIgdbListRoute(app, "/api/igdb/popular", "popular games", (fetchLimit, platform) =>
    igdbClient.getPopularGames(fetchLimit, platform)
  );

  // Get recent releases
  registerIgdbListRoute(app, "/api/igdb/recent", "recent releases", (fetchLimit, platform) =>
    igdbClient.getRecentReleases(fetchLimit, platform)
  );

  // Get upcoming releases
  registerIgdbListRoute(app, "/api/igdb/upcoming", "upcoming releases", (fetchLimit, platform) =>
    igdbClient.getUpcomingReleases(fetchLimit, platform)
  );

  // Best rated games first released in a given year ("top of the year")
  registerIgdbParamListRoute(
    app,
    "/api/igdb/top-year/:year",
    "year",
    "top of the year",
    (year, fetchLimit, offset, platform) => {
      const parsed = /^\d{4}$/.test(year) ? Number.parseInt(year, 10) : NaN;
      return igdbClient.getTopGamesOfYear(parsed, fetchLimit, offset, platform);
    },
    CC_NO_STORE,
    true
  );

  // Discovery quiz: games matching the answers (genre, theme, mode, era)
  app.get("/api/igdb/quiz", igdbRateLimiter, async (req, res) => {
    try {
      const str = (v: unknown) => (typeof v === "string" && v.length <= 100 ? v : undefined);
      const num = (v: unknown) => {
        const n = typeof v === "string" ? Number.parseInt(v, 10) : NaN;
        return Number.isInteger(n) && n >= 1970 && n <= 2100 ? n : undefined;
      };
      const rawLimit =
        typeof req.query.limit === "string" ? Number.parseInt(req.query.limit, 10) : NaN;
      const limit = Number.isNaN(rawLimit) || rawLimit < 1 ? 20 : Math.min(rawLimit, 50);
      const genre = str(req.query.genre);
      const theme = str(req.query.theme);
      const mode = str(req.query.mode);
      const sinceYear = num(req.query.since);
      const untilYear = num(req.query.until);
      const games = await fetchFilteredIgdbGames(req.user!.id, limit, (fetchLimit) =>
        igdbClient.getQuizGames(
          {
            ...(genre ? { genre } : {}),
            ...(theme ? { theme } : {}),
            ...(mode ? { mode } : {}),
            ...(sinceYear ? { sinceYear } : {}),
            ...(untilYear ? { untilYear } : {}),
          },
          fetchLimit
        )
      );
      // Filtered per user, so the browser must not reuse it after a content filter changes.
      res.set("Cache-Control", CC_NO_STORE);
      return res.json(games);
    } catch (error) {
      routesLogger.error({ error }, "error fetching quiz games");
      return res.status(500).json({ error: "Failed to fetch quiz games" });
    }
  });

  // Get games by genre
  registerIgdbParamListRoute(
    app,
    "/api/igdb/genre/:genre",
    "genre",
    "genre",
    (genre, fetchLimit, offset, platform) =>
      igdbClient.getGamesByGenre(genre, fetchLimit, offset, platform),
    CC_IGDB_GAME_LIST_PRIVATE,
    true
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

  // Other games of the same franchise/collection, or of the same developers and publishers
  const registerIgdbGameGroupsRoute = (
    path: string,
    fetchGroups: (igdbId: number) => Promise<IGDBFranchiseGroup[]>,
    errorLabel: string
  ) =>
    app.get(
      path,
      igdbRateLimiter,
      sanitizeIgdbId,
      validateRequest,
      async (req: Request, res: Response) => {
        try {
          const igdbId = parseInt((req.params as { id: string }).id);
          if (isNaN(igdbId)) {
            return res.status(400).json({ error: "Invalid game ID" });
          }
          const visible = await visibleGameGroups(req.user!.id, await fetchGroups(igdbId));
          // Filtered per user, so the browser must not reuse it after a content filter changes.
          res.set("Cache-Control", CC_NO_STORE);
          return res.json(visible);
        } catch (error) {
          routesLogger.error({ error }, `error fetching ${errorLabel}`);
          return res.status(500).json({ error: `Failed to fetch ${errorLabel}` });
        }
      }
    );
  registerIgdbGameGroupsRoute(
    "/api/igdb/game/:id/franchise",
    (id) => igdbClient.getGameFranchises(id),
    "franchise games"
  );
  registerIgdbGameGroupsRoute(
    "/api/igdb/game/:id/companies",
    (id) => igdbClient.getGamesBySameCompany(id),
    "games of the same company"
  );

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

        const existing = await storage.getIndexer(id);
        if (!existing) {
          return res.status(404).json({ error: "Indexer not found" });
        }
        // A change of protocol, URL or key must leave a record the create route would accept:
        // a Hydra catalog on an HTTP URL, or a keyed protocol left without its key
        if ("protocol" in updates || "url" in updates || "apiKey" in updates) {
          const problem = indexerProtocolProblem({ ...existing, ...updates });
          if (problem) {
            return res.status(400).json({ error: problem.message });
          }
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

      const needsApiKey = protocol !== "hydra";
      if (!url || (needsApiKey && !apiKey)) {
        return res
          .status(400)
          .json({ error: needsApiKey ? "URL and API key are required" : "URL is required" });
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
        apiKey: apiKey || "",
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

      const client = indexerClientFor(resolvedProtocol);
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

      const testClient = indexerClientFor(indexer.protocol);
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

      const categoriesClient = indexerClientFor(indexer.protocol);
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
          | NewznabResult[]
          | Awaited<ReturnType<typeof torznabClient.searchGames>>
          | Awaited<ReturnType<typeof hydraClient.search>>
        >(
          indexer.id,
          JSON.stringify([
            searchParams.query,
            searchParams.category,
            searchParams.limit,
            searchParams.offset,
          ]),
          {},
          (signal) => {
            if (indexer.protocol === "hydra") {
              // a console-only filter has nothing to find in a catalog of PC games
              return catalogMatchesCategories(searchParams.category)
                ? hydraClient.search(indexer, searchParams, signal)
                : Promise.resolve({ items: [], total: 0 });
            }
            return isUsenetProtocol(indexer.protocol)
              ? newznabClient.search(indexer, searchParams, signal)
              : torznabClient.searchGames(indexer, searchParams, signal);
          }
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

  // Links a download that was just accepted by a downloader to its game: stores the tracking
  // row (with the downloader's id, or the temporary correlation tag for async qBittorrent
  // adds) and moves the game to "downloading". Never throws: the download itself succeeded.
  // Returns whether a tracking row now backs this download (undefined when no game was given
  // or the downloader returned nothing to track), so the caller can tell the user when it did not.
  const trackAddedDownload = async ({
    gameId,
    result,
    downloadHash,
    title,
    downloadType,
    downloaderType,
    releaseCategory,
    userId,
  }: {
    userId?: string;
    downloaderType?: string | undefined;
    gameId: string | undefined;
    result: { success?: boolean; downloaderId?: string };
    downloadHash: string | undefined;
    title: string;
    downloadType?: string;
    releaseCategory?: string;
  }): Promise<boolean | undefined> => {
    if (!gameId || !result.success) return undefined;
    // The user just reviewed and chose this release directly, so any AI hold on it is
    // resolved -- independent of whether the tracking writes below succeed, so a failure
    // there can't leave a stale hold blocking auto-download for up to 7 days. Best-effort:
    // never fail the request over this. Holds are keyed by normalized title (see cron.ts).
    storage.clearAiAutoDownloadHold(gameId, normalizeTitle(title)).catch((error) => {
      routesLogger.warn({ error, gameId }, "Failed to clear AI auto-download hold");
    });
    if (!downloadHash || !result.downloaderId) return false;
    // Whether the row was saved decides the outcome: a failure in the follow-up writes below
    // leaves a row that cron still tracks, so the user is not told otherwise.
    let rowSaved = false;
    try {
      const tracked = await storage.addGameDownload({
        gameId,
        downloaderId: result.downloaderId,
        downloadHash,
        downloadTitle: title,
        status: "downloading",
        // An explicit type wins. Otherwise the downloader decides; TorBox does both, so the
        // returned id tells them apart (usenet ids carry a prefix).
        downloadType:
          downloadType ||
          (isUsenetDownloaderType(downloaderType ?? "") || isTorBoxUsenetId(downloadHash)
            ? "usenet"
            : "torrent"),
        category: releaseCategory ?? null,
      });
      // Already tracked (same downloader id, possibly for another game): the insert did
      // nothing, so do not flip the game to "downloading" without a row that backs it.
      if (!tracked) return false;
      rowSaved = true;

      // The cron may have settled the row before this write (a link-only job can finish
      // within one tick). The row now owns the game's status: a late "downloading" here
      // would replace "owned" and a later failure could send a working install to "wanted".
      const current = await storage.getGameDownload(tracked.id);
      if (!current) {
        // The grab happened, so the availability flags clear even though the row is gone.
        await storage.updateGameSearchResultsAvailable(gameId, false);
        (await import("./socket.js")).notifyUser("gameUpdated", gameId, userId);
        return true;
      }

      // An update/DLC grabbed for a game the user is playing (or has
      // finished/shelved) must not knock it out of that status. The
      // guard is part of the UPDATE, so a status picked mid-request holds.
      if (current.status === "downloading") {
        await storage.updateGameStatus(
          gameId,
          { status: "downloading" },
          { preserveCurated: true }
        );
      }
      // The grab happened whatever became of the row, so the availability flags clear either way.
      await storage.updateGameSearchResultsAvailable(gameId, false);
      (await import("./socket.js")).notifyUser("gameUpdated", gameId, userId);
      return true;
    } catch (error) {
      routesLogger.error({ error, gameId }, "Failed to link download to game");
      // We don't fail the whole request since the download was added successfully
      return rowSaved;
    }
  };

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
        } = req.body;

        if (!url || !title) {
          return res.status(400).json({ error: "URL and title are required" });
        }

        // Same ownership check as POST /api/downloads: gameId comes from the request body.
        if (gameId && !(await resolveOwnedGame(gameId, req.user!.id, res))) return;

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

        // The dialog knows the game: hand the id the downloader returned to the tracker now,
        // otherwise a finished remote download (e.g. TorBox local copy) is never staged.
        const rawDownloadHash = result.id ?? result.correlationTag;
        const tracked = await trackAddedDownload({
          gameId,
          result: { success: result.success, downloaderId: downloader.id },
          downloadHash: rawDownloadHash ? normalizeDownloadHash(rawDownloadHash) : undefined,
          title,
          downloadType,
          downloaderType: downloader.type,
          releaseCategory,
          userId: req.user!.id,
        });

        // `tracked` is false when the downloader accepted the job but Questarr could not link
        // it to the game, so the dialog can say so. Absent when no game was given.
        return res.json(tracked === undefined ? result : { ...result, tracked });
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
          downloadType:
            isUsenetDownloaderType(downloader.type) || isTorBoxUsenetId(downloadHash)
              ? "usenet"
              : "torrent",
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
            downloadType:
              isUsenetDownloaderType(downloader.type) || isTorBoxUsenetId(item.downloadHash)
                ? "usenet"
                : "torrent",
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
        } = req.body;

        if (!url || !title) {
          return res.status(400).json({ error: "URL and title are required" });
        }

        // gameId comes from the request body, so verify ownership before
        // touching the downloader: otherwise a user who knows another user's
        // game UUID could link a download to that game and flip its status.
        if (gameId && !(await resolveOwnedGame(gameId, req.user!.id, res))) return;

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
        await trackAddedDownload({
          gameId,
          result,
          downloadHash,
          title,
          downloadType,
          downloaderType: enabledDownloaders.find((d) => d.id === result.downloaderId)?.type,
          releaseCategory,
          userId: req.user!.id,
        });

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

      if (provider === "virustotal") return await testVirusTotalProvider(res);
      if (provider === "clamav") return await testClamAvProvider(res);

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
        const apiBaseError = v !== "" ? await validateXrelApiBase(v) : null;
        if (apiBaseError) {
          return res.status(400).json(apiBaseError);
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

        let results;
        try {
          results = await xrelClient.searchReleases(game.title, {
            scene: true,
            p2p: true,
            limit: 25,
            baseUrl,
          });
        } catch (error) {
          // xREL being down or slow is not a failure of ours: the game page just shows no
          // crack status. Answering here keeps it out of the error telemetry.
          routesLogger.warn(
            { error: error instanceof Error ? error.message : String(error), gameId: game.id },
            "xREL unavailable, answering with an unavailable crack status"
          );
          const unavailable: XrelGameStatus = { crackTypes: [], unavailable: true };
          return res.json(unavailable);
        }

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

  // Reads a feed once, stores nothing: the fields and first items, for the field-mapping dialog
  app.post("/api/rss/feeds/preview", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const { url } = z.object({ url: z.string().trim().min(1).max(2000) }).parse(req.body);
      if (!(await isSafeUrl(url))) {
        return res.status(400).json({ error: "Invalid or unsafe URL" });
      }
      return res.json(await rssService.previewFeed(url));
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "A feed URL is required" });
      }
      routesLogger.warn({ error }, "RSS feed preview failed");
      return res.status(502).json({ error: "Could not read the feed" });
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
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues });
      }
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
