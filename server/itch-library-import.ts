import { storage } from "./storage.js";
import { igdbClient, type IGDBGame } from "./igdb.js";
import { getContentFilterFlags, isContentFiltered } from "./content-filter.js";
import { normalizeInitialReleaseStatus } from "./game-status.js";
import { titleKeys } from "./achievement-matching.js";
import { insertGameSchema } from "../shared/schema.js";
import { notifyUser } from "./socket.js";
import type { ItchBatchResult, ItchOwnedGame } from "../shared/itch-library.js";

// One import operation per account, shared by synchronous and background imports.
export const itchLibraryImporting = new Set<string>();

const yearOf = (game: IGDBGame) =>
  game.first_release_date ? new Date(game.first_release_date * 1000).getUTCFullYear() : null;

/**
 * The IGDB game that is the same title as the itch.io one. Only an exact title (after dropping
 * case, accents and punctuation) counts, and a published year more than a year apart rules a
 * candidate out. Several equally good candidates are ambiguous: none is picked, so a wrong game
 * is never added.
 */
export function pickIgdbMatch(game: ItchOwnedGame, candidates: IGDBGame[]): IGDBGame | null {
  const wanted = new Set(titleKeys(game.title));
  const exact = candidates.filter(
    (candidate) =>
      titleKeys(candidate.name).some((key) => wanted.has(key)) &&
      (game.year === undefined ||
        yearOf(candidate) === null ||
        Math.abs(yearOf(candidate)! - game.year) <= 1)
  );
  return exact.length === 1 ? exact[0]! : null;
}

/**
 * Import one bounded batch. Writes are sequential: two itch.io games can resolve to the same
 * IGDB game, so each row must see the rows before it. Successful rows survive a partial failure.
 */
export async function importItchLibraryBatch(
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
      const match = pickIgdbMatch(game, await igdbClient.searchGames(game.title, 8));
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
