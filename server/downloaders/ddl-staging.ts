import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { DdlJob, Downloader, DownloadDetails, DownloadStatus } from "../../shared/schema.js";
import { DDL_MAX_LINKS, safeDdlFileName } from "../../shared/ddl-links.js";
import {
  capDay,
  findHosterCap,
  fitsHosterCap,
  formatGigabytes,
  type HosterCap,
} from "../../shared/downloader-types.js";
import {
  finishStaging,
  HosterCapReachedError,
  jobKey,
  MAX_STAGING_ATTEMPTS,
  resolveStagedPaths,
  STAGING_MARKER,
  stagingJobs,
  type StagingJob,
} from "./debrid-staging.js";
import type { DownloadResult } from "./types.js";
import { getErrorMessage } from "./utils.js";

// Direct-download (hoster link) jobs share one shape across debrid providers: a list of links,
// fetched one part at a time into `<staging>/<job id>/`. Only how one part is obtained differs.

/** One part of a link job, once the provider is ready to serve it. */
export interface DdlPart {
  filename: string;
  size: number;
  /** Copies the part to `target` (and updates the job's byte counters). */
  save(target: string, dir: string): Promise<void>;
}

/** The hostname of a link, or null when it is not a URL. */
function linkHost(link: string): string | null {
  try {
    return new URL(link).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Midnight UTC after `now`: when a daily cap starts counting again. */
const nextCapReset = (now = new Date()) =>
  Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);

/**
 * Bytes already fetched today from each capped hoster, or an empty tally when nothing is capped.
 */
export async function hosterUsageToday(
  downloaderId: string,
  caps: HosterCap[]
): Promise<Record<string, number>> {
  if (caps.length === 0) return {};
  const { storage } = await import("../storage.js");
  return storage.getDdlHosterUsage(downloaderId, capDay());
}

/** Whether a link's hoster has room left today for `size` more bytes (true when it is uncapped). */
export function hosterHasRoom(
  caps: HosterCap[],
  usage: Record<string, number>,
  link: string,
  size = 0
): { ok: true } | { ok: false; host: string; used: number; cap: HosterCap } {
  const host = linkHost(link);
  const cap = host ? findHosterCap(caps, host) : undefined;
  if (!host || !cap) return { ok: true };
  const used = usage[cap.host] ?? 0;
  return fitsHosterCap(cap, used, size) ? { ok: true } : { ok: false, host: cap.host, used, cap };
}

async function addHosterBytes(
  downloaderId: string,
  host: string,
  day: string,
  bytes: number
): Promise<void> {
  const { storage } = await import("../storage.js");
  await storage.addDdlHosterBytes(downloaderId, host, day, bytes);
}

// Jobs of one downloader run side by side: the check "is there room left" and the booking of the
// bytes must happen together, or two jobs could both see the same free traffic.
const capLocks = new Map<string, Promise<unknown>>();

function withCapLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (capLocks.get(key) ?? Promise.resolve()).then(task, task);
  const tail = run.catch(() => undefined);
  capLocks.set(key, tail);
  void tail.then(() => {
    if (capLocks.get(key) === tail) capLocks.delete(key);
  });
  return run;
}

// Bytes booked by transfers still running. They are not consumed traffic yet: a transfer that
// fails gives them back, so a job held back by them may retry soon instead of waiting for midnight.
const inFlight = new Map<string, number>();
const RESERVATION_RETRY_MS = 5 * 60 * 1000;

function settleInFlight(key: string, bytes: number): void {
  const left = (inFlight.get(key) ?? 0) - bytes;
  if (left > 0) inFlight.set(key, left);
  else inFlight.delete(key);
}

/**
 * Books `size` bytes of a hoster's daily traffic before the part is fetched, or throws
 * `HosterCapReachedError` when it does not fit. Returns the bytes booked (the caller gives them
 * back if the fetch fails).
 */
async function reserveHosterTraffic(input: {
  downloaderId: string;
  caps: HosterCap[];
  cap: HosterCap;
  link: string;
  size: number;
  day: string;
}): Promise<number> {
  const { downloaderId, caps, cap, link, size, day } = input;
  const key = `${downloaderId}|${cap.host}`;
  // In-flight bytes belong to the UTC day they were booked on.
  const flightKey = `${key}|${day}`;
  return withCapLock(key, async () => {
    const { storage } = await import("../storage.js");
    const usage = await storage.getDdlHosterUsage(downloaderId, day);
    const room = hosterHasRoom(caps, usage, link, size);
    if (!room.ok) {
      const consumed = Math.max(0, room.used - (inFlight.get(flightKey) ?? 0));
      if (fitsHosterCap(room.cap, consumed, size)) {
        // Only transfers still running hold the traffic: look again soon.
        throw new HosterCapReachedError(
          `Daily cap for ${room.host} is held by transfers still running; retrying shortly.`,
          Date.now() + RESERVATION_RETRY_MS
        );
      }
      throw new HosterCapReachedError(
        `Daily cap for ${room.host} reached (${formatGigabytes(room.used)} of ${formatGigabytes(room.cap.bytesPerDay)} used today). Resumes after 00:00 UTC.`,
        nextCapReset()
      );
    }
    if (size > 0) {
      await storage.addDdlHosterBytes(downloaderId, cap.host, day, size);
      inFlight.set(flightKey, (inFlight.get(flightKey) ?? 0) + size);
    }
    return size;
  });
}

/** Saves a part under its cap reservation: settles the reservation, or rolls it back on failure. */
async function saveReservedPart(input: {
  part: DdlPart;
  target: string;
  dir: string;
  downloaderId: string;
  cap: HosterCap | undefined;
  day: string;
  reserved: number;
}): Promise<void> {
  const { part, target, dir, downloaderId, cap, day, reserved } = input;
  const capKey = cap ? `${downloaderId}|${cap.host}|${day}` : "";
  try {
    await part.save(target, dir);
    if (cap && reserved > 0)
      await withCapLock(`${downloaderId}|${cap.host}`, () =>
        Promise.resolve(settleInFlight(capKey, reserved))
      );
    if (cap && part.size === 0) {
      // Size unknown up front (e.g. a zip of several files): count what was really saved.
      const actual = (await fs.stat(target).catch(() => null))?.size ?? 0;
      if (actual > 0) await addHosterBytes(downloaderId, cap.host, day, actual);
    }
  } catch (error) {
    if (cap && reserved > 0) {
      // Under the cap lock: a waiting check must not see the stored usage and the in-flight
      // bytes from different sides of this rollback.
      await withCapLock(`${downloaderId}|${cap.host}`, async () => {
        await addHosterBytes(downloaderId, cap.host, day, -reserved).catch(() => {});
        settleInFlight(capKey, reserved);
      });
    }
    throw error;
  }
}

/** Fetches one part into staging and returns its size. */
async function stageOnePart(input: {
  link: string;
  index: number;
  names: string[];
  dir: string;
  downloaderId: string;
  job: StagingJob;
  prepare: (link: string, index: number) => Promise<DdlPart>;
  caps: HosterCap[];
}): Promise<number> {
  const { link, index, names, dir, downloaderId, job, prepare, caps } = input;
  const part = await prepare(link, index);
  names.push(safeDdlFileName(part.filename, `part-${index + 1}`));
  const segments = resolveStagedPaths(names).at(-1) ?? [];
  const target = path.join(dir, ...segments);
  if (!target.startsWith(dir + path.sep)) {
    throw new Error(`Refusing to write outside the staging folder: ${target}`);
  }
  job.partBase = job.bytesDone;
  job.partSize = part.size;
  job.bytesTotal = Math.max(job.bytesTotal, job.bytesDone + part.size);
  // A part already on disk (an earlier attempt) was reserved then and costs no traffic now:
  // it is neither held back by the cap nor counted again.
  const alreadyThere = (await fs.stat(target).catch(() => null))?.size === part.size;
  const cap = alreadyThere ? undefined : findHosterCap(caps, linkHost(link) ?? "");
  const day = capDay();
  const reserved = cap
    ? await reserveHosterTraffic({ downloaderId, caps, cap, link, size: part.size, day })
    : 0;
  await saveReservedPart({ part, target, dir, downloaderId, cap, day, reserved });
  return part.size;
}

/** Fetches every part of a link job into staging and publishes completion at the end. */
export async function stageDdlParts(input: {
  ddl: DdlJob;
  dir: string;
  downloaderId: string;
  job: StagingJob;
  prepare: (link: string, index: number) => Promise<DdlPart>;
  /** Daily per-hoster traffic caps of the downloader (none by default). */
  caps?: HosterCap[];
}): Promise<void> {
  const { ddl, dir, downloaderId, job, prepare } = input;
  const caps = input.caps ?? [];
  await fs.mkdir(dir, { recursive: true });
  const names: string[] = [];
  let totalBytes = 0;
  job.partsDone = 0;

  for (const [index, link] of ddl.links.entries()) {
    job.abort.signal.throwIfAborted();
    try {
      totalBytes += await stageOnePart({
        link,
        index,
        names,
        dir,
        downloaderId,
        job,
        prepare,
        caps,
      });
    } catch (error) {
      if (job.abort.signal.aborted || error instanceof HosterCapReachedError) throw error;
      throw new Error(`Part ${index + 1}/${ddl.links.length}: ${getErrorMessage(error)}`, {
        cause: error,
      });
    }
    job.partsDone = index + 1;
  }

  job.abort.signal.throwIfAborted();
  await finishStaging(dir, downloaderId, ddl.id, {
    jobId: ddl.id,
    bytes: totalBytes,
    parts: ddl.links.length,
    // Kept for the extraction step: multi-part archives are often passworded.
    archivePassword: ddl.password ?? undefined,
  });
}

async function readMarker(dir: string): Promise<{ bytes?: number } | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, STAGING_MARKER), "utf8")) as {
      bytes?: number;
    };
  } catch {
    return null;
  }
}

/** Status of a link job: completed once staged, otherwise the state of the local copy. */
export async function ddlJobStatus(input: {
  downloader: Downloader;
  ddl: DdlJob;
  dir: string;
  tracked: boolean;
  start: () => StagingJob;
}): Promise<DownloadStatus> {
  const { downloader, ddl, dir, tracked, start } = input;
  const base = {
    id: ddl.id,
    name: ddl.title,
    downloadType: "torrent" as const,
    category: downloader.category ?? undefined,
  };
  const marker = await readMarker(dir);
  if (marker) {
    return {
      ...base,
      status: "completed",
      progress: 100,
      size: marker.bytes,
      downloaded: marker.bytes,
    };
  }
  // A job nothing tracks any more (its game download was removed, or an import moved the staged
  // folder away) is never fetched again by a mere status poll.
  if (!tracked && !stagingJobs.has(jobKey(downloader.id, ddl.id))) {
    return { ...base, status: "paused", progress: 0 };
  }
  const job = start();
  if (job.state === "failed" && job.retryNotBefore !== undefined) {
    return { ...base, status: "paused", progress: 0, error: job.error ?? "Daily cap reached" };
  }
  if (job.state === "failed" && job.attempts >= MAX_STAGING_ATTEMPTS) {
    return { ...base, status: "error", progress: 0, error: job.error ?? "Download failed" };
  }
  const partFraction =
    job.partSize && job.partSize > 0
      ? Math.min(1, (job.bytesDone - (job.partBase ?? 0)) / job.partSize)
      : 0;
  const elapsed = Math.max(1, (Date.now() - job.startedAt) / 1000);
  return {
    ...base,
    status: "downloading",
    progress: Math.min(
      99,
      Math.floor((((job.partsDone ?? 0) + partFraction) / ddl.links.length) * 100)
    ),
    size: job.bytesTotal || undefined,
    downloaded: job.bytesDone,
    downloadSpeed: Math.round(job.bytesDone / elapsed),
  };
}

/** Details of a link job: the staged files once it is complete. */
export async function ddlJobDetails(
  status: DownloadStatus,
  ddl: DdlJob,
  dir: string
): Promise<DownloadDetails> {
  const staged = status.status === "completed";
  const entries = staged ? await fs.readdir(dir, { withFileTypes: true }).catch(() => []) : [];
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".questarr-")) continue;
    const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
    files.push({
      name: entry.name,
      size: stat?.size ?? 0,
      progress: 100,
      priority: "normal" as const,
      wanted: true,
    });
  }
  return {
    ...status,
    addedDate: ddl.createdAt?.toISOString(),
    downloadDir: staged ? dir : undefined,
    files,
    filesSupport: "supported",
    trackers: [],
  };
}

export interface AddLinksInput {
  gameId: string;
  title: string;
  links: string[];
  password?: string | null | undefined;
}

/** Stores a link job and starts it; the same for every provider. */
export async function registerDdlJob(
  downloader: Downloader,
  input: AddLinksInput,
  options: { label: string; start: (job: DdlJob) => void; precheck?: () => void }
): Promise<DownloadResult> {
  try {
    options.precheck?.();
    if (input.links.length === 0) return { success: false, message: "No links to download" };
    if (input.links.length > DDL_MAX_LINKS) {
      return { success: false, message: `Too many links; the limit is ${DDL_MAX_LINKS}` };
    }
    const { storage } = await import("../storage.js");
    const id = `ddl${randomUUID().replace(/-/g, "")}`;
    const job = await storage.addDdlJob({
      id,
      downloaderId: downloader.id,
      gameId: input.gameId,
      title: input.title,
      links: input.links,
      password: input.password || null,
    });
    options.start(job);
    return { success: true, message: `Links sent to ${options.label}`, id };
  } catch (error) {
    return { success: false, message: getErrorMessage(error) };
  }
}
