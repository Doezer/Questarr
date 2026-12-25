import fs from "node:fs";
import path from "node:path";
import { storage } from "./storage.js";
import { routesLogger } from "./logger.js";
import { screenshotsRootDir } from "./game-journal-routes.js";

/** Folders a game deletion moves a game's media into: `<gameId>.deleting-<uuid>`. */
export const MOVED_ASIDE_MEDIA_PATTERN = /^([0-9a-f-]{36})\.deleting-[0-9a-f-]{36}$/i;

/**
 * Settles media folders left behind by a game deletion that was interrupted (process stop) or whose
 * final cleanup failed. A folder whose game still exists is moved back into place (or kept and logged if the game
 * already has a media folder); one whose game is gone is discarded. Runs at startup, before requests are served, so no deletion is in flight.
 */
export async function recoverMovedAsideMedia(): Promise<void> {
  const root = screenshotsRootDir();
  let names: string[];
  try {
    names = await fs.promises.readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const name of names) {
    const match = MOVED_ASIDE_MEDIA_PATTERN.exec(name);
    if (!match?.[1]) continue;
    const gameId = match[1];
    const aside = path.join(root, name);
    const canonical = path.join(root, gameId);
    try {
      const game = await storage.getGame(gameId);
      const canonicalExists = await fs.promises.stat(canonical).then(
        () => true,
        () => false
      );
      if (game && !canonicalExists) {
        await fs.promises.rename(aside, canonical);
        routesLogger.info({ gameId }, "restored game media left aside by an interrupted deletion");
      } else if (game) {
        // The live game already has a media folder again; keep the parked copy for a manual look
        // rather than discarding files that no other copy exists of.
        routesLogger.warn({ gameId, aside }, "kept moved-aside game media: game folder exists");
      } else {
        await fs.promises.rm(aside, { recursive: true, force: true });
        routesLogger.info({ gameId }, "discarded game media left aside by a deletion");
      }
    } catch (error) {
      routesLogger.warn({ error, gameId, aside }, "could not settle moved-aside game media");
    }
  }
}
