import { storage } from "./storage.js";
import { notifyUser } from "./socket.js";
import { routesLogger } from "./logger.js";
import { normalizeTitle } from "../shared/title-utils.js";
import type { Game } from "../shared/schema.js";

/**
 * Stores the Steam App ID a Playnite library sends on the Questarr game it matched, when that game
 * has none. The id comes from the user's own Steam library, so it needs no IGDB lookup.
 *
 * An id another game already carries is not given to a second one, and nothing is linked when
 * several games share the title: the title alone cannot say which of them Playnite means.
 *
 * The id is a bonus on top of the sync or import, so a failed write is logged and does not fail
 * the request: the next sync tries again.
 */
export function createSteamAppIdLinker(library: Game[], userId: string) {
  const taken = new Set<number>();
  const titleCounts = new Map<string, number>();
  /** Counts a game, including one added while the request runs. */
  const add = (game: Game): void => {
    if (game.steamAppId) taken.add(game.steamAppId);
    const key = normalizeTitle(game.title);
    if (key) titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
  };
  library.forEach(add);

  /** True when the id was stored on the game. */
  const link = async (game: Game | undefined, steamAppId: number | undefined): Promise<boolean> => {
    if (!game || !steamAppId || game.steamAppId != null || taken.has(steamAppId)) return false;
    if ((titleCounts.get(normalizeTitle(game.title)) ?? 0) > 1) return false;

    try {
      const linked = await storage.linkSteamAppId(game.id, game.igdbId ?? null, steamAppId, {
        unclaimedOnly: true,
      });
      if (!linked) return false;
    } catch (error) {
      routesLogger.warn({ error, gameId: game.id }, "Could not store the Steam app id");
      return false;
    }
    taken.add(steamAppId);
    // The caller's copy, so a second entry for the same game in this request sees the id.
    game.steamAppId = steamAppId;
    notifyUser("gameUpdated", game.id, userId);
    return true;
  };

  return { add, link };
}
