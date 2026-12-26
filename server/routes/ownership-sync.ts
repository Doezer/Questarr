import type { Request, Response } from "express";
import { routesLogger as logger } from "../logger.js";
import { markOwnedFromLibrary } from "../library-ownership.js";

/** Handler of `POST /sync-owned` for a library integration: lists its IGDB ids, then marks games. */
export function ownershipSyncHandler<S extends { enabled: boolean }>(
  name: string,
  source: string,
  readSettings: () => Promise<S>,
  listIgdbIds: (settings: S) => Promise<Set<number>>
) {
  return async (req: Request, res: Response) => {
    try {
      const settings = await readSettings();
      if (!settings.enabled) {
        res.status(409).json({ error: `${name} integration is disabled` });
        return;
      }
      const ids = await listIgdbIds(settings);
      res.json(await markOwnedFromLibrary(req.user!.id, source, ids));
    } catch (error) {
      logger.warn({ error }, `${name} ownership sync failed`);
      res.status(502).json({
        error: error instanceof Error ? error.message : `${name} ownership sync failed`,
      });
    }
  };
}
