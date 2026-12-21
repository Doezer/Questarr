import { Router, type Request, type Response } from "express";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { sensitiveEndpointLimiter, sanitizeGameId, validateRequest } from "./middleware.js";
import { refreshGameRequirements } from "./system-requirements.js";
import type { User } from "../shared/schema.js";

const router = Router();

/** Re-fetch Steam's system requirements for one game right now. */
router.post(
  "/api/games/:id/requirements/refresh",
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
      const updated = await refreshGameRequirements(game);
      return res.json(updated);
    } catch (error) {
      routesLogger.warn({ error }, "System requirements lookup failed");
      return res.status(502).json({ error: "Steam could not be reached" });
    }
  }
);

export const systemRequirementsRoutes = router;
