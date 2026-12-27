import { storage } from "./storage.js";
import { torznabClient } from "./torznab.js";
import { newznabClient } from "./newznab.js";
import { searchLogger } from "./logger.js";
import { buildQueryVariants, parseReleaseMetadata } from "../shared/title-utils.js";
import type { ReleaseTrust } from "../shared/release-trust.js";
import type { ReleaseEvaluation } from "../shared/release-scoring.js";
import { typesafeClient, type ReleaseType } from "./typesafe.js";
import { config } from "./config.js";
import type { SearchPriority } from "./search-guard.js";
import { buildSearchCacheKey, getCachedSearch, setCachedSearch } from "./search-cache.js";
import { isFitGirlSearchEnabled, searchFitGirl } from "./fitgirl.js";
import { catalogMatchesCategories, hydraClient } from "./hydra.js";
import { classifyRelease, legacyType, PROVIDER_MAX_ITEMS } from "./classification/hold.js";

// Cap how many top results get AI-enriched per search so an optional, user-supplied
// TypeSafe key never turns a single search into dozens of outbound API calls.
const AI_ENRICHMENT_MAX_ITEMS = 15;

export interface SearchItem {
  title: string;
  link: string;
  pubDate: string;
  size?: number;
  indexerId: string;
  indexerName: string;
  indexerUrl?: string;
  category: string[];
  guid: string;
  downloadType: "torrent" | "usenet";
  // Protocol-specific fields
  seeders?: number;
  leechers?: number;
  downloadVolumeFactor?: number;
  uploadVolumeFactor?: number;
  grabs?: number;
  age?: number;
  files?: number;
  poster?: string;
  group?: string;
  comments?: string;
  // Optional AI-assisted enrichment via TypeSafe's Jev model (BYOK, best-effort).
  // Absent entirely when TypeSafe isn't configured or the call failed/timed out.
  aiReleaseType?: ReleaseType;
  aiReleaseTypeConfidence?: number;
  aiLegitimacyScore?: number;
  // Release scoring decision (shared/release-scoring.ts), attached by the manual search route
  // and by auto-search. Absent when scoring was unavailable.
  evaluation?: ReleaseEvaluation;
  // One trust verdict derived from the evaluation and the other signals (shared/release-trust.ts).
  trust?: ReleaseTrust;
  // The title is on the game's own release blacklist. Manual search keeps such results visible
  // (marked risky by the trust verdict) so the user sees why they are not recommended.
  blacklisted?: boolean;
}

export interface AggregatedSearchOptions {
  query: string;
  category?: string[] | undefined;
  limit?: number;
  offset?: number;
  /**
   * When the query returns nothing on the first page, retry with simpler variants of it
   * (see buildQueryVariants) and stop at the first one that returns results. The caller still
   * has to filter the results against the title they were found with (`queryUsed`).
   */
  fallback?: boolean;
  /** Aborted when nobody waits for the answer any more: stops the indexer requests. */
  signal?: AbortSignal | undefined;
  /** "background" (auto-search) has its own line per indexer, apart from the interactive ones. */
  priority?: SearchPriority | undefined;
  /**
   * Serve a recent identical search from memory (and remember this one). Only for interactive
   * searches: auto-search must always see what the indexers have right now.
   */
  cache?: boolean | undefined;
}

export interface AggregatedSearchResults {
  items: SearchItem[];
  total: number;
  offset: number;
  errors: string[];
  /** The variant that produced the results; absent when the query itself did. */
  queryUsed?: string;
}

/** Variants tried after the original query: bounds the extra indexer load of a failed search. */
export const MAX_FALLBACK_QUERIES = 3;

export async function searchAllIndexers(
  options: AggregatedSearchOptions
): Promise<AggregatedSearchResults> {
  const first = await searchIndexersOnce(options);
  const canFallback =
    options.fallback === true &&
    !!options.query &&
    (options.offset ?? 0) === 0 &&
    first.items.length === 0 &&
    // a failing indexer would fail again for every variant: only an error-free empty search
    // is worth retrying
    // (the built-in FitGirl source being unreachable says nothing about the indexers)
    first.errors.every((error) => error === FITGIRL_UNREACHABLE);
  if (!canFallback) return first;

  const errors = [...first.errors];
  for (const variant of buildQueryVariants(options.query).slice(0, MAX_FALLBACK_QUERIES)) {
    if (options.signal?.aborted) break;
    const result = await searchIndexersOnce({ ...options, query: variant });
    if (result.items.length > 0) {
      searchLogger.info(
        { query: options.query, variant, count: result.items.length },
        "Search fell back to a simpler query"
      );
      // errors of the original query are kept: an indexer that failed there may well have
      // failed for the variant too
      return { ...result, errors: [...new Set([...errors, ...result.errors])], queryUsed: variant };
    }
    // keep the failures of an empty variant: the query that could find the game may never have
    // been searched successfully
    errors.push(...result.errors);
  }
  return { ...first, errors: [...new Set(errors)] };
}

async function searchIndexersOnce(
  options: AggregatedSearchOptions
): Promise<AggregatedSearchResults> {
  const enabledIndexers = await storage.getEnabledIndexers();
  // FitGirl is a built-in source: a search with no indexer at all still looks there
  // FitGirl results are PC (4000) repacks: skip them when the caller filters on other categories
  const wantsPc =
    !options.category?.length || options.category.some((c) => c === "4000" || c === "4050");
  const withFitGirl = isFitGirlSearchEnabled() && !!options.query && wantsPc;

  if (enabledIndexers.length === 0 && !withFitGirl) {
    return { items: [], total: 0, offset: options.offset || 0, errors: ["No indexers configured"] };
  }

  const cacheKey = options.cache
    ? buildSearchCacheKey({
        query: options.query,
        category: options.category,
        limit: options.limit,
        offset: options.offset,
        indexers: enabledIndexers,
        extraSources: withFitGirl ? ["fitgirl"] : undefined,
      })
    : undefined;
  if (cacheKey) {
    const cached = getCachedSearch(cacheKey);
    if (cached) {
      searchLogger.debug({ query: options.query }, "Serving indexer search from cache");
      return cached;
    }
  }
  const [indexerResults, fitgirlItems] = await Promise.all([
    enabledIndexers.length > 0
      ? runIndexerSearch(options, enabledIndexers)
      : Promise.resolve<AggregatedSearchResults>({
          items: [],
          total: 0,
          offset: options.offset || 0,
          errors: [],
        }),
    // Only the first page: the source has no paging of its own
    withFitGirl && (options.offset ?? 0) === 0 ? searchFitGirl(options.query) : Promise.resolve([]),
  ]);
  const results = mergeFitGirl(indexerResults, fitgirlItems);
  // an aborted search is partial: never remember it
  if (cacheKey && !options.signal?.aborted) setCachedSearch(cacheKey, results);
  return results;
}

/** The error of the built-in FitGirl source: it says nothing about the indexers. */
export const FITGIRL_UNREACHABLE = "FitGirl Repacks: could not be reached";

function mergeFitGirl(
  results: AggregatedSearchResults,
  fitgirlItems: SearchItem[] | null
): AggregatedSearchResults {
  if (fitgirlItems === null) {
    return { ...results, errors: [...results.errors, FITGIRL_UNREACHABLE] };
  }
  if (fitgirlItems.length === 0) return results;
  const items = [...results.items, ...fitgirlItems].sort(
    (a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime()
  );
  return { ...results, items, total: results.total + fitgirlItems.length };
}

type TorznabItem = Awaited<
  ReturnType<typeof torznabClient.searchMultipleIndexers>
>["results"]["items"][number];
type NewznabItem = Awaited<
  ReturnType<typeof newznabClient.searchMultipleIndexers>
>["results"]["items"][number];

/**
 * Best-effort comments URL for a Torznab item that does not provide one. The '/details/{guid}'
 * pattern is a heuristic that works for many popular indexers but not all; indexers should
 * ideally supply the comments field themselves.
 */
function resolveCommentsUrl(item: TorznabItem): string | undefined {
  if (item.comments || !item.indexerUrl || !item.guid) return item.comments;
  try {
    const baseUrl = new URL(item.indexerUrl);
    const guid = item.guid.split("/").pop() || item.guid;
    return `${baseUrl.protocol}//${baseUrl.host}/details/${guid}`;
  } catch (error) {
    // If URL construction fails, log the error for debugging but continue
    searchLogger.warn(
      { error, indexerUrl: item.indexerUrl, guid: item.guid },
      "Failed to construct comments URL from indexer URL and GUID"
    );
    return item.comments;
  }
}

function torznabItemToSearchItem(item: TorznabItem): SearchItem {
  return {
    title: item.title,
    link: item.link,
    pubDate: item.pubDate,
    size: item.size,
    indexerId: item.indexerId || "unknown",
    indexerName: item.indexerName || "unknown",
    indexerUrl: item.indexerUrl,
    category: item.category ? item.category.split(",") : [],
    guid: item.guid || item.link,
    // A usenet indexer added as Torznab still hands out .nzb files: trust the link
    downloadType: item.isNzb ? ("usenet" as const) : ("torrent" as const),
    seeders: item.seeders,
    leechers: item.leechers,
    grabs: item.grabs,
    downloadVolumeFactor: item.downloadVolumeFactor,
    uploadVolumeFactor: item.uploadVolumeFactor,
    group: parseReleaseMetadata(item.title).group,
    comments: resolveCommentsUrl(item),
  } as SearchItem;
}

function newznabItemToSearchItem(item: NewznabItem): SearchItem {
  return {
    title: item.title,
    link: item.link,
    pubDate: item.publishDate,
    size: item.size,
    indexerId: item.indexerId,
    indexerName: item.indexerName,
    category: item.category,
    guid: item.guid,
    downloadType: "usenet" as const,
    grabs: item.grabs,
    age: item.age,
    files: item.files,
    poster: item.poster,
    group: item.group,
  } as SearchItem;
}

type ClientSearchResult =
  | (Awaited<ReturnType<typeof torznabClient.searchMultipleIndexers>> & { type: "torznab" })
  | (Awaited<ReturnType<typeof newznabClient.searchMultipleIndexers>> & { type: "newznab" })
  | (Awaited<ReturnType<typeof hydraClient.searchMultiple>> & { type: "hydra" });

/** Folds the per-protocol client responses into one item list, total and error list. */
function mergeClientResults(results: ClientSearchResult[]): {
  combinedItems: SearchItem[];
  combinedErrors: string[];
  totalCount: number;
} {
  const combinedItems: SearchItem[] = [];
  const combinedErrors: string[] = [];
  let totalCount = 0;

  for (const result of results) {
    if (result.type === "torznab") {
      combinedItems.push(...result.results.items.map(torznabItemToSearchItem));
      totalCount += result.results.total || 0;
      if (result.errors) combinedErrors.push(...result.errors);
    } else if (result.type === "hydra") {
      combinedItems.push(...result.items);
      totalCount += result.total;
      combinedErrors.push(...result.errors);
    } else {
      combinedItems.push(...result.results.items.map(newznabItemToSearchItem));
      totalCount += result.results.total || 0;
      if (result.errors) {
        combinedErrors.push(...result.errors.map((e) => `${e.indexer}: ${e.error}`));
      }
    }
  }
  return { combinedItems, combinedErrors, totalCount };
}

async function runIndexerSearch(
  options: AggregatedSearchOptions,
  enabledIndexers: Awaited<ReturnType<typeof storage.getEnabledIndexers>>
): Promise<AggregatedSearchResults> {
  const torznabIndexers = enabledIndexers.filter(
    (i) => i.protocol !== "newznab" && i.protocol !== "g4u" && i.protocol !== "hydra"
  );
  const hydraIndexers = catalogMatchesCategories(options.category)
    ? enabledIndexers.filter((i) => i.protocol === "hydra")
    : [];
  const newznabIndexers = enabledIndexers.filter((i) => i.protocol === "newznab");
  // g4u.to uses the Newznab protocol but requires Scene-style dot-separated queries
  const g4uIndexers = enabledIndexers.filter((i) => i.protocol === "g4u");

  const searchParams = {
    query: options.query,
    category: options.category,
    limit: options.limit || 50,
    offset: options.offset || 0,
  };

  // g4u.to uses Scene-style dot-separated names (e.g. "Game.Name.v1.0")
  const g4uSearchParams = {
    ...searchParams,
    query: options.query ? options.query.replace(/ /g, ".") : options.query,
  };

  const guard = { signal: options.signal, priority: options.priority };
  const promises = [];

  if (torznabIndexers.length > 0) {
    promises.push(
      torznabClient
        .searchMultipleIndexers(torznabIndexers, searchParams, guard)
        .then((res) => ({ type: "torznab" as const, ...res }))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          searchLogger.error({ error: message }, "torznab client failed");
          return {
            type: "torznab" as const,
            results: { items: [], total: 0, offset: 0 },
            errors: [message],
          };
        })
    );
  }

  const makeNewznabPromise = (
    indexers: typeof newznabIndexers,
    params: typeof searchParams,
    label: string
  ) =>
    newznabClient
      .searchMultipleIndexers(indexers, params, guard)
      .then((res) => ({ type: "newznab" as const, ...res }))
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        searchLogger.error({ error: message }, `${label} client failed`);
        return {
          type: "newznab" as const,
          results: { items: [], total: 0, offset: 0 },
          errors: [{ indexer: label, error: message }],
        };
      });

  if (newznabIndexers.length > 0) {
    promises.push(makeNewznabPromise(newznabIndexers, searchParams, "newznab"));
  }

  if (g4uIndexers.length > 0) {
    promises.push(makeNewznabPromise(g4uIndexers, g4uSearchParams, "g4u"));
  }

  if (hydraIndexers.length > 0 && options.query) {
    promises.push(
      hydraClient
        .searchMultiple(hydraIndexers, searchParams, options.signal)
        .then((res) => ({ type: "hydra" as const, ...res }))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          searchLogger.error({ error: message }, "hydra client failed");
          return { type: "hydra" as const, items: [], total: 0, errors: [message] };
        })
    );
  }

  const results = await Promise.all(promises);

  const { combinedItems, combinedErrors, totalCount } = mergeClientResults(results);

  // Default sort: Date (newest first)
  combinedItems.sort((a, b) => {
    const dateA = new Date(a.pubDate).getTime();
    const dateB = new Date(b.pubDate).getTime();
    return dateB - dateA;
  });

  return {
    items: combinedItems,
    total: totalCount,
    offset: options.offset || 0,
    errors: combinedErrors,
  };
}

/**
 * Filters search items by removing any whose title appears in the blacklist set.
 */
export function filterBlacklistedReleases(
  items: SearchItem[],
  blacklisted: Set<string>
): SearchItem[] {
  return blacklisted.size > 0 ? items.filter((item) => !blacklisted.has(item.title)) : items;
}

/**
 * Filters search items against the user's global release-name blacklist: a list of
 * case-insensitive substrings (e.g. "HYPERVISOR") to hide anywhere they appear in a
 * release's title. Unlike filterBlacklistedReleases (per-game, exact title match), this
 * applies to every search regardless of which game it's for, so it should run as early as
 * possible -- before AI (Jev) enrichment/auto-download analysis ever sees the release.
 */
export function filterByReleaseNameBlacklist(items: SearchItem[], terms: string[]): SearchItem[] {
  if (terms.length === 0) return items;
  const lowerTerms = terms
    .map((term) => term.trim().toLowerCase())
    .filter((term) => term.length > 0);
  if (lowerTerms.length === 0) return items;
  return items.filter((item) => {
    const lowerTitle = item.title.toLowerCase();
    return !lowerTerms.some((term) => lowerTitle.includes(term));
  });
}

/**
 * Best-effort AI enrichment of search results via TypeSafe's Jev model: classifies each
 * release's type and flags whether its file size looks plausible. No-op when the user
 * hasn't configured a TypeSafe key/URL. Only the top `AI_ENRICHMENT_MAX_ITEMS` items are
 * analyzed to bound the number of outbound API calls per search; items beyond that (and
 * any whose call fails) are returned unchanged.
 */
export async function enrichWithAiAnalysis(items: SearchItem[]): Promise<SearchItem[]> {
  if (items.length === 0) {
    return items;
  }

  // Defensive: a broken TypeSafe config (unreachable storage, decrypt failure) must never
  // turn an otherwise-successful search into a 500 -- fall back to the unmodified results.
  try {
    if (!(await typesafeClient.isConfigured())) {
      return items;
    }

    const toAnalyze = items.slice(0, AI_ENRICHMENT_MAX_ITEMS);
    const analyses = await Promise.all(
      toAnalyze.map((item) =>
        typesafeClient
          .analyzeRelease({
            releaseName: item.title,
            sizeBytes: item.size,
            platform: parseReleaseMetadata(item.title).platform,
          })
          .catch(() => null)
      )
    );

    return items.map((item, index) => {
      const analysis = index < analyses.length ? analyses[index] : null;
      if (!analysis) return item;
      return {
        ...item,
        ...(analysis.releaseType ? { aiReleaseType: analysis.releaseType } : {}),
        ...(analysis.releaseTypeConfidence !== null
          ? { aiReleaseTypeConfidence: analysis.releaseTypeConfidence }
          : {}),
        ...(analysis.legitimacyScore !== null
          ? { aiLegitimacyScore: analysis.legitimacyScore }
          : {}),
      };
    });
  } catch (error) {
    searchLogger.warn({ error }, "AI enrichment failed, returning unmodified search results");
    return items;
  }
}

/**
 * Attaches the pipeline's verdict to search results. It sets the same `ai*` fields the Jev-only
 * enrichment used, so the search categories and the download dialog are unchanged, but every
 * release is typed by the same pipeline that auto-download acts on.
 */
export async function classifySearchResults(
  items: SearchItem[],
  platform: string | null,
  gameTitle: string | undefined
): Promise<SearchItem[]> {
  // `cloud` is the legacy mode: the Jev-only call it always made
  if (config.classification.mode === "cloud") return enrichWithAiAnalysis(items);
  const cap = config.classification.mode === "local" ? items.length : PROVIDER_MAX_ITEMS;
  const results = await Promise.all(
    items.slice(0, cap).map((item) => classifyRelease(item, platform, gameTitle))
  );
  return items.map((item, index) => {
    const result = results[index];
    if (!result) return item;
    const type = legacyType(result);
    // A rule hit has no probability but is deterministic: the categorizer only trusts a typed
    // verdict that carries a confidence, so it counts as certain
    const confidence = result.confidence ?? (result.source === "rules" ? 1 : null);
    return {
      ...item,
      ...(type ? { aiReleaseType: type } : {}),
      ...(type && confidence !== null ? { aiReleaseTypeConfidence: confidence } : {}),
      ...(typeof result.legitimacyScore === "number"
        ? { aiLegitimacyScore: result.legitimacyScore }
        : {}),
    };
  });
}
