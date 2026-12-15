import { Router, type Request, type Response } from "express";
import { param } from "express-validator";
import { storage } from "../storage.js";
import { routesLogger as logger } from "../logger.js";
import { validateRequest } from "../middleware.js";
import {
  INTEGRITY_INTERVALS_MINUTES,
  INTEGRITY_THROTTLES_MB_S,
  aggregateStatus,
  cancelIntegrityRun,
  getIntegrityIntervalMinutes,
  getIntegrityLastRunAt,
  getIntegrityProgress,
  getIntegrityThrottleMbPerSecond,
  needsRepair,
  runIntegrityCheck,
  setIntegrityIntervalMinutes,
  setIntegrityThrottleMbPerSecond,
} from "../integrity-checker.js";
import type { FileIntegrity, FileIntegrityStatus, GameFile } from "../../shared/schema.js";

/**
 * Library integrity audit: schedule and read-speed settings, a manual run, the per-game results
 * and the repair action. Authenticated by the /api gate it is mounted behind.
 */
export const integrityRouter = Router();

const gameIdParam = [param("gameId").trim().isUUID().withMessage("Invalid game ID format")];

interface IntegrityFileResult {
  gameFileId: string;
  fileName: string;
  filePath: string;
  status: FileIntegrityStatus;
  source: FileIntegrity["source"];
  detail: string | null;
  checkedAt: string;
}

function toFileResult(file: GameFile, row: FileIntegrity): IntegrityFileResult {
  return {
    gameFileId: file.id,
    fileName: file.storedName,
    filePath: file.filePath,
    status: row.status,
    source: row.source,
    detail: row.detail,
    checkedAt: row.checkedAt.toISOString(),
  };
}

integrityRouter.get("/", async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const [interval, throttle, lastRunAt, rows, files, games] = await Promise.all([
      getIntegrityIntervalMinutes(),
      getIntegrityThrottleMbPerSecond(),
      getIntegrityLastRunAt(),
      storage.getFileIntegrity(),
      storage.getAllGameFiles(),
      storage.getUserGames(userId, true),
    ]);
    const owned = new Map(games.map((game) => [game.id, game]));
    const filesById = new Map(files.map((file) => [file.id, file]));
    const byGame = new Map<string, IntegrityFileResult[]>();
    const counts: Record<FileIntegrityStatus, number> = {
      ok: 0,
      corrupt: 0,
      missing: 0,
      incomplete: 0,
      unverifiable: 0,
    };
    for (const row of rows) {
      const file = filesById.get(row.gameFileId);
      if (!file || !owned.has(row.gameId)) continue;
      const list = byGame.get(row.gameId) ?? [];
      list.push(toFileResult(file, row));
      byGame.set(row.gameId, list);
    }
    const problems: Array<{
      gameId: string;
      title: string;
      status: FileIntegrityStatus;
      files: IntegrityFileResult[];
    }> = [];
    for (const [gameId, results] of byGame) {
      const status = aggregateStatus(results.map((r) => r.status));
      if (!status) continue;
      counts[status]++;
      if (status !== "ok") {
        problems.push({
          gameId,
          title: owned.get(gameId)?.title ?? gameId,
          status,
          files: results.filter((r) => r.status !== "ok"),
        });
      }
    }
    res.json({
      intervalMinutes: interval,
      throttleMbPerSecond: throttle,
      intervalOptions: INTEGRITY_INTERVALS_MINUTES,
      throttleOptions: INTEGRITY_THROTTLES_MB_S,
      lastRunAt,
      progress: getIntegrityProgress(),
      gamesChecked: byGame.size,
      counts,
      problems,
    });
  } catch (error) {
    logger.error({ error }, "error reading integrity summary");
    res.status(500).json({ error: "Failed to read the integrity summary" });
  }
});

integrityRouter.put("/settings", async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const interval = body.intervalMinutes === undefined ? undefined : Number(body.intervalMinutes);
    const throttle =
      body.throttleMbPerSecond === undefined ? undefined : Number(body.throttleMbPerSecond);
    if (
      interval !== undefined &&
      !(INTEGRITY_INTERVALS_MINUTES as readonly number[]).includes(interval)
    ) {
      return res.status(400).json({ error: "Invalid integrity check interval" });
    }
    if (
      throttle !== undefined &&
      !(INTEGRITY_THROTTLES_MB_S as readonly number[]).includes(throttle)
    ) {
      return res.status(400).json({ error: "Invalid read speed limit" });
    }
    if (interval !== undefined) await setIntegrityIntervalMinutes(interval);
    if (throttle !== undefined) await setIntegrityThrottleMbPerSecond(throttle);
    return res.json({
      intervalMinutes: await getIntegrityIntervalMinutes(),
      throttleMbPerSecond: await getIntegrityThrottleMbPerSecond(),
    });
  } catch (error) {
    logger.error({ error }, "error saving integrity settings");
    return res.status(500).json({ error: "Failed to save the integrity settings" });
  }
});

integrityRouter.post("/run", (_req: Request, res: Response) => {
  if (getIntegrityProgress().running) {
    return res.status(409).json({ error: "An integrity check is already running" });
  }
  // A full pass can take hours on a large library: answer now, report through /api/integrity.
  void runIntegrityCheck().catch((error) => logger.error({ error }, "integrity check failed"));
  return res.status(202).json({ started: true });
});

integrityRouter.post("/cancel", (_req: Request, res: Response) => {
  cancelIntegrityRun();
  res.json({ cancelled: true });
});

async function ownedGame(req: Request, res: Response) {
  const game = await storage.getGame((req.params as { gameId: string }).gameId);
  if (!game) {
    res.status(404).json({ error: "Game not found" });
    return null;
  }
  if (game.userId !== req.user!.id) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  return game;
}

integrityRouter.get(
  "/games/:gameId",
  gameIdParam,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const game = await ownedGame(req, res);
      if (!game) return;
      const [files, rows] = await Promise.all([
        storage.getGameFiles(game.id),
        storage.getFileIntegrity(game.id),
      ]);
      const rowByFile = new Map(rows.map((row) => [row.gameFileId, row]));
      const results = files.flatMap((file) => {
        const row = rowByFile.get(file.id);
        return row ? [toFileResult(file, row)] : [];
      });
      const status = aggregateStatus(results.map((r) => r.status));
      res.json({
        status,
        needsRepair: needsRepair(status),
        unchecked: files.length - results.length,
        files: results,
      });
    } catch (error) {
      logger.error({ error }, "error reading game integrity");
      res.status(500).json({ error: "Failed to read the game integrity" });
    }
  }
);

/** Repair = ask the normal search flow for a fresh copy by putting the game back to wanted. */
integrityRouter.post(
  "/games/:gameId/repair",
  gameIdParam,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const game = await ownedGame(req, res);
      if (!game) return;
      const rows = await storage.getFileIntegrity(game.id);
      if (!needsRepair(aggregateStatus(rows.map((row) => row.status)))) {
        return res.status(409).json({ error: "This game has no integrity problem to repair" });
      }
      const updated = await storage.updateGameStatus(game.id, { status: "wanted" });
      return res.json({ game: updated });
    } catch (error) {
      logger.error({ error }, "error repairing game");
      return res.status(500).json({ error: "Failed to repair the game" });
    }
  }
);
