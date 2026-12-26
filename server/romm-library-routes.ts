import { Router } from "express";
import { authenticateToken } from "./auth.js";
import { RommError, readRommSettings } from "./romm.js";
import { getRommLibrary } from "./romm-library-import.js";
import {
  getRommLibraryJob,
  retryRommLibraryJob,
  startRommLibraryJob,
  rommLibrarySelectionSchema,
  RommLibraryBusyError,
} from "./romm-library-jobs.js";
import { storage } from "./storage.js";
import { igdbClient } from "./igdb.js";
import type { User } from "../shared/schema.js";

/** Library import from the RomM connection configured in Settings → Import → RomM. */
export const rommLibraryRoutes = Router();
const notConnected = "Enable RomM in Settings → Import → RomM first.";

rommLibraryRoutes.use("/api/romm/library", authenticateToken, (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

rommLibraryRoutes.get("/api/romm/library/status", async (_req, res) => {
  try {
    const settings = await readRommSettings();
    res.json({ connected: Boolean(settings.enabled && settings.url && settings.apiToken) });
  } catch {
    res.status(500).json({ error: "Could not load the RomM status." });
  }
});

rommLibraryRoutes.get("/api/romm/library/import/jobs/current", async (req, res) => {
  try {
    return res.json({ job: await getRommLibraryJob((req.user as User).id) });
  } catch {
    return res.status(500).json({ error: "Could not load import progress." });
  }
});

rommLibraryRoutes.get("/api/romm/library", async (req, res) => {
  const user = req.user as User;
  try {
    const [romm, library] = await Promise.all([
      getRommLibrary(),
      storage.getUserGames(user.id, true),
    ]);
    if (!romm) return res.status(400).json({ error: notConnected });
    const tracked = new Set(library.flatMap((game) => (game.igdbId == null ? [] : [game.igdbId])));
    const { groups, unmatchedRoms } = romm;
    return res.json({
      note:
        unmatchedRoms > 0
          ? `${unmatchedRoms.toLocaleString("en-US")} ROMs skipped: RomM has not matched them to IGDB, so they cannot be imported exactly.`
          : undefined,
      games: groups.map(({ roms: _roms, ...game }) => ({
        ...game,
        alreadyTracked: tracked.has(game.rommGameId),
      })),
    });
  } catch (error) {
    if (error instanceof RommError) return res.status(502).json({ error: error.message });
    return res.status(502).json({ error: "Could not read your RomM library. Try again." });
  }
});

async function importBlocker(): Promise<string | null> {
  const settings = await readRommSettings();
  if (!settings.enabled || !settings.url || !settings.apiToken) return notConnected;
  if (!(await igdbClient.isConfigured())) return "Configure IGDB in Settings first.";
  return null;
}

rommLibraryRoutes.post("/api/romm/library/import/jobs", async (req, res) => {
  const parsed = rommLibrarySelectionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Select between 1 and 20,000 games." });
  const userId = (req.user as User).id;
  try {
    const blocker = await importBlocker();
    if (blocker) return res.status(400).json({ error: blocker });
    return res.status(202).json({ job: await startRommLibraryJob(userId, parsed.data.ids) });
  } catch (error) {
    const busy = error instanceof RommLibraryBusyError;
    return res.status(busy ? 409 : 500).json({
      error: busy
        ? "An import is already running. Follow its progress below."
        : "Could not start the import. Try again.",
    });
  }
});

rommLibraryRoutes.post("/api/romm/library/import/jobs/retry", async (req, res) => {
  const userId = (req.user as User).id;
  try {
    const blocker = await importBlocker();
    if (blocker) return res.status(400).json({ error: blocker });
    const job = await retryRommLibraryJob(userId);
    return job
      ? res.status(202).json({ job })
      : res.status(400).json({ error: "No unfinished games to retry." });
  } catch (error) {
    const busy = error instanceof RommLibraryBusyError;
    return res.status(busy ? 409 : 500).json({
      error: busy ? "An import is already running." : "Could not retry the import. Try again.",
    });
  }
});
