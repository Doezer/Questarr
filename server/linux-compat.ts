import { safeFetch } from "./ssrf.js";
import { storage } from "./storage.js";
import { notifyUser } from "./socket.js";
import { igdbLogger } from "./logger.js";
import { isProtonTier, type DeckStatus, type ProtonTier } from "../shared/linux-support.js";
import type { Game } from "../shared/schema.js";

/** Data is re-checked after this long; ProtonDB tiers and Deck reports change slowly. */
export const LINUX_COMPAT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** Games looked up per scheduled run, so the first run on a big library stays gentle. */
const REFRESH_BATCH_SIZE = 40;
/** A game with only one source answered is re-checked after this long. */
const RETRY_DELAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const REQUEST_GAP_MS = 400;

/** `undefined` means that source could not be reached; `null` means it answered with nothing usable. */
export interface LinuxCompatLookup {
  protonTier: ProtonTier | null | undefined;
  deckStatus: DeckStatus | null | undefined;
}

/**
 * ProtonDB has no official API; its summary endpoint is what the site itself uses. A 404 means
 * the game has no reports, which is a valid answer ("pending"), not an error.
 * Throws on network or HTTP failures so the caller does not store a false "no data".
 */
export async function fetchProtonTier(steamAppId: number): Promise<ProtonTier | null> {
  const response = await safeFetch(
    `https://www.protondb.com/api/v1/reports/summaries/${steamAppId}.json`,
    { timeoutMs: REQUEST_TIMEOUT_MS, headers: { Accept: "application/json" } }
  );
  if (response.status === 404) return "pending";
  if (!response.ok) throw new Error(`ProtonDB responded ${response.status}`);
  const data = (await response.json()) as { tier?: unknown };
  return isProtonTier(data.tier) ? data.tier : null;
}

const DECK_CATEGORIES: Record<number, DeckStatus> = {
  0: "unknown",
  1: "unsupported",
  2: "playable",
  3: "verified",
};

/** Steam's own Deck compatibility report for an app (resolved_category 0-3). */
export async function fetchDeckStatus(steamAppId: number): Promise<DeckStatus | null> {
  const response = await safeFetch(
    `https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport?nAppID=${steamAppId}`,
    { timeoutMs: REQUEST_TIMEOUT_MS, headers: { Accept: "application/json" } }
  );
  if (!response.ok) throw new Error(`Steam responded ${response.status}`);
  const data = (await response.json()) as {
    success?: unknown;
    results?: { resolved_category?: unknown };
  };
  if (data.success !== 1) return null;
  const category = data.results?.resolved_category;
  return typeof category === "number" ? (DECK_CATEGORIES[category] ?? null) : null;
}

export async function lookupLinuxCompat(steamAppId: number): Promise<LinuxCompatLookup> {
  const [proton, deck] = await Promise.allSettled([
    fetchProtonTier(steamAppId),
    fetchDeckStatus(steamAppId),
  ]);
  if (proton.status === "rejected" && deck.status === "rejected") {
    throw new Error("Both ProtonDB and Steam lookups failed");
  }
  return {
    protonTier: proton.status === "fulfilled" ? proton.value : undefined,
    deckStatus: deck.status === "fulfilled" ? deck.value : undefined,
  };
}

/** Look up and store the compatibility data of one game. Returns the updated game. */
export async function refreshGameLinuxCompat(game: Game): Promise<Game | undefined> {
  if (game.steamAppId == null) return game;
  const lookup = await lookupLinuxCompat(game.steamAppId);
  const partial = lookup.protonTier === undefined || lookup.deckStatus === undefined;
  const updated = await storage.updateGame(game.id, {
    // A source that failed is left out of the update, so a temporary outage neither erases its
    // stored value nor overwrites a newer one written by a concurrent refresh.
    ...(lookup.protonTier !== undefined ? { protonTier: lookup.protonTier } : {}),
    ...(lookup.deckStatus !== undefined ? { deckStatus: lookup.deckStatus } : {}),
    // After a partial failure the check time is set back so the game is retried the next day
    // instead of waiting out the full refresh interval.
    linuxCompatCheckedAt: new Date(
      Date.now() - (partial ? LINUX_COMPAT_TTL_MS - RETRY_DELAY_MS : 0)
    ),
  });
  if (updated?.userId) notifyUser("gameUpdated", updated.id, updated.userId);
  return updated;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Scheduled task: refresh games with a Steam app id whose data is missing or stale. */
export async function refreshStaleLinuxCompat(): Promise<unknown> {
  const cutoff = Date.now() - LINUX_COMPAT_TTL_MS;
  const stale = (await storage.getAllGames())
    .filter(
      (game) =>
        game.steamAppId != null &&
        (game.linuxCompatCheckedAt == null || game.linuxCompatCheckedAt.getTime() < cutoff)
    )
    .sort(
      (a, b) => (a.linuxCompatCheckedAt?.getTime() ?? 0) - (b.linuxCompatCheckedAt?.getTime() ?? 0)
    )
    .slice(0, REFRESH_BATCH_SIZE);
  if (stale.length === 0) {
    return { skipped: true, message: "No game needs a Linux compatibility check." };
  }

  let refreshed = 0;
  for (const game of stale) {
    try {
      await refreshGameLinuxCompat(game);
      refreshed++;
    } catch (error) {
      // Leave the check time untouched so the game is retried on the next run.
      igdbLogger.debug({ gameId: game.id, error }, "Linux compatibility lookup failed");
    }
    await sleep(REQUEST_GAP_MS);
  }
  igdbLogger.info({ refreshed, attempted: stale.length }, "Refreshed Linux compatibility data");
  return undefined;
}
