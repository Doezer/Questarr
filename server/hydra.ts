import { createHash } from "node:crypto";
import type { Indexer } from "@shared/schema";
import { searchLogger } from "./logger.js";
import {
  getIndexerTimeoutMs,
  IndexerRateLimitedError,
  parseRetryAfter,
  RETRY_AFTER_MAX_MS,
} from "./search-guard.js";
import { safeFetch } from "./ssrf.js";
import { normalizeTitleForMatch } from "../shared/title-utils.js";
import type { SearchItem } from "./search.js";

/**
 * Hydra-format JSON catalogs (the source format of the Hydra launcher) as a search source.
 *
 * A catalog is one public HTTPS JSON file the user points an indexer at:
 * `{ "name": "...", "downloads": [{ "title", "uris": ["magnet:..."], "uploadDate", "fileSize" }] }`.
 * Questarr ships no catalog; the file is fetched through the SSRF-protected fetch, cached in
 * memory and searched locally, so a search never costs more than a lookup in a cached list.
 */

/** The catalog is re-downloaded at most this often. */
export const HYDRA_CACHE_TTL_MS = 60 * 60 * 1000;
/** A catalog that could not be read is not asked again for this long (the last good copy stays). */
const FAILURE_TTL_MS = 5 * 60 * 1000;
/** Larger catalogs are refused: the whole file is held in memory. */
export const HYDRA_MAX_BYTES = 50 * 1024 * 1024;
/** Per catalog, so that a hostile or broken file cannot make a search arbitrarily expensive. */
export const HYDRA_MAX_ENTRIES = 200_000;
const MAX_URI_LENGTH = 4000;
const MAX_SIZE_TEXT_LENGTH = 40;
const MAX_TITLE_LENGTH = 500;
const MAX_CACHED_CATALOGS = 20;
/** Hydra catalogs list PC games. */
const PC_CATEGORY = "4000";
const DEFAULT_LIMIT = 50;

export interface HydraEntry {
  title: string;
  /** Pre-normalized words of the title, for matching without re-parsing the catalog. */
  tokens: ReadonlySet<string>;
  link: string;
  pubDate: string;
  size?: number;
  guid: string;
}

interface CatalogState {
  at: number;
  entries: HydraEntry[] | null;
  name: string | undefined;
  error?: string;
  /** Set when this is the last good copy kept after a failed refresh. */
  refreshError?: string;
  /** Order in which the download that produced this copy was started. */
  seq?: number;
  /** Time budget of the download that failed: a failure only holds back an equal or shorter one. */
  timeoutMs?: number;
  /** How long a failure is remembered (longer when the catalog asked for a pause). */
  failureTtlMs?: number;
  /** The catalog answered 429: the pause applies whatever time budget a caller has. */
  rateLimited?: boolean;
  /** Deadline of the longest pause the catalog asked for: a later, shorter failure keeps it. */
  pauseUntil?: number;
}

let downloadSeq = 0;

const cache = new Map<string, CatalogState>();
const inFlight = new Map<string, Promise<CatalogState>>();

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
};

/** "20.6 GB", "850 MB" or a number of bytes, in bytes. Undefined when it is not a size. */
export function parseHydraSize(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
  }
  // A real size is a few characters: refuse anything longer before the regex runs
  if (typeof value !== "string" || value.length > MAX_SIZE_TEXT_LENGTH) return undefined;
  const match = /^\s*~?\s*([\d.,]+)\s*([kmgt]?i?b)?\s*$/i.exec(value.trim());
  if (!match) return undefined;
  // "1,024 MB" has a thousands separator, "1,5 GB" a decimal comma
  const raw = match[1] ?? "";
  const thousands = raw.includes(".") || /,\d{3}(?!\d)/.test(raw);
  const amount = Number.parseFloat(thousands ? raw.replaceAll(",", "") : raw.replace(",", "."));
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const unit = (match[2] ?? "b").toLowerCase().replace("ib", "b");
  const factor = SIZE_UNITS[unit];
  return factor === undefined ? undefined : Math.round(amount * factor);
}

/** A magnet URI naming a BitTorrent hash, whatever the order of its parameters. */
function isBitTorrentMagnet(uri: string): boolean {
  try {
    const url = new URL(uri.trim());
    return (
      url.protocol === "magnet:" &&
      url.searchParams.getAll("xt").some((value) => /^urn:bt(?:ih|mh):/i.test(value))
    );
  } catch {
    return false;
  }
}

/**
 * The first magnet link of an entry. Direct file links, .torrent files included, are dropped: a
 * downloader would fetch an address picked by the catalog's publisher.
 */
export function pickDownloadLink(uris: unknown): string | null {
  if (!Array.isArray(uris)) return null;
  const magnet = uris.find(
    (uri): uri is string =>
      typeof uri === "string" &&
      uri.length > 0 &&
      uri.length <= MAX_URI_LENGTH &&
      isBitTorrentMagnet(uri)
  );
  return magnet ? magnet.trim() : null;
}

function matchTokens(text: string): string[] {
  return normalizeTitleForMatch(text).split(" ").filter(Boolean);
}

function parseDate(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") {
    const time = new Date(value).getTime();
    if (Number.isFinite(time)) return new Date(time).toISOString();
  }
  // A missing date sorts last rather than looking brand new
  return new Date(0).toISOString();
}

/**
 * The entries of a catalog document, and its name. Entries with no title, or with no link a
 * torrent client could take, are dropped. Throws when the document is not a catalog.
 */
export function parseHydraCatalog(document: unknown): {
  name: string | undefined;
  entries: HydraEntry[];
} {
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    throw new Error("Not a Hydra catalog: the file is not a JSON object");
  }
  const { name, downloads } = document as { name?: unknown; downloads?: unknown };
  if (!Array.isArray(downloads)) {
    throw new Error('Not a Hydra catalog: the "downloads" list is missing');
  }
  const entries: HydraEntry[] = [];
  for (const raw of downloads.slice(0, HYDRA_MAX_ENTRIES)) {
    if (raw === null || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const title = typeof item.title === "string" ? item.title.replaceAll(/\s+/g, " ").trim() : "";
    const link = pickDownloadLink(item.uris);
    if (!title || title.length > MAX_TITLE_LENGTH || !link) continue;
    const size = parseHydraSize(item.fileSize);
    entries.push({
      title,
      tokens: new Set(matchTokens(title)),
      link,
      pubDate: parseDate(item.uploadDate),
      ...(size === undefined ? {} : { size }),
      guid: createHash("sha256").update(`${title}\n${link}`).digest("hex").slice(0, 40),
    });
  }
  return { name: typeof name === "string" ? name.trim().slice(0, 200) : undefined, entries };
}

/** The response body as text, refused once it exceeds the size cap (even with no Content-Length). */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`The catalog is larger than ${Math.round(maxBytes / 1024 ** 2)} MB`);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw new Error(`The catalog is larger than ${Math.round(maxBytes / 1024 ** 2)} MB`);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

async function downloadCatalog(indexer: Indexer): Promise<CatalogState> {
  const response = await safeFetch(indexer.url, {
    headers: { "User-Agent": "Questarr/1.0", Accept: "application/json" },
    timeoutMs: getIndexerTimeoutMs(indexer),
    // a public file: HTTPS on every hop, but a redirect to a CDN is fine
    httpsOnly: true,
  });
  if (response.status === 429) {
    await response.body?.cancel().catch(() => undefined);
    throw new IndexerRateLimitedError(
      "HTTP 429: Too Many Requests",
      parseRetryAfter(response.headers.get("Retry-After"))
    );
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP ${response.status}`);
  }
  let document: unknown;
  try {
    document = JSON.parse(await readCapped(response, HYDRA_MAX_BYTES));
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new Error("The file is not valid JSON", { cause: error });
    throw error;
  }
  const { name, entries } = parseHydraCatalog(document);
  return { at: Date.now(), entries, name };
}

/**
 * Waits for a download shared with other searches. This caller stops waiting when its own search
 * is cancelled or its own timeout passes; the download itself carries on for the others.
 */
class WaitTimeoutError extends Error {}

function waitForShared<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number
): Promise<T> {
  // Whoever stops waiting must not leave the download's failure unhandled
  promise.catch(() => undefined);
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("Aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal?.reason ?? new Error("Aborted"));
    const timer = setTimeout(
      () => reject(new WaitTimeoutError(`Timed out after ${Math.round(timeoutMs / 1000)} s`)),
      timeoutMs
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    });
  });
}

function remember(key: string, state: CatalogState): void {
  cache.delete(key);
  if (cache.size >= MAX_CACHED_CATALOGS) cache.delete(cache.keys().next().value as string);
  cache.set(key, state);
}

/**
 * The parsed catalog of an indexer: from memory while it is fresh, otherwise downloaded once
 * (overlapping searches share the request). When a refresh fails the last good copy keeps being
 * served and the failure is only reported if there is none.
 */
export async function loadCatalog(
  indexer: Indexer,
  options: { force?: boolean; signal?: AbortSignal } = {}
): Promise<{ entries: HydraEntry[]; name: string | undefined }> {
  const key = indexer.url;
  const cached = cache.get(key);
  const budget = getIndexerTimeoutMs(indexer);
  const fresh =
    cached &&
    !options.force &&
    Date.now() - cached.at <
      (cached.entries ? HYDRA_CACHE_TTL_MS : (cached.failureTtlMs ?? FAILURE_TTL_MS)) &&
    // a failure on a short time budget says nothing about an indexer willing to wait longer
    (cached.entries || cached.rateLimited || (cached.timeoutMs ?? 0) >= budget);
  if (cached && fresh) {
    if (cached.entries) return { entries: cached.entries, name: cached.name };
    throw new Error(cached.error ?? "The catalog could not be read");
  }
  // A connection test runs its own download: it must report this refresh, not the failure of
  // one a search started earlier
  // and a download keeps the time budget of the indexer that started it, so only indexers with the
  // same budget share one
  const flightKey = `${key}#${getIndexerTimeoutMs(indexer)}${options.force ? "#test" : ""}`;
  let pending = inFlight.get(flightKey);
  if (!pending) {
    const seq = ++downloadSeq;
    pending = downloadCatalog(indexer)
      .then((downloaded) => {
        const state = { ...downloaded, seq };
        // A download that started earlier must not replace a newer copy that finished first
        const current = cache.get(key);
        const newerCopy = current?.entries && (current.seq ?? 0) > seq;
        if (!newerCopy) remember(key, state);
        // a connection test reports its own download, whatever the cache holds
        return newerCopy && !options.force && current ? current : state;
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        searchLogger.warn({ indexer: indexer.name, error: message }, "Hydra catalog failed");
        const rateLimited = error instanceof IndexerRateLimitedError;
        // a catalog that asked for a pause is left alone for that long
        const failureTtlMs =
          rateLimited && error.retryAfterMs !== null
            ? Math.min(Math.max(error.retryAfterMs, FAILURE_TTL_MS), RETRY_AFTER_MAX_MS)
            : FAILURE_TTL_MS;
        const current = cache.get(key) ?? cached;
        const now = Date.now();
        // a pause already recorded is never shortened by a download that started before it
        const pauseUntil = Math.max(current?.pauseUntil ?? 0, rateLimited ? now + failureTtlMs : 0);
        const holdMs = Math.max(failureTtlMs, pauseUntil - now);
        // A failed connection test only reports: it must not evict or replace what searches use.
        // It still records a pause the catalog asked for.
        if (options.force && !rateLimited) throw error;
        if (current?.entries) {
          // keep serving the last good copy, retry after the failure delay
          const stale = {
            ...current,
            at: now - HYDRA_CACHE_TTL_MS + Math.min(holdMs, HYDRA_CACHE_TTL_MS),
            pauseUntil,
            ...(options.force ? {} : { refreshError: message }),
          };
          remember(key, stale);
          if (options.force) throw error;
          return stale;
        }
        // an earlier 429 keeps its own entry: a later failure must not replace its message or flag
        if (!rateLimited && current && !current.entries && (current.pauseUntil ?? 0) > now) {
          throw error;
        }
        remember(key, {
          at: now,
          entries: null,
          name: undefined,
          error: message,
          timeoutMs: getIndexerTimeoutMs(indexer),
          failureTtlMs: holdMs,
          rateLimited: pauseUntil > now,
          pauseUntil,
        });
        throw error;
      })
      .finally(() => inFlight.delete(flightKey));
    inFlight.set(flightKey, pending);
  }
  // The download is shared by every search waiting for it, so it must not be tied to one of
  // them: a cancelled search just stops waiting
  let state: CatalogState;
  try {
    state = await waitForShared(pending, options.signal, getIndexerTimeoutMs(indexer));
  } catch (error) {
    // This caller's own deadline passed while a longer refresh runs: searches keep the old copy
    const last = cache.get(key) ?? cached;
    if (error instanceof WaitTimeoutError && !options.force && last?.entries) {
      return { entries: last.entries, name: last.name };
    }
    throw error;
  }
  if (!state.entries) throw new Error(state.error ?? "The catalog could not be read");
  // A connection test must report a failed refresh, not the copy kept for searches
  if (options.force && state.refreshError) throw new Error(state.refreshError);
  return { entries: state.entries, name: state.name };
}

/** Catalog entries whose title holds every word of the query, newest first. */
export function matchEntries(entries: readonly HydraEntry[], query: string): HydraEntry[] {
  const words = matchTokens(query);
  if (words.length === 0) return [];
  return entries
    .filter((entry) => words.every((word) => entry.tokens.has(word)))
    .sort((a, b) => b.pubDate.localeCompare(a.pubDate));
}

function toSearchItem(indexer: Indexer, entry: HydraEntry): SearchItem {
  return {
    title: entry.title,
    link: entry.link,
    pubDate: entry.pubDate,
    ...(entry.size === undefined ? {} : { size: entry.size }),
    indexerId: indexer.id,
    indexerName: indexer.name,
    indexerUrl: indexer.url,
    category: [PC_CATEGORY],
    // the cached catalog is shared by every indexer on that URL: the id is added here
    guid: `hydra:${indexer.id}:${entry.guid}`,
    downloadType: "torrent",
  };
}

/** Hydra catalogs list PC games: they are skipped when a search filters on other categories. */
export function catalogMatchesCategories(category: string[] | undefined): boolean {
  return !category?.length || category.some((c) => c === PC_CATEGORY || c === "4050");
}

export interface HydraSearchParams {
  query: string;
  limit?: number | undefined;
  offset?: number | undefined;
}

export const hydraClient = {
  /** Searches one catalog. */
  async search(
    indexer: Indexer,
    params: HydraSearchParams,
    signal?: AbortSignal
  ): Promise<{ items: SearchItem[]; total: number }> {
    // A disabled catalog is not downloaded, whoever asks
    if (!indexer.enabled) throw new Error("This catalog is disabled");
    const { entries } = await loadCatalog(indexer, signal ? { signal } : {});
    const matches = matchEntries(entries, params.query);
    const offset = params.offset ?? 0;
    const limit = params.limit ?? DEFAULT_LIMIT;
    return {
      items: matches.slice(offset, offset + limit).map((entry) => toSearchItem(indexer, entry)),
      total: matches.length,
    };
  },

  /** Searches several catalogs; a catalog that fails is reported, not fatal. */
  async searchMultiple(
    indexers: Indexer[],
    params: HydraSearchParams,
    signal?: AbortSignal
  ): Promise<{ items: SearchItem[]; total: number; errors: string[] }> {
    const settled = await Promise.all(
      indexers.map(async (indexer) => {
        try {
          return { indexer, result: await this.search(indexer, params, signal), error: null };
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unknown error";
          return { indexer, result: null, error: `${indexer.name}: ${message}` };
        }
      })
    );
    const items: SearchItem[] = [];
    const errors: string[] = [];
    let total = 0;
    for (const { result, error } of settled) {
      if (error) errors.push(error);
      else if (result) {
        items.push(...result.items);
        total += result.total;
      }
    }
    return { items, total, errors };
  },

  /** Downloads the catalog and says how many releases it lists. */
  async testConnection(indexer: Indexer): Promise<{ success: boolean; message: string }> {
    try {
      const { entries, name } = await loadCatalog(indexer, { force: true });
      const label = name ? `"${name}"` : "Catalog";
      return {
        success: true,
        message:
          entries.length === 0
            ? `${label} loaded, but it lists no downloadable release (needs magnet links).`
            : `${label} loaded: ${entries.length} releases.`,
      };
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : String(error) };
    }
  },

  /** Catalogs have a single category: PC games. */
  async getCategories(): Promise<{ id: string; name: string }[]> {
    return [{ id: PC_CATEGORY, name: "PC" }];
  },
};

/** For tests. */
export function clearHydraCache(): void {
  cache.clear();
  inFlight.clear();
}
