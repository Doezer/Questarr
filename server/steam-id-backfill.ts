import { igdbClient } from "./igdb.js";
import { storage } from "./storage.js";
import { notifyUser } from "./socket.js";
import { igdbLogger } from "./logger.js";

/**
 * Give games that came from IGDB their Steam app id, which Linux compatibility, system
 * requirements and the other Steam lookups need. An id is only filled in, never replaced.
 */
export async function backfillSteamAppIds(): Promise<unknown> {
  const missing = (await storage.getAllGames()).filter(
    (game) => game.steamAppId == null && game.igdbId != null
  );
  if (missing.length === 0) return { skipped: true, message: "No game is missing a Steam app id." };

  const appIds = await igdbClient.getSteamAppIdsByGameIds([
    ...new Set(missing.map((game) => game.igdbId as number)),
  ]);

  let linked = 0;
  for (const { id, igdbId } of missing) {
    const steamAppId = appIds.get(igdbId as number);
    if (steamAppId === undefined) continue;
    // Read again: a Steam sync or import may have linked the game while IGDB was answering.
    const current = await storage.getGame(id);
    if (!current || current.steamAppId != null || current.igdbId !== igdbId) continue;
    const updated = await storage.updateGame(id, { steamAppId });
    if (updated?.userId) notifyUser("gameUpdated", updated.id, updated.userId);
    linked++;
  }
  igdbLogger.info({ linked, missing: missing.length }, "Filled in missing Steam app ids");
  return undefined;
}
