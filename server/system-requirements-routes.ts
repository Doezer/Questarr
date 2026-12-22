import { Router } from "express";
import { authenticateToken } from "./auth.js";
import { sensitiveEndpointLimiter, sanitizeGameId, validateRequest } from "./middleware.js";
import { refreshGameRequirements } from "./system-requirements.js";
import { createGameRefreshHandler } from "./game-refresh.js";

const router = Router();

/** Re-fetch Steam's system requirements for one game right now. */
router.post(
  "/api/games/:id/requirements/refresh",
  authenticateToken,
  sensitiveEndpointLimiter,
  sanitizeGameId,
  validateRequest,
  createGameRefreshHandler(refreshGameRequirements, {
    failureLog: "System requirements lookup failed",
    failureMessage: "Steam could not be reached",
  })
);

export const systemRequirementsRoutes = router;
