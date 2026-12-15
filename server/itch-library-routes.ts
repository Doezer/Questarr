import { Router } from "express";
import { authenticateToken } from "./auth.js";
import { sensitiveEndpointLimiter } from "./middleware.js";
import {
  getItchApiKey,
  getItchOwnedGames,
  saveItchApiKey,
  ItchAuthError,
  ItchRequestError,
} from "./itch.js";
import {
  getItchLibraryJob,
  getResolvedItchGames,
  retryItchLibraryJob,
  startItchLibraryJob,
  itchLibrarySelectionSchema,
  ItchLibraryBusyError,
} from "./itch-library-jobs.js";
import { storage } from "./storage.js";
import { igdbClient } from "./igdb.js";
import type { User } from "../shared/schema.js";

export const itchLibraryRoutes = Router();
const noKey = { error: "Save your itch.io API key first." };

itchLibraryRoutes.use("/api/itch", authenticateToken, (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

itchLibraryRoutes.get("/api/itch", async (req, res) => {
  try {
    res.json({ configured: Boolean(await getItchApiKey((req.user as User).id)) });
  } catch {
    res.status(500).json({ error: "Could not load the itch.io status." });
  }
});

itchLibraryRoutes.put("/api/itch/credentials", sensitiveEndpointLimiter, async (req, res) => {
  const { apiKey } = (req.body ?? {}) as { apiKey?: unknown };
  const trimmed = typeof apiKey === "string" ? apiKey.trim() : null;
  if (trimmed === null || (trimmed && !/^[A-Za-z0-9_-]{16,128}$/.test(trimmed))) {
    return res.status(400).json({ error: "Enter your itch.io API key (letters and digits only)." });
  }
  try {
    await saveItchApiKey((req.user as User).id, trimmed);
    return res.json({ configured: Boolean(trimmed) });
  } catch (error) {
    if (error instanceof ItchAuthError) return res.status(400).json({ error: error.message });
    if (error instanceof ItchRequestError) return res.status(502).json({ error: error.message });
    return res.status(500).json({ error: "Could not save the itch.io API key." });
  }
});

itchLibraryRoutes.get("/api/itch/library/import/jobs/current", async (req, res) => {
  try {
    return res.json({ job: await getItchLibraryJob((req.user as User).id) });
  } catch {
    return res.status(500).json({ error: "Could not load import progress." });
  }
});

itchLibraryRoutes.get("/api/itch/library", async (req, res) => {
  const user = req.user as User;
  try {
    const apiKey = await getItchApiKey(user.id);
    if (!apiKey) return res.status(400).json(noKey);
    const [games, resolved, library] = await Promise.all([
      getItchOwnedGames(apiKey),
      getResolvedItchGames(user.id),
      storage.getUserGames(user.id, true),
    ]);
    const tracked = new Set(library.flatMap((game) => (game.igdbId == null ? [] : [game.igdbId])));
    return res.json({
      games: games.map((game) => {
        const igdbId = resolved.get(game.itchGameId);
        return { ...game, alreadyTracked: igdbId !== undefined && tracked.has(igdbId) };
      }),
    });
  } catch (error) {
    if (error instanceof ItchAuthError) return res.status(400).json({ error: error.message });
    return res.status(502).json({ error: "Could not read your itch.io library. Try again." });
  }
});

/** The key and IGDB prerequisites of an import; the answer to send when one is missing. */
async function importBlocker(userId: string): Promise<string | null> {
  if (!(await getItchApiKey(userId))) return noKey.error;
  if (!(await igdbClient.isConfigured())) return "Configure IGDB in Settings first.";
  return null;
}

itchLibraryRoutes.post("/api/itch/library/import/jobs", async (req, res) => {
  const parsed = itchLibrarySelectionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Select between 1 and 20,000 games." });
  const userId = (req.user as User).id;
  try {
    const blocker = await importBlocker(userId);
    if (blocker) return res.status(400).json({ error: blocker });
    return res.status(202).json({ job: await startItchLibraryJob(userId, parsed.data.gameIds) });
  } catch (error) {
    const busy = error instanceof ItchLibraryBusyError;
    return res.status(busy ? 409 : 500).json({
      error: busy
        ? "An import is already running. Follow its progress below."
        : "Could not start the import. Try again.",
    });
  }
});

itchLibraryRoutes.post("/api/itch/library/import/jobs/retry", async (req, res) => {
  const userId = (req.user as User).id;
  try {
    // Checked first so a rejected request leaves the saved results untouched.
    const blocker = await importBlocker(userId);
    if (blocker) return res.status(400).json({ error: blocker });
    const job = await retryItchLibraryJob(userId);
    return job
      ? res.status(202).json({ job })
      : res.status(400).json({ error: "No unfinished games to retry." });
  } catch (error) {
    const busy = error instanceof ItchLibraryBusyError;
    return res.status(busy ? 409 : 500).json({
      error: busy ? "An import is already running." : "Could not retry the import. Try again.",
    });
  }
});
