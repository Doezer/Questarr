import fs from "node:fs/promises";
import { getHosterCaps } from "../../shared/downloader-types.js";
import type { Downloader, DownloadStatus, DownloadDetails, DdlJob } from "../../shared/schema.js";
import { DDL_MAX_LINKS } from "../../shared/ddl-links.js";
import {
  ddlJobDetails,
  ddlJobStatus,
  registerDdlJob,
  stageDdlParts,
  type AddLinksInput,
} from "./ddl-staging.js";
import { isDdlJobId, type DdlLinkCheck } from "./realdebrid.js";
import { downloadersLogger } from "../logger.js";
import { safeFetch } from "../ssrf.js";
import type {
  DownloadRequest,
  DownloadResult,
  DownloaderActionResult,
  DownloaderClient,
} from "./types.js";
import { DOWNLOAD_CLIENT_USER_AGENT, findTorrentByTagNull, getErrorMessage } from "./utils.js";
import {
  beginStagingJob,
  copyRemoteFile,
  HosterCapReachedError,
  removeWithCleanup,
  resolveStagingDir,
  retryOnRateLimit,
  sleep,
  stagingFreeSpace,
  STAGING_TIMEOUT_MS,
  trackedDownloadIds,
  type StagingJob,
} from "./debrid-staging.js";

export const ALLDEBRID_API_BASE = "https://api.alldebrid.com/v4";

const IS_TEST = process.env.NODE_ENV === "test";
// AllDebrid allows 12 requests a second and 600 a minute: one call every 120 ms stays inside both.
const REQUEST_SPACING_MS = IS_TEST ? 0 : 120;
const RATE_LIMIT_BACKOFF_MS = IS_TEST ? 1 : 2_000;
const MAX_RATE_LIMIT_RETRIES = 3;
const DELAYED_POLL_MS = IS_TEST ? 1 : 5_000;
const INFOS_BATCH = 25;
/** How long a job waits before trying again after AllDebrid's own limit for a hoster is hit. */
const PROVIDER_LIMIT_RETRY_MS = 60 * 60 * 1000;
const DDL_STAGING_ID = /^ddl[a-f0-9]{32}$/;

/** AllDebrid wraps every answer as `{ status: "success" | "error", data | error }`. */
interface AllDebridEnvelope<T = unknown> {
  status?: string;
  data?: T;
  error?: { code?: string; message?: string };
}

class AllDebridError extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message);
    this.name = "AllDebridError";
  }
}

/** Plain-language text for the AllDebrid error codes a user can act on. */
const NAMED_ERRORS: Record<string, string> = {
  AUTH_BAD_APIKEY: "AllDebrid rejected the API key. Check it in the downloader settings.",
  AUTH_MISSING_APIKEY: "AllDebrid needs an API key (the downloader's password field).",
  AUTH_BLOCKED: "This AllDebrid API key is blocked until you validate it from the AllDebrid email.",
  AUTH_USER_BANNED: "This AllDebrid account is banned.",
  MUST_BE_PREMIUM: "The AllDebrid account is not premium.",
  LINK_DOWN: "The file is no longer available on the hoster (dead link).",
  LINK_HOST_NOT_SUPPORTED: "Host not supported by AllDebrid",
  LINK_HOST_FULL: "The hoster's servers are full right now. Try again later.",
  LINK_TOO_MANY_DOWNLOADS: "AllDebrid has too many simultaneous downloads for this account.",
  LINK_HOST_LIMIT_REACHED: "AllDebrid's traffic limit for this hoster is reached.",
  LINK_PASS_PROTECTED: "The file is password protected on the hoster.",
};

const nextRequestSlot = new Map<string, number>();

interface AllDebridInfo {
  link?: string;
  filename?: string;
  size?: number;
  host?: string;
  hostDomain?: string;
  error?: { code?: string; message?: string };
}

interface AllDebridUnlock {
  link?: string;
  filename?: string;
  filesize?: number;
  host?: string;
  id?: string;
  /** Set when AllDebrid prepares the file first: poll `link/delayed` with this id. */
  delayed?: number | string;
}

interface AllDebridDelayed {
  /** 1 processing, 2 ready, 3 failed. */
  status?: number;
  time_left?: number;
  link?: string;
}

const describeCode = (code: string | undefined, message: string | undefined): string =>
  (code && NAMED_ERRORS[code]) || message || code || "AllDebrid request failed";

/**
 * AllDebrid downloader, for file-hoster (direct-download) links only. Questarr sends each link to
 * AllDebrid's `link/unlock`, then copies the direct URL it returns into
 * `<downloadPath>/<job id>/` so the regular import pipeline sees ordinary local files. Torrents
 * and magnets are not handled by this downloader. The API key is stored in the downloader's
 * (encrypted) password field. Built from AllDebrid's public API documentation and tested against
 * mocks, not a live account.
 */
export class AllDebridClient implements DownloaderClient {
  constructor(private readonly downloader: Downloader) {}

  // -- HTTP ---------------------------------------------------------------

  private apiKey(): string {
    const key = this.downloader.password?.trim();
    if (!key) throw new AllDebridError(NAMED_ERRORS.AUTH_MISSING_APIKEY!, "AUTH_MISSING_APIKEY");
    return key;
  }

  private async pace(signal?: AbortSignal): Promise<void> {
    const id = this.downloader.id;
    const slot = Math.max(Date.now(), nextRequestSlot.get(id) ?? 0);
    nextRequestSlot.set(id, slot + REQUEST_SPACING_MS);
    if (slot > Date.now()) await sleep(slot - Date.now(), signal);
  }

  /** One call to the API; throws an `AllDebridError` for anything but `status: success`. */
  private async call<T = unknown>(
    pathname: string,
    options: { form?: URLSearchParams; signal?: AbortSignal } = {}
  ): Promise<T> {
    const key = this.apiKey();
    const send = async () => {
      await this.pace(options.signal);
      return safeFetch(`${ALLDEBRID_API_BASE}${pathname}`, {
        method: options.form ? "POST" : "GET",
        headers: {
          "User-Agent": DOWNLOAD_CLIENT_USER_AGENT,
          Authorization: `Bearer ${key}`,
          ...(options.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
        ...(options.form ? { body: options.form.toString() } : {}),
        requireHttps: true,
        timeoutMs: 30_000,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    };
    const response = await retryOnRateLimit(await send(), send, {
      signal: options.signal,
      baseDelayMs: RATE_LIMIT_BACKOFF_MS,
      maxRetries: MAX_RATE_LIMIT_RETRIES,
    });
    const text = await response.text().catch(() => "");
    let body: AllDebridEnvelope<T> | null;
    try {
      body = text ? (JSON.parse(text) as AllDebridEnvelope<T>) : null;
    } catch {
      body = null;
    }
    if (body?.status === "success") return body.data as T;
    const code = body?.error?.code;
    if (code) throw new AllDebridError(describeCode(code, body?.error?.message), code);
    if (response.status === 401 || response.status === 403) {
      throw new AllDebridError(NAMED_ERRORS.AUTH_BAD_APIKEY!, "AUTH_BAD_APIKEY");
    }
    throw new AllDebridError(`AllDebrid request failed (HTTP ${response.status})`);
  }

  // -- Direct-download (hoster) links ---------------------------------------

  /** Whether AllDebrid can take each link and whether it is alive (no download, no unlock). */
  async checkLinks(links: string[]): Promise<DdlLinkCheck[]> {
    const wanted = links.slice(0, DDL_MAX_LINKS);
    const results: DdlLinkCheck[] = [];
    for (let start = 0; start < wanted.length; start += INFOS_BATCH) {
      const batch = wanted.slice(start, start + INFOS_BATCH);
      try {
        const form = new URLSearchParams();
        for (const link of batch) form.append("link[]", link);
        const data = await this.call<{ infos?: AllDebridInfo[] }>("/link/infos", { form });
        const infos = data?.infos ?? [];
        batch.forEach((link, index) => {
          const info = infos[index] ?? infos.find((candidate) => candidate.link === link);
          if (!info) {
            results.push({ link, supported: false, error: "AllDebrid returned no answer" });
          } else if (info.error) {
            // Unsupported host, dead link or a hoster limit: none of them can be fetched now.
            results.push({
              link,
              supported: false,
              host: info.host ?? info.hostDomain,
              error: describeCode(info.error.code, info.error.message),
            });
          } else {
            results.push({
              link,
              supported: true,
              host: info.host ?? info.hostDomain,
              filename: info.filename,
              filesize: info.size,
            });
          }
        });
      } catch (error) {
        for (const link of batch) {
          results.push({ link, supported: false, error: getErrorMessage(error) });
        }
      }
    }
    return results;
  }

  /** Registers a job for these links and starts fetching them through AllDebrid. */
  addLinks(input: AddLinksInput): Promise<DownloadResult> {
    return registerDdlJob(this.downloader, input, {
      label: "AllDebrid",
      precheck: () => {
        this.stagingRoot();
      },
      start: (job) => {
        this.startDdlJob(job);
      },
    });
  }

  private startDdlJob(ddl: DdlJob): StagingJob {
    return beginStagingJob({
      downloaderId: this.downloader.id,
      id: ddl.id,
      bytesTotal: 0,
      run: (job) => this.stageLinks(ddl, job),
      label: "AllDebrid",
    });
  }

  /** Polls AllDebrid until it has prepared a delayed link. */
  private async waitForDelayed(delayed: number | string, signal: AbortSignal): Promise<string> {
    const deadline = Date.now() + STAGING_TIMEOUT_MS;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const state = await this.call<AllDebridDelayed>("/link/delayed", {
        form: new URLSearchParams({ id: String(delayed) }),
        signal,
      });
      if (state.status === 2 && state.link) return state.link;
      if (state.status === 3) throw new Error("AllDebrid could not prepare the file");
      await sleep(DELAYED_POLL_MS, signal);
    }
    throw new Error("AllDebrid did not prepare the file in time");
  }

  /** Unlocks one link, waiting for AllDebrid when it prepares the file first. */
  private async unlock(
    link: string,
    signal: AbortSignal
  ): Promise<{ url: string; filename: string; size: number }> {
    let unlocked: AllDebridUnlock;
    try {
      unlocked = await this.call<AllDebridUnlock>("/link/unlock", {
        form: new URLSearchParams({ link }),
        signal,
      });
    } catch (error) {
      if (error instanceof AllDebridError && error.code === "LINK_HOST_LIMIT_REACHED") {
        throw new HosterCapReachedError(
          `${error.message} Trying again in an hour.`,
          Date.now() + PROVIDER_LIMIT_RETRY_MS
        );
      }
      throw error;
    }
    const delayed = unlocked.delayed;
    const url =
      delayed !== undefined && delayed !== null && delayed !== 0
        ? await this.waitForDelayed(delayed, signal)
        : unlocked.link;
    if (!url) throw new Error("AllDebrid returned no download link");
    return { url, filename: unlocked.filename ?? "", size: unlocked.filesize ?? 0 };
  }

  private stageLinks(ddl: DdlJob, job: StagingJob): Promise<void> {
    return stageDdlParts({
      ddl,
      dir: this.stagingDir(ddl.id),
      downloaderId: this.downloader.id,
      job,
      caps: getHosterCaps(this.downloader.settings),
      prepare: async (link) => {
        const file = await this.unlock(link, job.abort.signal);
        return {
          filename: file.filename,
          size: file.size,
          save: (target, dir) =>
            copyRemoteFile(
              { url: file.url, size: file.size, label: "AllDebrid" },
              target,
              dir,
              job
            ),
        };
      },
    });
  }

  private ddlStatus(ddl: DdlJob, tracked = true): Promise<DownloadStatus> {
    return ddlJobStatus({
      downloader: this.downloader,
      ddl,
      dir: this.stagingDir(ddl.id),
      tracked,
      start: () => this.startDdlJob(ddl),
    });
  }

  private async getDdlJob(id: string): Promise<DdlJob | null> {
    const { storage } = await import("../storage.js");
    const ddl = await storage.getDdlJob(id);
    return ddl && ddl.downloaderId === this.downloader.id ? ddl : null;
  }

  // -- Staging ------------------------------------------------------------

  private stagingRoot(): string {
    const root = this.downloader.downloadPath?.trim();
    if (!root) {
      throw new Error(
        "AllDebrid needs a staging path (the downloader's download path) to copy files into."
      );
    }
    return root;
  }

  private stagingDir(id: string): string {
    return resolveStagingDir(this.stagingRoot(), id, DDL_STAGING_ID, "AllDebrid");
  }

  // -- DownloaderClient ---------------------------------------------------

  async testConnection(): Promise<DownloaderActionResult> {
    try {
      this.stagingRoot();
      const data = await this.call<{
        user?: { username?: string; isPremium?: boolean; isTrial?: boolean };
      }>("/user");
      const user = data?.user;
      if (!user?.isPremium && !user?.isTrial) {
        return {
          success: false,
          message: `Connected as ${user?.username ?? "unknown"}, but the account is not premium`,
        };
      }
      return { success: true, message: `Connected to AllDebrid as ${user.username ?? "unknown"}` };
    } catch (error) {
      return { success: false, message: getErrorMessage(error) };
    }
  }

  async logVersionInfo(): Promise<void> {
    const result = await this.testConnection();
    downloadersLogger.info(
      { downloaderId: this.downloader.id, success: result.success },
      `AllDebrid: ${result.message}`
    );
  }

  async addDownload(_request: DownloadRequest): Promise<DownloadResult> {
    return {
      success: false,
      message:
        "AllDebrid in Questarr fetches file-hoster links only. Send torrents to Real-Debrid, TorBox or a torrent client.",
    };
  }

  async getDownloadStatus(
    id: string,
    options?: { throwOnError?: boolean }
  ): Promise<DownloadStatus | null> {
    try {
      if (!isDdlJobId(id)) return null;
      const ddl = await this.getDdlJob(id);
      return ddl
        ? await this.ddlStatus(ddl, (await trackedDownloadIds(this.downloader.id)).has(id))
        : null;
    } catch (error) {
      if (options?.throwOnError) throw error;
      downloadersLogger.warn({ error, id }, "AllDebrid status lookup failed");
      return null;
    }
  }

  async getDownloadDetails(id: string): Promise<DownloadDetails | null> {
    if (!isDdlJobId(id)) return null;
    const ddl = await this.getDdlJob(id);
    if (!ddl) return null;
    const status = await this.ddlStatus(
      ddl,
      (await trackedDownloadIds(this.downloader.id)).has(id)
    );
    return ddlJobDetails(status, ddl, this.stagingDir(id));
  }

  async getAllDownloads(options?: { throwOnError?: boolean }): Promise<DownloadStatus[]> {
    try {
      const { storage } = await import("../storage.js");
      const tracked = await trackedDownloadIds(this.downloader.id);
      const jobs = await storage.getDdlJobsByDownloader(this.downloader.id);
      return await Promise.all(jobs.map((ddl) => this.ddlStatus(ddl, tracked.has(ddl.id))));
    } catch (error) {
      if (options?.throwOnError) throw error;
      downloadersLogger.warn({ error }, "AllDebrid download list failed");
      return [];
    }
  }

  async pauseDownload(_id: string): Promise<DownloaderActionResult> {
    return { success: false, message: "AllDebrid does not support pausing downloads" };
  }

  async resumeDownload(_id: string): Promise<DownloaderActionResult> {
    return { success: false, message: "AllDebrid does not support resuming downloads" };
  }

  removeDownload(id: string, deleteFiles = false): Promise<DownloaderActionResult> {
    return removeWithCleanup(this.downloader.id, id, async () => {
      if (!isDdlJobId(id)) throw new Error("Invalid AllDebrid job id");
      // Link jobs keep no state on AllDebrid that Questarr needs to clean up.
      const { storage } = await import("../storage.js");
      await storage.deleteDdlJob(id);
      if (deleteFiles && this.downloader.downloadPath?.trim()) {
        await fs.rm(this.stagingDir(id), { recursive: true, force: true });
      }
    });
  }

  getFreeSpace(): Promise<number> {
    return stagingFreeSpace(this.stagingRoot());
  }

  findTorrentByTag = findTorrentByTagNull;
}
