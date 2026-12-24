import { randomUUID } from "node:crypto";
import { z } from "zod";
import { storage } from "./storage.js";
import { getGogOwnedGames } from "./gog-library.js";
import { GogAuthError } from "./gog.js";
import { importGogLibraryBatch, gogLibraryImporting } from "./gog-library-import.js";
import { routesLogger } from "./logger.js";
import type { GogBatchResult, GogLibraryJobView } from "../shared/gog-library.js";

const BATCH_SIZE = 20;
const MAX_GAMES = 20_000;

// GOG product ids are plain integers; the safe-integer bound keeps them exact in JSON.
const gameId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const gogLibrarySelectionSchema = z
  .object({ productIds: z.array(gameId).min(1).max(MAX_GAMES) })
  .strict();

const outcome = z.enum(["added", "duplicate", "not_found", "failed"]);
// The checkpoint is rewritten after every batch. `outcomes` is keyed by game id and holds one
// entry per finished game; `recent` keeps the titles that the interface shows.
const checkpoint = z.object({
  id: z.string().uuid(),
  userId: z.string(),
  gameIds: z.array(gameId).max(MAX_GAMES),
  outcomes: z.record(z.string(), outcome),
  recent: z
    .array(z.object({ gogProductId: gameId, title: z.string().max(500), outcome }))
    .max(10)
    .default([]),
  state: z.enum(["queued", "running", "completed", "failed"]),
  message: z.string().optional(),
});
type Checkpoint = z.infer<typeof checkpoint>;

const resolvedKey = (userId: string) => `gog.library.resolved.${userId}`;

/**
 * The IGDB game each imported GOG game resolved to (`{ [gogProductId]: igdbId }`), kept across
 * jobs so a later preview can tell which owned games are already in the library.
 */
async function readResolved(userId: string): Promise<Map<number, number>> {
  const raw = await storage.getSystemConfig(resolvedKey(userId));
  const parsed = z.record(z.string(), gameId).safeParse(raw ? JSON.parse(raw) : {});
  return new Map(
    Object.entries(parsed.success ? parsed.data : {}).map(([id, igdb]) => [Number(id), igdb])
  );
}

/** For previews: a map that cannot be read counts as empty. Updates use `readResolved` instead. */
export async function getResolvedGogGames(userId: string): Promise<Map<number, number>> {
  return readResolved(userId).catch(() => new Map());
}

const configKey = (userId: string) => `gog.library.import.${userId}`;
const isActive = (cp: Checkpoint) => cp.state === "queued" || cp.state === "running";
/** Games not yet finished, in selection order. */
const pending = (cp: Checkpoint) => cp.gameIds.filter((id) => !(String(id) in cp.outcomes));

export class GogLibraryBusyError extends Error {}
class GogLibraryJobError extends Error {}

async function load(userId: string): Promise<Checkpoint | null> {
  const raw = await storage.getSystemConfig(configKey(userId));
  if (!raw) return null;
  const cp = checkpoint.parse(JSON.parse(raw));
  const selected = new Set(cp.gameIds);
  if (cp.userId !== userId || Object.keys(cp.outcomes).some((id) => !selected.has(Number(id)))) {
    throw new Error("Invalid GOG import checkpoint");
  }
  return cp;
}

const persist = (cp: Checkpoint) =>
  storage.setSystemConfig(configKey(cp.userId), JSON.stringify(cp));

function toView(cp: Checkpoint): GogLibraryJobView {
  const finished = Object.entries(cp.outcomes);
  const count = (wanted: string) => finished.filter(([, o]) => o === wanted).length;
  const failed = count("failed");
  return {
    id: cp.id,
    state: cp.state,
    total: cp.gameIds.length,
    processed: finished.length,
    added: count("added"),
    duplicates: count("duplicate"),
    skipped: count("not_found"),
    failed,
    canRetry: !isActive(cp) && (pending(cp).length > 0 || failed > 0),
    completedIds: finished
      .filter(([, o]) => o === "added" || o === "duplicate")
      .map(([id]) => Number(id)),
    recentResults: cp.recent,
    ...(cp.message ? { message: cp.message } : {}),
  };
}

/** Progress of the latest job; one with no worker left shows as interrupted, never as running. */
export async function getGogLibraryJob(userId: string): Promise<GogLibraryJobView | null> {
  const cp = await load(userId);
  if (!cp) return null;
  const orphaned = isActive(cp) && !gogLibraryImporting.has(userId);
  return toView(
    orphaned
      ? { ...cp, state: "failed", message: "Import interrupted. Retry unfinished games." }
      : cp
  );
}

/**
 * Record a batch. The resolved map and the checkpoint are written together, and the checkpoint
 * in memory only changes once the write succeeded: a failed write leaves the games pending, so a
 * retry recovers them through duplicate detection.
 */
async function recordBatch(cp: Checkpoint, results: GogBatchResult[]): Promise<void> {
  const known = await readResolved(cp.userId);
  for (const r of results) if (r.igdbId) known.set(r.gogProductId, r.igdbId);
  const outcomes = { ...cp.outcomes };
  for (const r of results) outcomes[String(r.gogProductId)] = r.outcome;
  const recent = [...cp.recent, ...results].slice(-10);
  await storage.setSystemConfigBatch([
    { key: resolvedKey(cp.userId), value: JSON.stringify(Object.fromEntries(known)) },
    { key: configKey(cp.userId), value: JSON.stringify({ ...cp, outcomes, recent }) },
  ]);
  cp.outcomes = outcomes;
  cp.recent = recent;
}

async function run(cp: Checkpoint): Promise<void> {
  try {
    cp.state = "running";
    await persist(cp);
    // Read GOG once per run, restarts included, before any write.
    const games = await getGogOwnedGames(cp.userId);
    if (!games) throw new GogLibraryJobError("Your GOG account was removed. Sign in again.");
    const owned = new Map(games.map((g) => [g.gogProductId, g]));
    // A game that is no longer owned is skipped; it must not stop the others.
    for (const id of pending(cp)) if (!owned.has(id)) cp.outcomes[String(id)] = "not_found";
    const todo = pending(cp);
    for (let at = 0; at < todo.length; at += BATCH_SIZE) {
      const batch = todo.slice(at, at + BATCH_SIZE).map((id) => owned.get(id)!);
      await recordBatch(cp, await importGogLibraryBatch(cp.userId, batch));
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    cp.state = "completed";
    delete cp.message;
    await persist(cp);
  } catch (error) {
    cp.state = "failed";
    cp.message =
      error instanceof GogLibraryJobError || error instanceof GogAuthError
        ? error.message
        : "Import interrupted. Check your GOG sign-in and IGDB connection, then retry unfinished games.";
    await persist(cp);
  } finally {
    gogLibraryImporting.delete(cp.userId);
  }
}

function launch(cp: Checkpoint): void {
  setImmediate(() => {
    void run(cp).catch(() => routesLogger.error("Could not save GOG import progress"));
  });
}

/** Reserve the account, save the selection and schedule the import in the background. */
export async function startGogLibraryJob(
  userId: string,
  gameIds: number[],
  carried: Pick<Checkpoint, "outcomes" | "recent"> = { outcomes: {}, recent: [] }
): Promise<GogLibraryJobView> {
  if (gogLibraryImporting.has(userId)) throw new GogLibraryBusyError();
  gogLibraryImporting.add(userId);
  try {
    const cp: Checkpoint = {
      id: randomUUID(),
      userId,
      // A retry keeps the finished games in the selection so totals and counters carry over.
      gameIds: [...new Set([...Object.keys(carried.outcomes).map(Number), ...gameIds])],
      ...carried,
      state: "queued",
    };
    await persist(cp);
    launch(cp);
    return toView(cp);
  } catch (error) {
    gogLibraryImporting.delete(userId);
    throw error;
  }
}

/** Queue the failed and unprocessed games again; games with no IGDB match stay skipped. */
export async function retryGogLibraryJob(userId: string): Promise<GogLibraryJobView | null> {
  const previous = await load(userId);
  if (!previous) return null;
  if (gogLibraryImporting.has(userId)) throw new GogLibraryBusyError();
  const again = pending(previous).concat(
    Object.entries(previous.outcomes)
      .filter(([, o]) => o === "failed")
      .map(([id]) => Number(id))
  );
  if (!again.length) return null;
  return startGogLibraryJob(userId, again, {
    outcomes: Object.fromEntries(
      Object.entries(previous.outcomes).filter(([, o]) => o !== "failed")
    ),
    recent: previous.recent.filter((row) => row.outcome !== "failed"),
  });
}

/** Startup: reserve and resume saved imports before requests can start competing jobs. */
export async function resumeGogLibraryImports(): Promise<void> {
  for (const user of await storage.getAllUsers()) {
    try {
      const cp = await load(user.id);
      if (cp && isActive(cp) && !gogLibraryImporting.has(user.id)) {
        gogLibraryImporting.add(user.id);
        launch(cp);
      }
    } catch {
      routesLogger.error("Could not restore a saved GOG library import");
    }
  }
}
