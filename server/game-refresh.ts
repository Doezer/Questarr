import type { Request, Response } from "express";
import { storage } from "./storage.js";
import { routesLogger, igdbLogger } from "./logger.js";
import type { Game, User } from "../shared/schema.js";

/**
 * Shared pieces of the per-game Steam lookups (Linux compatibility, system requirements): the
 * "refresh this game now" route handler and the scheduled batch over stale games.
 */

/** Route handler that refreshes one game owned by the caller from its Steam app id. */
export function createGameRefreshHandler(
  refresh: (game: Game) => Promise<Game | undefined>,
  options: { failureLog: string; failureMessage: string }
) {
  return async (req: Request, res: Response) => {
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
      return res.json(await refresh(game));
    } catch (error) {
      routesLogger.warn({ error }, options.failureLog);
      return res.status(502).json({ error: options.failureMessage });
    }
  };
}

/** A game whose lookup failed is left out of scheduled batches this long, so it cannot hog them. */
const FAILURE_BACKOFF_MS = 6 * 60 * 60 * 1000;
const recentFailures = new Map<string, number>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Scheduled task: refresh games with a Steam app id whose check time is missing or older than the
 * TTL, oldest first, one batch per run with a pause between requests.
 */
export async function refreshStaleGames(options: {
  checkedAt: (game: Game) => Date | null | undefined;
  /** Extra reason to refresh a game before its TTL runs out. */
  isStale?: (game: Game) => boolean;
  ttlMs: number;
  batchSize: number;
  gapMs: number;
  refresh: (game: Game) => Promise<unknown>;
  emptyMessage: string;
  label: string;
}): Promise<unknown> {
  const cutoff = Date.now() - options.ttlMs;
  const time = (game: Game) => options.checkedAt(game)?.getTime() ?? 0;
  for (const [key, failedAt] of recentFailures) {
    if (Date.now() - failedAt >= FAILURE_BACKOFF_MS) recentFailures.delete(key);
  }
  const failureKey = (game: Game) => `${options.label}:${game.id}`;
  const stale = (await storage.getAllGames())
    .filter(
      (game) =>
        game.steamAppId != null &&
        (time(game) < cutoff || options.isStale?.(game) === true) &&
        Date.now() - (recentFailures.get(failureKey(game)) ?? 0) >= FAILURE_BACKOFF_MS
    )
    .sort((a, b) => time(a) - time(b))
    .slice(0, options.batchSize);
  if (stale.length === 0) return { skipped: true, message: options.emptyMessage };

  let refreshed = 0;
  for (const game of stale) {
    try {
      await options.refresh(game);
      refreshed++;
      recentFailures.delete(failureKey(game));
    } catch (error) {
      // The check time stays untouched, so the game is retried once its backoff has passed.
      recentFailures.set(failureKey(game), Date.now());
      igdbLogger.debug({ gameId: game.id, error }, `${options.label} lookup failed`);
    }
    await sleep(options.gapMs);
  }
  igdbLogger.info({ refreshed, attempted: stale.length }, `Refreshed ${options.label}`);
  // Surface a run where every lookup failed in System Tasks instead of reporting success.
  if (refreshed === 0) {
    throw new Error(`All ${stale.length} ${options.label} lookups failed`);
  }
  return undefined;
}
