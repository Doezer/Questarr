import { storage } from "./storage.js";
import { normalizeTitle } from "../shared/title-utils.js";
import { quickAddGameByTitle } from "./game-quick-add.js";
import { notifyUser } from "./socket.js";
import { libraryTitlesAgree, toSyncSource } from "./play-status-sync.js";
import type { Game } from "../shared/schema.js";

export type LibraryImportResult = {
  externalId?: string | undefined;
  title: string;
  result: "added" | "existing" | "not_found";
  gameId?: string;
};
export type KnownLibrary = { byTitle: Set<string>; bySteam: Set<number> };

export function buildKnownLibrary(library: Game[]): KnownLibrary {
  const known: KnownLibrary = { byTitle: new Set(), bySteam: new Set() };
  for (const g of library) {
    const key = normalizeTitle(g.title);
    if (key) known.byTitle.add(key);
    if (g.steamAppId) known.bySteam.add(g.steamAppId);
  }
  return known;
}

export type ImportTarget = { status: "owned" | "wanted"; source?: string };

export async function importLibraryEntry(
  entry: { title: string; steamAppId?: number | undefined; platform?: string | undefined },
  known: KnownLibrary,
  userId: string,
  target?: ImportTarget
): Promise<Omit<LibraryImportResult, "externalId" | "title">> {
  const key = normalizeTitle(entry.title);
  if (
    (entry.steamAppId && known.bySteam.has(entry.steamAppId)) ||
    (key && known.byTitle.has(key))
  ) {
    return { result: "existing" };
  }

  const syncSource = toSyncSource(entry.platform);
  const result = await quickAddGameByTitle(userId, entry.title, {
    status: target?.status ?? "owned",
    source: target?.source ?? (syncSource === "playnite" ? "api" : syncSource),
    acceptMatch: (matched) => libraryTitlesAgree(entry.title, matched),
  });
  if (result.outcome === "not_found") return { result: "not_found" };

  const gameKey = normalizeTitle(result.game.title);
  if (gameKey) known.byTitle.add(gameKey);
  if (key) known.byTitle.add(key);
  if (result.outcome === "duplicate") return { result: "existing", gameId: result.game.id };
  notifyUser("gameUpdated", result.game.id, userId);
  return { result: "added", gameId: result.game.id };
}

export const WISHLIST_STORES = ["gog", "epic", "other"] as const;
export type WishlistStore = (typeof WISHLIST_STORES)[number];

export type WishlistImportCounts = { added: number; existing: number; notFound: number };

/**
 * Adds a store wishlist as "wanted" games. A game Questarr already holds is left exactly as it is,
 * whatever its status, and nothing is ever removed: a wishlist never overwrites a status set by hand
 * or by a sync. A title wishlisted on two stores resolves to one game, because the second entry
 * finds the first.
 */
export async function importWishlist(
  userId: string,
  store: WishlistStore,
  entries: { title: string; externalId?: string | undefined }[]
): Promise<{ counts: WishlistImportCounts; results: LibraryImportResult[] }> {
  const known = buildKnownLibrary(await storage.getUserGames(userId, true));
  const counts: WishlistImportCounts = { added: 0, existing: 0, notFound: 0 };
  const results: LibraryImportResult[] = [];
  for (const entry of entries) {
    const outcome = await importLibraryEntry(entry, known, userId, {
      status: "wanted",
      source: store === "other" ? "api" : store,
    });
    if (outcome.result === "added") counts.added += 1;
    else if (outcome.result === "existing") counts.existing += 1;
    else counts.notFound += 1;
    results.push({ externalId: entry.externalId, title: entry.title, ...outcome });
  }
  return { counts, results };
}
