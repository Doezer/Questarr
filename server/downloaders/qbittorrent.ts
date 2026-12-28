import type {
  Downloader,
  DownloadStatus,
  DownloadFile,
  DownloadTracker,
  DownloadDetails,
} from "../../shared/schema.js";
import { downloadersLogger } from "../logger.js";
import { randomUUID } from "node:crypto";
import parseTorrent from "parse-torrent";
import { isSafeUrl, safeFetch } from "../ssrf.js";
import type { DownloadRequest, DownloadResult, DownloaderClient } from "./types.js";
import {
  assertCredentialsAllowed,
  extractHashFromUrl,
  fetchWithMagnetDetection,
  fixNzbUrlEncoding,
  getErrorMessage,
  isHttpsUrl,
  logDownloaderDebugResponse,
  normalizePeerCount,
  runDownloaderAction,
} from "./utils.js";

interface QBittorrentTorrent {
  hash: string;
  name: string;
  state: string;
  progress: number;
  dlspeed: number;
  upspeed: number;
  eta: number;
  size: number;
  downloaded: number;
  uploaded: number;
  ratio: number;
  num_seeds: number;
  num_leechs: number;
  num_complete: number;
  num_incomplete: number;
  category?: string;
  save_path?: string;
  [key: string]: unknown;
}

/**
 * Pick the torrent carrying `tag` out of a `/torrents/info?tag=` response.
 *
 * qBittorrent before 4.4 ignores the `tag` filter and returns every torrent, so the
 * first entry is not necessarily the one we tagged. Match on each torrent's own
 * comma-separated `tags` field instead. `filterIgnored` is set when the response lists
 * a torrent without our tag: the client did not apply the filter, and if it is older
 * than 4.3.3 it also never set the tag on the add, so a caller should fall back to
 * other heuristics rather than wait for a tag that will never appear.
 */
function findTaggedTorrent<T extends { hash?: string; tags?: unknown }>(
  torrents: T[],
  tag: string
): { match: T | undefined; filterIgnored: boolean } {
  const carriesTag = (t: T) =>
    typeof t.tags === "string" &&
    t.tags
      .split(",")
      .map((value) => value.trim())
      .includes(tag);
  return { match: torrents.find(carriesTag), filterIgnored: !torrents.every(carriesTag) };
}

type TorrentActionGeneration = "modern" | "legacy";

/**
 * qBittorrent 5.0 (WebAPI 2.11) renamed `torrents/pause`/`torrents/resume` to
 * `torrents/stop`/`torrents/start`, and the old paths now answer 404. Which pair a
 * server speaks is a property of the server, not of the client: `DownloaderManager`
 * builds a fresh `QBittorrentClient` for every action, so the detection is kept here,
 * keyed by downloader id and base URL, and survives for the lifetime of the process.
 */
const torrentActionGenerationByDownloader = new Map<string, TorrentActionGeneration>();

/**
 * True only when the failure is the HTTP status itself -- `makeRequest` formats its
 * errors as `HTTP <status>: <statusText> - <body>`, so anchoring on the prefix keeps a
 * 500 whose *body* happens to mention "HTTP 404" from being read as a missing endpoint.
 */
function isMissingEndpointError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("HTTP 404:");
}

/**
 * qBittorrent client implementation using Web API v2.
 *
 * @remarks
 * - Uses cookie-based authentication via /api/v2/auth/login
 * - All torrent operations use /api/v2/torrents/* endpoints
 * - Status mapping: state field from API response
 * - Supports username/password authentication
 */
const SESSION_COOKIE_PATTERN = /((?:QBT_)?SID(?:_[^=;]+)?)=([^;]+)/;

/** Pulls the qBittorrent SID cookie (`name=value`) out of a login response, if any. */
function extractSessionCookie(response: Response): string | null {
  // Prefer getSetCookie() (Node 19.7+), which returns every Set-Cookie header separately.
  const candidates = response.headers.getSetCookie?.() || [];
  // Older runtimes only expose the combined header.
  const combined = response.headers.get("set-cookie");
  if (combined) candidates.push(combined);
  for (const cookie of candidates) {
    const match = SESSION_COOKIE_PATTERN.exec(cookie);
    if (match) return `${match[1]}=${match[2]}`;
  }
  return null;
}

export class QBittorrentClient implements DownloaderClient {
  private downloader: Downloader;
  private cookie: string | null = null;

  // Maximum ETA value to consider valid (100 days in seconds)
  // qBittorrent returns very large values when ETA is essentially infinite
  private static readonly MAX_VALID_ETA_SECONDS = 8640000;

  constructor(downloader: Downloader) {
    this.downloader = downloader;
  }

  async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      await this.authenticate();
      const version = await this.getAppVersion();
      return { success: true, message: `Connected successfully to qBittorrent ${version}` };
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      return { success: false, message: `Failed to connect to qBittorrent: ${errorMessage}` };
    }
  }

  async logVersionInfo(): Promise<void> {
    await this.authenticate();
    const version = await this.getAppVersion();
    downloadersLogger.info(
      {
        downloaderId: this.downloader.id,
        downloaderType: this.downloader.type,
        version,
      },
      "Downloader version probe completed"
    );
  }

  async addDownload(request: DownloadRequest): Promise<DownloadResult> {
    try {
      if (!request.url) {
        return {
          success: false,
          message: "Download URL is required",
        };
      }

      if (!(await isSafeUrl(request.url))) {
        return { success: false, message: `Unsafe URL blocked: ${request.url}` };
      }

      await this.authenticate();

      const isMagnet = request.url.startsWith("magnet:");

      // Parse qBittorrent-specific settings
      let qbSettings: {
        initialState?: string;
        sequential?: boolean;
        firstLastPriority?: boolean;
      } = {};

      try {
        if (this.downloader.settings) {
          qbSettings = JSON.parse(this.downloader.settings);
        }
      } catch (error) {
        downloadersLogger.warn({ error }, "Failed to parse qBittorrent settings");
      }

      const savepath = request.downloadPath || this.downloader.downloadPath || undefined;
      const category = request.category || this.downloader.category || undefined;
      const pausedValue =
        qbSettings.initialState === "stopped" || this.downloader.addStopped ? "true" : "false";

      const removeCorrelationTag = async (hash: string, tag: string) => {
        try {
          await this.makeRequest(
            "POST",
            "/api/v2/torrents/removeTags",
            `hashes=${hash}&tags=${encodeURIComponent(tag)}`,
            {
              "Content-Type": "application/x-www-form-urlencoded",
            }
          );
        } catch (error) {
          downloadersLogger.warn({ hash, tag, error }, "Failed to remove correlation tag");
        }
      };

      const maybeSetForceStarted = async (hash: string) => {
        if (qbSettings.initialState !== "force-started") return;
        try {
          await this.makeRequest(
            "POST",
            "/api/v2/torrents/setForceStart",
            `hashes=${hash}&value=true`,
            {
              "Content-Type": "application/x-www-form-urlencoded",
            }
          );
          downloadersLogger.info({ hash }, "Set download to force-started mode");
        } catch (error) {
          downloadersLogger.warn({ hash, error }, "Failed to set force-started mode");
        }
      };

      interface QBittorrentTorrent {
        name: string;
        hash: string;
        added_on: number;
        tags?: string;
      }

      const findRecentlyAddedDownload = async (
        options: { skipInitialWait?: boolean; correlationTag?: string | undefined } = {}
      ): Promise<{
        hash: string;
        name?: string;
      } | null> => {
        // Wait a bit for qBittorrent to process the add (URL add or torrent upload).
        // Callers that already pace their own waits between attempts (e.g. a
        // retry loop) can skip this to avoid stacking an extra delay on top.
        if (!options.skipInitialWait) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }

        // When the caller tagged this specific add request, qBittorrent's
        // tag filter gives an exact match instead of guessing by title/recency,
        // which matters most here since polling can now span several seconds
        // during which other downloads may also be added.
        if (options.correlationTag) {
          const taggedResponse = await this.makeRequest(
            "GET",
            `/api/v2/torrents/info?tag=${encodeURIComponent(options.correlationTag)}`
          );
          const tagged = (await taggedResponse.json()) as QBittorrentTorrent[];
          const { match, filterIgnored } = findTaggedTorrent(tagged, options.correlationTag);
          if (match?.hash) return { hash: match.hash, name: match.name };
          if (!filterIgnored) return null;
          downloadersLogger.debug(
            { correlationTag: options.correlationTag },
            "qBittorrent ignored the tag filter and no torrent carries the tag; " +
              "falling back to title/recency matching"
          );
        }

        const allTorrentsResponse = await this.makeRequest(
          "GET",
          "/api/v2/torrents/info?sort=added_on&reverse=true"
        );
        const allDownloads = (await allTorrentsResponse.json()) as QBittorrentTorrent[];

        downloadersLogger.debug(
          {
            requestTitle: request.title,
            downloadCount: allDownloads.length,
            recentDownloads: allDownloads.slice(0, 3).map((t) => ({ name: t.name, hash: t.hash })),
          },
          "Looking for newly added download"
        );

        let matchingDownload: QBittorrentTorrent | undefined;
        if (request.title) {
          const normalizedTitle = request.title
            .toLowerCase()
            .replace(/[._-]/g, " ")
            .replace(/\s+/g, " ")
            .trim();

          matchingDownload = allDownloads.find((t) => {
            if (!t.name) return false;
            const normalizedName = t.name
              .toLowerCase()
              .replace(/[._-]/g, " ")
              .replace(/\s+/g, " ")
              .trim();
            return (
              normalizedName.includes(normalizedTitle) || normalizedTitle.includes(normalizedName)
            );
          });
        }

        if (!matchingDownload && allDownloads[0]) {
          const mostRecent = allDownloads[0];
          const now = Date.now() / 1000;
          if (mostRecent.added_on && now - mostRecent.added_on < 5) {
            downloadersLogger.info(
              { hash: mostRecent.hash, name: mostRecent.name, addedOn: mostRecent.added_on },
              "Using most recent download as match"
            );
            matchingDownload = mostRecent;
          }
        }

        if (matchingDownload && matchingDownload.hash) {
          return { hash: matchingDownload.hash, name: matchingDownload.name };
        }

        return null;
      };

      // 1) Try URL-based add first.
      //    - Required for magnet links.
      //    - Also supports "normal" torrent URLs when qBittorrent can reach the URL.
      let pendingFallbackCorrelationTag: string | null = null;
      let pendingUrlCorrelationTag: string | null = null;
      try {
        // Fix Prowlarr/indexer URL encoding before handing the URL to qBittorrent.
        // Prowlarr wraps external torrent URLs in a proxy URL whose `link` parameter
        // is base64-encoded. Literal `+` in that base64 is decoded as space by
        // ASP.NET Core (Prowlarr's backend), corrupting the value and causing
        // Prowlarr to redirect to a wrong or broken torrent/magnet.
        // For magnet links this is a no-op.
        const urlToAdd = isMagnet ? request.url : fixNzbUrlEncoding(request.url);
        // Unique tag for this specific add request, so a delayed/async add can be
        // correlated by an exact match instead of guessing by title or recency.
        const correlationTag = `questarr-add-${randomUUID()}`;
        pendingUrlCorrelationTag = correlationTag;
        const params = new URLSearchParams();
        params.set("urls", urlToAdd);
        if (savepath) params.set("savepath", savepath);
        if (category) params.set("category", category);
        params.set("paused", pausedValue);
        params.set("tags", correlationTag);

        downloadersLogger.info(
          { url: urlToAdd, isMagnet, savepath, category, paused: pausedValue },
          "Adding download to qBittorrent via URL"
        );

        const urlAddResponse = await this.makeRequest(
          "POST",
          "/api/v2/torrents/add",
          params.toString(),
          {
            "Content-Type": "application/x-www-form-urlencoded",
          }
        );

        const urlAddResponseText = await urlAddResponse.text();
        downloadersLogger.info(
          {
            responseText: urlAddResponseText,
            responseStatus: urlAddResponse.status,
            responseOk: urlAddResponse.ok,
            responseHeaders: Object.fromEntries(urlAddResponse.headers.entries()),
          },
          "qBittorrent URL add response"
        );

        // qBittorrent v5+ returns JSON on the /api/v2/torrents/add endpoint (HTTP 202).
        // Older versions return plain text "Ok." / "Fails.".
        try {
          const contentType = urlAddResponse.headers.get("content-type") ?? "";
          if (contentType.includes("application/json")) {
            const parsed = JSON.parse(urlAddResponseText) as {
              added_torrent_ids?: string[];
              failure_count?: number;
              pending_count?: number;
              success_count?: number;
            };
            const isPending = (parsed.pending_count ?? 0) >= 1 && (parsed.failure_count ?? 0) === 0;
            const isSuccess = (parsed.success_count ?? 0) >= 1;
            if (isPending || isSuccess) {
              downloadersLogger.info(
                { url: request.url, parsed },
                isPending
                  ? "qBittorrent accepted URL for async processing"
                  : "qBittorrent added torrent immediately via URL"
              );

              // A pending URL add means qBittorrent still has to fetch the
              // .torrent itself, so added_torrent_ids is empty at this point.
              // Callers need this hash to associate the download with a
              // tracked game, so poll briefly for it to appear.
              let resolvedHash = parsed.added_torrent_ids?.[0];
              const maxAttempts = 10;
              let successfulPolls = 0;
              if (!resolvedHash) {
                for (let attempt = 0; attempt < maxAttempts && !resolvedHash; attempt++) {
                  await new Promise((resolve) => setTimeout(resolve, 1000));
                  try {
                    const recent = await findRecentlyAddedDownload({
                      skipInitialWait: true,
                      correlationTag,
                    });
                    successfulPolls++;
                    if (recent?.hash) resolvedHash = recent.hash;
                  } catch (error) {
                    downloadersLogger.warn(
                      { error, url: request.url },
                      "Failed to poll qBittorrent for the newly added torrent; will retry"
                    );
                  }
                }
              }

              const shouldFallbackToUpload =
                isPending && !isMagnet && !resolvedHash && successfulPolls === maxAttempts;

              if (resolvedHash) {
                await maybeSetForceStarted(resolvedHash);
                await removeCorrelationTag(resolvedHash, correlationTag);
              } else if (!shouldFallbackToUpload) {
                downloadersLogger.warn(
                  { url: request.url, title: request.title },
                  "qBittorrent accepted the URL but no matching torrent appeared; " +
                    "the download cannot be tracked"
                );
              }

              if (!shouldFallbackToUpload) {
                // For async adds where the hash isn't immediately known, return
                // the correlationTag so the route can create the game_downloads
                // tracking record upfront. The cron later resolves the real hash.
                return {
                  success: true,
                  ...(resolvedHash ? { id: resolvedHash } : { correlationTag }),
                  message: isPending
                    ? "Download queued in qBittorrent"
                    : "Download added successfully",
                };
              }

              pendingFallbackCorrelationTag = `questarr-fallback-${randomUUID()}`;
              downloadersLogger.warn(
                { url: request.url, title: request.title, successfulPolls },
                "qBittorrent accepted the URL but the torrent never materialized; " +
                  "falling back to torrent-file upload"
              );
            }
            // failure_count >= 1 with no pending/success → fall through to file-upload fallback
          }
        } catch {
          // Not JSON — fall through to plain-text checks below
        }

        const urlAddOk =
          pendingFallbackCorrelationTag !== null ||
          urlAddResponseText === "Ok." ||
          urlAddResponseText === "";
        const urlAddFails = urlAddResponseText === "Fails.";
        // 409 Conflict = torrent already exists in qBittorrent; treat as success
        const urlAddDuplicate = urlAddResponse.status === 409;

        if (urlAddOk || urlAddFails || urlAddDuplicate) {
          if (urlAddDuplicate) {
            return {
              success: true,
              message: "Download already exists (qBittorrent)",
            };
          }

          const hashFromUrl = extractHashFromUrl(request.url);

          if (hashFromUrl) {
            // For magnet links (or any URL containing xt=urn:btih), verify by hash.
            await new Promise((resolve) => setTimeout(resolve, 500));
            const verifyResponse = await this.makeRequest(
              "GET",
              `/api/v2/torrents/info?hashes=${hashFromUrl}`
            );
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const downloads = (await verifyResponse.json()) as any[];

            if (downloads && downloads.length > 0) {
              if (urlAddFails) {
                await removeCorrelationTag(hashFromUrl, correlationTag);
                return {
                  success: true,
                  id: hashFromUrl,
                  message: "Download already exists (qBittorrent)",
                };
              }

              await maybeSetForceStarted(hashFromUrl);
              await removeCorrelationTag(hashFromUrl, correlationTag);
              return {
                success: true,
                id: hashFromUrl,
                message: "Download added successfully",
              };
            }

            // Magnet links cannot fall back to torrent-file upload.
            if (isMagnet) {
              return {
                success: false,
                message:
                  "Magnet link was accepted by qBittorrent but the torrent was not found afterwards",
              };
            }
          } else {
            // For non-magnets, we can't verify by hash. Try to find the newly added item,
            // correlated by the unique tag on this add request.
            const recent = await findRecentlyAddedDownload({ correlationTag });
            if (recent) {
              if (urlAddFails) {
                await removeCorrelationTag(recent.hash, correlationTag);
                return {
                  success: true,
                  id: recent.hash,
                  message: "Download already exists (qBittorrent)",
                };
              }

              await maybeSetForceStarted(recent.hash);
              await removeCorrelationTag(recent.hash, correlationTag);
              return {
                success: true,
                id: recent.hash,
                message: "Download added successfully",
              };
            }

            if (isMagnet) {
              return {
                success: false,
                message: "Failed to add magnet link to qBittorrent",
              };
            }
          }

          // If we reach here for a non-magnet, qBittorrent either couldn't reach the URL
          // or didn't add anything we can observe. We'll fall back to torrent-file upload.
          downloadersLogger.warn(
            { url: request.url, responseText: urlAddResponseText },
            "URL-based add did not result in an added torrent; falling back to torrent-file upload"
          );
        } else {
          if (isMagnet) {
            return {
              success: false,
              message: `Failed to add magnet link: ${urlAddResponseText}`,
            };
          }

          downloadersLogger.warn(
            { url: request.url, responseText: urlAddResponseText },
            "Unexpected URL-add response; falling back to torrent-file upload"
          );
        }
      } catch (error) {
        if (isMagnet) {
          const errorMessage = getErrorMessage(error);
          return {
            success: false,
            message: `Failed to add magnet link: ${errorMessage}`,
          };
        }

        downloadersLogger.warn(
          { error, url: request.url },
          "URL-based add failed; falling back to torrent-file upload"
        );
      }

      // 2) Fallback: download .torrent and upload it (useful when qBittorrent can't reach the indexer URL).
      downloadersLogger.info(
        { url: request.url },
        "Downloading torrent file from indexer (fallback)"
      );

      let torrentFileBuffer: Buffer;
      let torrentFileName = "torrent.torrent";
      let parsedInfoHash: string | null = null;

      const resolveFallbackDuplicate = async (): Promise<string | null> => {
        try {
          const knownHash = parsedInfoHash || extractHashFromUrl(request.url);
          if (knownHash) {
            const verifyResponse = await this.makeRequest(
              "GET",
              `/api/v2/torrents/info?hashes=${knownHash}`
            );
            const downloads = (await verifyResponse.json()) as QBittorrentTorrent[];
            if (downloads.length > 0) {
              await maybeSetForceStarted(knownHash);
              if (pendingFallbackCorrelationTag) {
                await removeCorrelationTag(knownHash, pendingFallbackCorrelationTag);
              }
              if (pendingUrlCorrelationTag) {
                await removeCorrelationTag(knownHash, pendingUrlCorrelationTag);
              }
              return knownHash;
            }
          }

          if (!pendingFallbackCorrelationTag) return null;
          const recent = await findRecentlyAddedDownload({
            correlationTag: pendingFallbackCorrelationTag,
          });
          const original =
            recent ??
            (pendingUrlCorrelationTag
              ? await findRecentlyAddedDownload({ correlationTag: pendingUrlCorrelationTag })
              : null);
          if (!original) return null;

          await maybeSetForceStarted(original.hash);
          await removeCorrelationTag(original.hash, pendingFallbackCorrelationTag);
          if (pendingUrlCorrelationTag) {
            await removeCorrelationTag(original.hash, pendingUrlCorrelationTag);
          }
          return original.hash;
        } catch (error) {
          downloadersLogger.warn({ error }, "Failed to resolve duplicate fallback torrent");
          return null;
        }
      };

      try {
        const { response: torrentResponse, magnetLink } = await fetchWithMagnetDetection(
          request.url
        );

        if (magnetLink) {
          const magnetHash = extractHashFromUrl(magnetLink);
          if (!magnetHash) {
            // Should technically not happen if fetchWithMagnetDetection returns a magnet link that starts with magnet:
            // but extractHashFromUrl does stricter checking
            throw new Error("Could not extract hash from redirected magnet link");
          }

          downloadersLogger.info({ magnetHash }, "Adding redirected magnet link to qBittorrent");

          // Recursively add the magnet link
          // We construct a new request but preserve the original intent (category, path, etc.)
          return this.addDownload({
            ...request,
            url: magnetLink,
          });
        }

        if (!torrentResponse || !torrentResponse.ok) {
          const status = torrentResponse?.status || "unknown";
          const statusText = torrentResponse?.statusText || "No response";
          throw new Error(`Failed to download torrent: ${status} ${statusText}`);
        }

        const contentDisposition = torrentResponse.headers.get("content-disposition");
        if (contentDisposition) {
          const filenameMatch = contentDisposition.match(/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/);
          if (filenameMatch && filenameMatch[1]) {
            torrentFileName = this.sanitizeMultipartFilename(filenameMatch[1].replace(/['"]/g, ""));
          }
        }

        const arrayBuffer = await torrentResponse.arrayBuffer();
        torrentFileBuffer = Buffer.from(arrayBuffer);

        try {
          const parsed = await parseTorrent(torrentFileBuffer);
          if (parsed?.infoHash) {
            parsedInfoHash = String(parsed.infoHash).toLowerCase();
          }
        } catch {
          // Ignore parsing failures; we can still try to locate it by name/recency.
        }

        downloadersLogger.info(
          { size: torrentFileBuffer.length, filename: torrentFileName, parsedInfoHash },
          "Successfully downloaded torrent file"
        );
      } catch (error) {
        const errorMessage = getErrorMessage(error);
        const errorCause =
          error instanceof Error && "cause" in error
            ? (error.cause as { code?: string; message?: string; errno?: number } | undefined)
            : undefined;

        // Detailed logging to diagnose "fetch failed"
        downloadersLogger.error(
          {
            error: errorMessage,
            cause: errorCause,
            code: errorCause?.code,
            errno: errorCause?.errno,
            url: request.url,
          },
          "Failed to download torrent file"
        );

        let userFriendlyError = errorMessage;
        if (errorMessage === "fetch failed" && errorCause) {
          userFriendlyError += ` (${errorCause.code || errorCause.message || "Unknown cause"})`;

          if (errorCause.code === "ECONNREFUSED") {
            userFriendlyError +=
              " - The indexer refused the connection. Check if Prowlarr/Jackett is running and the port is correct.";
          }
        }

        return {
          success: false,
          message: `Failed to download torrent file: ${userFriendlyError}`,
        };
      }

      // Build multipart form data for uploading torrent file
      const boundary = `----QuestarboundaryFormData${Date.now()}`;

      const bodyParts: Array<string | Buffer> = [];

      // Add torrents file part
      const safeTorrentFileName = this.sanitizeMultipartFilename(torrentFileName);
      bodyParts.push(`--${boundary}\r\n`);
      bodyParts.push(
        `Content-Disposition: form-data; name="torrents"; filename="${safeTorrentFileName}"\r\n`
      );
      bodyParts.push(`Content-Type: application/x-bittorrent\r\n\r\n`);
      bodyParts.push(torrentFileBuffer);
      bodyParts.push(`\r\n`);

      // Add other form parameters
      const fields: Record<string, string> = {};

      if (savepath) {
        fields.savepath = savepath;
      }

      if (category) {
        fields.category = category;
      }

      fields.paused = pausedValue;
      if (pendingFallbackCorrelationTag) {
        fields.tags = pendingFallbackCorrelationTag;
      }

      for (const [key, value] of Object.entries(fields)) {
        bodyParts.push(`--${boundary}\r\n`);
        bodyParts.push(`Content-Disposition: form-data; name="${key}"\r\n\r\n`);
        bodyParts.push(value);
        bodyParts.push(`\r\n`);
      }

      // Final boundary
      bodyParts.push(`--${boundary}--\r\n`);

      // Combine all parts
      const body = Buffer.concat(
        bodyParts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p, "utf-8")))
      );

      downloadersLogger.info(
        {
          filename: torrentFileName,
          fileSize: torrentFileBuffer.length,
          savepath,
          category,
          paused: pausedValue,
          totalBodySize: body.length,
        },
        "Uploading torrent file to qBittorrent"
      );

      const response = await this.makeRequest("POST", "/api/v2/torrents/add", body, {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      });

      const responseText = await response.text();
      downloadersLogger.info(
        {
          responseText,
          responseStatus: response.status,
          responseOk: response.ok,
          responseHeaders: Object.fromEntries(response.headers.entries()),
        },
        "qBittorrent add response"
      );

      // qBittorrent v5.2+ returns JSON (like the URL-add endpoint) from the
      // torrent-file upload endpoint too, instead of the older plain-text
      // "Ok."/"Fails.". Detect and handle both shapes.
      let jsonAddOk: boolean | null = null;
      let jsonAddedHash: string | undefined;
      try {
        const contentType = response.headers.get("content-type") ?? "";
        if (contentType.includes("application/json")) {
          const parsed = JSON.parse(responseText) as {
            added_torrent_ids?: string[];
            failure_count?: number;
            success_count?: number;
          };
          jsonAddedHash = parsed.added_torrent_ids?.[0];
          if ((parsed.success_count ?? 0) >= 1 || (parsed.added_torrent_ids?.length ?? 0) >= 1) {
            jsonAddOk = true;
          } else if ((parsed.failure_count ?? 0) >= 1) {
            jsonAddOk = false;
          }
        }
      } catch {
        // Not JSON — fall through to plain-text checks below
      }

      const uploadOk =
        jsonAddOk === true ||
        (jsonAddOk === null && response.ok && (responseText === "Ok." || responseText === ""));
      const uploadFails = jsonAddOk === false || (jsonAddOk === null && responseText === "Fails.");

      if (uploadOk) {
        // Prefer the hash qBittorrent reported directly, then the hash parsed from
        // the uploaded torrent file, otherwise fall back to hash from URL if present.
        const hash = jsonAddedHash || parsedInfoHash || extractHashFromUrl(request.url);

        if (!hash) {
          const recent = await findRecentlyAddedDownload({
            correlationTag: pendingFallbackCorrelationTag ?? undefined,
          });
          if (recent) {
            downloadersLogger.info(
              { hash: recent.hash, name: recent.name },
              "Found download hash after adding"
            );
            await maybeSetForceStarted(recent.hash);
            if (pendingFallbackCorrelationTag) {
              await removeCorrelationTag(recent.hash, pendingFallbackCorrelationTag);
            }
            if (pendingUrlCorrelationTag) {
              await removeCorrelationTag(recent.hash, pendingUrlCorrelationTag);
            }
            return {
              success: true,
              id: recent.hash,
              message: "Download added successfully",
            };
          }

          downloadersLogger.warn(
            { title: request.title },
            "Could not find matching download after adding"
          );
          return {
            success: true,
            id: request.title || "added",
            message: "Download added but hash could not be verified",
          };
        }

        // For magnet links, we can verify by hash
        // Wait a moment for qBittorrent to register the download
        await new Promise((resolve) => setTimeout(resolve, 500));

        // Verify the download was actually added
        const verifyResponse = await this.makeRequest(
          "GET",
          `/api/v2/torrents/info?hashes=${hash}`
        );
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const downloads = (await verifyResponse.json()) as any[];

        if (downloads && downloads.length > 0) {
          downloadersLogger.info(
            { hash, name: downloads[0].name },
            "Download verified in qBittorrent"
          );

          await maybeSetForceStarted(hash);
          if (pendingFallbackCorrelationTag) {
            await removeCorrelationTag(hash, pendingFallbackCorrelationTag);
          }
          if (pendingUrlCorrelationTag) {
            await removeCorrelationTag(hash, pendingUrlCorrelationTag);
          }

          return {
            success: true,
            id: hash,
            message: "Download added successfully",
          };
        } else {
          downloadersLogger.error({ hash }, "Download not found in qBittorrent after adding");
          return {
            success: false,
            message: "Download was not added to qBittorrent (not found after adding)",
          };
        }
      } else if (uploadFails) {
        downloadersLogger.warn(
          { url: request.url },
          "qBittorrent rejected download (already exists or invalid)"
        );
        // Return success: true for duplicates/failures to prevent fallback mechanism from trying other downloaders
        // "Fails." usually means it's already in the list or invalid metadata
        const duplicateHash = await resolveFallbackDuplicate();
        return {
          success: true,
          ...(duplicateHash ? { id: duplicateHash } : {}),
          message: "Download already exists or invalid download (qBittorrent)",
        };
      } else if (response.status === 409) {
        downloadersLogger.warn(
          { url: request.url },
          "qBittorrent reports torrent already exists (409 Conflict)"
        );
        const duplicateHash = await resolveFallbackDuplicate();
        return {
          success: true,
          ...(duplicateHash ? { id: duplicateHash } : {}),
          message: "Download already exists (qBittorrent)",
        };
      } else {
        downloadersLogger.error({ responseText }, "Unexpected response from qBittorrent");
        return {
          success: false,
          message: `Failed to add download: ${responseText}`,
        };
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      downloadersLogger.error({ error: errorMessage }, "Error adding download to qBittorrent");
      return { success: false, message: `Failed to add download: ${errorMessage}` };
    }
  }

  /**
   * Find a torrent by its correlation tag. Used to resolve the real hash
   * for async adds where the hash wasn't known when the tracking record
   * was created (the correlation tag was used as a temporary downloadHash).
   * Returns the torrent hash, or null if not found.
   */
  async findTorrentByTag(tag: string): Promise<string | null> {
    // Transport/auth/API failures propagate so callers can skip the cycle
    // instead of mistaking a broken lookup for "torrent not visible yet".
    await this.authenticate();
    const response = await this.makeRequest(
      "GET",
      `/api/v2/torrents/info?tag=${encodeURIComponent(tag)}`
    );
    const torrents = (await response.json()) as QBittorrentTorrent[];
    // Never guess from the first entry: an older qBittorrent returns every torrent here.
    const { match } = findTaggedTorrent(torrents ?? [], tag);
    if (match?.hash) {
      downloadersLogger.info(
        { tag, hash: match.hash, name: match.name },
        "Resolved async qBittorrent add: correlation tag → hash"
      );
      return match.hash;
    }
    // Successful lookup with no matching torrent: the add hasn't landed yet.
    return null;
  }

  async getDownloadStatus(
    id: string,
    options?: { throwOnError?: boolean }
  ): Promise<DownloadStatus | null> {
    try {
      await this.authenticate();

      const response = await this.makeRequest(
        "GET",
        `/api/v2/torrents/info?hashes=${encodeURIComponent(id)}`
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const downloads = (await response.json()) as any[];

      if (downloads && downloads.length > 0) {
        return this.mapQBittorrentStatus(downloads[0]);
      }

      return null;
    } catch (error) {
      downloadersLogger.error({ error, id }, "Error getting download status");
      if (options?.throwOnError) throw error;
      return null;
    }
  }

  async getDownloadDetails(id: string): Promise<DownloadDetails | null> {
    try {
      await this.authenticate();

      // Get torrent info
      const response = await this.makeRequest(
        "GET",
        `/api/v2/torrents/info?hashes=${encodeURIComponent(id)}`
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const downloads = (await response.json()) as any[];

      if (!downloads || downloads.length === 0) {
        downloadersLogger.warn({ id }, "Download not found in qBittorrent");
        return null;
      }

      const torrent = downloads[0];

      // Get torrent properties for additional details
      const propsResponse = await this.makeRequest(
        "GET",
        `/api/v2/torrents/properties?hash=${encodeURIComponent(id)}`
      );
      const props = await propsResponse.json();

      // Get torrent files
      const filesResponse = await this.makeRequest(
        "GET",
        `/api/v2/torrents/files?hash=${encodeURIComponent(id)}`
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const filesData = (await filesResponse.json()) as any[];

      // Get torrent trackers
      const trackersResponse = await this.makeRequest(
        "GET",
        `/api/v2/torrents/trackers?hash=${encodeURIComponent(id)}`
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const trackersData = (await trackersResponse.json()) as any[];

      // Map base status
      const baseStatus = this.mapQBittorrentStatus(torrent);

      // Map files
      const files: DownloadFile[] = filesData.map((file) => {
        let priority: DownloadFile["priority"];
        switch (file.priority) {
          case 0:
            priority = "off";
            break;
          case 6:
          case 7:
            priority = "high";
            break;
          case 1:
          default:
            priority = "normal";
            break;
        }

        return {
          name: file.name,
          size: file.size,
          progress: Math.round(file.progress * 100),
          priority,
          wanted: file.priority > 0,
        };
      });

      // Map trackers
      const trackers: DownloadTracker[] = trackersData
        .filter(
          (t) =>
            t.url && t.url !== "** [DHT] **" && t.url !== "** [PeX] **" && t.url !== "** [LSD] **"
        )
        .map((tracker) => {
          let status: DownloadTracker["status"] = "inactive";
          if (tracker.status === 2) {
            status = "working";
          } else if (tracker.status === 3 || tracker.status === 4) {
            status = "error";
          } else if (tracker.status === 1) {
            status = "updating";
          }

          return {
            url: tracker.url,
            tier: tracker.tier,
            status,
            seeders: tracker.num_seeds >= 0 ? tracker.num_seeds : undefined,
            leechers: tracker.num_leeches >= 0 ? tracker.num_leeches : undefined,
            error: tracker.msg ? tracker.msg : undefined,
          };
        });

      return {
        ...baseStatus,
        hash: torrent.hash,
        downloadDir: torrent.save_path,
        addedDate:
          props.addition_date > 0 ? new Date(props.addition_date * 1000).toISOString() : undefined,
        completedDate:
          props.completion_date > 0
            ? new Date(props.completion_date * 1000).toISOString()
            : undefined,
        files,
        filesSupport: "supported",
        trackers,
        totalPeers: props.peers_total || torrent.num_complete + torrent.num_incomplete,
        connectedPeers: props.peers || torrent.num_seeds + torrent.num_leechs,
      };
    } catch (error) {
      downloadersLogger.error({ error, id }, "Error getting download details from qBittorrent");
      return null;
    }
  }

  async getAllDownloads(options?: { throwOnError?: boolean }): Promise<DownloadStatus[]> {
    try {
      await this.authenticate();

      const response = await this.makeRequest("GET", "/api/v2/torrents/info");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const downloads = (await response.json()) as any[];

      if (downloads) {
        return downloads.map((torrent: QBittorrentTorrent) => this.mapQBittorrentStatus(torrent));
      }

      return [];
    } catch (error) {
      downloadersLogger.error({ error }, "Error getting all downloads");
      if (options?.throwOnError) throw error;
      return [];
    }
  }

  /**
   * Sends a start/stop request to the endpoint that matches the server's API generation.
   *
   * qBittorrent 5.0 (WebAPI 2.11) renamed `torrents/pause` and `torrents/resume` to
   * `torrents/stop` and `torrents/start`; the old paths now answer 404 "Endpoint does not
   * exist". Questarr supports the 4.x API family too, so try the modern path first, fall
   * back to the legacy one only on a 404, and remember the answer per downloader (see
   * `torrentActionGenerationByDownloader`) rather than per client instance, which the
   * downloader manager throws away after every call.
   */
  private async setTorrentAction(kind: "pause" | "resume", id: string): Promise<void> {
    const formData = new URLSearchParams();
    formData.append("hashes", id);
    const headers = { "Content-Type": "application/x-www-form-urlencoded" };
    const modernEndpoint = kind === "pause" ? "stop" : "start";

    const send = (endpoint: string) =>
      this.makeRequest("POST", `/api/v2/torrents/${endpoint}`, formData.toString(), headers);

    const cacheKey = `${this.downloader.id}|${this.getBaseUrl()}`;
    const attempts: Array<{ generation: TorrentActionGeneration; endpoint: string }> =
      torrentActionGenerationByDownloader.get(cacheKey) === "legacy"
        ? [
            { generation: "legacy", endpoint: kind },
            { generation: "modern", endpoint: modernEndpoint },
          ]
        : [
            { generation: "modern", endpoint: modernEndpoint },
            { generation: "legacy", endpoint: kind },
          ];

    let lastError: unknown;
    for (const attempt of attempts) {
      try {
        await send(attempt.endpoint);
        torrentActionGenerationByDownloader.set(cacheKey, attempt.generation);
        return;
      } catch (error) {
        // Only a missing endpoint means "the other generation"; anything else is a real
        // failure. Re-probing both ways also covers a server upgraded under a running app.
        if (!isMissingEndpointError(error)) throw error;
        lastError = error;
      }
    }
    throw lastError;
  }

  async pauseDownload(id: string): Promise<{ success: boolean; message: string }> {
    return runDownloaderAction("pause", async () => {
      await this.authenticate();
      await this.setTorrentAction("pause", id);
    });
  }

  async resumeDownload(id: string): Promise<{ success: boolean; message: string }> {
    return runDownloaderAction("resume", async () => {
      await this.authenticate();
      await this.setTorrentAction("resume", id);
    });
  }

  async removeDownload(
    id: string,
    deleteFiles = false
  ): Promise<{ success: boolean; message: string }> {
    return runDownloaderAction("remove", async () => {
      await this.authenticate();

      const formData = new URLSearchParams();
      formData.append("hashes", id);
      formData.append("deleteFiles", deleteFiles.toString());

      await this.makeRequest("POST", "/api/v2/torrents/delete", formData.toString(), {
        "Content-Type": "application/x-www-form-urlencoded",
      });
    });
  }

  async getFreeSpace(): Promise<number> {
    try {
      await this.authenticate();

      const coerceBytes = (value: unknown): number | null => {
        if (value == null) return null;
        const bytes = typeof value === "number" ? value : Number(value);
        if (!Number.isFinite(bytes) || bytes < 0) return null;
        return bytes;
      };

      // Get main preferences to find the default save path.
      // Note: qBittorrent's free space reporting is version-dependent; prefer endpoints designed for disk space.
      let savePath: string | undefined;
      try {
        const prefResponse = await this.makeRequest("GET", "/api/v2/app/preferences");
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const prefs = (await prefResponse.json()) as any;
        if (typeof prefs?.save_path === "string") {
          savePath = prefs.save_path;
        }
      } catch (error) {
        downloadersLogger.debug({ error }, "qBittorrent: failed to read preferences for save_path");
      }

      // 1) Newer qBittorrent versions: /api/v2/app/free_space?path=...
      if (savePath) {
        try {
          const freeSpaceResponse = await this.makeRequest(
            "GET",
            `/api/v2/app/free_space?path=${encodeURIComponent(savePath)}`
          );
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const json = (await freeSpaceResponse.json()) as any;
          const bytes = coerceBytes(json?.free_space_on_disk);

          downloadersLogger.debug(
            { savePath, bytes, keys: Object.keys(json ?? {}) },
            "qBittorrent free space (app/free_space)"
          );

          if (bytes !== null) {
            return bytes;
          }
        } catch (error) {
          // If this endpoint isn't supported, fall back.
          downloadersLogger.debug({ error, savePath }, "qBittorrent: app/free_space failed");
        }
      }

      // 2) Common endpoint: /api/v2/sync/maindata?rid=0 -> server_state.free_space_on_disk
      try {
        const maindataResponse = await this.makeRequest("GET", "/api/v2/sync/maindata?rid=0");
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const maindata = (await maindataResponse.json()) as any;
        const bytes = coerceBytes(maindata?.server_state?.free_space_on_disk);

        downloadersLogger.debug(
          {
            savePath,
            bytes,
            serverStateKeys: Object.keys(maindata?.server_state ?? {}),
          },
          "qBittorrent free space (sync/maindata)"
        );

        if (bytes !== null) {
          return bytes;
        }
      } catch (error) {
        downloadersLogger.debug({ error }, "qBittorrent: sync/maindata failed");
      }

      // 3) Last resort: some versions include it on /api/v2/transfer/info
      try {
        const transferResponse = await this.makeRequest("GET", "/api/v2/transfer/info");
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const transferInfo = (await transferResponse.json()) as any;
        const bytes = coerceBytes(transferInfo?.free_space_on_disk);

        downloadersLogger.debug(
          {
            savePath,
            bytes,
            transferInfoKeys: Object.keys(transferInfo ?? {}),
          },
          "qBittorrent free space (transfer/info fallback)"
        );

        if (bytes !== null) {
          return bytes;
        }
      } catch (error) {
        downloadersLogger.debug({ error }, "qBittorrent: transfer/info failed");
      }

      return 0;
    } catch (error) {
      downloadersLogger.error({ error }, "Error getting free space from qBittorrent");
      return 0;
    }
  }

  private mapQBittorrentStatus(torrent: QBittorrentTorrent): DownloadStatus {
    // qBittorrent state values:
    // uploading, stalledUP, checkingUP, pausedUP, queuedUP, forcedUP - seeding states
    // downloading, stalledDL, checkingDL, pausedDL, queuedDL, forcedDL - downloading states
    // allocating, metaDL, checkingResumeData - downloading states
    // error, missingFiles, unknown - error states
    let status: DownloadStatus["status"];

    switch (torrent.state) {
      case "uploading":
      case "stalledUP":
      case "checkingUP":
      case "forcedUP":
      case "queuedUP":
        status = "seeding";
        break;
      case "pausedUP":
      case "stoppedUP": // Stopped after completing
        status = "completed";
        break;
      case "downloading":
      case "stalledDL":
      case "checkingDL":
      case "forcedDL":
      case "queuedDL":
      case "allocating":
      case "metaDL":
      case "forcedMetaDL":
      case "checkingResumeData":
        status = "downloading";
        break;
      case "moving":
        // Files are being relocated: a post-processing phase, not finished until the move ends.
        // "unpacking" is excluded from the completion check even at 100% progress.
        status = "unpacking";
        break;
      case "pausedDL":
      case "stoppedDL": // qBittorrent v5+ equivalent of pausedDL
        status = "paused";
        break;
      case "error":
      case "missingFiles":
        status = "error";
        break;
      case "unknown":
      default:
        // Unknown state - log it and treat as paused to avoid false errors
        if (torrent.state !== "unknown") {
          downloadersLogger.warn(
            { state: torrent.state, hash: torrent.hash, name: torrent.name },
            "Unknown qBittorrent state encountered"
          );
        }
        status = "paused";
        break;
    }

    // Check if completed based on progress
    if (torrent.progress === 1) {
      if (status === "downloading") {
        status = "seeding"; // It's done downloading, so it must be seeding or completed
      } else if (status === "paused") {
        status = "completed";
      }
    }

    const swarmSeeders = normalizePeerCount(torrent.num_complete);
    const swarmLeechers = normalizePeerCount(torrent.num_incomplete);
    const connectedSeeders = normalizePeerCount(torrent.num_seeds);
    const connectedLeechers = normalizePeerCount(torrent.num_leechs);

    return {
      id: torrent.hash,
      name: torrent.name,
      status,
      progress: Math.round(torrent.progress * 100),
      downloadSpeed: torrent.dlspeed,
      uploadSpeed: torrent.upspeed,
      eta:
        torrent.eta > 0 && torrent.eta < QBittorrentClient.MAX_VALID_ETA_SECONDS
          ? torrent.eta
          : undefined,
      size: torrent.size,
      downloaded: torrent.downloaded,
      // Prefer swarm totals from tracker; fallback to connected peers when unavailable.
      seeders: swarmSeeders ?? connectedSeeders,
      leechers: swarmLeechers ?? connectedLeechers,
      ratio: torrent.ratio,
      error: torrent.state === "error" ? "Torrent error" : undefined,
      category: torrent.category,
    };
  }

  private sanitizeMultipartFilename(filename: string): string {
    const normalized = filename.replace(/[\r\n]/g, " ");

    const cleaned = Array.from(normalized)
      .filter((char) => {
        const code = char.codePointAt(0);
        return code !== undefined && code >= 0x20 && code !== 0x7f;
      })
      .join("")
      .replace(/["\\]/g, "_")
      .trim();

    return cleaned.length > 0 ? cleaned : "torrent.torrent";
  }

  private async getAppVersion(): Promise<string> {
    const response = await this.makeRequest("GET", "/api/v2/app/version");
    return (await response.text()).trim();
  }

  /**
   * Authenticates with qBittorrent and stores its session cookie when one is returned.
   *
   * @param force - Whether to authenticate again when a session cookie already exists.
   * @throws If the transport policy forbids the configured credentials, or the login
   * request itself fails.
   */
  private async authenticate(force = false): Promise<void> {
    if (this.cookie && !force) {
      return; // Already authenticated
    }

    if (!this.downloader.username || !this.downloader.password) {
      // Try without authentication
      this.cookie = null;
      return;
    }

    const url = this.getBaseUrl() + "/api/v2/auth/login";

    assertCredentialsAllowed(this.downloader, url, "qBittorrent");

    downloadersLogger.debug(
      { url, username: this.downloader.username, force },
      "Attempting qBittorrent authentication"
    );

    const formData = new URLSearchParams();
    formData.append("username", this.downloader.username);
    formData.append("password", this.downloader.password);

    try {
      const response = await safeFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "Questarr/1.0",
        },
        body: formData.toString(),
        signal: AbortSignal.timeout(30000),
        // The login request body carries the plaintext password -- once the guard above
        // has permitted an HTTPS connection, don't let a redirect downgrade it mid-flight.
        requireHttps: isHttpsUrl(url),
      });
      await logDownloaderDebugResponse("qBittorrent", "POST", url, response);

      if (!response.ok) {
        const errorText = await response.text().catch(() => "No error details available");
        throw new Error(
          `Authentication failed: ${response.status} ${response.statusText} - ${errorText}`
        );
      }

      const responseText = await response.text();
      downloadersLogger.debug({ responseText }, "qBittorrent auth response");

      if (responseText && responseText !== "Ok." && responseText !== "") {
        throw new Error(`Authentication failed: ${responseText}`);
      }

      const sessionCookie = extractSessionCookie(response);

      if (sessionCookie) {
        this.cookie = sessionCookie;
        downloadersLogger.debug(
          { cookieLength: this.cookie.length },
          "qBittorrent authentication successful with cookie"
        );
      } else {
        downloadersLogger.warn(
          "qBittorrent authentication returned Ok but no SID-compatible cookie found"
        );
        // Some qBittorrent configs don't require cookies, so this might be okay
        this.cookie = null;
      }
    } catch (error) {
      downloadersLogger.error(
        {
          error: error instanceof Error ? { message: error.message, cause: error.cause } : error,
          url,
        },
        "qBittorrent authentication error"
      );
      this.cookie = null;
      throw error;
    }
  }

  private getBaseUrl(): string {
    // Build the complete URL with protocol, host, and port
    let baseUrl = this.downloader.url;

    // Add protocol if not present
    if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
      const protocol = this.downloader.useSsl ? "https://" : "http://";
      baseUrl = protocol + baseUrl;
    }

    // Parse URL to handle port correctly
    let urlObj: URL;
    try {
      urlObj = new URL(baseUrl);
    } catch {
      // Fallback for invalid URLs
      urlObj = new URL(`http://${baseUrl}`);
    }

    // Add/Update port if specified
    if (this.downloader.port) {
      urlObj.port = this.downloader.port.toString();
    }

    // Add urlPath if present
    if (this.downloader.urlPath) {
      let path = this.downloader.urlPath;
      if (!path.startsWith("/")) path = `/${path}`;
      if (path.endsWith("/")) path = path.slice(0, -1);
      urlObj.pathname = `${urlObj.pathname.replace(/\/$/, "")}${path}`;
    }

    // Remove trailing slash
    let url = urlObj.toString();
    if (url.endsWith("/")) {
      url = url.slice(0, -1);
    }

    return url;
  }

  private async makeRequest(
    method: string,
    path: string,
    body?: string | Buffer,
    additionalHeaders?: Record<string, string>
  ): Promise<Response> {
    const url = this.getBaseUrl() + path;

    const requestBody = toRequestBody(method, body);

    const headers: Record<string, string> = {
      "User-Agent": "Questarr/1.0",
      ...additionalHeaders,
    };

    if (this.cookie) {
      headers["Cookie"] = this.cookie;
    }

    downloadersLogger.debug(
      {
        method,
        path,
        hasCookie: !!this.cookie,
        hasAuth: !!(this.downloader.username && this.downloader.password),
      },
      "Making qBittorrent request"
    );

    // Once authenticated, every request replays the session cookie -- require the
    // resolved URL to stay HTTPS through any redirect whenever it started out HTTPS.
    let response = await sendRequest(method, url, headers, requestBody);

    if (response.status === 403 || response.status === 401) {
      // Session expired or unauthorized, re-authenticate
      downloadersLogger.debug({ status: response.status, path }, "Got 403/401, re-authenticating");
      this.cookie = null;
      await this.authenticate(true);

      // Retry with new cookie
      const retryHeaders = { ...headers };
      if (this.cookie) {
        retryHeaders["Cookie"] = this.cookie;
      }

      response = await sendRequest(method, url, retryHeaders, requestBody);

      if (!response.ok && response.status !== 409) {
        const errorText = await response.text().catch(() => "No error details available");
        downloadersLogger.error(
          { status: response.status, statusText: response.statusText, errorText, path },
          "qBittorrent request failed after re-authentication"
        );
        throw new Error(`HTTP ${response.status}: ${response.statusText} - ${errorText}`);
      }
    }

    if (!response.ok && response.status !== 409) {
      const errorText = await response.text().catch(() => "No error details available");
      throw new Error(`HTTP ${response.status}: ${response.statusText} - ${errorText}`);
    }

    return response;
  }
}

function toRequestBody(method: string, body?: string | Buffer): BodyInit | undefined {
  if (method === "GET" || body === undefined) return undefined;
  return typeof body === "string" ? body : new Uint8Array(body);
}

async function sendRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  requestBody: BodyInit | undefined
): Promise<Response> {
  const response = await safeFetch(url, {
    method,
    headers,
    ...(requestBody !== undefined ? { body: requestBody } : {}),
    signal: AbortSignal.timeout(30000),
    requireHttps: isHttpsUrl(url),
  });
  await logDownloaderDebugResponse("qBittorrent", method, url, response);
  return response;
}
