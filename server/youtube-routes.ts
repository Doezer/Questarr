import { Router, type Request, type Response } from "express";
import z from "zod";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { sanitizeGameId, sensitiveEndpointLimiter, validateRequest } from "./middleware.js";
import { parseYouTubeLink, youTubeLink } from "../shared/youtube.js";
import type { User } from "../shared/schema.js";

const router = Router();

/** The soundtrack link saved for a game. The server never requests it. */
const linkKey = (gameId: string) => `youtube.soundtrack.${gameId}`;

const bodySchema = z.object({ url: z.string().max(2048) });

/** The game's id when the game belongs to the user; otherwise answers 404. */
async function ownedGameId(req: Request, res: Response): Promise<string | null> {
  const { id } = req.params as { id: string };
  const game = await storage.getGame(id);
  if (!game || game.userId !== (req.user as User).id) {
    res.status(404).json({ error: "Game not found" });
    return null;
  }
  return game.id;
}

async function savedLink(gameId: string) {
  const raw = await storage.getSystemConfig(linkKey(gameId));
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as { videoId?: unknown; playlistId?: unknown };
    return youTubeLink(saved.videoId, saved.playlistId);
  } catch {
    return null;
  }
}

function sendError(res: Response, error: unknown, message: string) {
  routesLogger.error({ error }, message);
  return res.status(500).json({ error: message });
}

router.get(
  "/api/games/:id/youtube",
  authenticateToken,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await ownedGameId(req, res);
      if (gameId) res.json({ link: await savedLink(gameId) });
    } catch (error) {
      sendError(res, error, "Failed to read the YouTube link");
    }
  }
);

router.put(
  "/api/games/:id/youtube",
  sensitiveEndpointLimiter,
  authenticateToken,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    const body = bodySchema.safeParse(req.body);
    const link = body.success ? parseYouTubeLink(body.data.url) : null;
    if (!link) {
      res.status(400).json({ error: "Paste a YouTube video or playlist link" });
      return;
    }
    try {
      const gameId = await ownedGameId(req, res);
      if (!gameId) return;
      await storage.setSystemConfig(linkKey(gameId), JSON.stringify(link));
      res.json({ link });
    } catch (error) {
      sendError(res, error, "Failed to save the YouTube link");
    }
  }
);

router.delete(
  "/api/games/:id/youtube",
  sensitiveEndpointLimiter,
  authenticateToken,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await ownedGameId(req, res);
      if (!gameId) return;
      await storage.setSystemConfig(linkKey(gameId), "");
      res.json({ link: null });
    } catch (error) {
      sendError(res, error, "Failed to remove the YouTube link");
    }
  }
);

export const youtubeRoutes = router;
