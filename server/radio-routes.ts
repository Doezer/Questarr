import { Router, type Request, type Response } from "express";
import z from "zod";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { radioRateLimiter } from "./middleware.js";
import { excludeFilteredContent, getContentFilterFlags } from "./content-filter.js";
import { radioBatch } from "./radio.js";
import { ACQUIRED_GAME_STATUSES, type User } from "../shared/schema.js";

const router = Router();

const querySchema = z.object({
  /** One status, or every game the user has. */
  status: z.enum(["all", ...ACQUIRED_GAME_STATUSES]).default("all"),
  genre: z.string().max(100).default(""),
});

router.get(
  "/api/radio",
  radioRateLimiter,
  authenticateToken,
  async (req: Request, res: Response) => {
    const query = querySchema.safeParse(req.query);
    if (!query.success) return res.status(400).json({ error: "Invalid radio filter" });
    try {
      const userId = (req.user as User).id;
      const { status, genre } = query.data;
      const statuses = status === "all" ? [...ACQUIRED_GAME_STATUSES] : [status];
      // The same content preferences as the Library.
      const games = excludeFilteredContent(
        await storage.getUserGames(userId, false, statuses),
        await getContentFilterFlags(userId)
      );
      const matching = genre ? games.filter((g) => g.genres?.includes(genre)) : games;
      return res.json(await radioBatch(matching, userId));
    } catch (error) {
      routesLogger.error({ error }, "Error building the radio");
      return res.status(500).json({ error: "Failed to start the radio" });
    }
  }
);

export const radioRoutes = router;
