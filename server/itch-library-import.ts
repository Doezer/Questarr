import { storage } from "./storage.js";
import { withLibraryWriteLock } from "./library-write-lock.js";
import { igdbClient, type IGDBGame } from "./igdb.js";
import { getContentFilterFlags, isContentFiltered } from "./content-filter.js";
import { normalizeInitialReleaseStatus } from "./game-status.js";
import { insertGameSchema } from "../shared/schema.js";
import { notifyUser } from "./socket.js";
import type { ItchBatchResult, ItchOwnedGame } from "../shared/itch-library.js";

// One import operation per account, shared by synchronous and background imports.
export const itchLibraryImporting = new Set<string>();

const yearOf = (game: IGDBGame) =>
  game.first_release_date ? new Date(game.first_release_date * 1000).getUTCFullYear() : null;

/** One comparable key for the whole title: a "A | B" bundle must not match A alone. */
export const wholeTitleKey = (title: string) =>
  title
    .normalize("NFD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .replaceAll(/[™®©]/g, " ")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim();

/**
 * The IGDB game that is the same title as the itch.io one. Only an exact title (after dropping
 * case, accents and punctuation) counts, and a published year more than a year apart rules a
 * candidate out. Among the rest, the one closest in year wins; equally close candidates are
 * ambiguous and none is picked, so a wrong game is never added.
 */
export function pickIgdbMatch(
  game: { title: string; year?: number },
  candidates: IGDBGame[]
): IGDBGame | null {
  const wanted = wholeTitleKey(game.title);
  const gap = (candidate: IGDBGame) => {
    const year = yearOf(candidate);
    if (game.year === undefined) return 0;
    // An undated candidate stays eligible but ranks after every dated one within the limit.
    return year === null ? 1.5 : Math.abs(year - game.year);
  };
  const exact = candidates
    .filter((candidate) => wholeTitleKey(candidate.name) === wanted && gap(candidate) <= 1.5)
    .sort((a, b) => gap(a) - gap(b));
  if (exact.length === 0) return null;
  return exact.length === 1 || gap(exact[0]!) < gap(exact[1]!) ? exact[0]! : null;
}

/**
 * Import one bounded batch. Writes are sequential: two itch.io games can resolve to the same
 * IGDB game, so each row must see the rows before it. Successful rows survive a partial failure.
 */
async function importItchLibraryBatchUnlocked(
  userId: string,
  selected: ItchOwnedGame[]
): Promise<ItchBatchResult[]> {
  const library = await storage.getUserGames(userId, true);
  const byIgdb = new Set(library.filter((g) => g.igdbId != null).map((g) => g.igdbId!));
  const filterFlags = await getContentFilterFlags(userId);
  const results: ItchBatchResult[] = [];
  let changedGameId: string | undefined;
  for (const game of selected) {
    const base = { itchGameId: game.itchGameId, title: game.title };
    try {
      const match = pickIgdbMatch(
        game,
        await igdbClient.searchGames(game.title, 8, { strict: true })
      );
      if (!match) {
        results.push({ ...base, outcome: "not_found" });
        continue;
      }
      if (byIgdb.has(match.id)) {
        results.push({ ...base, outcome: "duplicate", igdbId: match.id });
        continue;
      }
      const data = insertGameSchema.parse({
        ...igdbClient.formatGameData(match),
        userId,
        igdbId: match.id,
        status: "owned",
        source: "itch",
      });
      if (isContentFiltered(data, filterFlags)) {
        results.push({ ...base, outcome: "not_found" });
        continue;
      }
      const added = await storage.addGame(normalizeInitialReleaseStatus(data));
      changedGameId ??= added.id;
      byIgdb.add(match.id);
      results.push({ ...base, outcome: "added", igdbId: match.id });
    } catch {
      // Keep successful rows so the user can retry only the failures. Never log provider details.
      results.push({ ...base, outcome: "failed" });
    }
  }
  if (changedGameId) notifyUser("gameUpdated", changedGameId, userId);
  return results;
}

/**
 * One batch at a time per user, across every store's import. `guard` runs once the lock is held,
 * right before any write: a batch that waited behind another store's import re-checks the account.
 */
export const importItchLibraryBatch = (
  userId: string,
  selected: Parameters<typeof importItchLibraryBatchUnlocked>[1],
  guard?: () => Promise<void>
) =>
  withLibraryWriteLock(userId, async () => {
    await guard?.();
    return importItchLibraryBatchUnlocked(userId, selected);
  });
