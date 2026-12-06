import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isLinkOnlyDownloader } from "../../shared/downloader-types.js";
import type { Downloader, DownloadStatus, DownloadDetails, DdlJob } from "../../shared/schema.js";
import { DDL_MAX_LINKS, safeDdlFileName } from "../../shared/ddl-links.js";
import { isDdlJobId, type DdlLinkCheck } from "./realdebrid.js";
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
  jobKey,
  MAX_STAGING_ATTEMPTS,
  STAGING_MARKER,
  STAGING_TIMEOUT_MS,
  stagingJobs,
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
const DDL_POLL_MS = IS_TEST ? 1 : 5_000;
const HOSTERS_TTL_MS = 60 * 60 * 1000;
/** Staging folders are TorBox's integer torrent ids, or "ddl" + 32 hex for a link job. */
const STAGING_ID = /^(?:[0-9]+|ddl[a-f0-9]{32})$/;

/** A web download (hoster link) as `webdl/mylist` returns it (only the fields used here). */
interface TorBoxWebDownload {
  id: number;
  name?: string;
  size?: number;
  progress?: number;
  download_state?: string;
  download_finished?: boolean;
  download_present?: boolean;
  files?: Array<{ id: number; name: string; short_name?: string; size: number }>;
}

/** One entry of `webdl/hosters`. */
interface TorBoxHoster {
  name?: string;
  domains?: string[];
  status?: boolean;
  note?: string | null;
  regex?: string;
}

const hosterCache = new Map<string, { at: number; hosters: TorBoxHoster[] }>();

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

    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("TorBox rejected the API key. Check it in the downloader settings.");
    }
    const text = await response.text().catch(() => "");
    let body: TorBoxEnvelope<T> | null;
    try {
      body = text ? (JSON.parse(text) as TorBoxEnvelope<T>) : null;
    } catch {
      body = null;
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
    return resolveStagingDir(this.stagingRoot(), torrentId, STAGING_ID, "TorBox");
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

  // -- Direct-download (hoster) links ---------------------------------------

  /** TorBox's hoster list, cached for an hour. */
  private async hosters(): Promise<TorBoxHoster[]> {
    const cached = hosterCache.get(this.downloader.id);
    if (cached && Date.now() - cached.at < HOSTERS_TTL_MS) return cached.hosters;
    const data = await this.call<TorBoxHoster[] | null>("/webdl/hosters");
    const hosters = Array.isArray(data) ? data : [];
    hosterCache.set(this.downloader.id, { at: Date.now(), hosters });
    return hosters;
  }

  /** Whether TorBox can take each link right now, judged from its hoster list (no download). */
  async checkLinks(links: string[]): Promise<DdlLinkCheck[]> {
    let hosters: TorBoxHoster[];
    try {
      hosters = await this.hosters();
    } catch (error) {
      return links.map((link) => ({ link, supported: false, error: getErrorMessage(error) }));
    }
    return links.slice(0, DDL_MAX_LINKS).map((link) => {
      let hostname = "";
      try {
        hostname = new URL(link).hostname.toLowerCase();
      } catch {
        return { link, supported: false, error: "Not a valid link" };
      }
      const hoster = hosters.find((h) =>
        (h.domains ?? []).some(
          (d) => hostname === d.toLowerCase() || hostname.endsWith(`.${d.toLowerCase()}`)
        )
      );
      if (!hoster)
        return { link, supported: false, host: hostname, error: "Host not supported by TorBox" };
      if (hoster.status === false) {
        return {
          link,
          supported: false,
          host: hoster.name ?? hostname,
          error: `${hoster.name ?? hostname} is unavailable on TorBox right now`,
        };
      }
      return { link, supported: true, host: hoster.name ?? hostname };
    });
  }

  /** Registers a job for these links and starts fetching them through TorBox. */
  async addLinks(input: {
    gameId: string;
    title: string;
    links: string[];
    password?: string | null | undefined;
  }): Promise<DownloadResult> {
    try {
      if (this.linkOnly) {
        return {
          success: false,
          message: "TorBox is in link-only mode: it cannot fetch hoster links",
        };
      }
      this.stagingRoot();
      if (input.links.length === 0) return { success: false, message: "No links to download" };
      if (input.links.length > DDL_MAX_LINKS) {
        return { success: false, message: `Too many links; the limit is ${DDL_MAX_LINKS}` };
      }
      const { storage } = await import("../storage.js");
      const id = `ddl${randomUUID().replace(/-/g, "")}`;
      const job = await storage.addDdlJob({
        id,
        downloaderId: this.downloader.id,
        gameId: input.gameId,
        title: input.title,
        links: input.links,
        password: input.password || null,
      });
      this.startDdlJob(job);
      return { success: true, message: "Links sent to TorBox", id };
    } catch (error) {
      return { success: false, message: getErrorMessage(error) };
    }
  }

  private startDdlJob(ddl: DdlJob): StagingJob {
    return beginStagingJob({
      downloaderId: this.downloader.id,
      id: ddl.id,
      bytesTotal: 0,
      run: (job) => this.stageLinks(ddl, job),
      label: "TorBox",
    });
  }

  /** Waits until TorBox holds the finished web download, then returns it. */
  private async waitForWebDownload(webId: number, signal: AbortSignal): Promise<TorBoxWebDownload> {
    const deadline = Date.now() + STAGING_TIMEOUT_MS;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const data = await this.call<TorBoxWebDownload | TorBoxWebDownload[] | null>(
        "/webdl/mylist",
        undefined,
        { query: { id: String(webId), bypass_cache: "true" }, signal }
      );
      const item = Array.isArray(data) ? data[0] : data;
      if (!item) throw new Error("TorBox no longer lists this download");
      const state = (item.download_state ?? "").toLowerCase();
      if (/^(error|failed)/.test(state) || state === "expired") {
        throw new Error(`TorBox reported status "${item.download_state}"`);
      }
      if (item.download_finished === true && item.download_present !== false) return item;
      await sleep(DDL_POLL_MS, signal);
    }
    throw new Error("TorBox did not finish the download in time");
  }

  private async stageLinks(ddl: DdlJob, job: StagingJob): Promise<void> {
    const dir = this.stagingDir(ddl.id);
    await fs.mkdir(dir, { recursive: true });
    const names: string[] = [];
    let totalBytes = 0;
    job.partsDone = 0;

    for (const [index, link] of ddl.links.entries()) {
      job.abort.signal.throwIfAborted();
      try {
        const created = await this.call<{ webdownload_id?: number }>("/webdl/createwebdownload", {
          method: "POST",
          body: this.form({ link, as_queued: "false" }),
          signal: job.abort.signal,
        } as RequestInit);
        if (created?.webdownload_id === undefined) {
          throw new Error("TorBox queued the link instead of starting it (active download limit)");
        }
        const item = await this.waitForWebDownload(created.webdownload_id, job.abort.signal);
        const file = item.files?.[0];
        const query: Record<string, string> = {
          token: this.apiKey(),
          web_id: String(item.id),
        };
        if ((item.files?.length ?? 0) === 1 && file) query.file_id = String(file.id);
        else query.zip_link = "true";
        const url = await this.call<string>("/webdl/requestdl", undefined, {
          query,
          signal: job.abort.signal,
        });
        if (typeof url !== "string" || url.length === 0) {
          throw new Error("TorBox returned no download link");
        }
        const size = file?.size ?? item.size ?? 0;
        names.push(
          safeDdlFileName(file?.short_name ?? file?.name ?? item.name ?? "", `part-${index + 1}`)
        );
        const segments = resolveStagedPaths(names, "TorBox").at(-1) ?? [];
        const target = path.join(dir, ...segments);
        if (!target.startsWith(dir + path.sep)) {
          throw new Error(`Refusing to write outside the staging folder: ${target}`);
        }
        job.partBase = job.bytesDone;
        job.partSize = size;
        job.bytesTotal = Math.max(job.bytesTotal, job.bytesDone + size);
        await copyRemoteFile({ url, size, label: "TorBox" }, target, dir, job);
        totalBytes += size;
      } catch (error) {
        if (job.abort.signal.aborted) throw error;
        throw new Error(`Part ${index + 1}/${ddl.links.length}: ${getErrorMessage(error)}`, {
          cause: error,
        });
      }
      job.partsDone = index + 1;
    }

    job.abort.signal.throwIfAborted();
    await finishStaging(dir, this.downloader.id, ddl.id, {
      jobId: ddl.id,
      bytes: totalBytes,
      parts: ddl.links.length,
      archivePassword: ddl.password ?? undefined,
    });
  }

  private async readMarker(id: string): Promise<{ bytes?: number } | null> {
    try {
      const raw = await fs.readFile(path.join(this.stagingDir(id), STAGING_MARKER), "utf8");
      return JSON.parse(raw) as { bytes?: number };
    } catch {
      return null;
    }
  }

  private async ddlStatus(ddl: DdlJob, tracked = true): Promise<DownloadStatus> {
    const base = {
      id: ddl.id,
      name: ddl.title,
      downloadType: "torrent" as const,
      category: this.downloader.category ?? undefined,
    };
    const marker = await this.readMarker(ddl.id);
    if (marker) {
      return {
        ...base,
        status: "completed",
        progress: 100,
        size: marker.bytes,
        downloaded: marker.bytes,
      };
    }
    if (!tracked && !stagingJobs.has(jobKey(this.downloader.id, ddl.id))) {
      return { ...base, status: "paused", progress: 0 };
    }
    const job = this.startDdlJob(ddl);
    if (job.state === "failed" && job.attempts >= MAX_STAGING_ATTEMPTS) {
      return { ...base, status: "error", progress: 0, error: job.error ?? "Download failed" };
    }
    const total = ddl.links.length;
    const partFraction =
      job.partSize && job.partSize > 0
        ? Math.min(1, (job.bytesDone - (job.partBase ?? 0)) / job.partSize)
        : 0;
    const elapsed = Math.max(1, (Date.now() - job.startedAt) / 1000);
    return {
      ...base,
      status: "downloading",
      progress: Math.min(99, Math.floor((((job.partsDone ?? 0) + partFraction) / total) * 100)),
      size: job.bytesTotal || undefined,
      downloaded: job.bytesDone,
      downloadSpeed: Math.round(job.bytesDone / elapsed),
    };
  }

  private async ddlDetails(ddl: DdlJob, tracked = true): Promise<DownloadDetails> {
    const status = await this.ddlStatus(ddl, tracked);
    const staged = status.status === "completed";
    const dir = this.stagingDir(ddl.id);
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

  private async getDdlJob(id: string): Promise<DdlJob | null> {
    const { storage } = await import("../storage.js");
    const ddl = await storage.getDdlJob(id);
    return ddl && ddl.downloaderId === this.downloader.id ? ddl : null;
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

  async addDownload(request: DownloadRequest): Promise<DownloadResult> {
    try {
      if (!this.linkOnly) this.stagingRoot();
      const fields: Record<string, string> = { as_queued: "false" };
      let body: FormData;

      if (request.url.startsWith("magnet:")) {
        body = this.form({ ...fields, magnet: request.url });
      } else {
        const fetched = await fetchWithMagnetDetection(request.url);
        if (fetched.magnetLink) {
          body = this.form({ ...fields, magnet: fetched.magnetLink });
        } else if (fetched.response?.ok) {
          body = this.form(fields);
          body.set(
            "file",
            new Blob([await fetched.response.arrayBuffer()], { type: "application/x-bittorrent" }),
            "release.torrent"
          );
        } else {
          return {
            success: false,
            message: `Could not fetch the torrent file (HTTP ${fetched.response?.status ?? "?"})`,
          };
        }
      }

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
      if (isDdlJobId(id)) {
        const ddl = await this.getDdlJob(id);
        return ddl ? await this.ddlStatus(ddl, await this.isTracked(id)) : null;
      }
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
    if (isDdlJobId(id)) {
      const ddl = await this.getDdlJob(id);
      return ddl ? this.ddlDetails(ddl, await this.isTracked(id)) : null;
    }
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
      const { storage } = await import("../storage.js");
      const ddlJobs = await storage.getDdlJobsByDownloader(this.downloader.id);
      return [
        ...(await Promise.all(
          torrents.map((torrent) => this.toStatus(torrent, tracked.has(String(torrent.id))))
        )),
        ...(await Promise.all(ddlJobs.map((ddl) => this.ddlStatus(ddl, tracked.has(ddl.id))))),
      ];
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
      if (isDdlJobId(id)) {
        // Link jobs keep no state on TorBox that Questarr needs to clean up.
        const { storage } = await import("../storage.js");
        await storage.deleteDdlJob(id);
        if (deleteFiles && this.downloader.downloadPath?.trim()) {
          await fs.rm(this.stagingDir(id), { recursive: true, force: true });
        }
        return;
      }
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
