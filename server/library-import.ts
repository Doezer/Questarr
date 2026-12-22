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

const importLocks = new Map<string, Promise<unknown>>();

/**
 * Runs imports for one user one after another. The duplicate check and the insert are separate
 * storage calls, so two imports of the same title running at once (a GOG sync and a paste, say)
 * would both add it. Serializing them makes the second one find the first one's game.
 */
export async function withUserImportLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const previous = importLocks.get(userId) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.catch(() => undefined);
  importLocks.set(userId, tail);
  try {
    return await run;
  } finally {
    if (importLocks.get(userId) === tail) importLocks.delete(userId);
  }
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
  return withUserImportLock(userId, () => runWishlistImport(userId, store, entries));
}

async function runWishlistImport(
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

export type WatcharrImportEntry = {
  title: string;
  igdbId?: number | undefined;
  status: "wanted" | "playing" | "completed" | "shelved" | "owned";
  rating?: number | undefined;
};

/**
 * Adds games from a Watcharr export. A planned game becomes "wanted"; the others are games the
 * user has played, so they are added as "owned" and given the matching status and rating. A game
 * Questarr already holds is left exactly as it is. An IGDB id from the export is used directly;
 * without one the title is matched and must agree with the IGDB match.
 */
export async function importWatcharr(
  userId: string,
  entries: WatcharrImportEntry[]
): Promise<{ counts: WishlistImportCounts; results: LibraryImportResult[] }> {
  return withUserImportLock(userId, async () => {
    const library = await storage.getUserGames(userId, true);
    const known = buildKnownLibrary(library);
    const byIgdb = new Set(library.filter((g) => g.igdbId != null).map((g) => g.igdbId!));
    const counts: WishlistImportCounts = { added: 0, existing: 0, notFound: 0 };
    const results: LibraryImportResult[] = [];
    for (const entry of entries) {
      const base = {
        externalId: entry.igdbId ? String(entry.igdbId) : undefined,
        title: entry.title,
      };
      if (
        (entry.igdbId && byIgdb.has(entry.igdbId)) ||
        known.byTitle.has(normalizeTitle(entry.title))
      ) {
        counts.existing += 1;
        results.push({ ...base, result: "existing" });
        continue;
      }
      const added = await quickAddGameByTitle(userId, entry.title, {
        status: entry.status === "wanted" ? "wanted" : "owned",
        source: "api",
        ...(entry.igdbId ? { igdbId: entry.igdbId } : {}),
        acceptMatch: (matched) =>
          entry.igdbId !== undefined || libraryTitlesAgree(entry.title, matched),
      });
      if (added.outcome === "not_found") {
        counts.notFound += 1;
        results.push({ ...base, result: "not_found" });
        continue;
      }
      if (added.outcome === "duplicate") {
        counts.existing += 1;
        results.push({ ...base, result: "existing", gameId: added.game.id });
        continue;
      }
      const updates: Partial<Game> = {};
      if (entry.status !== "wanted" && entry.status !== "owned") updates.status = entry.status;
      if (entry.rating !== undefined) updates.userRating = entry.rating;
      if (Object.keys(updates).length > 0) {
        try {
          await storage.updateGame(added.game.id, updates);
        } catch {
          // The game is in the library; keep going so the rest of the batch and its counts survive.
        }
      }
      if (added.game.igdbId != null) byIgdb.add(added.game.igdbId);
      const key = normalizeTitle(added.game.title);
      if (key) known.byTitle.add(key);
      notifyUser("gameUpdated", added.game.id, userId);
      counts.added += 1;
      results.push({ ...base, result: "added", gameId: added.game.id });
    }
    return { counts, results };
  });
}
