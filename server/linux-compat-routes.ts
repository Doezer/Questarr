import { Router } from "express";
import { authenticateToken } from "./auth.js";
import { sensitiveEndpointLimiter, sanitizeGameId, validateRequest } from "./middleware.js";
import { refreshGameLinuxCompat } from "./linux-compat.js";
import { createGameRefreshHandler } from "./game-refresh.js";

const router = Router();

/** Re-check ProtonDB and Steam Deck compatibility for one game right now. */
router.post(
  "/api/games/:id/linux-compat/refresh",
  authenticateToken,
  sensitiveEndpointLimiter,
  sanitizeGameId,
  validateRequest,
  createGameRefreshHandler(refreshGameLinuxCompat, {
    failureLog: "Linux compatibility lookup failed",
    failureMessage: "ProtonDB and Steam could not be reached",
  })
);

export const linuxCompatRoutes = router;
