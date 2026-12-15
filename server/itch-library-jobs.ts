import { randomUUID } from "node:crypto";
import { z } from "zod";
import { storage } from "./storage.js";
import { getItchApiKey, getItchOwnedGames } from "./itch.js";
import { importItchLibraryBatch, itchLibraryImporting } from "./itch-library-import.js";
import { routesLogger } from "./logger.js";
import type { ItchBatchResult, ItchLibraryJobView } from "../shared/itch-library.js";

const BATCH_SIZE = 20;
const MAX_GAMES = 20_000;

const gameId = z
  .number()
  .int()
  .positive()
  .max(2 ** 31 - 1);
export const itchLibrarySelectionSchema = z
  .object({ gameIds: z.array(gameId).min(1).max(MAX_GAMES) })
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
    .array(z.object({ itchGameId: gameId, title: z.string().max(500), outcome }))
    .max(10)
    .default([]),
  state: z.enum(["queued", "running", "completed", "failed"]),
  message: z.string().optional(),
});
type Checkpoint = z.infer<typeof checkpoint>;

const resolvedKey = (userId: string) => `itch.library.resolved.${userId}`;

/**
 * The IGDB game each imported itch.io game resolved to (`{ [itchGameId]: igdbId }`), kept across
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
export async function getResolvedItchGames(userId: string): Promise<Map<number, number>> {
  return readResolved(userId).catch(() => new Map());
}

const configKey = (userId: string) => `itch.library.import.${userId}`;
const isActive = (cp: Checkpoint) => cp.state === "queued" || cp.state === "running";
/** Games not yet finished, in selection order. */
const pending = (cp: Checkpoint) => cp.gameIds.filter((id) => !(String(id) in cp.outcomes));

export class ItchLibraryBusyError extends Error {}
class ItchLibraryJobError extends Error {}

async function load(userId: string): Promise<Checkpoint | null> {
  const raw = await storage.getSystemConfig(configKey(userId));
  if (!raw) return null;
  const cp = checkpoint.parse(JSON.parse(raw));
  const selected = new Set(cp.gameIds);
  if (cp.userId !== userId || Object.keys(cp.outcomes).some((id) => !selected.has(Number(id)))) {
    throw new Error("Invalid itch.io import checkpoint");
  }
  return cp;
}

const persist = (cp: Checkpoint) =>
  storage.setSystemConfig(configKey(cp.userId), JSON.stringify(cp));

function toView(cp: Checkpoint): ItchLibraryJobView {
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
export async function getItchLibraryJob(userId: string): Promise<ItchLibraryJobView | null> {
  const cp = await load(userId);
  if (!cp) return null;
  const orphaned = isActive(cp) && !itchLibraryImporting.has(userId);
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
async function recordBatch(cp: Checkpoint, results: ItchBatchResult[]): Promise<void> {
  const known = await readResolved(cp.userId);
  for (const r of results) if (r.igdbId) known.set(r.itchGameId, r.igdbId);
  const outcomes = { ...cp.outcomes };
  for (const r of results) outcomes[String(r.itchGameId)] = r.outcome;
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
    const apiKey = await getItchApiKey(cp.userId);
    if (!apiKey) throw new ItchLibraryJobError("Your itch.io API key was removed. Save it again.");
    // Read itch.io once per run, restarts included, before any write.
    const owned = new Map((await getItchOwnedGames(apiKey)).map((g) => [g.itchGameId, g]));
    // A game that is no longer owned is skipped; it must not stop the others.
    for (const id of pending(cp)) if (!owned.has(id)) cp.outcomes[String(id)] = "not_found";
    const todo = pending(cp);
    for (let at = 0; at < todo.length; at += BATCH_SIZE) {
      const batch = todo.slice(at, at + BATCH_SIZE).map((id) => owned.get(id)!);
      await recordBatch(cp, await importItchLibraryBatch(cp.userId, batch));
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    cp.state = "completed";
    delete cp.message;
    await persist(cp);
  } catch (error) {
    cp.state = "failed";
    cp.message =
      error instanceof ItchLibraryJobError
        ? error.message
        : "Import interrupted. Check your itch.io key and IGDB connection, then retry unfinished games.";
    await persist(cp);
  } finally {
    itchLibraryImporting.delete(cp.userId);
  }
}

function launch(cp: Checkpoint): void {
  setImmediate(() => {
    void run(cp).catch(() => routesLogger.error("Could not save itch.io import progress"));
  });
}

/** Reserve the account, save the selection and schedule the import in the background. */
export async function startItchLibraryJob(
  userId: string,
  gameIds: number[],
  carried: Pick<Checkpoint, "outcomes" | "recent"> = { outcomes: {}, recent: [] }
): Promise<ItchLibraryJobView> {
  if (itchLibraryImporting.has(userId)) throw new ItchLibraryBusyError();
  itchLibraryImporting.add(userId);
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
    itchLibraryImporting.delete(userId);
    throw error;
  }
}

/** Queue the failed and unprocessed games again; games with no IGDB match stay skipped. */
export async function retryItchLibraryJob(userId: string): Promise<ItchLibraryJobView | null> {
  const previous = await load(userId);
  if (!previous) return null;
  if (itchLibraryImporting.has(userId)) throw new ItchLibraryBusyError();
  const again = pending(previous).concat(
    Object.entries(previous.outcomes)
      .filter(([, o]) => o === "failed")
      .map(([id]) => Number(id))
  );
  if (!again.length) return null;
  return startItchLibraryJob(userId, again, {
    outcomes: Object.fromEntries(
      Object.entries(previous.outcomes).filter(([, o]) => o !== "failed")
    ),
    recent: previous.recent.filter((row) => row.outcome !== "failed"),
  });
}

/** Startup: reserve and resume saved imports before requests can start competing jobs. */
export async function resumeItchLibraryImports(): Promise<void> {
  for (const user of await storage.getAllUsers()) {
    try {
      const cp = await load(user.id);
      if (cp && isActive(cp) && !itchLibraryImporting.has(user.id)) {
        itchLibraryImporting.add(user.id);
        launch(cp);
      }
    } catch {
      routesLogger.error("Could not restore a saved itch.io library import");
    }
  }
}
