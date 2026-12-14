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
  let stat;
  try {
    stat = await fsp.stat(file.filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return {
        ...base,
        status: "missing",
        source: previous?.source ?? "baseline",
        checksum: previous?.checksum ?? null,
        sizeBytes: previous?.sizeBytes ?? null,
        mtimeMs: previous?.mtimeMs ?? null,
        detail: "The file is no longer on disk",
      };
    }
    return unverifiable(base, `Cannot read the file: ${code ?? "unknown error"}`, previous);
  }
  if (!stat.isFile()) return unverifiable(base, "Not a regular file", previous);
  const sizeBytes = stat.size;
  const mtimeMs = Math.round(stat.mtimeMs);

  try {
    const structure = await checkArchiveStructure(file.filePath, sizeBytes);
    if (structure) {
      return {
        ...base,
        status: "incomplete",
        source: "archive",
        checksum: null,
        sizeBytes,
        mtimeMs,
        detail: structure,
      };
    }

    const expected = await findExpectedChecksum(file.filePath, context.checksumCache);
    if (expected) {
      const actual = (
        await hashFile(file.filePath, [expected.algorithm], {
          bytesPerSecond: context.bytesPerSecond,
          signal: context.signal,
        })
      )[expected.algorithm];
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

    const sha256 = (
      await hashFile(file.filePath, ["sha256"], {
        bytesPerSecond: context.bytesPerSecond,
        signal: context.signal,
      })
    ).sha256;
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
  } catch (error) {
    if (context.signal?.aborted) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    return unverifiable(base, `Cannot read the file: ${code ?? "unknown error"}`, previous);
  }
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
  if (!prefs.inApp) return;
  const what =
    status === "corrupt"
      ? "has corrupted files"
      : status === "incomplete"
        ? "has an incomplete archive"
        : "has files missing from disk";
  const notification = await storage.addNotification({
    type: "warning",
    title: "Library integrity problem",
    message: `"${game.title}" ${what}: ${detail}`,
    link: `modal:game:${game.id}`,
    userId: game.userId ?? undefined,
  });
  notifyUser("notification", notification, notification.userId);
  if (prefs.apprise) void appriseClient.send(notification);
}

export interface IntegrityRunResult {
  checked: number;
  problems: number;
  cancelled: boolean;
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
  let problems = 0;
  try {
    // Stamp the attempt up front so cancelling a scheduled run does not restart it on the next tick.
    await storage.setSystemConfig(INTEGRITY_LAST_RUN_KEY, String(progress.startedAt));
    const [files, existing, throttle] = await Promise.all([
      storage.getAllGameFiles(),
      storage.getFileIntegrity(),
      getIntegrityThrottleMbPerSecond(),
    ]);
    const previous = new Map(existing.map((row) => [row.gameFileId, row]));
    const before = new Map<string, FileIntegrityStatus[]>();
    for (const row of existing) {
      const list = before.get(row.gameId) ?? [];
      list.push(row.status);
      before.set(row.gameId, list);
    }
    const queue = [...files].sort(
      (a, b) =>
        (previous.get(a.id)?.checkedAt.getTime() ?? 0) -
        (previous.get(b.id)?.checkedAt.getTime() ?? 0)
    );
    progress.total = queue.length;
    const context: CheckContext = {
      bytesPerSecond: throttle * 1024 * 1024,
      checksumCache: new Map(),
      signal: controller.signal,
    };
    const after = new Map<string, FileIntegrityStatus[]>();
    const worst = new Map<string, { status: FileIntegrityStatus; detail: string }>();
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
      if (result.status !== "ok" && result.status !== "unverifiable") {
        const current = worst.get(file.gameId);
        if (!current || SEVERITY.indexOf(result.status) < SEVERITY.indexOf(current.status)) {
          worst.set(file.gameId, {
            status: result.status,
            detail: `${path.basename(file.filePath)}: ${result.detail ?? result.status}`,
          });
        }
      }
    }
    for (const [gameId, problem] of worst) {
      problems++;
      // Files the run did not reach keep their earlier verdict when deciding if this is new.
      const earlier = aggregateStatus(before.get(gameId) ?? []);
      if (needsRepair(earlier)) continue;
      try {
        await notifyProblem(gameId, problem.status, problem.detail);
      } catch (error) {
        log.warn({ err: error, gameId }, "Failed to send integrity notification");
      }
    }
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
