import { safeFetch } from "./ssrf.js";
import { storage } from "./storage.js";
import { notifyUser } from "./socket.js";
import { refreshStaleGames } from "./game-refresh.js";
import {
  parseSteamPcRequirements,
  REQUIREMENTS_VERSION,
  type SystemRequirements,
} from "../shared/system-requirements.js";
import type { Game } from "../shared/schema.js";

/** Requirements rarely change after release, so they are re-checked monthly. */
export const SYSTEM_REQUIREMENTS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Games looked up per scheduled run, so the first run on a big library stays gentle. */
const REFRESH_BATCH_SIZE = 40;
const REQUEST_TIMEOUT_MS = 10_000;
/** Steam's store API allows about 200 appdetails calls per 5 minutes; 1.5 s keeps well inside. */
const REQUEST_GAP_MS = 1500;

interface AppDetailsAnswer {
  success?: unknown;
  data?: { pc_requirements?: unknown };
}

/**
 * Steam's own requirements for a game, from the store's appdetails endpoint.
 * Returns null when Steam has no store page data for the app (removed, region-locked); an app
 * with a page but no listed requirements gives an object with both sets null.
 * Throws on network or HTTP failures so the caller never stores a false "no data".
 */
export async function fetchSteamRequirements(
  steamAppId: number
): Promise<SystemRequirements | null> {
  const response = await safeFetch(
    `https://store.steampowered.com/api/appdetails?appids=${steamAppId}&filters=basic&l=english`,
    { timeoutMs: REQUEST_TIMEOUT_MS, headers: { Accept: "application/json" } }
  );
  if (!response.ok) throw new Error(`Steam responded ${response.status}`);
  const body = (await response.json()) as Record<string, AppDetailsAnswer | undefined> | null;
  const answer = body?.[String(steamAppId)];
  if (!answer) throw new Error("Steam answered without the requested app");
  // Only an explicit success:false means "no data"; anything else is a malformed answer.
  if (answer.success === false) return null;
  if (answer.success !== true) throw new Error("Steam answered without a success flag");
  return parseSteamPcRequirements(answer.data?.pc_requirements, steamAppId);
}

/** The refresh in progress for each game, so that two never write over each other. */
const refreshQueue = new Map<string, Promise<unknown>>();

/**
 * Look up and store the requirements of one game. Returns the updated game. A manual check and a
 * scheduled one for the same game run one after the other.
 */
export function refreshGameRequirements(game: Game): Promise<Game | undefined> {
  const previous = refreshQueue.get(game.id) ?? Promise.resolve();
  const run = previous.then(() => storeRequirements(game));
  const settled: Promise<void> = run.then(release, release);
  refreshQueue.set(game.id, settled);
  function release(): void {
    if (refreshQueue.get(game.id) === settled) refreshQueue.delete(game.id);
  }
  return run;
}

async function storeRequirements(game: Game): Promise<Game | undefined> {
  if (game.steamAppId == null) return game;
  const requirements = await fetchSteamRequirements(game.steamAppId);
  // Steam no longer answering keeps what was stored, marked as read by this version so that it
  // waits out the TTL again. Requirements of a previously linked app are dropped.
  // Read the row rather than trust the caller's copy, which may predate an earlier refresh.
  const row = requirements ? null : await storage.getGame(game.id);
  // Deleted while Steam was answering: there is nothing left to write.
  if (row === undefined) return undefined;
  const stored = row?.systemRequirements;
  const kept =
    stored &&
    (stored.steamAppId === game.steamAppId
      ? { ...stored, version: REQUIREMENTS_VERSION }
      : parseSteamPcRequirements(null, game.steamAppId));
  const systemRequirements = requirements ?? kept;
  const updated = await storage.updateGame(game.id, {
    ...(systemRequirements ? { systemRequirements } : {}),
    requirementsCheckedAt: new Date(),
  });
  if (updated?.userId) notifyUser("gameUpdated", updated.id, updated.userId);
  return updated;
}

/** Scheduled task: refresh games with a Steam app id whose requirements are missing or stale. */
export function refreshStaleRequirements(): Promise<unknown> {
  return refreshStaleGames({
    checkedAt: (game) => game.requirementsCheckedAt,
    // Stale at once: fetched for another Steam app than the one now linked, or by an older version.
    isStale: (game) =>
      game.systemRequirements != null &&
      (game.systemRequirements.steamAppId !== game.steamAppId ||
        game.systemRequirements.version !== REQUIREMENTS_VERSION),
    ttlMs: SYSTEM_REQUIREMENTS_TTL_MS,
    batchSize: REFRESH_BATCH_SIZE,
    gapMs: REQUEST_GAP_MS,
    refresh: refreshGameRequirements,
    emptyMessage: "No game needs a system requirements check.",
    label: "system requirements",
  });
}
