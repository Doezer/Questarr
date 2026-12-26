import { randomUUID } from "node:crypto";
import { z } from "zod";
import { storage } from "./storage.js";
import { routesLogger } from "./logger.js";

/**
 * Background library imports of one store (itch.io, GOG): the selection is saved as a checkpoint
 * after every batch, so an interrupted import resumes and a failed game can be retried alone.
 * Stores differ only in the names below; the job logic is shared.
 */

const BATCH_SIZE = 20;
const MAX_GAMES = 20_000;

export type ImportOutcome = "added" | "duplicate" | "not_found" | "failed";

interface BatchResult {
  title: string;
  outcome: ImportOutcome;
  igdbId?: number | undefined;
}

export interface LibraryJobView {
  id: string;
  state: "queued" | "running" | "completed" | "failed";
  total: number;
  processed: number;
  added: number;
  duplicates: number;
  skipped: number;
  failed: number;
  canRetry: boolean;
  completedIds: number[];
  recentResults: BatchResult[];
  message?: string;
}

export interface LibraryJobsConfig<Game extends { title: string }> {
  /** Prefix of the saved keys, e.g. "itch" gives `itch.library.import.<user>`. */
  keyPrefix: string;
  /** Name of the game id field in results and checkpoints, e.g. "itchGameId". */
  idKey: string;
  /** The games the account owns, or null when the account is gone. */
  getOwned(userId: string): Promise<Game[] | null>;
  /** The batch import; every result carries the id field named by `idKey`. */
  /** `guard` runs once the batch holds the write lock, right before any write. */
  importBatch(userId: string, games: Game[], guard?: () => Promise<void>): Promise<BatchResult[]>;
  /** Accounts with a running job, shared with the batch import. */
  importing: Set<string>;
  /** Job message when `getOwned` finds no account. */
  removedMessage: string;
  /** Job message when the connected account is not the one the job started with. */
  accountChangedMessage: string;
  /** Job message when the import stops on an unexpected error. */
  interruptedMessage: string;
  /**
   * Identity of the connected account. A job is bound to the account it started with and stops
   * when the account was disconnected or replaced.
   */
  accountKey?(userId: string): Promise<string | null>;
  /** Errors whose own message is safe to show in the job. */
  isShownError?: (error: unknown) => boolean;
}

const gameId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** A request body that selects games under `idsKey`; `ids` is the validated selection. */
export const librarySelectionSchema = (idsKey: string) =>
  z
    .object({ [idsKey]: z.array(gameId).min(1).max(MAX_GAMES) })
    .strict()
    .transform((body) => ({ ids: body[idsKey] as number[] }));

export class LibraryBusyError extends Error {}
class LibraryJobError extends Error {}

export function createLibraryJobs<Game extends { title: string }>(cfg: LibraryJobsConfig<Game>) {
  const outcome = z.enum(["added", "duplicate", "not_found", "failed"]);
  const checkpoint = z.object({
    id: z.string().uuid(),
    userId: z.string(),
    gameIds: z.array(gameId).max(MAX_GAMES),
    outcomes: z.record(z.string(), outcome),
    recent: z
      .array(z.object({ [cfg.idKey]: gameId, title: z.string().max(500), outcome }))
      .max(10)
      .default([]),
    state: z.enum(["queued", "running", "completed", "failed"]),
    message: z.string().optional(),
    account: z.string().optional(),
  });
  type Checkpoint = Omit<z.infer<typeof checkpoint>, "recent"> & { recent: BatchResult[] };
  const idOf = (row: object) => (row as Record<string, number>)[cfg.idKey]!;

  const resolvedKey = (userId: string) => `${cfg.keyPrefix}.library.resolved.${userId}`;
  const configKey = (userId: string) => `${cfg.keyPrefix}.library.import.${userId}`;
  const isActive = (cp: Checkpoint) => cp.state === "queued" || cp.state === "running";
  /** Games not yet finished, in selection order. */
  const pending = (cp: Checkpoint) => cp.gameIds.filter((id) => !(String(id) in cp.outcomes));

  /** The IGDB game each imported game resolved to, kept so a later preview can flag it. */
  async function readResolved(userId: string): Promise<Map<number, number>> {
    const raw = await storage.getSystemConfig(resolvedKey(userId));
    const parsed = z.record(z.string(), gameId).safeParse(raw ? JSON.parse(raw) : {});
    return new Map(
      Object.entries(parsed.success ? parsed.data : {}).map(([id, igdb]) => [Number(id), igdb])
    );
  }

  /** For previews: a map that cannot be read counts as empty. */
  const getResolved = (userId: string) =>
    readResolved(userId).catch(() => new Map<number, number>());

  async function load(userId: string): Promise<Checkpoint | null> {
    const raw = await storage.getSystemConfig(configKey(userId));
    if (!raw) return null;
    const cp = checkpoint.parse(JSON.parse(raw)) as unknown as Checkpoint;
    const selected = new Set(cp.gameIds);
    if (cp.userId !== userId || Object.keys(cp.outcomes).some((id) => !selected.has(Number(id)))) {
      throw new Error("Invalid library import checkpoint");
    }
    return cp;
  }

  const persist = (cp: Checkpoint) =>
    storage.setSystemConfig(configKey(cp.userId), JSON.stringify(cp));

  function toView(cp: Checkpoint): LibraryJobView {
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
  async function getJob(userId: string): Promise<LibraryJobView | null> {
    const cp = await load(userId);
    if (!cp) return null;
    const orphaned = isActive(cp) && !cfg.importing.has(userId);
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
  async function recordBatch(cp: Checkpoint, results: BatchResult[]): Promise<void> {
    const known = await readResolved(cp.userId);
    for (const r of results) if (r.igdbId) known.set(idOf(r), r.igdbId);
    const outcomes = { ...cp.outcomes };
    for (const r of results) outcomes[String(idOf(r))] = r.outcome;
    const recent = [...cp.recent, ...results.map(({ igdbId: _igdb, ...row }) => row)].slice(-10);
    await storage.setSystemConfigBatch([
      { key: resolvedKey(cp.userId), value: JSON.stringify(Object.fromEntries(known)) },
      { key: configKey(cp.userId), value: JSON.stringify({ ...cp, outcomes, recent }) },
    ]);
    cp.outcomes = outcomes;
    cp.recent = recent;
  }

  async function assertSameAccount(cp: Checkpoint): Promise<void> {
    if (!cfg.accountKey || !cp.account) return;
    if ((await cfg.accountKey(cp.userId)) !== cp.account) {
      throw new LibraryJobError(cfg.accountChangedMessage);
    }
  }

  async function run(cp: Checkpoint): Promise<void> {
    try {
      cp.state = "running";
      await persist(cp);
      await assertSameAccount(cp);
      // Read the store once per run, restarts included, before any write.
      const games = await cfg.getOwned(cp.userId);
      // The account may have changed while the store was being read.
      await assertSameAccount(cp);
      if (!games) throw new LibraryJobError(cfg.removedMessage);
      const owned = new Map(games.map((g) => [idOf(g), g]));
      // A game that is no longer owned is skipped; it must not stop the others.
      for (const id of pending(cp)) if (!owned.has(id)) cp.outcomes[String(id)] = "not_found";
      const todo = pending(cp);
      for (let at = 0; at < todo.length; at += BATCH_SIZE) {
        const batch = todo.slice(at, at + BATCH_SIZE).map((id) => owned.get(id)!);
        // Disconnecting or replacing the account stops the import before the next batch.
        await assertSameAccount(cp);
        await recordBatch(cp, await cfg.importBatch(cp.userId, batch, () => assertSameAccount(cp)));
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      cp.state = "completed";
      delete cp.message;
      await persist(cp);
    } catch (error) {
      cp.state = "failed";
      cp.message =
        error instanceof LibraryJobError || cfg.isShownError?.(error)
          ? (error as Error).message
          : cfg.interruptedMessage;
      await persist(cp);
    } finally {
      cfg.importing.delete(cp.userId);
    }
  }

  function launch(cp: Checkpoint): void {
    setImmediate(() => {
      void run(cp).catch(() => routesLogger.error("Could not save library import progress"));
    });
  }

  /** Reserve the account, save the selection and schedule the import in the background. */
  async function startJob(
    userId: string,
    gameIds: number[],
    carriedOver?: Pick<Checkpoint, "outcomes" | "recent" | "account">
  ): Promise<LibraryJobView> {
    const carried: Pick<Checkpoint, "outcomes" | "recent"> & { account?: string | undefined } =
      carriedOver ?? {
        outcomes: {},
        recent: [],
      };
    if (cfg.importing.has(userId)) throw new LibraryBusyError();
    cfg.importing.add(userId);
    try {
      // A retry stays bound to the account of the first run.
      const account = carried.account ?? (await cfg.accountKey?.(userId)) ?? undefined;
      // Without an account to bind to, the job could later run against a replacement.
      if (cfg.accountKey && !account) throw new LibraryJobError(cfg.removedMessage);
      const cp: Checkpoint = {
        id: randomUUID(),
        userId,
        ...(account ? { account } : {}),
        // A retry keeps the finished games in the selection so totals and counters carry over.
        gameIds: [...new Set([...Object.keys(carried.outcomes).map(Number), ...gameIds])],
        ...carried,
        state: "queued",
      };
      await persist(cp);
      launch(cp);
      return toView(cp);
    } catch (error) {
      cfg.importing.delete(userId);
      throw error;
    }
  }

  /** Queue the failed and unprocessed games again; games with no IGDB match stay skipped. */
  async function retryJob(userId: string): Promise<LibraryJobView | null> {
    const previous = await load(userId);
    if (!previous) return null;
    if (cfg.importing.has(userId)) throw new LibraryBusyError();
    const again = pending(previous).concat(
      Object.entries(previous.outcomes)
        .filter(([, o]) => o === "failed")
        .map(([id]) => Number(id))
    );
    if (!again.length) return null;
    return startJob(userId, again, {
      outcomes: Object.fromEntries(
        Object.entries(previous.outcomes).filter(([, o]) => o !== "failed")
      ),
      recent: previous.recent.filter((row) => row.outcome !== "failed"),
      ...(previous.account ? { account: previous.account } : {}),
    });
  }

  /** Startup: reserve and resume saved imports before requests can start competing jobs. */
  async function resumeImports(): Promise<void> {
    for (const user of await storage.getAllUsers()) {
      try {
        const cp = await load(user.id);
        if (cp && isActive(cp) && !cfg.importing.has(user.id)) {
          cfg.importing.add(user.id);
          launch(cp);
        }
      } catch {
        routesLogger.error("Could not restore a saved library import");
      }
    }
  }

  return { getJob, getResolved, startJob, retryJob, resumeImports };
}
