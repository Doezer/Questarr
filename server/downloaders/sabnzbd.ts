import type { Downloader, DownloadStatus, DownloadDetails } from "../../shared/schema.js";
import { resolveArchivePassword } from "../../shared/archive-password.js";
import { downloadersLogger } from "../logger.js";
import https from "https";
import { isSafeUrl, resolveSafeAddress, safeFetch } from "../ssrf.js";
import type { DownloadRequest, DownloaderClient } from "./types.js";
import {
  assertCredentialsAllowed,
  buildDownloaderBaseUrl,
  findTorrentByTagNull,
  fixNzbUrlEncoding,
  getErrorMessage,
  isHttpsUrl,
  logDownloaderDebugResponse,
  stripTrailingPathSeparators,
} from "./utils.js";

/**
 * Strips the `apikey` query param from a SABnzbd request URL before it's
 * passed to a logger -- getApiUrl() embeds the credential directly in the
 * URL, so logging it unredacted would leak the API key into log output.
 */
function redactApiKey(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.searchParams.has("apikey")) {
      parsed.searchParams.set("apikey", "[redacted]");
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Node TLS error codes that genuinely indicate a self-signed or otherwise
 * untrusted certificate chain -- the specific failure modes
 * allowSelfSignedCertificate exists to bypass. Deliberately excludes
 * CERT_HAS_EXPIRED and any other certificate-related code: an expired
 * certificate is a different, unrelated problem that this opt-in was never
 * meant to paper over.
 */
const SELF_SIGNED_TLS_ERROR_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_GET_ISSUER_CERT",
]);

/**
 * Converts SABnzbd's `avg_age` ("2d", "5h", "12m", "30s", or "-" when unknown) to days, the unit
 * the rest of the app shows ages in. Reading only the number would mix up days, hours and minutes.
 */
export function parseSabnzbdAge(raw: string | undefined): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([dhms])?\s*$/i.exec(raw ?? "");
  if (!match) return undefined;
  const value = Number(match[1]);
  // A bare number (no unit suffix) is read as days.
  const unit = (match[2] ?? "d").toLowerCase() as "d" | "h" | "m" | "s";
  const perDay = { d: 1, h: 24, m: 1440, s: 86400 }[unit];
  return value / perDay;
}

interface SABnzbdQueue {
  slots: Array<{
    nzo_id: string;
    filename: string;
    status: string;
    percentage: string;
    mb: string;
    mbleft: string;
    mbmissing: string;
    size: string;
    sizeleft: string;
    timeleft: string;
    eta: string;
    cat: string;
    priority: string;
    script: string;
    avg_age: string;
  }>;
  speed: string;
  kbpersec: string;
  size: string;
  sizeleft: string;
  mb: string;
  mbleft: string;
  noofslots: number;
  status: string;
  timeleft: string;
}

interface SABnzbdHistory {
  slots: Array<{
    nzo_id: string;
    name: string;
    status: string;
    fail_message: string;
    path: string;
    storage?: string;
    size: string;
    bytes: number;
    category: string;
    download_time: number;
    completed: number;
    action_line: string;
    stage_log: Array<{
      name: string;
      actions: string[];
    }>;
  }>;
}

interface HistoryLookupState {
  sawCleanResponse: boolean;
  lastError: unknown;
}

export class SABnzbdClient implements DownloaderClient {
  private downloader: Downloader;

  constructor(downloader: Downloader) {
    this.downloader = downloader;
  }

  private getBaseUrl(): string {
    return buildDownloaderBaseUrl(this.downloader);
  }

  /**
   * Builds a SABnzbd API URL, including the configured API key when permitted.
   *
   * @throws When an API key is configured but the transport policy forbids sending it.
   */
  private getApiUrl(mode: string, params: Record<string, string> = {}): string {
    const baseUrl = this.getBaseUrl();

    let apiPath = "/api";
    if (this.downloader.urlPath) {
      const path = this.downloader.urlPath.startsWith("/")
        ? this.downloader.urlPath
        : `/${this.downloader.urlPath}`;
      apiPath = `${path.replace(/\/$/, "")}/api`;
    }

    const url = new URL(`${baseUrl}${apiPath}`);
    if (this.downloader.username) {
      assertCredentialsAllowed(this.downloader, baseUrl, "SABnzbd", "API key");
      url.searchParams.set("apikey", this.downloader.username);
    }
    url.searchParams.set("mode", mode);
    url.searchParams.set("output", "json");

    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }

    return url.toString();
  }

  private async fetchWithFallback(
    url: string,
    options: RequestInit = {},
    allowInsecureFallback = true
  ): Promise<Response> {
    const response = await this.doFetchWithFallback(url, options, allowInsecureFallback);
    await logDownloaderDebugResponse("sabnzbd", options.method ?? "GET", url, response);
    return response;
  }

  private async doFetchWithFallback(
    url: string,
    options: RequestInit = {},
    allowInsecureFallback = true
  ): Promise<Response> {
    try {
      // Refuse to follow a redirect to a non-HTTPS hop whenever this request carries
      // a credential: the archive password or the API key that getApiUrl() embeds in
      // every routine request once the connection is configured for TLS. Without
      // this, a compromised or MITM'd SABnzbd could bounce a credential-bearing
      // HTTPS request to a plaintext endpoint mid-flight. A request that starts on
      // HTTP is only reachable when the user opted into "Allow insecure LAN", so it
      // must not be rejected here.
      return await safeFetch(url, {
        ...options,
        allowPrivate: true,
        requireHttps: isHttpsUrl(url),
        // Plain HTTP is only reachable through "Allow insecure LAN"; still don't let a
        // redirect carry the query-string credentials to a different host.
        pinOrigin: !isHttpsUrl(url),
      });
    } catch (error) {
      const isSslError =
        error instanceof Error &&
        // Only Node's self-signed/untrusted-chain TLS error codes qualify for
        // the insecure retry -- NOT a generic message.includes("certificate")
        // (too broad) or CERT_HAS_EXPIRED (an expired cert is a different,
        // unrelated failure that allowSelfSignedCertificate was never meant
        // to bypass).
        SELF_SIGNED_TLS_ERROR_CODES.has((error.cause as { code?: string })?.code ?? "");

      // The insecure fallback (rejectUnauthorized: false) accepts *any* certificate,
      // including one presented by an attacker impersonating the configured host. That's
      // an acceptable trade-off for routine status polling, but never for a request
      // carrying the archive password -- callers pass allowInsecureFallback: false there
      // so a cert failure surfaces as an error instead of silently downgrading transport
      // security for a credential.
      if (isSslError && allowInsecureFallback) {
        const redactedUrl = redactApiKey(url);
        if (!this.downloader.allowSelfSignedCertificate) {
          downloadersLogger.warn(
            { url: redactedUrl, downloaderId: this.downloader.id },
            "SSL verification failed; not retrying insecurely because " +
              "allowSelfSignedCertificate is disabled for this downloader"
          );
          throw error;
        }
        downloadersLogger.debug(
          { url: redactedUrl },
          "SSL verification failed, retrying with insecure connection (allowSelfSignedCertificate enabled)"
        );
        return this.fetchInsecure(url, options);
      }
      throw error;
    }
  }

  private async fetchInsecure(url: string, options: RequestInit): Promise<Response> {
    const parsedUrl = new URL(url);
    const { address, family } = await resolveSafeAddress(parsedUrl.hostname, true);
    const safeUrl = new URL(url);
    safeUrl.hostname = family === 6 ? `[${address}]` : address;

    const headers = new Headers(options.headers || {});
    headers.set("Host", parsedUrl.host);

    return new Promise((resolve, reject) => {
      const req = https.request(
        safeUrl.toString(),
        {
          method: options.method || "GET",
          headers: Object.fromEntries(headers.entries()) as import("http").OutgoingHttpHeaders,
          rejectUnauthorized: false,
          timeout: 30000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            const body = Buffer.concat(chunks).toString();
            const responseHeaders = new Headers();
            for (const [name, value] of Object.entries(res.headers)) {
              if (value === undefined) continue;
              for (const v of Array.isArray(value) ? value : [value]) {
                responseHeaders.append(name, v);
              }
            }
            // Build a native Response so downstream consumers (including
            // logDownloaderDebugResponse, which calls clone() and
            // headers.entries()) get the full standard Response surface.
            resolve(
              new Response(body, {
                status: res.statusCode || 200,
                statusText: res.statusMessage || "",
                headers: responseHeaders,
              })
            );
          });
        }
      );

      req.on("error", reject);
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("Timeout"));
      });

      if (options.body) {
        req.write(options.body as Buffer | string);
      }
      req.end();
    });
  }

  async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      const data = await this.getVersionInfo();
      if (data.version) {
        return { success: true, message: `Connected to SABnzbd v${data.version}` };
      }

      return { success: false, message: "Invalid SABnzbd response - missing version field" };
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      const baseUrl = this.getBaseUrl();
      downloadersLogger.error({ error, url: baseUrl }, "SABnzbd connection test failed");
      return {
        success: false,
        message: `Failed to connect to SABnzbd at ${baseUrl}: ${errorMessage}`,
      };
    }
  }

  async logVersionInfo(): Promise<void> {
    const data = await this.getVersionInfo();
    if (!data.version) {
      downloadersLogger.debug(
        { downloaderId: this.downloader.id, downloaderType: this.downloader.type },
        "SABnzbd version endpoint did not expose version info"
      );
      return;
    }

    downloadersLogger.info(
      {
        downloaderId: this.downloader.id,
        downloaderType: this.downloader.type,
        version: data.version,
      },
      "Downloader version probe completed"
    );
  }

  private async getVersionInfo(): Promise<Record<string, unknown>> {
    const url = this.getApiUrl("version");
    downloadersLogger.debug({ url: redactApiKey(url) }, "Testing SABnzbd connection");
    const response = await this.fetchWithFallback(url, { signal: AbortSignal.timeout(10000) });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "No error details");
      throw new Error(`HTTP ${response.status}: ${response.statusText} - ${errorText}`);
    }

    return (await response.json()) as Record<string, unknown>;
  }

  private parseAddFileResponse(data: { status?: boolean; nzo_ids?: string[]; error?: string }): {
    success: boolean;
    id?: string;
    message: string;
  } {
    if (data.status === true) {
      const [nzoId] = data.nzo_ids ?? [];
      if (nzoId) {
        return { success: true, id: nzoId, message: "NZB added successfully" };
      }
      // Status true but no ID usually means duplicate in SABnzbd (or merged)
      return { success: true, message: "NZB added successfully (likely duplicate or merged)" };
    }

    // Check for specific duplicate error
    if (
      data.error &&
      typeof data.error === "string" &&
      data.error.toLowerCase().includes("duplicate")
    ) {
      return { success: true, message: `NZB already exists: ${data.error}` };
    }

    return {
      success: false,
      message: data.error || "Failed to add NZB - SABnzbd returned success:false",
    };
  }

  async addDownload(
    request: DownloadRequest
  ): Promise<{ success: boolean; id?: string; message: string }> {
    if (!(await isSafeUrl(request.url))) {
      return { success: false, message: `Unsafe URL blocked: ${request.url}` };
    }

    try {
      // Fetch the NZB in Questarr and upload via addfile so SABnzbd never needs
      // direct indexer access. Keep &file= intact — Prowlarr uses it for link validation.
      const nzbUrl = fixNzbUrlEncoding(request.url);
      const nzbResponse = await safeFetch(nzbUrl);
      if (!nzbResponse.ok) {
        return { success: false, message: `Failed to fetch NZB: ${nzbResponse.statusText}` };
      }
      const nzbContent = await nzbResponse.arrayBuffer();

      // Many usenet releases (e.g. G4U) ship as password-protected archives. SABnzbd
      // can unpack them automatically if we hand it the extraction password up front —
      // configured per-downloader since it's usually a fixed indexer/group convention.
      const { password, error: passwordError } = resolveArchivePassword(
        request.password,
        this.downloader.settings,
        this.getBaseUrl(),
        "SABnzbd",
        this.downloader.allowInsecureLan === true
      );
      if (passwordError) {
        return { success: false, message: passwordError };
      }

      const url = this.getApiUrl("addfile", {
        nzbname: request.title,
        cat: request.category || this.downloader.category || "games",
        priority: (request.priority || 0).toString(),
        ...(password ? { password } : {}),
      });

      // Build multipart body manually so fetchInsecure (self-signed HTTPS fallback)
      // can write it as a Buffer — FormData is not serialisable via req.write().
      const boundary = `questarr${Date.now().toString(16)}`;
      const safeName = request.title.replace(/["\\]/g, "_");
      const multipartBody = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="name"; filename="${safeName}.nzb"\r\nContent-Type: application/x-nzb\r\n\r\n`
        ),
        Buffer.from(nzbContent),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);

      const response = await this.fetchWithFallback(
        url,
        {
          method: "POST",
          body: multipartBody,
          headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
          signal: AbortSignal.timeout(30000),
        },
        !password
      );

      if (!response.ok) {
        const errorText = await response.text().catch(() => "No error details");
        return { success: false, message: `HTTP ${response.status}: ${errorText}` };
      }

      const data = await response.json();
      return this.parseAddFileResponse(data);
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      return {
        success: false,
        message: `Failed to add NZB to SABnzbd: ${errorMessage}`,
      };
    }
  }

  async getDownloadStatus(
    id: string,
    options?: { throwOnError?: boolean }
  ): Promise<DownloadStatus | null> {
    try {
      const url = this.getApiUrl("queue");
      const response = await this.fetchWithFallback(url);
      const data = await response.json();
      const queue: SABnzbdQueue = data.queue;

      const item = queue.slots.find((slot) => slot.nzo_id === id);
      if (!item) {
        // Check history if not in queue
        downloadersLogger.debug(
          { id, queueSize: queue.slots.length },
          "SABnzbd: item not in queue, checking history"
        );
        return await this.getFromHistory(id, options);
      }

      const progress = parseFloat(item.percentage) || 0;
      const totalMB = parseFloat(item.mb) || 0;
      const leftMB = parseFloat(item.mbleft) || 0;
      const downloadedMB = totalMB - leftMB;

      // Parse ETA (format: "HH:MM:SS" or "00:00:00" or "unknown")
      let eta: number | undefined;
      if (item.timeleft && item.timeleft !== "0:00:00" && item.timeleft !== "unknown") {
        const [hours, minutes, seconds] = item.timeleft.split(":").map(Number);
        if (hours !== undefined && minutes !== undefined && seconds !== undefined) {
          eta = hours * 3600 + minutes * 60 + seconds;
        }
      }

      // Map SABnzbd status to our status
      let status: DownloadStatus["status"];
      let repairStatus: DownloadStatus["repairStatus"];
      let unpackStatus: DownloadStatus["unpackStatus"];

      switch (item.status.toLowerCase()) {
        case "downloading":
        case "fetching":
          status = "downloading";
          break;
        case "paused":
          status = "paused";
          break;
        case "repairing":
        case "verifying":
        case "checking":
        case "quickcheck":
          status = "repairing";
          repairStatus = "repairing";
          break;
        case "extracting":
        case "unpacking":
        case "moving":
        case "running":
          status = "unpacking";
          unpackStatus = "unpacking";
          break;
        case "completed":
          status = "completed";
          repairStatus = "good";
          unpackStatus = "completed";
          break;
        case "failed":
          status = "error";
          repairStatus = "failed";
          break;
        default:
          status = "downloading";
      }

      // A job still in the queue is never finished: SABnzbd only reports a
      // storage path once post-processing (DirectUnpack, repair, move) is done and
      // the job reaches history. Its queue percentage hits 100 as soon as the last
      // article arrives, so cap it to keep the completion check from firing early.
      const queueProgress = status === "completed" ? progress : Math.min(progress, 99.9);

      return {
        id: item.nzo_id,
        name: item.filename,
        downloadType: "usenet",
        status,
        progress: queueProgress,
        // `speed` is a human-readable string whose unit varies ("512 K", "1.5 M"); `kbpersec` is
        // the same rate as a plain KiB/s number (bytes per second / 1024).
        downloadSpeed: (parseFloat(queue.kbpersec) || 0) * 1024,
        eta,
        size: totalMB * 1024 * 1024, // Convert MB to bytes
        downloaded: downloadedMB * 1024 * 1024,
        category: item.cat,
        repairStatus,
        unpackStatus,
        age: parseSabnzbdAge(item.avg_age),
      };
    } catch (error) {
      downloadersLogger.error({ error }, "Failed to get SABnzbd status");
      if (options?.throwOnError) throw error;
      return null;
    }
  }

  // A large-but-bounded page size for the unfiltered history fallback below.
  // SABnzbd's `mode=history` API silently caps an unfiltered request at the
  // user's configured "history_limit" (commonly as low as 10-60) whenever
  // `limit` is omitted or falsy -- it does NOT mean "unlimited". A job that's
  // older than that cap is invisible to the fallback scan unless we ask for a
  // page large enough to contain it.
  private static readonly HISTORY_FALLBACK_LIMIT = "1000";

  // Shown to ImportManager when deleteFiles was requested and the completed
  // folder is still there. SABnzbd 5.1.3 has no API that removes it.
  static readonly COMPLETED_FILES_REMAIN =
    "SABnzbd left the completed files on disk. History delete only removes incomplete files from failed jobs.";
  static readonly FAILED_OUTPUT_REMAINS =
    "SABnzbd marked the job failed after writing its output to the completed folder. History delete only removes the incomplete folder, so the output would stay on disk.";

  // Post-processing statuses that SABnzbd 5.1.3 cannot delete: PostProcessor.delete()
  // only purges jobs that are still waiting (Queued) and ignores these, row included.
  private static readonly POSTPROCESSING_STATUSES = new Set([
    "QuickCheck",
    "Verifying",
    "Repairing",
    "Extracting",
    "Moving",
    "Running",
  ]);

  // SABnzbd moves finished jobs out of its "active" history into a separate
  // "archive" bucket once the configured history retention (job count/age) is
  // exceeded -- see auto_history_purge() in SABnzbd's database layer. The
  // `mode=history` API only ever searches one bucket per request (`archive IS
  // NULL` vs `archive = 1`, selected by the `archive` param), so a job that has
  // aged into the archive is completely invisible to a request that omits
  // `archive=1` -- nzo_ids filtering does NOT search across both. Since we don't
  // know ahead of time which bucket a given id is in, both are checked here, and
  // each is also retried with a full unfiltered scan (in case `nzo_ids`
  // filtering isn't supported, or simply doesn't match on this SABnzbd
  // instance) using a large explicit `limit` so the job isn't missed just for
  // being older than the default page.
  //
  // With `confirmAbsent`, a `null` result means the full scan of both buckets
  // returned a valid slots list without the job. Otherwise it throws, so a
  // failed or malformed lookup is never read as the job being gone.
  private async fetchHistorySlot(
    id: string,
    options?: { throwOnError?: boolean; confirmAbsent?: boolean }
  ): Promise<SABnzbdHistory["slots"][number] | null> {
    // Tracks whether ANY attempt actually reached SABnzbd and got a response
    // (even an empty/non-matching one). If every single attempt threw --
    // e.g. the downloader is unreachable -- a `null` return would look
    // identical to "confirmed not in history", which is wrong: we simply
    // couldn't check. In that case, callers that asked for `throwOnError`
    // get the last error instead of a false "not found".
    const state: HistoryLookupState = { sawCleanResponse: false, lastError: undefined };
    let uncheckedBucket = false;

    for (const archive of [false, true]) {
      let bucketChecked = false;
      // The filtered attempt falls through to the full scan of the same bucket.
      for (const useFilter of [true, false]) {
        const attempt = await this.attemptHistoryLookup(id, useFilter, archive, state);
        if (attempt.item) return attempt.item;
        if (attempt.bucketChecked) bucketChecked = true;
      }
      if (!bucketChecked) uncheckedBucket = true;
    }

    const { sawCleanResponse, lastError } = state;
    if (options?.confirmAbsent && uncheckedBucket) {
      throw lastError ?? new Error("SABnzbd history could not be checked");
    }
    if (!sawCleanResponse && options?.throwOnError && lastError) {
      throw lastError;
    }
    return null;
  }

  /**
   * One history lookup. Records on `state` whether SABnzbd answered at all and the last error;
   * `bucketChecked` is true only when a full scan returned less than a full page, which is the
   * only result that confirms the job is absent from that bucket.
   */
  private async attemptHistoryLookup(
    id: string,
    useFilter: boolean,
    archive: boolean,
    state: HistoryLookupState
  ): Promise<{ item?: SABnzbdHistory["slots"][number]; bucketChecked: boolean }> {
    try {
      const params: Record<string, string> = {
        ...(useFilter ? { nzo_ids: id } : { limit: SABnzbdClient.HISTORY_FALLBACK_LIMIT }),
        ...(archive ? { archive: "1" } : {}),
      };
      const url = this.getApiUrl("history", params);
      downloadersLogger.debug({ id, useFilter, archive }, "SABnzbd: fetching history");
      const response = await this.fetchWithFallback(url);
      const data = await response.json();
      state.sawCleanResponse = true;
      const history: SABnzbdHistory = data.history;

      if (!Array.isArray(history?.slots)) {
        downloadersLogger.debug(
          { id, useFilter, archive },
          "SABnzbd: history response missing slots"
        );
        return { bucketChecked: false };
      }

      const item = history.slots.find((slot) => slot.nzo_id === id);
      // The filter can miss a job, so only the full scan confirms absence,
      // and only when it returned less than a full page.
      const bucketChecked =
        !useFilter && history.slots.length < Number(SABnzbdClient.HISTORY_FALLBACK_LIMIT);
      downloadersLogger.debug(
        { id, useFilter, archive, slotCount: history.slots.length, found: !!item },
        "SABnzbd: history result"
      );
      return item ? { item, bucketChecked } : { bucketChecked };
    } catch (error) {
      state.lastError = error;
      downloadersLogger.error({ error, id, useFilter, archive }, "Failed to get SABnzbd history");
      return { bucketChecked: false };
    }
  }

  private async getFromHistory(
    id: string,
    options?: { throwOnError?: boolean }
  ): Promise<DownloadStatus | null> {
    const item = await this.fetchHistorySlot(id, options);
    if (!item) return null;

    let status: DownloadStatus["status"];
    let repairStatus: DownloadStatus["repairStatus"];
    let unpackStatus: DownloadStatus["unpackStatus"];

    if (item.status === "Completed") {
      status = "completed";
      repairStatus = "good";
      unpackStatus = "completed";
    } else if (item.status === "Failed") {
      status = "error";
      repairStatus = "failed";
    } else {
      status = "paused";
    }

    return {
      id: item.nzo_id,
      name: item.name,
      downloadType: "usenet",
      status,
      progress: status === "completed" ? 100 : 0,
      size: item.bytes,
      downloaded: item.bytes,
      category: item.category,
      error: status === "error" ? item.fail_message : undefined,
      repairStatus,
      unpackStatus,
    };
  }

  private async getHistoryDownloadDir(id: string): Promise<string | undefined> {
    const item = await this.fetchHistorySlot(id);
    if (!item) return undefined;
    return this.resolveHistoryDownloadDir(item);
  }

  private resolveHistoryDownloadDir(item: SABnzbdHistory["slots"][number]): string | undefined {
    const completedPath = item.path
      ? stripTrailingPathSeparators(
          item.path
            .replaceAll("/incomplete/", "/complete/")
            .replaceAll("\\incomplete\\", "\\complete\\")
        )
      : undefined;
    // `storage` is SABnzbd's final resting place for the completed job
    if (item.storage) {
      const normalizedStorage = stripTrailingPathSeparators(item.storage);
      if (completedPath) {
        const normalizedStoragePosix = normalizedStorage.replaceAll("\\", "/");
        const completedPathPosix = completedPath.replaceAll("\\", "/");
        if (
          normalizedStoragePosix === completedPathPosix ||
          normalizedStoragePosix.startsWith(`${completedPathPosix}/`)
        ) {
          return completedPath;
        }
      }

      // With job folders not named incomplete/complete the check above cannot relate `path` to
      // `storage`. When a job holds a single file SABnzbd points `storage` at that file, inside
      // a folder named like the job: the folder is the import source, not the file.
      const storageSegments = normalizedStorage.split(/[\\/]/);
      const jobName = stripTrailingPathSeparators(item.path ?? "")
        .split(/[\\/]/)
        .pop();
      const parentName = storageSegments.at(-2);
      const storageName = storageSegments.at(-1);
      if (
        storageSegments.length > 2 &&
        parentName &&
        storageName &&
        [jobName, item.name].some((name) => name?.toLowerCase() === parentName.toLowerCase()) &&
        ![jobName, item.name].some((name) => name?.toLowerCase() === storageName.toLowerCase())
      ) {
        return stripTrailingPathSeparators(normalizedStorage.slice(0, -storageName.length));
      }

      return normalizedStorage;
    }
    // Fallback for older SABnzbd versions that don't expose `storage`.
    return completedPath;
  }

  // History delete removes only `path`, and only for status Failed. That path is
  // the incomplete folder. `storage` starts as the same folder and becomes the
  // completed directory once unpack moves the files. A script can then fail, so
  // status is Failed while the unpacked files stay in `storage`.
  private failedOutputRemains(item: SABnzbdHistory["slots"][number]): boolean {
    const storage = SABnzbdClient.normalizeHistoryPath(item.storage);
    if (!storage) return false;
    const incomplete = SABnzbdClient.normalizeHistoryPath(item.path);
    if (!incomplete) return true;
    return storage !== incomplete && !storage.startsWith(`${incomplete}/`);
  }

  private static normalizeHistoryPath(value: string | undefined): string {
    if (!value) return "";
    return stripTrailingPathSeparators(value).replaceAll("\\", "/");
  }

  async getDownloadDetails(id: string): Promise<DownloadDetails | null> {
    const status = await this.getDownloadStatus(id);
    if (!status) return null;

    const downloadDir =
      status.status === "completed" ? await this.getHistoryDownloadDir(id) : undefined;

    return {
      ...status,
      downloadDir,
      files: [],
      filesSupport: "unsupported",
      filesSupportReason: "SABnzbd API does not expose per-file details for queue/history items.",
      trackers: [],
    };
  }

  async getAllDownloads(options?: { throwOnError?: boolean }): Promise<DownloadStatus[]> {
    try {
      const url = this.getApiUrl("queue");
      const response = await this.fetchWithFallback(url);
      const data = await response.json();
      const queue: SABnzbdQueue = data.queue;

      const results: DownloadStatus[] = [];

      for (const item of queue.slots) {
        const status = await this.getDownloadStatus(item.nzo_id, options);
        if (status) {
          results.push(status);
        }
      }

      return results;
    } catch (error) {
      downloadersLogger.error({ error }, "Failed to get SABnzbd queue");
      if (options?.throwOnError) throw error;
      return [];
    }
  }

  async pauseDownload(id: string): Promise<{ success: boolean; message: string }> {
    try {
      // Per-job pause: mode=queue&name=pause&value=<nzo_id>.
      // mode=pause is global and ignores value, pausing the entire SABnzbd queue.
      const url = this.getApiUrl("queue", { name: "pause", value: id });
      const response = await this.fetchWithFallback(url);
      const data = await response.json();

      if (data.status === true) {
        return { success: true, message: "NZB paused" };
      }

      return { success: false, message: "Failed to pause NZB" };
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  }

  async resumeDownload(id: string): Promise<{ success: boolean; message: string }> {
    try {
      // Per-job resume: mode=queue&name=resume&value=<nzo_id>.
      // mode=resume is global and ignores value.
      const url = this.getApiUrl("queue", { name: "resume", value: id });
      const response = await this.fetchWithFallback(url);
      const data = await response.json();

      if (data.status === true) {
        return { success: true, message: "NZB resumed" };
      }

      return { success: false, message: "Failed to resume NZB" };
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  }

  async removeDownload(
    id: string,
    deleteFiles = false
  ): Promise<{ success: boolean; message: string }> {
    // Queue delete with del_files=1 sets delete_all_data, so a job still in the
    // queue really loses its files. History delete does not: SABnzbd 5.1.3 only
    // removes get_incomplete_path(), and that query matches status = FAILED.
    // A completed job's folder stays on disk, and report() still returns
    // status true. Success here has to mean the files are gone, because
    // ImportManager skips the auto-delete warning on success.
    const queueParams: Record<string, string> = { name: "delete", value: id };
    if (deleteFiles) {
      queueParams.del_files = "1";
    }

    try {
      const queueResponse = await this.fetchWithFallback(this.getApiUrl("queue", queueParams));
      const queueData = await queueResponse.json();
      if (queueData.status === true) {
        return { success: true, message: "NZB removed" };
      }

      if (!deleteFiles) {
        const historyResponse = await this.fetchWithFallback(
          this.getApiUrl("history", { name: "delete", value: id })
        );
        const historyData = await historyResponse.json();
        if (historyData.status === true) {
          return { success: true, message: "NZB removed" };
        }
        return { success: false, message: "Failed to remove NZB" };
      }

      const item = await this.fetchHistorySlot(id);
      if (!item) {
        return { success: false, message: "Failed to remove NZB" };
      }

      // What SABnzbd 5.1.3 does with history delete + del_files=1, by status:
      // - Queued/Downloading: the job is still waiting for post-processing, and
      //   PostProcessor.delete() purges all of its data.
      // - Failed: only the incomplete folder is removed. A job that unpacked and
      //   then failed its script keeps its output in `storage`.
      // - Completed: nothing is removed.
      // - QuickCheck, Verifying, Extracting, Running, ...: nothing happens, not
      //   even the row.
      // Wherever files would stay, leave the row so the job stays visible.
      const waiting = item.status === "Queued" || item.status === "Downloading";
      const removable = waiting || (item.status === "Failed" && !this.failedOutputRemains(item));
      if (!removable) {
        return this.notRemoved(item);
      }

      const historyResponse = await this.fetchWithFallback(
        this.getApiUrl("history", { name: "delete", value: id, del_files: "1" })
      );
      const historyData = await historyResponse.json();
      if (historyData.status !== true) {
        return { success: false, message: "Failed to remove NZB" };
      }
      if (!waiting) {
        return { success: true, message: "NZB removed" };
      }

      // A waiting job can start post-processing between the lookup above and the
      // delete, and SABnzbd answers status true while leaving it alone. Jobs in
      // post-processing have no database row yet, so a purged job is gone from
      // history. If it is still listed, report what it is doing now.
      let after: SABnzbdHistory["slots"][number] | null;
      try {
        after = await this.fetchHistorySlot(id, { confirmAbsent: true });
      } catch {
        return {
          success: false,
          message: "SABnzbd accepted the delete, but the job's state could not be confirmed.",
        };
      }
      return after ? this.notRemoved(after) : { success: true, message: "NZB removed" };
    } catch (error) {
      return {
        success: false,
        message: getErrorMessage(error),
      };
    }
  }

  // Why a job that is still in SABnzbd's history was not removed with its files.
  private notRemoved(item: SABnzbdHistory["slots"][number]): {
    success: boolean;
    message: string;
  } {
    if (item.status === "Failed" && this.failedOutputRemains(item)) {
      return { success: false, message: SABnzbdClient.FAILED_OUTPUT_REMAINS };
    }
    if (item.status === "Completed") {
      return { success: false, message: SABnzbdClient.COMPLETED_FILES_REMAIN };
    }
    if (SABnzbdClient.POSTPROCESSING_STATUSES.has(item.status)) {
      return {
        success: false,
        message: `SABnzbd is still post-processing this job (${item.status}). It was not removed.`,
      };
    }
    return {
      success: false,
      message: `SABnzbd did not remove this job (status: ${item.status}).`,
    };
  }

  async getFreeSpace(): Promise<number> {
    try {
      const url = this.getApiUrl("queue");
      const response = await this.fetchWithFallback(url);
      const data = await response.json();

      // diskspace1 is free disk space in GB (float)
      const gb = parseFloat(data.queue?.diskspace1);
      if (!isNaN(gb)) {
        return gb * 1024 * 1024 * 1024;
      }

      return 0;
    } catch (error) {
      downloadersLogger.error({ error }, "Failed to get SABnzbd free space");
      return 0;
    }
  }

  async findTorrentByTag(tag: string): Promise<string | null> {
    return findTorrentByTagNull(tag);
  }
}
