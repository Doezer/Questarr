import Parser from "rss-parser";
import { safeFetch } from "./ssrf.js";
import { searchLogger } from "./logger.js";
import { itemContentText, extractMagnetLink } from "./magnet.js";
import type { SearchItem } from "./search.js";

const FITGIRL_URL = "https://fitgirl-repacks.site/";
const SOURCE_ID = "fitgirl-repacks";
const SOURCE_NAME = "FitGirl Repacks";
const CACHE_TTL_MS = 60 * 60 * 1000;
const FAILURE_TTL_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 10_000;
const MAX_CACHE_ENTRIES = 200;
// Site-wide posts that match almost any query but are not repacks
const NON_REPACK_TITLE = /^(updates digest|upcoming repacks)\b/i;

const parser = new Parser();
const cache = new Map<string, { at: number; items: SearchItem[] | null }>();

/** FitGirl is a search source unless the user turned it off (FITGIRL_SEARCH=false). */
export function isFitGirlSearchEnabled(): boolean {
  return process.env.FITGIRL_SEARCH?.toLowerCase() !== "false";
}

const normalize = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[̀-ͯ]/g, "")
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * The site's own search is fuzzy (it also returns digests and loosely related posts): keep the
 * repacks whose title holds every word of the query.
 */
export function titleMatchesQuery(title: string, query: string): boolean {
  const words = normalize(query).split(" ").filter(Boolean);
  if (words.length === 0) return false;
  const tokens = new Set(normalize(title).split(" "));
  return words.every((word) => tokens.has(word));
}

/** The text of an HTML fragment: tags replaced by spaces (a linear scan, no backtracking). */
function stripTags(html: string): string {
  let out = "";
  let inTag = false;
  for (const char of html) {
    if (char === "<") inTag = true;
    else if (char === ">" && inTag) {
      inTag = false;
      out += " ";
    } else if (!inTag) out += char;
  }
  return out;
}

/** "Repack Size: 20.6 GB" (or "from 20.6 GB") in the post text, in bytes. */
function parseRepackSize(content: string): number | undefined {
  const text = stripTags(content);
  const at = text.toLowerCase().indexOf("repack size:");
  if (at === -1) return undefined;
  // Only the few words after the label: "from ~20.6 GB"
  const words = text
    .slice(at + 12, at + 52)
    .split(/\s+/)
    .filter(Boolean);
  const unitAt = words.findIndex((word) => ["GB", "MB"].includes(word.toUpperCase()));
  const value =
    unitAt > 0
      ? Number.parseFloat((words[unitAt - 1] ?? "").replaceAll(/[^\d.,]/g, "").replace(",", "."))
      : Number.NaN;
  if (!Number.isFinite(value)) return undefined;
  const unit = words[unitAt]?.toUpperCase() === "MB" ? 1024 ** 2 : 1024 ** 3;
  return Math.round(value * unit);
}

function toSearchItem(item: Record<string, unknown>): SearchItem | null {
  const rawTitle = typeof item.title === "string" ? item.title.trim() : "";
  const magnet = extractMagnetLink(item);
  if (!rawTitle || !magnet || NON_REPACK_TITLE.test(rawTitle)) return null;
  const postUrl = typeof item.link === "string" ? item.link : FITGIRL_URL;
  const size = parseRepackSize(itemContentText(item));
  const pubDate = typeof item.pubDate === "string" ? item.pubDate : new Date().toUTCString();
  return {
    // The title says it is a repack, which the release scoring reads as a trusted repacker
    title: `${rawTitle.replaceAll(/\s+/g, " ")} [FitGirl Repack]`,
    link: magnet,
    pubDate,
    ...(size === undefined ? {} : { size }),
    indexerId: SOURCE_ID,
    indexerName: SOURCE_NAME,
    indexerUrl: FITGIRL_URL,
    category: ["4000"],
    guid: typeof item.guid === "string" ? item.guid : postUrl,
    downloadType: "torrent",
    group: "FitGirl",
    comments: postUrl,
  };
}

const inFlight = new Map<string, Promise<SearchItem[] | null>>();

/** Remembers an answer (or a failure), dropping the oldest entry once the cache is full. */
function remember(key: string, items: SearchItem[] | null): void {
  cache.delete(key);
  if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), items });
}

/**
 * Repacks on FitGirl's site matching the query, with their magnet link. Null when the site could
 * not be read. One request per uncached query; results (and failures, briefly) are cached.
 */
export async function searchFitGirl(query: string): Promise<SearchItem[] | null> {
  const key = normalize(query);
  if (!key) return [];
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < (cached.items ? CACHE_TTL_MS : FAILURE_TTL_MS)) {
    return cached.items;
  }
  // Overlapping searches for the same query share one request
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = fetchRepacks(key, query).finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}

async function fetchRepacks(key: string, query: string): Promise<SearchItem[] | null> {
  try {
    const url = `${FITGIRL_URL}?s=${encodeURIComponent(query.trim())}&feed=rss2`;
    const response = await safeFetch(url, { timeoutMs: TIMEOUT_MS });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const feed = await parser.parseString(await response.text());
    const items = feed.items
      .filter((item) => titleMatchesQuery(item.title ?? "", query))
      .map((item) => toSearchItem(item as Record<string, unknown>))
      .filter((item): item is SearchItem => item !== null);
    remember(key, items);
    return items;
  } catch (error) {
    searchLogger.warn(
      { error: error instanceof Error ? error.message : error },
      "FitGirl search failed"
    );
    remember(key, null);
    return null;
  }
}

/** For tests. */
export function clearFitGirlCache(): void {
  cache.clear();
  inFlight.clear();
}
