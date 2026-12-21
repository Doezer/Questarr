import { promises as fsp } from "fs";
import path from "path";
import { storage } from "./storage.js";
import { routesLogger } from "./logger.js";
import { notifyUser } from "./socket.js";
import { appriseClient } from "./apprise.js";
import { resolvePrefs } from "./notification-prefs.js";
import { checkArchiveStructure } from "./integrity-archives.js";
import { findExpectedChecksum, hashFile, type ChecksumDirCache } from "./integrity-checksums.js";
import type {
  FileIntegrity,
  FileIntegrityStatus,
  GameFile,
  InsertFileIntegrity,
  Notification,
} from "../shared/schema.js";

const log = routesLogger;

/** systemConfig keys: the interval in minutes (absent or "0" = off), read speed cap and last run. */
export const INTEGRITY_INTERVAL_KEY = "integrity_check_interval_minutes";
export const INTEGRITY_THROTTLE_KEY = "integrity_check_throttle_mb_s";
const INTEGRITY_LAST_RUN_KEY = "integrity_check_last_run_at";

/** Intervals offered in the UI, in minutes. 0 turns the schedule off. */
export const INTEGRITY_INTERVALS_MINUTES = [0, 1440, 10080, 43200] as const;
/** Read speed caps offered in the UI, in MB/s. 0 is unlimited. */
export const INTEGRITY_THROTTLES_MB_S = [0, 10, 25, 50, 100] as const;
const DEFAULT_THROTTLE_MB_S = 50;

/** How often the task wakes up to check whether a run is due. */
export const INTEGRITY_TICK_MS = 30 * 60 * 1000;

export async function getIntegrityIntervalMinutes(): Promise<number> {
  const value = Number(await storage.getSystemConfig(INTEGRITY_INTERVAL_KEY));
  return Number.isInteger(value) && value > 0 ? value : 0;
}

export async function setIntegrityIntervalMinutes(minutes: number): Promise<void> {
  await storage.setSystemConfig(INTEGRITY_INTERVAL_KEY, String(minutes));
}

export async function getIntegrityThrottleMbPerSecond(): Promise<number> {
  const raw = await storage.getSystemConfig(INTEGRITY_THROTTLE_KEY);
  if (raw === undefined || raw === null || raw === "") return DEFAULT_THROTTLE_MB_S;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : DEFAULT_THROTTLE_MB_S;
}

export async function setIntegrityThrottleMbPerSecond(mbPerSecond: number): Promise<void> {
  await storage.setSystemConfig(INTEGRITY_THROTTLE_KEY, String(mbPerSecond));
}

export async function getIntegrityLastRunAt(): Promise<number | null> {
  const value = Number(await storage.getSystemConfig(INTEGRITY_LAST_RUN_KEY));
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Worst first: what a game shows when its files disagree. */
const SEVERITY: FileIntegrityStatus[] = ["corrupt", "incomplete", "missing", "unverifiable", "ok"];

/** The status of a game given the status of each of its checked files; null when none. */
export function aggregateStatus(
  statuses: readonly FileIntegrityStatus[]
): FileIntegrityStatus | null {
  for (const status of SEVERITY) if (statuses.includes(status)) return status;
  return null;
}

/** Statuses that need the user to act (the game should be repaired or searched again). */
export function needsRepair(status: FileIntegrityStatus | null): boolean {
  return status === "corrupt" || status === "incomplete" || status === "missing";
}

interface CheckContext {
  bytesPerSecond: number;
  checksumCache: ChecksumDirCache;
  signal?: AbortSignal | undefined;
}

/**
 * Verifies one file. Reference order: a checksum file shipped with the release (SFV / MD5 / SHA1 /
 * SHA256), then the archive's own structure, then the SHA-256 recorded the first time the file was
 * seen. A baseline only counts as proof while size and modification time are unchanged, which is
 * exactly what silent corruption (bit rot) looks like; a changed file is re-baselined.
 */
export async function checkGameFile(
  file: GameFile,
  previous: FileIntegrity | undefined,
  context: CheckContext,
  now: number = Date.now()
): Promise<InsertFileIntegrity> {
  const base = {
    gameFileId: file.id,
    gameId: file.gameId,
    checkedAt: new Date(now),
  };
  const statResult = await statGameFile(file.filePath, base, previous);
  if ("result" in statResult) return statResult.result;
  const { sizeBytes, mtimeMs } = statResult;

  try {
    const expected = await findExpectedChecksum(file.filePath, context.checksumCache);
    if (expected) {
      return await verifyAgainstChecksumFile(
        file,
        expected,
        { base, previous, context },
        statResult
      );
    }

    const structure = await checkArchiveStructure(file.filePath, sizeBytes);
    if (structure) {
      // Keep the recorded reference: an incomplete archive must not erase the baseline.
      return {
        ...base,
        status: "incomplete",
        source: previous?.source ?? "baseline",
        checksum: previous?.checksum ?? null,
        sizeBytes: previous?.sizeBytes ?? sizeBytes,
        mtimeMs: previous?.mtimeMs ?? mtimeMs,
        detail: structure,
      };
    }

    return await verifyAgainstBaseline(file, { base, previous, context }, statResult);
  } catch (error) {
    if (context.signal?.aborted) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    return unverifiable(base, `Cannot read the file: ${code ?? "unknown error"}`, previous);
  }
}

type CheckBase = Pick<InsertFileIntegrity, "gameFileId" | "gameId" | "checkedAt">;
interface CheckInputs {
  base: CheckBase;
  previous: FileIntegrity | undefined;
  context: CheckContext;
}
interface FileStat {
  sizeBytes: number;
  mtimeMs: number;
}

/** Stats the file, or returns the final result when it is missing or not checkable. */
async function statGameFile(
  filePath: string,
  base: CheckBase,
  previous: FileIntegrity | undefined
): Promise<FileStat | { result: InsertFileIntegrity }> {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return {
        result: {
          ...base,
          status: "missing",
          source: previous?.source ?? "baseline",
          checksum: previous?.checksum ?? null,
          sizeBytes: previous?.sizeBytes ?? null,
          mtimeMs: previous?.mtimeMs ?? null,
          detail: "The file is no longer on disk",
        },
      };
    }
    return {
      result: unverifiable(base, `Cannot read the file: ${code ?? "unknown error"}`, previous),
    };
  }
  if (!stat.isFile()) return { result: unverifiable(base, "Not a regular file", previous) };
  return { sizeBytes: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
}

async function verifyAgainstChecksumFile(
  file: GameFile,
  expected: NonNullable<Awaited<ReturnType<typeof findExpectedChecksum>>>,
  { base, previous, context }: CheckInputs,
  { sizeBytes, mtimeMs }: FileStat
): Promise<InsertFileIntegrity> {
  const actual = (
    await hashFile(file.filePath, [expected.algorithm], {
      bytesPerSecond: context.bytesPerSecond,
      signal: context.signal,
    })
  )[expected.algorithm];
  if (await changedDuringHash(file.filePath, sizeBytes, mtimeMs)) {
    return unverifiable(base, "The file changed while it was being checked", previous);
  }
  const algorithm = expected.algorithm.toUpperCase();
  const matches = actual === expected.digest;
  return {
    ...base,
    status: matches ? "ok" : "corrupt",
    source: "sidecar",
    checksum: actual ?? null,
    sizeBytes,
    mtimeMs,
    detail: matches
      ? `${algorithm} matches ${path.basename(expected.source)}`
      : `${algorithm} mismatch: ${path.basename(expected.source)} lists ${expected.digest}, the file is ${actual}`,
  };
}

async function verifyAgainstBaseline(
  file: GameFile,
  { base, previous, context }: CheckInputs,
  { sizeBytes, mtimeMs }: FileStat
): Promise<InsertFileIntegrity> {
  const sha256 = (
    await hashFile(file.filePath, ["sha256"], {
      bytesPerSecond: context.bytesPerSecond,
      signal: context.signal,
    })
  ).sha256;
  if (await changedDuringHash(file.filePath, sizeBytes, mtimeMs)) {
    return unverifiable(base, "The file changed while it was being checked", previous);
  }
  const unchanged =
    previous?.source === "baseline" &&
    previous.checksum &&
    previous.sizeBytes === sizeBytes &&
    previous.mtimeMs === mtimeMs;
  if (unchanged && previous.checksum !== sha256) {
    // Keep the recorded baseline: the next scan must still compare against the original bytes.
    return {
      ...base,
      status: "corrupt",
      source: "baseline",
      checksum: previous.checksum,
      sizeBytes,
      mtimeMs,
      detail: `Content changed while size and date stayed the same (expected ${previous.checksum}, now ${sha256})`,
    };
  }
  return {
    ...base,
    status: "ok",
    source: "baseline",
    checksum: sha256 ?? null,
    sizeBytes,
    mtimeMs,
    detail: unchanged
      ? "SHA-256 matches the one recorded earlier"
      : "No checksum file found: SHA-256 recorded as a baseline for later scans",
  };
}

/** True when the file was replaced or written to while it was being hashed. */
async function changedDuringHash(filePath: string, size: number, mtimeMs: number) {
  const after = await fsp.stat(filePath);
  return after.size !== size || Math.round(after.mtimeMs) !== mtimeMs;
}

/**
 * A file that cannot be read keeps the reference recorded earlier: a read error must not erase
 * the baseline, or corruption that follows would be recorded as the new normal.
 */
function unverifiable(
  base: Pick<InsertFileIntegrity, "gameFileId" | "gameId" | "checkedAt">,
  detail: string,
  previous?: FileIntegrity
): InsertFileIntegrity {
  return {
    ...base,
    status: "unverifiable",
    source: previous?.source ?? "baseline",
    checksum: previous?.checksum ?? null,
    sizeBytes: previous?.sizeBytes ?? null,
    mtimeMs: previous?.mtimeMs ?? null,
    detail,
  };
}

export interface IntegrityProgress {
  running: boolean;
  total: number;
  done: number;
  currentFile: string | null;
  startedAt: number | null;
}

const progress: IntegrityProgress = {
  running: false,
  total: 0,
  done: 0,
  currentFile: null,
  startedAt: null,
};
let abort: AbortController | null = null;

export function getIntegrityProgress(): IntegrityProgress {
  return { ...progress };
}

export function cancelIntegrityRun(): void {
  abort?.abort();
}

async function notifyProblem(gameId: string, status: FileIntegrityStatus, detail: string) {
  const game = await storage.getGame(gameId);
  if (!game) return;
  const settings = await storage.getUserSettings(game.userId ?? "");
  const prefs = resolvePrefs(settings).libraryIntegrity;
  if (!prefs.inApp && !prefs.apprise) return;
  const what = describeProblem(status);
  const content = {
    type: "warning" as const,
    title: "Library integrity problem",
    message: `"${game.title}" ${what}: ${detail}`,
    link: `modal:game:${game.id}`,
    userId: game.userId ?? undefined,
  };
  if (prefs.inApp) {
    const notification = await storage.addNotification(content);
    notifyUser("notification", notification, notification.userId);
    if (prefs.apprise) void appriseClient.send(notification);
    return;
  }
  // Apprise only: nothing is stored in the app, so the push goes out from a transient copy.
  void appriseClient.send({
    ...content,
    id: `integrity-${game.id}`,
    userId: content.userId ?? null,
    read: false,
    createdAt: new Date(),
  } as Notification);
}

const NOTIFIED_KEY = "integrity_notified_games";

async function loadNotifiedGames(): Promise<Set<string>> {
  try {
    const parsed: unknown = JSON.parse((await storage.getSystemConfig(NOTIFIED_KEY)) || "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

async function saveNotifiedGames(games: Set<string>): Promise<void> {
  await storage.setSystemConfig(NOTIFIED_KEY, JSON.stringify([...games]));
}

/**
 * Delivery is tracked apart from the verdict, so a notification that failed is retried on the
 * next run, and a game that recovered can raise a new one if it breaks again. Returns the number
 * of games with a problem.
 */
async function deliverNotifications(
  worst: Map<string, { status: FileIntegrityStatus; detail: string }>,
  after: Map<string, FileIntegrityStatus[]>,
  filesPerGame: Map<string, number>
): Promise<number> {
  const notified = await loadNotifiedGames();
  const before = notified.size;
  for (const [gameId, problem] of worst) {
    if (notified.has(gameId)) continue;
    try {
      await notifyProblem(gameId, problem.status, problem.detail);
      notified.add(gameId);
    } catch (error) {
      log.warn({ err: error, gameId }, "Failed to send integrity notification");
    }
  }
  for (const [gameId, statuses] of after) {
    // Only a fully verified scan counts as recovery: unverifiable is not evidence of a repair.
    if (statuses.length === filesPerGame.get(gameId) && statuses.every((s) => s === "ok")) {
      notified.delete(gameId);
    }
  }
  if (notified.size !== before || worst.size > 0) await saveNotifiedGames(notified);
  return worst.size;
}

export interface IntegrityRunResult {
  checked: number;
  problems: number;
  cancelled: boolean;
}

function countFilesPerGame(files: Array<{ gameId: string }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of files) counts.set(file.gameId, (counts.get(file.gameId) ?? 0) + 1);
  return counts;
}

/** Copies the files, least recently checked first (never-checked files lead). */
function oldestCheckedFirst<T extends { id: string }>(
  files: T[],
  previous: Map<string, { checkedAt: Date }>
): T[] {
  const checkedAt = (file: T) => previous.get(file.id)?.checkedAt.getTime() ?? 0;
  return [...files].sort((a, b) => checkedAt(a) - checkedAt(b));
}

function describeProblem(status: FileIntegrityStatus): string {
  if (status === "corrupt") return "has corrupted files";
  if (status === "incomplete") return "has an incomplete archive";
  return "has files missing from disk";
}

type WorstProblem = { status: FileIntegrityStatus; detail: string };

/** Keeps, per game, the most severe non-ok result seen so far. */
function recordWorst(
  worst: Map<string, WorstProblem>,
  file: { gameId: string; filePath: string },
  result: InsertFileIntegrity
): void {
  if (result.status === "ok" || result.status === "unverifiable") return;
  const current = worst.get(file.gameId);
  if (current && SEVERITY.indexOf(result.status) >= SEVERITY.indexOf(current.status)) return;
  worst.set(file.gameId, {
    status: result.status,
    detail: `${path.basename(file.filePath)}: ${result.detail ?? result.status}`,
  });
}

/**
 * Checks every game file, least recently checked first, one at a time so a NAS is never read in
 * parallel. A game that newly turns corrupt, incomplete or missing raises one notification.
 * Returns null when a run is already in progress.
 */
export async function runIntegrityCheck(
  now: () => number = Date.now
): Promise<IntegrityRunResult | null> {
  if (progress.running) return null;
  const controller = new AbortController();
  abort = controller;
  progress.running = true;
  progress.done = 0;
  progress.currentFile = null;
  progress.startedAt = now();
  let checked = 0;
  try {
    // Stamp the attempt up front so cancelling a scheduled run does not restart it on the next tick.
    await storage.setSystemConfig(INTEGRITY_LAST_RUN_KEY, String(progress.startedAt));
    const [files, existing, throttle] = await Promise.all([
      storage.getAllGameFiles(),
      storage.getFileIntegrity(),
      getIntegrityThrottleMbPerSecond(),
    ]);
    const previous = new Map(existing.map((row) => [row.gameFileId, row]));
    const filesPerGame = countFilesPerGame(files);
    const queue = oldestCheckedFirst(files, previous);
    progress.total = queue.length;
    const context: CheckContext = {
      bytesPerSecond: throttle * 1024 * 1024,
      checksumCache: new Map(),
      signal: controller.signal,
    };
    const after = new Map<string, FileIntegrityStatus[]>();
    const worst = new Map<string, WorstProblem>();
    for (const file of queue) {
      if (controller.signal.aborted) break;
      progress.currentFile = path.basename(file.filePath);
      let result: InsertFileIntegrity;
      try {
        result = await checkGameFile(file, previous.get(file.id), context, now());
      } catch (error) {
        if (controller.signal.aborted) break;
        throw error;
      }
      try {
        await storage.upsertFileIntegrity(result);
      } catch (error) {
        // The file's row can be deleted mid-run (library rescan, game removal): skip it.
        log.warn(
          { err: error, gameFileId: file.id },
          "Skipping integrity result for a removed file"
        );
        continue;
      }
      checked++;
      progress.done = checked;
      const list = after.get(file.gameId) ?? [];
      list.push(result.status);
      after.set(file.gameId, list);
      recordWorst(worst, file, result);
    }
    const problems = await deliverNotifications(worst, after, filesPerGame);
    log.info({ checked, problems }, "Integrity check finished");
    return { checked, problems, cancelled: controller.signal.aborted };
  } finally {
    progress.running = false;
    progress.currentFile = null;
    abort = null;
  }
}

/** Task body: runs a full check once the configured interval has elapsed since the last one. */
export async function runScheduledIntegrityCheck(now: number = Date.now()): Promise<boolean> {
  const minutes = await getIntegrityIntervalMinutes();
  if (minutes === 0) return false;
  const last = await getIntegrityLastRunAt();
  if (last !== null && now - last < minutes * 60 * 1000) return false;
  return (await runIntegrityCheck()) !== null;
}
