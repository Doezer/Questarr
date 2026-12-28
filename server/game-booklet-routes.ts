import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { igdbClient } from "./igdb.js";
import { routesLogger } from "./logger.js";
import { requireOwnedGame } from "./game-route-helpers.js";
import { sanitizeGameId, validateRequest } from "./middleware.js";
import { updateGameNoteSchema, type User } from "../shared/schema.js";

const router = Router();

// Notes autosave after every typing pause, on blur and on page turns, so they cannot share the
// 30-per-minute budget of other write endpoints. Same opt-out as the other limiters (tests and
// the e2e harness only, never in production).
const notesSaveLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  message: "Too many requests, please try again later",
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => {
    const env = process.env.NODE_ENV;
    return process.env.DISABLE_RATE_LIMITS === "true" && (env === "development" || env === "test");
  },
});

/**
 * Everything the generated booklet is built from, in one response. The story text comes from
 * IGDB when the game has an IGDB id; IGDB being down only leaves the story out.
 */
router.get(
  "/api/games/:id/booklet",
  authenticateToken,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await requireOwnedGame(req, res);
      if (!gameId) return;
      const user = req.user as User;
      const game = await storage.getGame(gameId);
      if (!game) return res.status(404).json({ error: "Game not found" });

      let story: { storyline?: string; summary?: string } = {};
      if (game.igdbId) {
        try {
          story = await igdbClient.getGameStory(game.igdbId);
        } catch (error) {
          routesLogger.warn({ error, gameId }, "Could not load the story text for the booklet");
        }
      }
      // Fall back to the summary we stored when the game was added.
      const summary = story.summary ?? game.summary ?? undefined;
      const note = await storage.getGameNote(gameId, user.id);

      return res.json({
        title: game.title,
        coverUrl: game.coverUrl ?? null,
        storyline: story.storyline ?? null,
        summary: summary ?? null,
        screenshots: game.screenshots ?? [],
        notes: note?.body ?? "",
        notesRevision: note?.updatedAt?.getTime() ?? null,
      });
    } catch (error) {
      routesLogger.error({ error }, "Error building the booklet");
      return res.status(500).json({ error: "Could not build the booklet" });
    }
  }
);

router.put(
  "/api/games/:id/booklet/notes",
  authenticateToken,
  notesSaveLimiter,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await requireOwnedGame(req, res);
      if (!gameId) return;
      const parsed = updateGameNoteSchema.safeParse(req.body);
      if (!parsed.success) {
        const badRevision = parsed.error.issues.some((issue) => issue.path[0] === "baseRevision");
        return res.status(400).json({
          error: badRevision
            ? "baseRevision must be a whole number or null"
            : "Notes can be at most 10,000 characters",
        });
      }
      // Plain text only: drop control characters but keep tabs and line breaks.
      // eslint-disable-next-line no-control-regex
      const body = parsed.data.body.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
      const user = req.user as User;
      const { baseRevision } = parsed.data;
      if (baseRevision === undefined) {
        const saved = await storage.saveGameNote(gameId, user.id, body);
        return res.json({ notes: saved.body, revision: saved.updatedAt?.getTime() ?? null });
      }
      const saved = await storage.saveGameNoteIfRevision(gameId, user.id, body, baseRevision);
      if (!saved) {
        // Another tab (or a late request) saved first: hand back what is stored now.
        const current = await storage.getGameNote(gameId, user.id);
        return res.status(409).json({
          error: "The notes were changed elsewhere",
          notes: current?.body ?? "",
          revision: current?.updatedAt?.getTime() ?? null,
        });
      }
      return res.json({ notes: saved.body, revision: saved.updatedAt?.getTime() ?? null });
    } catch (error) {
      routesLogger.error({ error }, "Error saving the booklet notes");
      return res.status(500).json({ error: "Could not save the notes" });
    }
  }
);

export { router as gameBookletRoutes };
