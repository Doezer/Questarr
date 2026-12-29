import fs from "node:fs/promises";
import path from "node:path";
import parseTorrent from "parse-torrent";
import {
  getHosterCaps,
  getTorBoxOptions,
  isLinkOnlyDownloader,
  isTorBoxUsenetId,
  TORBOX_SEED_VALUES,
  TORBOX_USENET_ID_PREFIX,
} from "../../shared/downloader-types.js";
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
import {
  DOWNLOAD_CLIENT_USER_AGENT,
  fetchWithMagnetDetection,
  fixNzbUrlEncoding,
  findTorrentByTagNull,
  getErrorMessage,
} from "./utils.js";
import {
  beginStagingJob,
  copyRemoteFile,
  finishStaging,
  hasStagingMarker,
  STAGING_TIMEOUT_MS,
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
/** NZB files are small text; anything bigger than this is not one. */
const NZB_MAX_BYTES = 25 * 1024 * 1024;

/** Decodes an NZB for validation only, honouring a UTF-16 byte order mark. The upload keeps the original bytes. */
function decodeNzbText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder().decode(bytes);
}

/** The parsed URL when its query string embeds an API key or token, otherwise null. */
function credentialUrl(url: string): URL | null {
  try {
    const parsed = new URL(url);
    const hasKey = [...parsed.searchParams.keys()].some((key) =>
      /^(api_?key|apikey|key|token|r|passkey|rsskey)$/i.test(key)
    );
    return hasKey ? parsed : null;
  } catch {
    return null;
  }
}
const DDL_POLL_MS = IS_TEST ? 1 : 5_000;
const HOSTERS_TTL_MS = 60 * 60 * 1000;
/** Staging folders are TorBox's integer torrent ids, or "ddl" + 32 hex for a link job. */
const STAGING_ID = /^(?:(?:nzb)?[0-9]+|ddl[a-f0-9]{32})$/;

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
  /** Set by this client on usenet downloads (TorBox's torrent and usenet ids overlap). */
  kind?: "usenet";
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

/** Reads a response body, or returns null as soon as it exceeds `limit` bytes (stops reading). */
async function readCapped(
  response: Response,
  limit: number
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!response.body) {
    const whole = new Uint8Array(await response.arrayBuffer());
    return whole.length > limit ? null : whole;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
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

  // -- Ids ----------------------------------------------------------------

  /** The id Questarr tracks an item under: usenet ids are prefixed, as TorBox's id spaces overlap. */
  private itemId(item: TorBoxTorrent): string {
    return item.kind === "usenet" ? `${TORBOX_USENET_ID_PREFIX}${item.id}` : String(item.id);
  }

  /** Splits a tracked id into the TorBox API family and its numeric id, or null when invalid. */
  private parseId(id: string): { usenet: boolean; raw: string } | null {
    if (/^[0-9]+$/.test(id)) return { usenet: false, raw: id };
    if (isTorBoxUsenetId(id))
      return { usenet: true, raw: id.slice(TORBOX_USENET_ID_PREFIX.length) };
    return null;
  }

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
    const text = detail ? String(detail).slice(0, 200) : `request failed (HTTP ${reply.status})`;
    return `TorBox: ${text}`;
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
    const parsed = this.parseId(id);
    if (!parsed) return null;
    const torrent = await this.fetchTorrent(id);
    if (!torrent || !this.isReady(torrent)) return null;
    const files = torrent.files ?? [];
    const query: Record<string, string> = {
      // requestdl takes the key as a query parameter instead of a header.
      token: this.apiKey(),
      [parsed.usenet ? "usenet_id" : "torrent_id"]: parsed.raw,
    };
    if (files.length === 1 && files[0]) query.file_id = String(files[0].id);
    else query.zip_link = "true";
    const link = await this.call<string>(
      parsed.usenet ? "/usenet/requestdl" : "/torrents/requestdl",
      undefined,
      { query }
    );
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
      id: this.itemId(torrent),
      bytesTotal: torrent.size,
      run: (job) => this.stageFiles(torrent, job),
      label: "TorBox",
    });
  }

  private async stageFiles(torrent: TorBoxTorrent, job: StagingJob): Promise<void> {
    const id = this.itemId(torrent);
    const usenet = torrent.kind === "usenet";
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
      const link = await this.call<string>(
        usenet ? "/usenet/requestdl" : "/torrents/requestdl",
        undefined,
        {
          query: {
            // requestdl takes the key as a query parameter instead of a header.
            token: this.apiKey(),
            [usenet ? "usenet_id" : "torrent_id"]: String(torrent.id),
            file_id: String(file.id),
          },
          signal: job.abort.signal,
        }
      );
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
      id: this.itemId(torrent),
      name: torrent.name,
      downloadType: torrent.kind === "usenet" ? ("usenet" as const) : ("torrent" as const),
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
      return this.stagingStatus(torrent, base, tracked).then((staging) =>
        // Say so when the files were really copied, so the row records local delivery.
        staging.status === "completed" ? { ...staging, linkOnly: false } : staging
      );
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
      isStaged: () => this.isStaged(this.itemId(torrent)),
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
  addLinks(input: AddLinksInput): Promise<DownloadResult> {
    return registerDdlJob(this.downloader, input, {
      label: "TorBox",
      precheck: () => {
        if (this.linkOnly) {
          throw new Error("TorBox is in link-only mode: it cannot fetch hoster links");
        }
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

  private stageLinks(ddl: DdlJob, job: StagingJob): Promise<void> {
    return stageDdlParts({
      ddl,
      caps: getHosterCaps(this.downloader.settings),
      dir: this.stagingDir(ddl.id),
      downloaderId: this.downloader.id,
      job,
      prepare: async (link) => {
        const created = await this.call<{ webdownload_id?: number }>(
          "/webdl/createwebdownload",
          {
            method: "POST",
            body: this.form({ link, as_queued: "false" }),
          } as RequestInit,
          { signal: job.abort.signal }
        );
        if (created?.webdownload_id === undefined) {
          throw new Error("TorBox queued the link instead of starting it (active download limit)");
        }
        const item = await this.waitForWebDownload(created.webdownload_id, job.abort.signal);
        const file = item.files?.[0];
        const query: Record<string, string> = { token: this.apiKey(), web_id: String(item.id) };
        if ((item.files?.length ?? 0) === 1 && file) query.file_id = String(file.id);
        else query.zip_link = "true";
        const url = await this.call<string>("/webdl/requestdl", undefined, {
          query,
          signal: job.abort.signal,
        });
        if (typeof url !== "string" || url.length === 0) {
          throw new Error("TorBox returned no download link");
        }
        // Several files come back as one zip of unknown size: no size check, an archive name.
        const singleFile = (item.files?.length ?? 0) === 1 ? file : undefined;
        const size = singleFile ? (singleFile.size ?? item.size ?? 0) : 0;
        return {
          filename: singleFile
            ? (singleFile.short_name ?? singleFile.name ?? item.name ?? "")
            : `${item.name ?? item.id}.zip`,
          size,
          save: (target, dir) => copyRemoteFile({ url, size, label: "TorBox" }, target, dir, job),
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

  private async ddlDetails(ddl: DdlJob, tracked = true): Promise<DownloadDetails> {
    return ddlJobDetails(await this.ddlStatus(ddl, tracked), ddl, this.stagingDir(ddl.id));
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

  /** Sends an NZB to TorBox's usenet endpoint. Questarr fetches it, so TorBox never sees the indexer URL. */
  private async addNzb(request: DownloadRequest): Promise<DownloadResult> {
    const nzbUrl = fixNzbUrlEncoding(request.url);
    const credentialed = credentialUrl(nzbUrl);
    if (credentialed && credentialed.protocol !== "https:") {
      return {
        success: false,
        message:
          "The NZB link carries an API key but is not HTTPS, so Questarr did not fetch it. Use an HTTPS indexer URL.",
      };
    }
    const response = await safeFetch(nzbUrl, {
      timeoutMs: 30_000,
      requireHttps: credentialed !== null,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { success: false, message: `Failed to fetch NZB: HTTP ${response.status}` };
    }
    const declared = Number(response.headers.get("content-length") ?? 0);
    if (declared > NZB_MAX_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      return { success: false, message: "The NZB is too large" };
    }
    const bytes = await readCapped(response, NZB_MAX_BYTES);
    if (!bytes) return { success: false, message: "The NZB is too large" };
    // Only something that looks like an NZB is sent on to TorBox.
    if (!/<nzb[\s>]/i.test(decodeNzbText(bytes))) {
      return { success: false, message: "The indexer did not return a valid NZB file" };
    }
    const fields: Record<string, string> = { as_queued: "false" };
    if (request.title) fields.name = request.title;
    if (request.password) fields.password = request.password;
    if (getTorBoxOptions(this.downloader.settings).cachedOnly) {
      fields.add_only_if_cached = "true";
    }
    const body = this.form(fields);
    const safeName = (request.title || "release").replace(/[^\w.\- ]+/g, "_").slice(0, 100);
    body.set("file", new Blob([bytes], { type: "application/x-nzb" }), `${safeName}.nzb`);

    const data = await this.call<{ usenetdownload_id?: number; queued_id?: number }>(
      "/usenet/createusenetdownload",
      { method: "POST", body }
    );
    if (typeof data?.usenetdownload_id !== "number") {
      return {
        success: false,
        message: "TorBox queued the NZB instead of starting it (active download limit)",
      };
    }
    return {
      success: true,
      message: "Added to TorBox",
      id: `${TORBOX_USENET_ID_PREFIX}${data.usenetdownload_id}`,
    };
  }

  async addDownload(request: DownloadRequest): Promise<DownloadResult> {
    try {
      if (!this.linkOnly) this.stagingRoot();
      if (request.downloadType === "usenet") return await this.addNzb(request);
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
    const parsed = this.parseId(id);
    if (!parsed) return null;
    const reply = await this.request<TorBoxTorrent | TorBoxTorrent[] | null>(
      parsed.usenet ? "/usenet/mylist" : "/torrents/mylist",
      {},
      {
        query: { id: parsed.raw, bypass_cache: "true" },
      }
    );
    if (!reply.body?.success) {
      if (reply.status === 404 || NOT_FOUND.test(`${reply.body?.error ?? ""}`)) return null;
      throw new Error(this.describeFailure(reply));
    }
    const data = reply.body.data;
    const torrent = Array.isArray(data) ? data[0] : data;
    if (!torrent || typeof torrent !== "object") return null;
    return parsed.usenet ? { ...torrent, kind: "usenet" } : torrent;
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
      return await this.toStatus(torrent, await this.isTracked(this.itemId(torrent)));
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
    const status = await this.toStatus(torrent, await this.isTracked(this.itemId(torrent)));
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
      downloadDir: staged && !this.linkOnly ? this.stagingDir(this.itemId(torrent)) : undefined,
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
      const tracked = await this.trackedTorrentIds();
      const torrents = [...(await this.listTorrents()), ...(await this.listUsenetSafely(tracked))];
      const { storage } = await import("../storage.js");
      const ddlJobs = await storage.getDdlJobsByDownloader(this.downloader.id);
      return [
        ...(await Promise.all(
          torrents.map((torrent) => this.toStatus(torrent, tracked.has(this.itemId(torrent))))
        )),
        ...(await Promise.all(ddlJobs.map((ddl) => this.ddlStatus(ddl, tracked.has(ddl.id))))),
      ];
    } catch (error) {
      if (options?.throwOnError) throw error;
      downloadersLogger.warn({ error }, "TorBox download list failed");
      return [];
    }
  }

  /**
   * The usenet list for the merged view. A failing usenet endpoint must not hide healthy torrents,
   * unless Questarr tracks usenet downloads here: then the list is incomplete and the error is kept.
   */
  private async listUsenetSafely(tracked: Set<string>): Promise<TorBoxTorrent[]> {
    try {
      return await this.listUsenet(tracked);
    } catch (error) {
      if ([...tracked].some((id) => isTorBoxUsenetId(id))) throw error;
      downloadersLogger.warn({ error }, "TorBox usenet list failed");
      return [];
    }
  }

  /**
   * Every usenet download in the account. Only a plan without usenet access (a refusal that is not
   * an auth failure) yields an empty list; any other failure propagates, so tracked downloads are
   * never mistaken for missing ones.
   */
  private async listUsenet(tracked: Set<string>): Promise<TorBoxTorrent[]> {
    const all: TorBoxTorrent[] = [];
    for (let page = 0; page < 50; page++) {
      const reply = await this.request<TorBoxTorrent[] | null>("/usenet/mylist", undefined, {
        query: {
          bypass_cache: "true",
          limit: String(LIST_PAGE_SIZE),
          offset: String(page * LIST_PAGE_SIZE),
        },
      });
      if (!reply.body?.success) {
        if (reply.status === 403 && ![...tracked].some((id) => isTorBoxUsenetId(id))) return [];
        throw new Error(this.describeFailure(reply));
      }
      const batch = reply.body.data;
      const items = Array.isArray(batch) ? batch : [];
      all.push(...items.map((item) => ({ ...item, kind: "usenet" as const })));
      if (items.length < LIST_PAGE_SIZE) break;
    }
    return all;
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
      const parsed = this.parseId(id);
      if (!parsed) throw new Error("Invalid TorBox download id");
      const reply = await this.request(
        parsed.usenet ? "/usenet/controlusenetdownload" : "/torrents/controltorrent",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            parsed.usenet
              ? { operation: "delete", usenet_id: Number(parsed.raw) }
              : { operation: "delete", torrent_id: Number(parsed.raw) }
          ),
        }
      );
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
