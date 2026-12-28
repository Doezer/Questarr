import { storage } from "./storage.js";
import { withLibraryWriteLock } from "./library-write-lock.js";
import { notifyUser } from "./socket.js";
import { logger } from "./logger.js";
import { readRetromSettings, retromClient } from "./retrom.js";
import { gaseousClient, readGaseousSettings } from "./gaseous.js";

export interface OwnershipSyncResult {
  /** Games the other library reported (with an IGDB id). */
  reported: number;
  /** Questarr games that are also in the other library. */
  matched: number;
  /** Wanted games that were switched to owned. */
  marked: number;
}

/**
 * Marks the user's wanted games as owned when another library (Retrom, Gaseous) already has them,
 * matched on IGDB id. Only "wanted" games are promoted: owned, playing, shelved, completed and
 * downloading games are never touched, and the status is written as a sync, so a status the user
 * sets afterwards is kept by later syncs. Games missing from Questarr are not added.
 */
export async function markOwnedFromLibrary(
  userId: string,
  source: string,
  igdbIds: ReadonlySet<number>,
  /** Checked once the write lock is held: false when the source was switched off or replaced. */
  stillAuthorized?: () => Promise<boolean>
): Promise<OwnershipSyncResult> {
  return withLibraryWriteLock(userId, async () => {
    if (stillAuthorized && !(await stillAuthorized())) {
      throw new Error("The integration settings changed during the sync; nothing was marked");
    }
    const library = await storage.getUserGames(userId, true);
    const matches = library.filter((game) => game.igdbId != null && igdbIds.has(game.igdbId));
    let marked = 0;
    for (const game of matches) {
      if (game.status !== "wanted") continue;
      const updated = await storage.updateGameStatus(
        game.id,
        { status: "owned" },
        { syncSource: source, allowWanted: true, onlyFrom: "wanted" }
      );
      if (!updated) continue;
      marked++;
      notifyUser("gameUpdated", game.id, userId);
    }
    return { reported: igdbIds.size, matched: matches.length, marked };
  });
}

let syncRunning = false;

/**
 * Scheduled entry point: for each of Retrom and Gaseous that is connected and has the ownership
 * sync on, reads its library once and marks matching wanted games as owned for every user. One
 * library being down never stops the other, and a run never overlaps the previous one.
 */
export async function runScheduledOwnershipSync(): Promise<void> {
  if (syncRunning) return;
  syncRunning = true;
  try {
    const sources = await enabledSources();
    if (sources.length === 0) return;
    const users = await storage.getAllUsers();
    for (const source of sources) await syncSourceForUsers(source, users);
  } finally {
    syncRunning = false;
  }
}

interface OwnershipSource {
  source: string;
  list: () => Promise<Set<number>>;
  /** The source is still switched on, with the same address, after the listing was read. */
  stillAuthorized: () => Promise<boolean>;
}

async function enabledSources(): Promise<OwnershipSource[]> {
  const [retrom, gaseous] = await Promise.all([readRetromSettings(), readGaseousSettings()]);
  const sources: OwnershipSource[] = [];
  if (retrom.enabled && retrom.syncOwned && retrom.url) {
    sources.push({
      source: "retrom",
      list: () => retromClient.listIgdbIds(retrom),
      stillAuthorized: async () => {
        const now = await readRetromSettings();
        return now.enabled && now.syncOwned && now.url === retrom.url;
      },
    });
  }
  if (gaseous.enabled && gaseous.syncOwned && gaseous.url && gaseous.password) {
    sources.push({
      source: "gaseous",
      list: () => gaseousClient.listIgdbIds(gaseous),
      stillAuthorized: async () => {
        const now = await readGaseousSettings();
        return (
          now.enabled &&
          now.syncOwned &&
          now.url === gaseous.url &&
          now.username === gaseous.username
        );
      },
    });
  }
  return sources;
}

/** One library being down, or failing for one user, never stops the rest. */
async function syncSourceForUsers(
  { source, list, stillAuthorized }: OwnershipSource,
  users: { id: string }[]
): Promise<void> {
  let ids: Set<number>;
  try {
    ids = await list();
  } catch (error) {
    logger.warn({ source, error }, "Scheduled ownership sync failed");
    return;
  }
  for (const user of users) {
    try {
      const result = await markOwnedFromLibrary(user.id, source, ids, stillAuthorized);
      if (result.marked > 0) logger.info({ source, ...result }, "Marked games as owned");
    } catch (error) {
      logger.warn({ source, error }, "Ownership sync failed for one user");
    }
  }
}
