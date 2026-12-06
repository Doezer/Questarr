import fs from "node:fs/promises";
import path from "node:path";
import parseTorrent from "parse-torrent";
import {
  getTorBoxOptions,
  isLinkOnlyDownloader,
  TORBOX_SEED_VALUES,
} from "../../shared/downloader-types.js";
import type { Downloader, DownloadStatus, DownloadDetails } from "../../shared/schema.js";
import { downloadersLogger } from "../logger.js";
import { safeFetch } from "../ssrf.js";
import type {
  DownloadRequest,
  DownloadResult,
  DownloaderActionResult,
  DownloaderClient,
} from "./types.js";
import {
  DOWNLOAD_CLIENT_USER_AGENT,
  fetchWithMagnetDetection,
  findTorrentByTagNull,
  getErrorMessage,
} from "./utils.js";
import {
  beginStagingJob,
  copyRemoteFile,
  finishStaging,
  hasStagingMarker,
  removeWithCleanup,
  resolveStagedPaths,
  resolveStagingDir,
  retryOnRateLimit,
  sleep,
  stagingFreeSpace,
  stagedStatus,
  trackedDownloadIds,
  type StagingJob,
} from "./debrid-staging.js";

export const TORBOX_API_BASE = "https://api.torbox.app/v1/api";

const IS_TEST = process.env.NODE_ENV === "test";
const REQUEST_SPACING_MS = IS_TEST ? 0 : 250;
const RATE_LIMIT_BACKOFF_MS = IS_TEST ? 1 : 2_000;
const MAX_RATE_LIMIT_RETRIES = 3;
const LIST_PAGE_SIZE = 1000;

/** A TorBox torrent as `torrents/mylist` returns it (only the fields used here). */
interface TorBoxTorrent {
  id: number;
  hash?: string;
  name: string;
  size: number;
  /** 0 to 1. */
  progress: number;
  download_state?: string;
  download_finished?: boolean;
  download_present?: boolean;
  download_speed?: number;
  seeds?: number;
  eta?: number;
  created_at?: string;
  updated_at?: string;
  files?: Array<{ id: number; name: string; short_name?: string; size: number }>;
}

/** TorBox wraps every answer as `{ success, error, detail, data }`. */
interface TorBoxEnvelope<T = unknown> {
  success?: boolean;
  error?: string | null;
  detail?: string | null;
  data?: T;
}

interface TorBoxReply<T = unknown> {
  status: number;
  body: TorBoxEnvelope<T> | null;
}

/** Plain-language text for the TorBox error codes a user can act on. */
const NAMED_ERRORS: Record<string, string> = {
  DOWNLOAD_NOT_CACHED:
    'This torrent is not cached on TorBox and "cached torrents only" is on. Turn it off to let TorBox fetch it from peers.',
  ACTIVE_LIMIT:
    "TorBox's active download limit is reached. Wait for a download to finish or upgrade the plan.",
  DOWNLOAD_TOO_LARGE: "This torrent is larger than your TorBox plan allows.",
};

const nextRequestSlot = new Map<string, number>();

const NOT_FOUND = /not.?found|no.?torrent|no.?item/i;

/**
 * TorBox downloader (torrents). TorBox fetches the torrent on its servers; once it reports the
 * files as present they are copied over HTTPS into `<downloadPath>/<torrent id>/` and only then
 * reported as completed, so the regular import pipeline sees ordinary local files. The same
 * staging as Real-Debrid is used (see debrid-staging.ts).
 *
 * The API key lives in the downloader's (encrypted) password field.
 */
export class TorBoxClient implements DownloaderClient {
  constructor(private readonly downloader: Downloader) {}

  // -- HTTP ---------------------------------------------------------------

  private apiKey(): string {
    const key = this.downloader.password?.trim();
    if (!key) throw new Error("TorBox needs an API key (the downloader's password field).");
    return key;
  }

  private async pace(signal?: AbortSignal): Promise<void> {
    const id = this.downloader.id;
    const slot = Math.max(Date.now(), nextRequestSlot.get(id) ?? 0);
    nextRequestSlot.set(id, slot + REQUEST_SPACING_MS);
    if (slot > Date.now()) await sleep(slot - Date.now(), signal);
  }

  /**
   * One call to the API. Throws on a rejected key, a server error or a network failure; an
   * ordinary "no" from TorBox (success false) is returned for the caller to interpret.
   */
  private async request<T = unknown>(
    pathname: string,
    init: RequestInit = {},
    options: { query?: Record<string, string>; signal?: AbortSignal } = {}
  ): Promise<TorBoxReply<T>> {
    const key = this.apiKey();
    const url = new URL(`${TORBOX_API_BASE}${pathname}`);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      url.searchParams.set(name, value);
    }

    const send = async () => {
      await this.pace(options.signal);
      return safeFetch(url.toString(), {
        ...init,
        headers: {
          "User-Agent": DOWNLOAD_CLIENT_USER_AGENT,
          Authorization: `Bearer ${key}`,
          ...init.headers,
        },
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
    let body: TorBoxEnvelope<T> | null;
    try {
      body = text ? (JSON.parse(text) as TorBoxEnvelope<T>) : null;
    } catch {
      body = null;
    }
    // A 403 can also be a plan restriction (e.g. private torrents): only auth codes mean a bad key.
    const authCodes = ["NO_AUTH", "BAD_TOKEN", "AUTH_ERROR"];
    if (
      (response.status === 401 || response.status === 403) &&
      (!body?.error || authCodes.includes(String(body.error)))
    ) {
      throw new Error("TorBox rejected the API key. Check it in the downloader settings.");
    }
    if (response.status >= 500 || (!response.ok && body === null)) {
      throw new Error(`TorBox request failed (HTTP ${response.status})`);
    }
    return { status: response.status, body };
  }

  /** A request that must succeed: anything but `success: true` becomes an error. */
  private async call<T = unknown>(
    pathname: string,
    init?: RequestInit,
    options?: { query?: Record<string, string>; signal?: AbortSignal }
  ): Promise<T> {
    const reply = await this.request<T>(pathname, init, options);
    if (!reply.body?.success) throw new Error(this.describeFailure(reply));
    return reply.body.data as T;
  }

  private describeFailure(reply: TorBoxReply): string {
    const named = NAMED_ERRORS[String(reply.body?.error ?? "")];
    if (named) return `TorBox: ${named}`;
    const detail = reply.body?.detail || reply.body?.error;
    return `TorBox: ${detail ? String(detail).slice(0, 200) : `request failed (HTTP ${reply.status})`}`;
  }

  private form(values: Record<string, string>): FormData {
    const data = new FormData();
    for (const [name, value] of Object.entries(values)) data.set(name, value);
    return data;
  }

  /** Link-only mode: files stay on TorBox and are fetched by the user through a link. */
  private get linkOnly(): boolean {
    return isLinkOnlyDownloader(this.downloader);
  }

  /**
   * A fresh download link, requested on demand because TorBox links are short-lived: one file's
   * direct link, or a zip of the whole torrent when it holds several files.
   */
  async getRemoteDownloadUrl(id: string): Promise<string | null> {
    if (!/^[0-9]+$/.test(id)) return null;
    const torrent = await this.fetchTorrent(id);
    if (!torrent || !this.isReady(torrent)) return null;
    const files = torrent.files ?? [];
    const query: Record<string, string> = {
      // requestdl takes the key as a query parameter instead of a header.
      token: this.apiKey(),
      torrent_id: id,
    };
    if (files.length === 1 && files[0]) query.file_id = String(files[0].id);
    else query.zip_link = "true";
    const link = await this.call<string>("/torrents/requestdl", undefined, { query });
    return typeof link === "string" && link.length > 0 ? link : null;
  }

  // -- Staging ------------------------------------------------------------

  private stagingRoot(): string {
    const root = this.downloader.downloadPath?.trim();
    if (!root) {
      throw new Error(
        "TorBox needs a staging path (the downloader's download path) to copy files into."
      );
    }
    return root;
  }

  private stagingDir(torrentId: string): string {
    // TorBox ids are plain integers; anything else is never a staging folder.
    return resolveStagingDir(this.stagingRoot(), torrentId, /^[0-9]+$/, "TorBox");
  }

  private async isStaged(torrentId: string): Promise<boolean> {
    try {
      return await hasStagingMarker(this.stagingDir(torrentId));
    } catch {
      return false;
    }
  }

  private startStaging(torrent: TorBoxTorrent): StagingJob {
    return beginStagingJob({
      downloaderId: this.downloader.id,
      id: String(torrent.id),
      bytesTotal: torrent.size,
      run: (job) => this.stageFiles(torrent, job),
      label: "TorBox",
    });
  }

  private async stageFiles(torrent: TorBoxTorrent, job: StagingJob): Promise<void> {
    const id = String(torrent.id);
    const dir = this.stagingDir(id);
    await fs.mkdir(dir, { recursive: true });

    const files = torrent.files ?? [];
    if (files.length === 0) throw new Error("TorBox returned no files for this torrent");
    const resolved = resolveStagedPaths(
      files.map((file) => file.name),
      "TorBox"
    );

    for (const [index, file] of files.entries()) {
      job.abort.signal.throwIfAborted();
      const link = await this.call<string>("/torrents/requestdl", undefined, {
        query: {
          // requestdl takes the key as a query parameter instead of a header.
          token: this.apiKey(),
          torrent_id: id,
          file_id: String(file.id),
        },
        signal: job.abort.signal,
      });
      if (typeof link !== "string" || link.length === 0) {
        throw new Error(`TorBox returned no download link for "${file.short_name ?? file.name}"`);
      }
      const target = path.join(dir, ...(resolved[index] ?? []));
      if (!target.startsWith(dir + path.sep)) {
        throw new Error(`Refusing to write outside the staging folder: ${target}`);
      }
      await copyRemoteFile({ url: link, size: file.size, label: "TorBox" }, target, dir, job);
    }

    job.abort.signal.throwIfAborted();
    await finishStaging(dir, this.downloader.id, id, { torrentId: id });
  }

  // -- Status mapping -----------------------------------------------------

  /** Whether TorBox holds the finished files, ready to be copied. */
  private isReady(torrent: TorBoxTorrent): boolean {
    return torrent.download_finished === true && torrent.download_present !== false;
  }

  private async toStatus(torrent: TorBoxTorrent, tracked = true): Promise<DownloadStatus> {
    const percent = Math.max(0, Math.min(100, Math.round((torrent.progress ?? 0) * 100)));
    const state = (torrent.download_state ?? "").toLowerCase();
    const base = {
      id: String(torrent.id),
      name: torrent.name,
      downloadType: "torrent" as const,
      size: torrent.size,
      category: this.downloader.category ?? undefined,
      seeders: torrent.seeds,
    };

    if (/^(error|failed)/.test(state) || state === "expired") {
      return {
        ...base,
        status: "error",
        progress: percent,
        error: `TorBox reported status "${torrent.download_state}"`,
      };
    }
    if (this.isReady(torrent)) {
      // Link-only: ready on TorBox is as done as it gets, nothing is copied or imported.
      if (this.linkOnly) return { ...base, status: "completed", progress: 100, linkOnly: true };
      return this.stagingStatus(torrent, base, tracked);
    }
    if (state.startsWith("paused")) {
      return {
        ...base,
        status: "paused",
        progress: this.linkOnly ? Math.min(99, percent) : Math.min(50, Math.round(percent / 2)),
      };
    }
    return {
      ...base,
      status: "downloading",
      // TorBox's own phase fills the first half of the bar, local staging the rest (the whole
      // bar when nothing is staged).
      // Link-only: never 100 before TorBox reports the files ready, which cron would read as done.
      progress: this.linkOnly ? Math.min(99, percent) : Math.min(50, Math.round(percent / 2)),
      downloadSpeed: torrent.download_speed,
      downloaded: Math.round(torrent.size * (torrent.progress ?? 0)),
      eta: torrent.eta && torrent.eta > 0 ? torrent.eta : undefined,
    };
  }

  private stagingStatus(
    torrent: TorBoxTorrent,
    base: Omit<DownloadStatus, "status" | "progress">,
    tracked: boolean
  ): Promise<DownloadStatus> {
    return stagedStatus(base, {
      size: torrent.size,
      tracked,
      isStaged: () => this.isStaged(String(torrent.id)),
      startStaging: () => this.startStaging(torrent),
    });
  }

  // -- DownloaderClient ---------------------------------------------------

  async testConnection(): Promise<DownloaderActionResult> {
    try {
      if (!this.linkOnly) this.stagingRoot();
      await this.call("/user/me");
      return { success: true, message: "Connected to TorBox" };
    } catch (error) {
      return { success: false, message: getErrorMessage(error) };
    }
  }

  async logVersionInfo(): Promise<void> {
    const result = await this.testConnection();
    downloadersLogger.info(
      { downloaderId: this.downloader.id, success: result.success },
      `TorBox: ${result.message}`
    );
  }

  /** The multipart body for createtorrent, or a refusal message when the torrent must not be sent. */
  private async buildAddBody(
    url: string,
    options: ReturnType<typeof getTorBoxOptions>
  ): Promise<{ body: FormData } | { refusal: string }> {
    const fields: Record<string, string> = { as_queued: "false" };
    if (options.cachedOnly) fields.add_only_if_cached = "true";
    if (options.seedMode !== "default") fields.seed = String(TORBOX_SEED_VALUES[options.seedMode]);

    if (url.startsWith("magnet:")) return { body: this.form({ ...fields, magnet: url }) };

    const fetched = await fetchWithMagnetDetection(url);
    if (fetched.magnetLink) return { body: this.form({ ...fields, magnet: fetched.magnetLink }) };
    if (!fetched.response?.ok) {
      return {
        refusal: `Could not fetch the torrent file (HTTP ${fetched.response?.status ?? "?"})`,
      };
    }

    // Questarr fetches the file itself, so TorBox never sees the indexer or proxy URL.
    const bytes = Buffer.from(await fetched.response.arrayBuffer());
    if (!options.allowPrivate) {
      const isPrivate = await this.inspectPrivateFlag(bytes);
      if (isPrivate === null) {
        return {
          refusal:
            'Could not read the .torrent file to check whether it comes from a private tracker, so it was not sent to TorBox. Enable "Allow private tracker torrents" to send it anyway.',
        };
      }
      if (isPrivate) {
        return {
          refusal:
            'This torrent comes from a private tracker and was not sent to TorBox. Enable "Allow private tracker torrents" in the downloader settings to send it anyway (this can get your tracker account banned).',
        };
      }
    }
    const body = this.form(fields);
    body.set("file", new Blob([bytes], { type: "application/x-bittorrent" }), "release.torrent");
    return { body };
  }

  async addDownload(request: DownloadRequest): Promise<DownloadResult> {
    try {
      if (!this.linkOnly) this.stagingRoot();
      const built = await this.buildAddBody(
        request.url,
        getTorBoxOptions(this.downloader.settings)
      );
      if ("refusal" in built) return { success: false, message: built.refusal };
      const { body } = built;

      const data = await this.call<{ torrent_id?: number; queued_id?: number }>(
        "/torrents/createtorrent",
        { method: "POST", body }
      );
      if (data?.torrent_id === undefined) {
        return {
          success: false,
          message: "TorBox queued the torrent instead of starting it (active download limit)",
        };
      }
      return { success: true, message: "Added to TorBox", id: String(data.torrent_id) };
    } catch (error) {
      return { success: false, message: getErrorMessage(error) };
    }
  }

  /**
   * Whether the .torrent file carries the private flag, or `null` when it cannot be read. The guard
   * refuses unreadable files too (fail closed). A raw `7:privatei1e` marker still counts as private.
   */
  private async inspectPrivateFlag(bytes: Buffer): Promise<boolean | null> {
    try {
      const parsed = await parseTorrent(bytes);
      return (parsed as { private?: boolean }).private === true;
    } catch {
      return bytes.includes("7:privatei1e") ? true : null;
    }
  }

  /** One torrent by id, or null when TorBox does not know it. */
  private async fetchTorrent(id: string): Promise<TorBoxTorrent | null> {
    if (!/^[0-9]+$/.test(id)) return null;
    const reply = await this.request<TorBoxTorrent | TorBoxTorrent[] | null>(
      "/torrents/mylist",
      {},
      {
        query: { id, bypass_cache: "true" },
      }
    );
    if (!reply.body?.success) {
      if (reply.status === 404 || NOT_FOUND.test(`${reply.body?.error ?? ""}`)) return null;
      throw new Error(this.describeFailure(reply));
    }
    const data = reply.body.data;
    const torrent = Array.isArray(data) ? data[0] : data;
    return torrent && typeof torrent === "object" ? torrent : null;
  }

  async getDownloadStatus(
    id: string,
    options?: { throwOnError?: boolean }
  ): Promise<DownloadStatus | null> {
    try {
      const torrent = await this.fetchTorrent(id);
      if (!torrent) return null;
      return await this.toStatus(torrent, await this.isTracked(String(torrent.id)));
    } catch (error) {
      if (options?.throwOnError) throw error;
      downloadersLogger.warn({ error, id }, "TorBox status lookup failed");
      return null;
    }
  }

  async getDownloadDetails(id: string): Promise<DownloadDetails | null> {
    const torrent = await this.fetchTorrent(id);
    if (!torrent) return null;
    const status = await this.toStatus(torrent, await this.isTracked(String(torrent.id)));
    const staged = status.status === "completed";
    const files = torrent.files ?? [];
    const resolvedPaths = resolveStagedPaths(
      files.map((file) => file.name),
      "TorBox"
    );
    return {
      ...status,
      hash: torrent.hash,
      addedDate: torrent.created_at,
      completedDate: staged ? torrent.updated_at : undefined,
      // Only set once the files are really on disk, so nothing is imported half-copied.
      downloadDir: staged && !this.linkOnly ? this.stagingDir(String(torrent.id)) : undefined,
      files: files.map((file, index) => ({
        name: (resolvedPaths[index] ?? []).join("/"),
        size: file.size,
        progress: staged ? 100 : 0,
        priority: "normal" as const,
        wanted: true,
      })),
      filesSupport: "supported",
      trackers: [],
    };
  }

  async getAllDownloads(options?: { throwOnError?: boolean }): Promise<DownloadStatus[]> {
    try {
      const torrents = await this.listTorrents();
      const tracked = await this.trackedTorrentIds();
      return await Promise.all(
        torrents.map((torrent) => this.toStatus(torrent, tracked.has(String(torrent.id))))
      );
    } catch (error) {
      if (options?.throwOnError) throw error;
      downloadersLogger.warn({ error }, "TorBox download list failed");
      return [];
    }
  }

  /** Every torrent in the account, page by page. */
  private async listTorrents(): Promise<TorBoxTorrent[]> {
    const all: TorBoxTorrent[] = [];
    for (let page = 0; page < 50; page++) {
      const batch = await this.call<TorBoxTorrent[] | null>("/torrents/mylist", undefined, {
        query: {
          bypass_cache: "true",
          limit: String(LIST_PAGE_SIZE),
          offset: String(page * LIST_PAGE_SIZE),
        },
      });
      const items = Array.isArray(batch) ? batch : [];
      all.push(...items);
      if (items.length < LIST_PAGE_SIZE) break;
    }
    return all;
  }

  private async isTracked(id: string): Promise<boolean> {
    return (await this.trackedTorrentIds()).has(id);
  }

  /** Torrent ids Questarr itself is tracking on this downloader. */
  private trackedTorrentIds(): Promise<Set<string>> {
    return trackedDownloadIds(this.downloader.id);
  }

  async pauseDownload(_id: string): Promise<DownloaderActionResult> {
    return { success: false, message: "TorBox does not support pausing downloads" };
  }

  async resumeDownload(_id: string): Promise<DownloaderActionResult> {
    return { success: false, message: "TorBox does not support resuming downloads" };
  }

  removeDownload(id: string, deleteFiles = false): Promise<DownloaderActionResult> {
    return removeWithCleanup(this.downloader.id, id, async () => {
      if (!/^[0-9]+$/.test(id)) throw new Error("Invalid TorBox torrent id");
      const reply = await this.request("/torrents/controltorrent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "delete", torrent_id: Number(id) }),
      });
      // A torrent TorBox no longer has is already gone.
      const gone = reply.status === 404 || NOT_FOUND.test(`${reply.body?.error ?? ""}`);
      if (!reply.body?.success && !gone) throw new Error(this.describeFailure(reply));
      // Whatever the mode: a downloader switched to link-only may still hold earlier copies.
      if (deleteFiles && this.downloader.downloadPath?.trim()) {
        await fs.rm(this.stagingDir(id), { recursive: true, force: true });
      }
    });
  }

  getFreeSpace(): Promise<number> {
    // Link-only keeps nothing on this server.
    if (this.linkOnly) return Promise.resolve(0);
    return stagingFreeSpace(this.stagingRoot());
  }

  findTorrentByTag = findTorrentByTagNull;
}
