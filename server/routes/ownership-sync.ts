import type { Request, Response } from "express";
import { routesLogger as logger } from "../logger.js";
import { markOwnedFromLibrary } from "../library-ownership.js";

/** Handler of `POST /sync-owned` for a library integration: lists its IGDB ids, then marks games. */
export function ownershipSyncHandler<S extends { enabled: boolean }>(
  name: string,
  source: string,
  readSettings: () => Promise<S>,
  listIgdbIds: (settings: S) => Promise<Set<number>>,
  /** Whether settings read later still point at the same, enabled server. */
  sameSource: (admitted: S, current: S) => boolean,
  /** Settings the page can send as `expected`; a mismatch means the page shows another source. */
  expectedKeys: Array<keyof S & string> = []
) {
  return async (req: Request, res: Response) => {
    try {
      const settings = await readSettings();
      if (!settings.enabled) {
        res.status(409).json({ error: `${name} integration is disabled` });
        return;
      }
      const expected = (req.body ?? {}) as Record<string, unknown>;
      if (
        expectedKeys.some(
          (key) => typeof expected[key] === "string" && expected[key] !== settings[key]
        )
      ) {
        res.status(409).json({
          error: `${name} settings changed since this page loaded; reload the page and try again`,
        });
        return;
      }
      const ids = await listIgdbIds(settings);
      res.json(
        await markOwnedFromLibrary(req.user!.id, source, ids, async () => {
          const current = await readSettings();
          return current.enabled && sameSource(settings, current);
        })
      );
    } catch (error) {
      logger.warn({ error }, `${name} ownership sync failed`);
      res.status(502).json({
        error: error instanceof Error ? error.message : `${name} ownership sync failed`,
      });
    }
  };
}
