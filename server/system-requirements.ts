import { safeFetch } from "./ssrf.js";
import { storage } from "./storage.js";
import { notifyUser } from "./socket.js";
import { igdbLogger } from "./logger.js";
import {
  parseSteamPcRequirements,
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
  success?: boolean;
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
    `https://store.steampowered.com/api/appdetails?appids=${steamAppId}&filters=pc_requirements&l=english`,
    { timeoutMs: REQUEST_TIMEOUT_MS, headers: { Accept: "application/json" } }
  );
  if (!response.ok) throw new Error(`Steam responded ${response.status}`);
  const body = (await response.json()) as Record<string, AppDetailsAnswer | undefined> | null;
  const answer = body?.[String(steamAppId)];
  if (!answer) throw new Error("Steam answered without the requested app");
  if (answer.success !== true) return null;
  return parseSteamPcRequirements(answer.data?.pc_requirements);
}

/** Look up and store the requirements of one game. Returns the updated game. */
export async function refreshGameRequirements(game: Game): Promise<Game | undefined> {
  if (game.steamAppId == null) return game;
  const requirements = await fetchSteamRequirements(game.steamAppId);
  const updated = await storage.updateGame(game.id, {
    // Keep what was stored when Steam no longer answers for the app.
    ...(requirements ? { systemRequirements: requirements } : {}),
    requirementsCheckedAt: new Date(),
  });
  if (updated?.userId) notifyUser("gameUpdated", updated.id, updated.userId);
  return updated;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Scheduled task: refresh games with a Steam app id whose requirements are missing or stale. */
export async function refreshStaleRequirements(): Promise<unknown> {
  const cutoff = Date.now() - SYSTEM_REQUIREMENTS_TTL_MS;
  const stale = (await storage.getAllGames())
    .filter(
      (game) =>
        game.steamAppId != null &&
        (game.requirementsCheckedAt == null || game.requirementsCheckedAt.getTime() < cutoff)
    )
    .sort(
      (a, b) =>
        (a.requirementsCheckedAt?.getTime() ?? 0) - (b.requirementsCheckedAt?.getTime() ?? 0)
    )
    .slice(0, REFRESH_BATCH_SIZE);
  if (stale.length === 0) {
    return { skipped: true, message: "No game needs a system requirements check." };
  }

  let refreshed = 0;
  for (const game of stale) {
    try {
      await refreshGameRequirements(game);
      refreshed++;
    } catch (error) {
      // Leave the check time untouched so the game is retried on the next run.
      igdbLogger.debug({ gameId: game.id, error }, "System requirements lookup failed");
    }
    await sleep(REQUEST_GAP_MS);
  }
  igdbLogger.info({ refreshed, attempted: stale.length }, "Refreshed system requirements");
  return undefined;
}
