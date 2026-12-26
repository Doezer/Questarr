import { Router } from "express";
import { authenticateToken } from "./auth.js";
import { GogAuthError } from "./gog.js";
import { gogAccount } from "./gog-sync.js";
import { getGogOwnedGames } from "./gog-library.js";
import {
  getGogLibraryJob,
  getResolvedGogGames,
  retryGogLibraryJob,
  startGogLibraryJob,
  gogLibrarySelectionSchema,
  GogLibraryBusyError,
} from "./gog-library-jobs.js";
import { wholeTitleKey } from "./itch-library-import.js";
import { storage } from "./storage.js";
import { igdbClient } from "./igdb.js";
import type { User } from "../shared/schema.js";

/**
 * Library import of the saved GOG account. The account is the one of the achievements sync
 * (Settings, Achievements, GOG): there is no second sign-in.
 */
export const gogLibraryRoutes = Router();
const noAccount = "Connect your GOG account first (Settings, Achievements, GOG tab).";

gogLibraryRoutes.use("/api/gog/library", authenticateToken, (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

gogLibraryRoutes.get("/api/gog/library/import/jobs/current", async (req, res) => {
  try {
    return res.json({ job: await getGogLibraryJob((req.user as User).id) });
  } catch {
    return res.status(500).json({ error: "Could not load import progress." });
  }
});

gogLibraryRoutes.get("/api/gog/library", async (req, res) => {
  const user = req.user as User;
  try {
    const [games, resolved, library] = await Promise.all([
      getGogOwnedGames(user.id),
      getResolvedGogGames(user.id),
      storage.getUserGames(user.id, true),
    ]);
    if (!games) return res.status(400).json({ error: noAccount });
    const tracked = new Set(library.flatMap((game) => (game.igdbId == null ? [] : [game.igdbId])));
    // Titles only stand in for an IGDB id when the library entry has none, like the importer.
    const titles = new Set(
      library.filter((game) => game.igdbId == null).map((game) => wholeTitleKey(game.title))
    );
    return res.json({
      games: games.map((game) => {
        const igdbId = resolved.get(game.gogProductId);
        const known = igdbId !== undefined && tracked.has(igdbId);
        return { ...game, alreadyTracked: known || titles.has(wholeTitleKey(game.title)) };
      }),
    });
  } catch (error) {
    if (error instanceof GogAuthError) return res.status(400).json({ error: error.message });
    return res.status(502).json({ error: "Could not read your GOG library. Try again." });
  }
});

/** The account and IGDB prerequisites of an import; the answer to send when one is missing. */
async function importBlocker(userId: string): Promise<string | null> {
  if (!(await gogAccount.getCredentials(userId))) return noAccount;
  if (!(await igdbClient.isConfigured())) return "Configure IGDB in Settings first.";
  return null;
}

gogLibraryRoutes.post("/api/gog/library/import/jobs", async (req, res) => {
  const parsed = gogLibrarySelectionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Select between 1 and 20,000 games." });
  const userId = (req.user as User).id;
  try {
    const blocker = await importBlocker(userId);
    if (blocker) return res.status(400).json({ error: blocker });
    return res.status(202).json({ job: await startGogLibraryJob(userId, parsed.data.ids) });
  } catch (error) {
    const busy = error instanceof GogLibraryBusyError;
    return res.status(busy ? 409 : 500).json({
      error: busy
        ? "An import is already running. Follow its progress below."
        : "Could not start the import. Try again.",
    });
  }
});

gogLibraryRoutes.post("/api/gog/library/import/jobs/retry", async (req, res) => {
  const userId = (req.user as User).id;
  try {
    // Checked first so a rejected request leaves the saved results untouched.
    const blocker = await importBlocker(userId);
    if (blocker) return res.status(400).json({ error: blocker });
    const job = await retryGogLibraryJob(userId);
    return job
      ? res.status(202).json({ job })
      : res.status(400).json({ error: "No unfinished games to retry." });
  } catch (error) {
    const busy = error instanceof GogLibraryBusyError;
    return res.status(busy ? 409 : 500).json({
      error: busy ? "An import is already running." : "Could not retry the import. Try again.",
    });
  }
});
