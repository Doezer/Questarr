import { storage } from "./storage.js";
import { withLibraryWriteLock } from "./library-write-lock.js";
import { igdbClient } from "./igdb.js";
import { pickIgdbMatch, wholeTitleKey } from "./itch-library-import.js";
import { getContentFilterFlags, isContentFiltered } from "./content-filter.js";
import { normalizeInitialReleaseStatus } from "./game-status.js";
import { insertGameSchema } from "../shared/schema.js";
import { notifyUser } from "./socket.js";
import type { GogBatchResult, GogOwnedGame } from "../shared/gog-library.js";

// One import operation per account, shared by synchronous and background imports.
export const gogLibraryImporting = new Set<string>();

/**
 * Import one bounded batch. Writes are sequential: two GOG games can resolve to the same
 * IGDB game, so each row must see the rows before it. Successful rows survive a partial failure.
 */
async function importGogLibraryBatchUnlocked(
  userId: string,
  selected: GogOwnedGame[]
): Promise<GogBatchResult[]> {
  const library = await storage.getUserGames(userId, true);
  const byIgdb = new Set(library.filter((g) => g.igdbId != null).map((g) => g.igdbId!));
  // A library game without an IGDB id (a manual or Playnite entry) still counts by its title.
  const byTitle = new Set(
    library.filter((g) => g.igdbId == null).map((g) => wholeTitleKey(g.title))
  );
  const filterFlags = await getContentFilterFlags(userId);
  const results: GogBatchResult[] = [];
  let changedGameId: string | undefined;
  for (const game of selected) {
    const base = { gogProductId: game.gogProductId, title: game.title };
    try {
      const match = pickIgdbMatch(
        game,
        await igdbClient.searchGames(game.title, 8, { strict: true })
      );
      if (!match) {
        results.push({ ...base, outcome: "not_found" });
        continue;
      }
      if (byIgdb.has(match.id) || byTitle.has(wholeTitleKey(match.name))) {
        results.push({ ...base, outcome: "duplicate", igdbId: match.id });
        continue;
      }
      const data = insertGameSchema.parse({
        ...igdbClient.formatGameData(match),
        userId,
        igdbId: match.id,
        status: "owned",
        source: "gog",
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

/** One batch at a time per user, across every store's import. */
export const importGogLibraryBatch = (
  userId: string,
  selected: Parameters<typeof importGogLibraryBatchUnlocked>[1],
  guard?: () => Promise<void>
) =>
  withLibraryWriteLock(userId, async () => {
    // The lock can make a batch wait behind another store's batch: check the account again.
    await guard?.();
    return importGogLibraryBatchUnlocked(userId, selected);
  });
