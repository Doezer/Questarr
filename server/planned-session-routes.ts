import { Router, type Request, type Response } from "express";
import { param, query } from "express-validator";
import { z } from "zod";

import { storage, PlannedSessionConflictError } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { validateRequest } from "./middleware.js";
import {
  insertPlannedSessionSchema,
  updatePlannedSessionSchema,
  type User,
} from "../shared/schema.js";
import { buildPlannedSessionsIcs } from "./planned-session-ics.js";

const router = Router();
const logger = routesLogger;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sanitizeIdParam = [
  param("sessionId").trim().matches(UUID).withMessage("Invalid session ID format"),
];

// Accepts "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm[:ss[.sss]]" with an optional zone, and rejects
// impossible calendar dates (2026-02-30) that Date would silently roll over.
const RANGE_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(.+))?$/;
const RANGE_TIME = /^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/;

export function isValidRangeBound(value: string): boolean {
  const match = RANGE_DATE.exec(value);
  if (!match) return false;
  const [, year, month, day, time] = match;
  if (time !== undefined && !RANGE_TIME.test(time)) return false;
  const probe = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const calendarOk =
    probe.getUTCFullYear() === Number(year) &&
    probe.getUTCMonth() === Number(month) - 1 &&
    probe.getUTCDate() === Number(day);
  return calendarOk && !Number.isNaN(new Date(value).getTime());
}

const validateRange = [
  query("from")
    .optional()
    .custom((value) => typeof value === "string" && isValidRangeBound(value))
    .withMessage("from must be an ISO date"),
  query("to")
    .optional()
    .custom((value) => typeof value === "string" && isValidRangeBound(value))
    .withMessage("to must be an ISO date"),
];

function parseRange(req: Request): { from?: Date; to?: Date } {
  const { from, to } = req.query as { from?: string; to?: string };
  const range: { from?: Date; to?: Date } = {};
  if (from) range.from = new Date(from);
  if (to) range.to = new Date(to);
  return range;
}

async function sendIcs(res: Response, userId: string, sessionId?: string) {
  const sessions = sessionId
    ? [await storage.getPlannedSession(sessionId, userId)].filter((s) => s !== undefined)
    : await storage.getPlannedSessions(userId);
  if (sessionId && sessions.length === 0) {
    return res.status(404).json({ error: "Planned session not found" });
  }
  const entries = await Promise.all(
    sessions.map(async (session) => ({ session, game: await storage.getGame(session.gameId) }))
  );
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${sessionId ? "questarr-session" : "questarr-sessions"}.ics"`
  );
  return res.send(buildPlannedSessionsIcs(entries));
}

// GET /api/planned-sessions - Sessions of the current user, optionally within [from, to)
router.get(
  "/api/planned-sessions",
  authenticateToken,
  ...validateRange,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const user = req.user as User;
      return res.json(await storage.getPlannedSessions(user.id, parseRange(req)));
    } catch (error) {
      logger.error({ error }, "Failed to get planned sessions");
      return res.status(500).json({ error: "Failed to get planned sessions" });
    }
  }
);

// GET /api/planned-sessions/export.ics - Every session as one calendar file
router.get(
  "/api/planned-sessions/export.ics",
  authenticateToken,
  async (req: Request, res: Response) => {
    try {
      return await sendIcs(res, (req.user as User).id);
    } catch (error) {
      logger.error({ error }, "Failed to export planned sessions");
      return res.status(500).json({ error: "Failed to export planned sessions" });
    }
  }
);

// GET /api/planned-sessions/:sessionId/ics - One session as a calendar event
router.get(
  "/api/planned-sessions/:sessionId/ics",
  authenticateToken,
  ...sanitizeIdParam,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params as { sessionId: string };
      return await sendIcs(res, (req.user as User).id, sessionId);
    } catch (error) {
      logger.error({ error }, "Failed to export planned session");
      return res.status(500).json({ error: "Failed to export planned session" });
    }
  }
);

// POST /api/planned-sessions - Plan a session on a game
router.post("/api/planned-sessions", authenticateToken, async (req: Request, res: Response) => {
  try {
    const user = req.user as User;
    const validated = insertPlannedSessionSchema.parse(req.body);
    const session = await storage.createPlannedSession({ userId: user.id, ...validated });
    if (!session) return res.status(404).json({ error: "Game not found" });
    return res.status(201).json(session);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues[0]?.message ?? "Validation failed" });
    }
    logger.error({ error }, "Failed to create planned session");
    return res.status(500).json({ error: "Failed to create planned session" });
  }
});

// PATCH /api/planned-sessions/:sessionId
router.patch(
  "/api/planned-sessions/:sessionId",
  authenticateToken,
  ...sanitizeIdParam,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const user = req.user as User;
      const { sessionId } = req.params as { sessionId: string };
      const validated = updatePlannedSessionSchema.parse(req.body);
      if (Object.keys(validated).length === 0) {
        return res.status(400).json({ error: "At least one field must be provided" });
      }
      const session = await storage.updatePlannedSession(sessionId, user.id, validated);
      if (!session) return res.status(404).json({ error: "Planned session not found" });
      return res.json(session);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues[0]?.message ?? "Validation failed" });
      }
      if (error instanceof PlannedSessionConflictError) {
        return res.status(409).json({ error: error.message });
      }
      logger.error({ error }, "Failed to update planned session");
      return res.status(500).json({ error: "Failed to update planned session" });
    }
  }
);

// DELETE /api/planned-sessions/:sessionId
router.delete(
  "/api/planned-sessions/:sessionId",
  authenticateToken,
  ...sanitizeIdParam,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const user = req.user as User;
      const { sessionId } = req.params as { sessionId: string };
      const deleted = await storage.deletePlannedSession(sessionId, user.id);
      if (!deleted) return res.status(404).json({ error: "Planned session not found" });
      return res.status(204).send();
    } catch (error) {
      logger.error({ error }, "Failed to delete planned session");
      return res.status(500).json({ error: "Failed to delete planned session" });
    }
  }
);

export default router;
