import { storage } from "./storage.js";
import { normalizeTitle } from "../shared/title-utils.js";
import { quickAddGameByTitle } from "./game-quick-add.js";
import { notifyUser } from "./socket.js";
import { libraryTitlesAgree, toSyncSource } from "./play-status-sync.js";
import { routesLogger } from "./logger.js";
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

const MAX_CONSECUTIVE_FAILURES = 3;

export type WatcharrImportEntry = {
  title: string;
  igdbId?: number | undefined;
  status: "wanted" | "playing" | "completed" | "shelved" | "owned";
  rating?: number | undefined;
};

/**
 * Index of what the library already holds, by IGDB id and by title. A title only counts as a
 * duplicate of an entry that carries an IGDB id when the library game has no id of its own or the
 * same one.
 */
function buildKnownLibraryIndex(library: Array<{ title: string; igdbId?: number | null }>) {
  const byIgdb = new Set<number>();
  const titleIds = new Map<string, Set<number | null>>();
  const noteTitle = (title: string, igdbId: number | null | undefined) => {
    const key = normalizeTitle(title);
    if (!key) return;
    const ids = titleIds.get(key) ?? new Set<number | null>();
    ids.add(igdbId ?? null);
    titleIds.set(key, ids);
  };
  for (const g of library) {
    if (g.igdbId != null) byIgdb.add(g.igdbId);
    noteTitle(g.title, g.igdbId);
  }
  const isKnown = (entry: WatcharrImportEntry) => {
    if (entry.igdbId && byIgdb.has(entry.igdbId)) return true;
    const ids = titleIds.get(normalizeTitle(entry.title));
    if (!ids) return false;
    return !entry.igdbId || ids.has(null) || ids.has(entry.igdbId);
  };
  return { byIgdb, noteTitle, isKnown };
}

type QuickAddResult = Awaited<ReturnType<typeof quickAddGameByTitle>>;

/**
 * Adds one Watcharr entry. IGDB or the database failing for this entry is not "not found": it is
 * logged and reported as `null` so the entry is counted as failed and left for a repeated import.
 * One bad entry must not block the rest.
 */
async function tryAddWatcharrEntry(
  userId: string,
  entry: WatcharrImportEntry
): Promise<QuickAddResult | null> {
  try {
    return await quickAddGameByTitle(userId, entry.title, {
      status: entry.status === "wanted" ? "wanted" : entry.status,
      source: "api",
      strict: true,
      ...(entry.igdbId ? { igdbId: entry.igdbId } : {}),
      ...(entry.rating !== undefined ? { userRating: entry.rating } : {}),
      acceptMatch: (matched) =>
        entry.igdbId !== undefined || libraryTitlesAgree(entry.title, matched),
    });
  } catch (error) {
    routesLogger.warn({ error, title: entry.title }, "Watcharr import entry failed");
    return null;
  }
}

/** Maps a finished Watcharr add attempt to the counter it feeds and the result row it reports. */
function describeWatcharrOutcome(
  attempt: QuickAddResult,
  base: { externalId: string | undefined; title: string }
): { count: keyof WishlistImportCounts; result: LibraryImportResult } {
  if (attempt.outcome === "not_found") {
    return { count: "notFound", result: { ...base, result: "not_found" } };
  }
  if (attempt.outcome === "duplicate") {
    return { count: "existing", result: { ...base, result: "existing", gameId: attempt.game.id } };
  }
  return { count: "added", result: { ...base, result: "added", gameId: attempt.game.id } };
}

/**
 * Adds games from a Watcharr export. A planned game becomes "wanted"; the others are games the
 * user has played, so they are added with the matching status (playing, completed, shelved) and rating. A game
 * Questarr already holds is left exactly as it is. An IGDB id from the export is used directly;
 * without one the title is matched and must agree with the IGDB match.
 */
export async function importWatcharr(
  userId: string,
  entries: WatcharrImportEntry[]
): Promise<{ counts: WishlistImportCounts; results: LibraryImportResult[]; failed: number }> {
  return withUserImportLock(userId, async () => {
    const library = await storage.getUserGames(userId, true);
    const { byIgdb, noteTitle, isKnown } = buildKnownLibraryIndex(library);
    const counts: WishlistImportCounts = { added: 0, existing: 0, notFound: 0 };
    const results: LibraryImportResult[] = [];
    let failed = 0;
    let consecutiveFailures = 0;
    for (const entry of entries) {
      const base = {
        externalId: entry.igdbId ? String(entry.igdbId) : undefined,
        title: entry.title,
      };
      if (isKnown(entry)) {
        counts.existing += 1;
        results.push({ ...base, result: "existing" });
        continue;
      }
      const attempt = await tryAddWatcharrEntry(userId, entry);
      if (!attempt) {
        failed += 1;
        consecutiveFailures += 1;
        // A run of failures means an outage: stop there and let the caller continue later.
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) break;
        continue;
      }
      consecutiveFailures = 0;
      if (attempt.outcome === "added") {
        if (attempt.game.igdbId != null) byIgdb.add(attempt.game.igdbId);
        noteTitle(attempt.game.title, attempt.game.igdbId);
        notifyUser("gameUpdated", attempt.game.id, userId);
      }
      const { count, result } = describeWatcharrOutcome(attempt, base);
      counts[count] += 1;
      results.push(result);
    }
    return { counts, results, failed };
  });
}
