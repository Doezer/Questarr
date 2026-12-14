import { randomUUID } from "node:crypto";
import { z } from "zod";
import { storage } from "./storage.js";
import { getItchApiKey, getItchOwnedGames } from "./itch.js";
import { importItchLibraryBatch, itchLibraryImporting } from "./itch-library-import.js";
import { routesLogger } from "./logger.js";
import type { ItchLibraryJobView } from "../shared/itch-library.js";

const RECENT_LIMIT = 10;
const BATCH_SIZE = 20;
const MAX_GAMES = 20_000;

export const itchLibrarySelectionSchema = z
  .object({
    gameIds: z
      .array(
        z
          .number()
          .int()
          .positive()
          .max(2 ** 31 - 1)
      )
      .min(1)
      .max(MAX_GAMES),
  })
  .strict();

const outcomeSchema = z.enum(["added", "duplicate", "not_found", "failed"]);
const jobSchema = z.object({
  id: z.string().uuid(),
  userId: z.string(),
  gameIds: itchLibrarySelectionSchema.shape.gameIds,
  // Compact `[itchGameId, outcome]` rows: the checkpoint is rewritten after every batch.
  results: z.array(z.tuple([z.number().int().positive(), outcomeSchema])).max(MAX_GAMES),
  recent: z
    .array(
      z.object({
        itchGameId: z.number().int().positive(),
        title: z.string().max(500),
        outcome: outcomeSchema,
      })
    )
    .max(RECENT_LIMIT)
    .default([]),
  state: z.enum(["queued", "running", "completed", "failed"]),
  message: z.string().optional(),
});
type Job = z.infer<typeof jobSchema>;

const key = (userId: string) => `itch.library.import.${userId}`;
const active = (job: Job) => job.state === "queued" || job.state === "running";

export class ItchLibraryBusyError extends Error {}
class ItchLibraryJobError extends Error {}

async function readJob(userId: string): Promise<Job | null> {
  const value = await storage.getSystemConfig(key(userId));
  if (!value) return null;
  const job = jobSchema.parse(JSON.parse(value));
  if (
    job.userId !== userId ||
    job.results.length > job.gameIds.length ||
    job.results.some((row, i) => row[0] !== job.gameIds[i])
  ) {
    throw new Error("Invalid itch.io import checkpoint");
  }
  return job;
}

const saveJob = (job: Job) => storage.setSystemConfig(key(job.userId), JSON.stringify(job));

function view(job: Job): ItchLibraryJobView {
  const counts = { added: 0, duplicates: 0, skipped: 0, failed: 0 };
  const completedIds: number[] = [];
  for (const [id, outcome] of job.results) {
    if (outcome === "added" || outcome === "duplicate") {
      completedIds.push(id);
      if (outcome === "added") counts.added++;
      else counts.duplicates++;
    } else if (outcome === "not_found") counts.skipped++;
    else counts.failed++;
  }
  return {
    id: job.id,
    state: job.state,
    total: job.gameIds.length,
    processed: job.results.length,
    ...counts,
    completedIds,
    recentResults: job.recent,
    canRetry: !active(job) && (job.results.length < job.gameIds.length || counts.failed > 0),
    ...(job.message ? { message: job.message } : {}),
  };
}

/** Read progress; an active checkpoint with no worker is shown as interrupted, not as running. */
export async function getItchLibraryJob(userId: string): Promise<ItchLibraryJobView | null> {
  const job = await readJob(userId);
  if (job && active(job) && !itchLibraryImporting.has(userId)) {
    return view({
      ...job,
      state: "failed",
      message: "Import interrupted. Retry unfinished games.",
    });
  }
  return job ? view(job) : null;
}

async function runJob(job: Job): Promise<void> {
  try {
    job.state = "running";
    await saveJob(job);
    const apiKey = await getItchApiKey(job.userId);
    if (!apiKey) throw new ItchLibraryJobError("Your itch.io API key was removed. Save it again.");
    // Read itch.io once per run, including after a restart, before any write.
    const byId = new Map((await getItchOwnedGames(apiKey)).map((g) => [g.itchGameId, g]));
    if (job.gameIds.slice(job.results.length).some((id) => !byId.has(id))) {
      throw new ItchLibraryJobError(
        "Your itch.io library changed. Preview it again to select games that are still available."
      );
    }
    while (job.results.length < job.gameIds.length) {
      const ids = job.gameIds.slice(job.results.length, job.results.length + BATCH_SIZE);
      const results = await importItchLibraryBatch(
        job.userId,
        ids.map((id) => byId.get(id)!)
      );
      for (const result of results) job.results.push([result.itchGameId, result.outcome]);
      job.recent = [...job.recent, ...results].slice(-RECENT_LIMIT);
      await saveJob(job);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    job.state = "completed";
    delete job.message;
    await saveJob(job);
  } catch (error) {
    job.state = "failed";
    job.message =
      error instanceof ItchLibraryJobError
        ? error.message
        : "Import interrupted. Check your itch.io key and IGDB connection, then retry unfinished games.";
    await saveJob(job);
  } finally {
    itchLibraryImporting.delete(job.userId);
  }
}

function launch(job: Job): void {
  setImmediate(() => {
    void runJob(job).catch(() => routesLogger.error("Could not save itch.io import progress"));
  });
}

/** Reserve the account, persist a deduplicated selection and schedule its background import. */
export async function startItchLibraryJob(
  userId: string,
  gameIds: number[],
  carried: Pick<Job, "results" | "recent"> = { results: [], recent: [] }
): Promise<ItchLibraryJobView> {
  if (itchLibraryImporting.has(userId)) throw new ItchLibraryBusyError();
  itchLibraryImporting.add(userId);
  try {
    const job: Job = {
      id: randomUUID(),
      userId,
      // A retry carries finished rows first so totals survive; the worker continues after them.
      gameIds: [...carried.results.map(([id]) => id), ...new Set(gameIds)],
      results: [...carried.results],
      recent: carried.recent,
      state: "queued",
    };
    await saveJob(job);
    launch(job);
    return view(job);
  } catch (error) {
    itchLibraryImporting.delete(userId);
    throw error;
  }
}

/** Queue only failed and unprocessed games; games with no IGDB match are not retried. */
export async function retryItchLibraryJob(userId: string): Promise<ItchLibraryJobView | null> {
  const previous = await readJob(userId);
  if (!previous) return null;
  if (itchLibraryImporting.has(userId)) throw new ItchLibraryBusyError();
  const retryIds = previous.results.filter(([, o]) => o === "failed").map(([id]) => id);
  retryIds.push(...previous.gameIds.slice(previous.results.length));
  if (!retryIds.length) return null;
  return startItchLibraryJob(userId, retryIds, {
    results: previous.results.filter(([, o]) => o !== "failed"),
    recent: previous.recent.filter((row) => row.outcome !== "failed"),
  });
}

/** Startup: reserve and resume saved imports before requests can start competing jobs. */
export async function resumeItchLibraryImports(): Promise<void> {
  for (const user of await storage.getAllUsers()) {
    try {
      const job = await readJob(user.id);
      if (job && active(job) && !itchLibraryImporting.has(user.id)) {
        itchLibraryImporting.add(user.id);
        launch(job);
      }
    } catch {
      routesLogger.error("Could not restore a saved itch.io library import");
    }
  }
}
