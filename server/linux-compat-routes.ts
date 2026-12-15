import { Router, type Request, type Response } from "express";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { sensitiveEndpointLimiter, sanitizeGameId, validateRequest } from "./middleware.js";
import { refreshGameLinuxCompat } from "./linux-compat.js";
import type { User } from "../shared/schema.js";

const router = Router();

/** Re-check ProtonDB and Steam Deck compatibility for one game right now. */
router.post(
  "/api/games/:id/linux-compat/refresh",
  authenticateToken,
  sensitiveEndpointLimiter,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params as { id: string };
      const user = req.user as User;
      const game = await storage.getGame(id);
      if (!game || game.userId !== user.id) {
        return res.status(404).json({ error: "Game not found" });
      }
      if (game.steamAppId == null) {
        return res.status(422).json({ error: "This game has no Steam app id to look up" });
      }
      const updated = await refreshGameLinuxCompat(game);
      return res.json(updated);
    } catch (error) {
      routesLogger.warn({ error }, "Linux compatibility lookup failed");
      return res.status(502).json({ error: "ProtonDB and Steam could not be reached" });
    }
  }
);

export const linuxCompatRoutes = router;
