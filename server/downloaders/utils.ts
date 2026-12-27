import { downloadersLogger } from "../logger.js";
import { isSafeUrl, safeFetch } from "../ssrf.js";
import { isDownloaderDebugLoggingEnabled } from "./debug-logging.js";
import type { Downloader, DownloadFile } from "@shared/schema.js";
import type { DownloaderActionResult } from "./types.js";

export const DOWNLOAD_CLIENT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36";

/** Normalizes an unknown thrown value into the message shown to the user. */
export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

/**
 * Runs a downloader control action and normalizes its outcome into the
 * `{ success, message }` shape every client returns. Each client's pause,
 * resume, and remove methods share the exact same try/catch + message
 * formatting, so it lives here once instead of being copied (and drifting)
 * across the torrent clients.
 */
export async function runDownloaderAction(
  action: "pause" | "resume" | "remove",
  run: () => Promise<unknown>
): Promise<DownloaderActionResult> {
  try {
    await run();
    return { success: true, message: `Download ${action}d successfully` };
  } catch (error) {
    return { success: false, message: `Failed to ${action} download: ${getErrorMessage(error)}` };
  }
}

/** Returns whether a URL's scheme is literally `https:`. Any parse failure is treated as not HTTPS. */
export function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Returns whether the downloader's transport policy permits credentials, based on the
 * *actual scheme of the resolved request URL* -- not the downloader's `useSsl` config
 * flag in isolation. A downloader can be configured `useSsl: true` while its `url`
 * field still literally starts with `http://` (each client's base-URL builder keeps
 * whatever scheme is literally present), which would leak credentials in cleartext if
 * only the flag were trusted. HTTPS requests are permitted by default; anything else
 * requires the explicit insecure-LAN opt-in.
 */
export function downloaderAllowsCredentials(
  downloader: Pick<Downloader, "allowInsecureLan">,
  resolvedUrl: string
): boolean {
  return isHttpsUrl(resolvedUrl) || downloader.allowInsecureLan === true;
}

/**
 * Throws when the downloader's transport policy forbids sending credentials --
 * every client's guard before it puts a password, API key, or Basic Auth header
 * on the wire needs the exact same check and refusal message, so it lives here
 * once instead of being hand-copied (and drifting) across each client.
 *
 * @param resolvedUrl - The actual URL the credential-bearing request will be sent
 * to, exactly as built by the client's base-URL/request-URL builder. The decision
 * is based on this URL's real scheme, not the downloader's `useSsl` flag.
 * @param clientName - Downloader display name, e.g. "qBittorrent", used in the error.
 * @param credentialKind - What's being withheld, e.g. "password" or "API key".
 */
export function assertCredentialsAllowed(
  downloader: Pick<Downloader, "allowInsecureLan">,
  resolvedUrl: string,
  clientName: string,
  credentialKind = "credentials"
): void {
  if (downloaderAllowsCredentials(downloader, resolvedUrl)) return;
  throw new Error(
    `${clientName}: refusing to send ${credentialKind} over unencrypted HTTP. ` +
      "Enable SSL on the downloader or turn on 'Allow insecure LAN' to acknowledge the risk."
  );
}

/** Builds an HTTP Basic `Authorization` header value from a username and password. */
export function buildBasicAuthHeader(username: string, password: string): string {
  const credentials = Buffer.from(`${username}:${password}`, "utf-8").toString("base64");
  return `Basic ${credentials}`;
}

// Prowlarr (and some Newznab/Torznab indexers) wrap external download URLs in a proxy
// URL whose `link` query parameter is a standard base64 value that can contain `+`.
// ASP.NET Core (Prowlarr's backend) decodes `+` as space in query strings, corrupting
// the base64 and producing "Invalid link" errors. Re-encode `+` as `%2B` in the `link`
// parameter only — other parameters may legitimately use `+` to represent a space
// (e.g. `file=my+game.torrent`), and converting those would break the 400-retry path.
export function fixNzbUrlEncoding(rawUrl: string): string {
  const qIdx = rawUrl.indexOf("?");
  if (qIdx === -1) return rawUrl;
  const base = rawUrl.slice(0, qIdx + 1);
  const fixedQuery = rawUrl
    .slice(qIdx + 1)
    .split("&")
    .map((part) => {
      const eq = part.indexOf("=");
      if (eq === -1) return part;
      if (part.slice(0, eq) !== "link") return part;
      return part.slice(0, eq + 1) + part.slice(eq + 1).replace(/\+/g, "%2B");
    })
    .join("&");
  return base + fixedQuery;
}

/**
 * Extract torrent info hash from a magnet URI.
 * Standardizes to lowercase as per BitTorrent specification (case-insensitive hex encoding).
 *
 * @param url - The magnet URI or torrent URL
 * @returns The info hash in lowercase, or null if not found
 */
export function extractHashFromUrl(url: string): string | null {
  // Extract hash from magnet link - supports both hex (40 chars) and base32 (32 chars) formats
  const magnetMatch = url.match(/xt=urn:btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  if (magnetMatch?.[1]) {
    return magnetMatch[1].toLowerCase();
  }
  return null;
}

const MAGNET_FETCH_HEADERS = {
  "User-Agent": DOWNLOAD_CLIENT_USER_AGENT,
  Accept: "application/x-bittorrent, */*",
};

async function fetchSafeForMagnetDetection(targetUrl: string): Promise<Response> {
  if (!(await isSafeUrl(targetUrl))) {
    throw new Error(`Unsafe URL blocked: ${targetUrl}`);
  }
  return safeFetch(targetUrl, {
    method: "GET",
    headers: MAGNET_FETCH_HEADERS,
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  });
}

/**
 * Some indexers encode spaces as `+`: retries once with `%20` after a 400.
 * Returns the original response when no retry applies or the URL cannot be parsed.
 */
async function retryWithEncodedSpaces(currentUrl: string, response: Response): Promise<Response> {
  if (response.ok || response.status !== 400 || !currentUrl.includes("+")) return response;
  try {
    const urlObj = new URL(currentUrl);
    const originalSearch = urlObj.search;
    const fixedSearch = originalSearch.replace(/\+/g, "%20");
    if (fixedSearch === originalSearch) return response;
    urlObj.search = fixedSearch;
    const fixedUrl = urlObj.toString();
    downloadersLogger.warn(
      { original: currentUrl, fixed: fixedUrl },
      "Retrying download with %20 instead of + in query string"
    );
    return await fetchSafeForMagnetDetection(fixedUrl);
  } catch (parseError) {
    downloadersLogger.warn(
      { url: currentUrl, error: parseError },
      "Failed to parse URL when attempting '+' to '%20' retry"
    );
    return response;
  }
}

/**
 * Fetches a URL while manually following redirects to detect magnet link redirects.
 * Standard fetch follows HTTP redirects automatically but silently fails when the chain
 * includes a protocol change (HTTP → magnet:), losing the magnet URI.
 * This helper intercepts each redirect and returns the magnet link if detected.
 */
export async function fetchWithMagnetDetection(
  url: string,
  maxRedirects = 5
): Promise<{ response?: Response; magnetLink?: string }> {
  // Fix Prowlarr/indexer URL encoding: `+` in base64 `link` query params must be
  // re-encoded as `%2B` so ASP.NET Core (Prowlarr backend) decodes them correctly.
  let currentUrl = fixNzbUrlEncoding(url);
  let redirects = 0;

  while (redirects < maxRedirects) {
    const initial = await fetchSafeForMagnetDetection(currentUrl);
    const response = await retryWithEncodedSpaces(currentUrl, initial);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        return { response };
      }

      downloadersLogger.debug(
        { currentUrl, location, status: response.status },
        "Download URL returned redirect"
      );

      if (location.startsWith("magnet:")) {
        downloadersLogger.info("Download URL redirected to a magnet link");
        return { magnetLink: location };
      }

      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch (error) {
        downloadersLogger.warn({ location, error }, "Failed to parse redirect URL");
        return { response };
      }

      redirects++;
      continue;
    }

    return { response };
  }

  throw new Error(`Too many redirects (max ${maxRedirects})`);
}

/**
 * Resolves the path segment (relative to a download's downloadDir) that
 * actually holds its content on disk.
 *
 * Torrent clients only create a subfolder named after the torrent for
 * multi-file torrents. A single-file torrent (with "original" content
 * layout) is saved directly in downloadDir under its own filename, which
 * can differ from the torrent's display name — using the torrent name in
 * that case points at a subfolder that never existed.
 *
 * The same mismatch happens for multi-file torrents: the display name (e.g. a
 * magnet's `dn`, "Game (v1.2 + DLC) [FitGirl Repack]") can differ from the
 * root folder written to disk ("Game [FitGirl Repack]"). When every file
 * shares one top-level folder, that folder is the real content directory.
 * (rTorrent's multi-file paths are relative to the content folder instead; it
 * reports that folder as `contentPath`, see resolveRemoteImportPath().)
 */
export function resolveDownloadRelativePath(details: {
  name: string;
  files?: DownloadFile[];
}): string {
  const files = details.files ?? [];
  if (files.length === 1 && files[0]?.name) {
    return files[0].name;
  }

  if (files.length > 1) {
    const root = commonTopLevelFolder(files.map((file) => file.name));
    if (root) return root;
  }

  return details.name;
}

/** Returns the top-level folder shared by every path, or undefined if there is none. */
function commonTopLevelFolder(paths: string[]): string | undefined {
  let root: string | undefined;
  for (const path of paths) {
    const segments = path.replace(/^[\\/]+/, "").split(/[\\/]/);
    // A file sitting directly at the torrent root means there's no shared folder.
    if (segments.length < 2 || !segments[0]) return undefined;
    if (root === undefined) root = segments[0];
    else if (root !== segments[0]) return undefined;
  }
  return root;
}

// Query params that commonly carry a secret (API keys, session tokens, passwords),
// masked before a URL is written to the debug log.
const SENSITIVE_URL_PARAMS = new Set([
  "apikey",
  "api_key",
  "token",
  "password",
  "passwd",
  "pass",
  "auth",
  "secret",
  "sid",
  "_sid",
]);

/** Masks known secret-bearing query parameters in a URL before logging it. */
export function redactSensitiveUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    for (const key of url.searchParams.keys()) {
      if (SENSITIVE_URL_PARAMS.has(key.toLowerCase())) {
        url.searchParams.set(key, "***");
      }
    }
    return url.toString();
  } catch {
    return rawUrl;
  }
}

// Cap how much of a response body gets read (in bytes) for the debug log so a
// large download-client response (or an unexpectedly binary one) can't blow
// up the log file or memory - the cloned stream is read only up to this limit
// and then cancelled, so the rest of the body is never buffered.
const MAX_DEBUG_BODY_LENGTH = 10_000;

// Response headers that can carry a reusable credential (e.g. a session
// cookie or token), redacted before a response is written to the debug log.
// Transmission returns its session ID in this header (see transmission.ts),
// which callers then replay on every later request.
const SENSITIVE_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "set-cookie2",
  "authorization",
  "x-transmission-session-id",
]);

/** Masks known credential-bearing response headers before logging them. */
function redactSensitiveHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of headers.entries()) {
    result[key] = SENSITIVE_RESPONSE_HEADERS.has(key.toLowerCase()) ? "***" : value;
  }
  return result;
}

// JSON field names that commonly carry a reusable credential in a downloader's
// response body (e.g. Synology's login response includes a `sid` that's
// persisted and replayed as `_sid` on later requests - see synology.ts).
// Matched against `"name": "value"` pairs in the raw response text rather
// than via a full JSON.parse, so redaction still applies to a body that was
// truncated mid-object.
const SENSITIVE_BODY_FIELD_PATTERN =
  /("(?:sid|_sid|token|api_?key|password|passwd|secret|auth)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi;

/** Masks known credential-bearing JSON fields in a response body before logging it. */
function redactSensitiveBody(bodyText: string): string {
  return bodyText.replace(SENSITIVE_BODY_FIELD_PATTERN, '$1"***"');
}

/**
 * Reads a cloned response body, keeping only the first `MAX_DEBUG_BODY_LENGTH`
 * bytes in memory. Stops pulling from the stream as soon as the cap is hit -
 * rather than draining it to completion - so a response that never ends (or
 * is just very large) can't block the request or grow memory unbounded.
 * `cancel()` is fired without awaiting it: cancelling one branch of a
 * `response.clone()`'d stream can hang indefinitely on some fetch
 * implementations if you wait on it, but an unawaited cancel is safe and
 * still lets the original branch keep flowing to the caller.
 */
async function readTruncatedBody(
  response: Response
): Promise<{ text: string; truncated: boolean }> {
  const body = response.body;
  if (!body) {
    return { text: await response.text(), truncated: false };
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytesRead = 0;
  let truncated = false;

  try {
    while (bytesRead < MAX_DEBUG_BODY_LENGTH) {
      const { done, value } = await reader.read();
      if (done) break;

      const remaining = MAX_DEBUG_BODY_LENGTH - bytesRead;
      if (value.byteLength > remaining) {
        text += decoder.decode(value.slice(0, remaining), { stream: true });
        bytesRead += remaining;
        truncated = true;
      } else {
        text += decoder.decode(value, { stream: true });
        bytesRead += value.byteLength;
      }
    }

    if (bytesRead >= MAX_DEBUG_BODY_LENGTH) {
      // The stream may still have more data we're choosing not to read -
      // don't wait on cancellation, just stop pulling.
      truncated = true;
      void reader.cancel().catch(() => {});
    }
  } finally {
    reader.releaseLock();
  }

  text += decoder.decode();
  return { text, truncated };
}

/**
 * Logs the response of a downloader API call at `debug` level, gated behind
 * the "downloaders.debugLogging" setting. No-op (and no extra work, including
 * cloning the response) when the setting is off.
 *
 * Clones the response before reading it, so callers can still consume the
 * original response body (`.text()`/`.json()`) as usual afterwards. The body
 * is read up to a fixed byte cap and the rest of the stream is cancelled
 * rather than buffered, so a large or unbounded response can't blow up
 * memory or the log file.
 */
export async function logDownloaderDebugResponse(
  client: string,
  method: string,
  url: string,
  response: Response
): Promise<void> {
  if (!isDownloaderDebugLoggingEnabled()) return;

  try {
    const { text: bodyText, truncated } = await readTruncatedBody(response.clone());
    downloadersLogger.debug(
      {
        client,
        method,
        url: redactSensitiveUrl(url),
        responseStatus: response.status,
        responseHeaders: redactSensitiveHeaders(response.headers),
        responseBody: truncated
          ? `${redactSensitiveBody(bodyText)}... [truncated]`
          : redactSensitiveBody(bodyText),
      },
      "Downloader debug: full response"
    );
  } catch (error) {
    downloadersLogger.warn(
      { error, client, url: redactSensitiveUrl(url) },
      "Failed to log downloader debug response"
    );
  }
}

/**
 * Joins a download's directory with its resolved relative path, without
 * duplicating a segment that's already present.
 *
 * Usenet clients (NZBGet, SABnzbd) don't expose per-file details, so
 * resolveDownloadRelativePath() always falls back to the release name — but
 * for those clients `downloadDir` already IS the final content directory
 * (its own name is the release name), unlike torrent clients where it's a
 * genuine parent. Naively appending the relative path in that case produces
 * a nonexistent nested path like ".../Release Name/Release Name".
 */
// Trims trailing path separators with a plain character scan instead of a
// `[\\/]+$`-style regex, which SonarCloud flags as having super-linear
// worst-case backtracking on inputs that don't end in a separator.
export function stripTrailingPathSeparators(value: string): string {
  let end = value.length;
  while (end > 0 && (value[end - 1] === "\\" || value[end - 1] === "/")) {
    end--;
  }
  return value.slice(0, end);
}

/**
 * Resolves the remote path to import a download from: the client-reported
 * content root when there is one, otherwise downloadDir joined with the
 * resolved relative path.
 */
export function resolveRemoteImportPath(details: {
  name: string;
  files?: DownloadFile[];
  downloadDir: string;
  contentPath?: string | undefined;
}): string {
  if (details.contentPath) return details.contentPath;
  const files = details.files ?? [];
  const sharedRoot =
    files.length > 1 ? commonTopLevelFolder(files.map((file) => file.name)) : undefined;
  if (sharedRoot) {
    // The root comes from the client's own file paths, so downloadDir is its parent:
    // append it even when downloadDir happens to end with the same name.
    return `${stripTrailingPathSeparators(details.downloadDir)}/${sharedRoot}`;
  }
  return buildRemoteImportPath(details.downloadDir, resolveDownloadRelativePath(details));
}

export function buildRemoteImportPath(downloadDir: string, relativePath: string): string {
  const normalizedDir = stripTrailingPathSeparators(downloadDir);
  const normalizedRelative = relativePath.replace(/^[\\/]+/, "");
  const lastSegment = normalizedDir.split(/[\\/]/).pop()?.toLowerCase();
  if (lastSegment && lastSegment === normalizedRelative.toLowerCase()) {
    return normalizedDir;
  }
  return `${normalizedDir}/${normalizedRelative}`;
}

// Shared no-op for downloaders that don't support tag-based torrent lookup.
export async function findTorrentByTagNull(_tag: string): Promise<string | null> {
  return null;
}

/** Escapes the five XML special characters for use in XML-RPC / XML bodies. */
export function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Returns a peer/seeder count only when it is a finite, non-negative number. */
export function normalizePeerCount(count: number | undefined): number | undefined {
  return typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : undefined;
}

/**
 * Collapses per-tracker swarm counts into the highest seeder and leecher count reported
 * by any single tracker (trackers report overlapping swarms, so summing would overcount).
 */
export function maxTrackerSwarmCounts(
  trackers: ReadonlyArray<{ seeders?: number | undefined; leechers?: number | undefined }>
): { seeders?: number | undefined; leechers?: number | undefined } {
  let seeders: number | undefined;
  let leechers: number | undefined;

  for (const tracker of trackers) {
    const trackerSeeders = normalizePeerCount(tracker.seeders);
    const trackerLeechers = normalizePeerCount(tracker.leechers);

    if (trackerSeeders !== undefined) {
      seeders = seeders === undefined ? trackerSeeders : Math.max(seeders, trackerSeeders);
    }
    if (trackerLeechers !== undefined) {
      leechers = leechers === undefined ? trackerLeechers : Math.max(leechers, trackerLeechers);
    }
  }

  return { seeders, leechers };
}

/**
 * Builds a downloader's base URL: adds a scheme when missing, applies the configured port
 * and (optionally) URL path, and strips the trailing slash. Unparseable URLs are returned
 * as typed, minus the trailing slash.
 */
export function buildDownloaderBaseUrl(
  downloader: Pick<Downloader, "url" | "useSsl" | "port" | "urlPath">,
  options: { applyUrlPath?: boolean } = {}
): string {
  let baseUrl = downloader.url;
  if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
    baseUrl = (downloader.useSsl ? "https://" : "http://") + baseUrl;
  }

  try {
    const urlObj = new URL(baseUrl);
    if (downloader.port) {
      urlObj.port = downloader.port.toString();
    }

    if (options.applyUrlPath && downloader.urlPath) {
      let path = downloader.urlPath;
      if (!path.startsWith("/")) path = `/${path}`;
      if (path.endsWith("/")) path = path.slice(0, -1);
      urlObj.pathname = `${urlObj.pathname.replace(/\/$/, "")}${path}`;
    }

    return urlObj.toString().replace(/\/$/, "");
  } catch {
    return baseUrl.replace(/\/$/, "");
  }
}
