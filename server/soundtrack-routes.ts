import { Router, type Request, type Response } from "express";
import path from "node:path";
import fs from "fs-extra";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { sanitizeGameId, validateRequest } from "./middleware.js";
import { assertWithinRoots, isSensitivePath } from "./path-security.js";
import { AUDIO_MIME_TYPES, decodeTrackId, getSoundtrack } from "./soundtrack.js";
import type { User } from "../shared/schema.js";

const router = Router();

/** Returns the game's folder when the game belongs to the user and has one on disk. */
async function requireGameFolder(
  req: Request,
  res: Response,
  forStream = false
): Promise<string | null> {
  const { id } = req.params as { id: string };
  const user = req.user as User;
  const game = await storage.getGame(id);
  if (!game || game.userId !== user.id) {
    res.status(404).json({ error: "Game not found" });
    return null;
  }
  if (!game.libraryPath || !(await fs.pathExists(game.libraryPath))) {
    if (forStream) res.status(404).json({ error: "Track not found" });
    else res.json({ tracks: [] });
    return null;
  }
  if (await isSensitivePath(game.libraryPath)) {
    res.status(403).json({ error: "Game folder is not accessible" });
    return null;
  }
  return game.libraryPath;
}

router.get(
  "/api/games/:id/soundtrack",
  authenticateToken,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const folder = await requireGameFolder(req, res);
      if (!folder) return;
      res.json({ tracks: await getSoundtrack(folder) });
    } catch (error) {
      routesLogger.error({ error }, "Error listing soundtrack");
      res.status(500).json({ error: "Failed to list soundtrack" });
    }
  }
);

router.get(
  "/api/games/:id/soundtrack/tracks/:trackId/stream",
  authenticateToken,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { trackId } = req.params as { trackId: string };
      const relative = decodeTrackId(trackId);
      const mime = relative ? AUDIO_MIME_TYPES[path.extname(relative).toLowerCase()] : undefined;
      if (!relative || !mime) return res.status(404).json({ error: "Track not found" });

      const folder = await requireGameFolder(req, res, true);
      if (!folder) return;

      const root = path.resolve(folder);
      const filePath = path.resolve(root, relative);
      try {
        await assertWithinRoots(filePath, [root], "Track is outside the game folder");
      } catch {
        return res.status(404).json({ error: "Track not found" });
      }
      const stat = await fs.stat(filePath).catch(() => null);
      if (!stat?.isFile()) return res.status(404).json({ error: "Track not found" });

      res.type(mime);
      res.setHeader("Cache-Control", "private, max-age=3600");
      // sendFile answers Range requests, which the <audio> element needs to seek.
      return res.sendFile(filePath, { dotfiles: "allow" }, (error) => {
        if (error && !res.headersSent) res.status(404).json({ error: "Track not found" });
      });
    } catch (error) {
      routesLogger.error({ error }, "Error streaming soundtrack track");
      return res.status(500).json({ error: "Failed to stream track" });
    }
  }
);

export const soundtrackRoutes = router;
