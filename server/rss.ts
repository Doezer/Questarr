import Parser from "rss-parser";
import { storage } from "./storage.js";
import { igdbClient } from "./igdb.js";
import { logger } from "./logger.js";
import { RssFeed, InsertRssFeedItem } from "../shared/schema.js";
import { safeFetch } from "./ssrf.js";
import { extractItemLinks } from "./ddl-feed.js";
import { extractMagnetLink } from "./magnet.js";
import { extractHosterLinks, HOSTER_TEXT_FIELDS } from "../shared/ddl-links.js";

const rssLogger = logger.child({ module: "rss" });

// Cache for IGDB lookups (Game Name -> IGDB Data)
// To satisfy the 24h cache requirement for IGDB requests
interface IgdbCacheEntry {
  id: number;
  name: string;
  coverUrl?: string | undefined;
  timestamp: number;
}

const igdbCache = new Map<string, IgdbCacheEntry>();
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

/** Item fields rss-parser already exposes under their own name: never asked for as custom ones. */
const BUILT_IN_ITEM_FIELDS = new Set([
  "title",
  "link",
  "pubDate",
  "creator",
  "summary",
  "content",
  "isoDate",
  "categories",
  "contentSnippet",
  "guid",
  "id",
  "enclosure",
]);

const PREVIEW_ITEMS = 5;
const PREVIEW_VALUE_LENGTH = 400;
const FIELD_NAME = /^[A-Za-z_][\w:.-]{0,99}$/;

/** Most of a feed document scanned for field names: enough for any real feed's first items. */
const DISCOVERY_SCAN_LIMIT = 1_000_000;

/**
 * Element names used inside the first items (or entries) of a feed document. One linear pass:
 * nothing is matched against a closing tag, so a malformed document costs no more than a valid one.
 */
export function discoverItemFields(xml: string): string[] {
  const names = new Set<string>();
  const text = xml.slice(0, DISCOVERY_SCAN_LIMIT);
  let items = 0;
  let at = text.indexOf("<");
  while (at >= 0) {
    // Comments, CDATA sections and processing instructions hold text, not elements: jump over them.
    const skip = textSectionEnd(text, at);
    if (skip) {
      const end = text.indexOf(skip, at + 2);
      if (end < 0) break;
      at = text.indexOf("<", end + skip.length);
      continue;
    }
    const name = ELEMENT_NAME.exec(text.slice(at + 1, at + 102))?.[0];
    if (name === "item" || name === "entry") {
      items++;
      if (items > PREVIEW_ITEMS) break;
    } else if (name && items > 0) {
      names.add(name);
    }
    at = text.indexOf("<", at + 1);
  }
  return [...names];
}

const ELEMENT_NAME = /^[A-Za-z_][\w:.-]*/;

/** The closing marker of the comment, CDATA section or processing instruction opening at `at`. */
function textSectionEnd(text: string, at: number): string | null {
  if (text.startsWith("<!--", at)) return "-->";
  if (text.startsWith("<![CDATA[", at)) return "]]>";
  if (text.startsWith("<?", at)) return "?>";
  return null;
}

export interface FeedPreview {
  /** Every field the feed's items expose, in the order they were found. */
  fields: string[];
  /** The first items, text values only (long ones are cut). */
  items: Array<Record<string, string>>;
  /** Per item and field: how many URLs the full (uncut) value holds. */
  urlCounts: Array<Record<string, number>>;
  /** Per item: how many URLs the usual text fields hold (what "any text field" would scan). */
  textUrlCounts: number[];
}

const DEFAULT_RSS_FEEDS = [
  { name: "Fitgirl Repacks", url: "https://fitgirl-repacks.site/feed/" },
  { name: "DODI Repacks", url: "https://dodi-repacks.site/feed/" },
];

export class RssService {
  private readonly parser: Parser;

  constructor() {
    this.parser = new Parser();
  }

  async initialize() {
    const feeds = await storage.getAllRssFeeds();
    if (feeds.length === 0) {
      rssLogger.info("Seeding default RSS feeds...");
      // One statement: a failure cannot leave only one of the defaults behind
      await storage.addRssFeeds(
        DEFAULT_RSS_FEEDS.map((preset) => ({
          ...preset,
          type: "preset",
          enabled: true,
          mapping: { titleField: "title", linkField: "link" },
        }))
      );
    }
  }

  // Every refresh runs through this queue, one at a time: the GUID de-duplication in
  // fetchFeed is a read then an insert, so two overlapping runs could add an item twice.
  private refreshQueue: Promise<unknown> = Promise.resolve();
  private pendingRefreshAll: Promise<void> | null = null;

  private enqueueRefresh<T>(task: () => Promise<T>): Promise<T> {
    const run = this.refreshQueue.then(task, task);
    this.refreshQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * Refreshes every enabled feed. A call made while a full refresh is queued or running (the
   * hourly cron tick and the Refresh button) joins it instead of queueing another one.
   */
  refreshFeeds(): Promise<void> {
    this.pendingRefreshAll ??= this.enqueueRefresh(() => this.refreshAllFeeds()).finally(() => {
      this.pendingRefreshAll = null;
    });
    return this.pendingRefreshAll;
  }

  /** Refreshes one feed (e.g. right after it is added), after any refresh already running. */
  refreshFeed(feed: RssFeed): Promise<void> {
    return this.enqueueRefresh(() => this.fetchFeed(feed));
  }

  private async refreshAllFeeds() {
    const feeds = await storage.getAllRssFeeds();
    const enabledFeeds = feeds.filter((f) => f.enabled);

    rssLogger.info(`Refreshing ${enabledFeeds.length} enabled RSS feeds...`);

    for (const feed of enabledFeeds) {
      try {
        await this.fetchFeed(feed);
      } catch (error) {
        rssLogger.error({ feedId: feed.id, error }, `Failed to refresh feed ${feed.name}`);
        await storage.updateRssFeed(feed.id, {
          status: "error",
          errorMessage: error instanceof Error ? error.message : String(error),
          lastCheck: new Date(),
        });
      }
    }
  }

  /**
   * A feed switched to link extraction later: fill in the items it already holds.
   * (GUIDs are looked up across feeds: never fill in another feed's item.)
   */
  private async backfillLinks(
    feed: RssFeed,
    existing: { id: number | string; feedId: string; links?: unknown },
    item: unknown
  ): Promise<void> {
    if (!feed.extractLinks || existing.feedId !== feed.id) return;
    // An item stored with no links is read again once the feed names a links field: the field may
    // have been chosen after the item was first stored.
    const stale =
      Array.isArray(existing.links) && existing.links.length === 0 && !!feed.mapping?.linksField;
    if (existing.links != null && !stale) return;
    const links = await extractItemLinks(
      item as Record<string, unknown>,
      feed.url,
      feed.mapping?.linksField
    );
    if (links && (!stale || links.length > 0)) {
      await storage.updateRssFeedItem(String(existing.id), { links });
    }
  }

  /** Items stored before magnets were read: fill them in from the feed's current content. */
  private async backfillMagnet(
    feed: RssFeed,
    existing: { id: number | string; feedId: string; magnetLink?: string | null },
    item: unknown
  ): Promise<void> {
    // GUIDs are looked up across feeds: never fill in another feed's item
    if (existing.feedId !== feed.id || existing.magnetLink != null) return;
    const magnetLink = extractMagnetLink(item as Record<string, unknown>);
    if (magnetLink) await storage.updateRssFeedItem(String(existing.id), { magnetLink });
  }

  /** The parser for a feed: one that also reads the custom fields its mapping points at. */
  private parserFor(customFields: string[]): Parser {
    const extra = customFields.filter((name) => !BUILT_IN_ITEM_FIELDS.has(name));
    return extra.length > 0 ? new Parser({ customFields: { feed: [], item: extra } }) : this.parser;
  }

  /**
   * Reads a feed once, without storing anything, and reports the fields its items expose so the
   * user can map them. Throws when the feed cannot be fetched or parsed.
   */
  async previewFeed(url: string): Promise<FeedPreview> {
    const response = await safeFetch(url);
    if (!response.ok) throw new Error(`Failed to fetch feed: ${response.statusText}`);
    const xml = await response.text();
    const discovered = discoverItemFields(xml).filter((name) => FIELD_NAME.test(name));
    const parsed = await this.parserFor(discovered).parseString(xml);
    const fields: string[] = [];
    const urlCounts: Array<Record<string, number>> = [];
    const textUrlCounts: number[] = [];
    const items = parsed.items.slice(0, PREVIEW_ITEMS).map((item) => {
      const row: Record<string, string> = {};
      const counts: Record<string, number> = {};
      for (const [key, value] of Object.entries(item as Record<string, unknown>)) {
        if (typeof value !== "string" && typeof value !== "number") continue;
        const full = String(value);
        // Counted on the full value: cutting it for display must not hide a link.
        counts[key] = extractHosterLinks(full).length;
        row[key] = full.slice(0, PREVIEW_VALUE_LENGTH);
        if (!fields.includes(key)) fields.push(key);
      }
      urlCounts.push(counts);
      textUrlCounts.push(
        extractHosterLinks(
          HOSTER_TEXT_FIELDS.map((name) => {
            const value = (item as Record<string, unknown>)[name];
            return typeof value === "string" ? value : "";
          }).join("\n")
        ).length
      );
      return row;
    });
    return { fields, items, urlCounts, textUrlCounts };
  }

  private async fetchFeed(feed: RssFeed) {
    rssLogger.debug(`Fetching feed: ${feed.name} (${feed.url})`);

    // Use safeFetch instead of directly parsing the URL to prevent DNS rebinding
    const response = await safeFetch(feed.url);
    if (!response.ok) {
      throw new Error(`Failed to fetch feed: ${response.statusText}`);
    }
    const xmlData = await response.text();
    const mapped = [feed.mapping?.titleField, feed.mapping?.linkField, feed.mapping?.linksField];
    const feedContent = await this.parserFor(
      mapped.filter((name): name is string => !!name && FIELD_NAME.test(name))
    ).parseString(xmlData);

    rssLogger.debug(`Parsed ${feedContent.items.length} items from ${feed.name}`);

    const newIds: string[] = [];
    const backfills: Promise<void>[] = [];
    try {
      for (const item of feedContent.items) {
        // 1. Normalize
        const normalized = this.normalizeItem(feed, item);
        if (!normalized) continue;

        // 2. Check if exists
        const existing = await storage.getRssFeedItemByGuid(normalized.guid);
        if (existing) {
          await this.backfillLinks(feed, existing, item);
          const backfill = this.backfillMagnet(feed, existing, item);
          // Observed now so a failure cannot go unhandled while the loop still runs; the
          // refresh fails on it once the loop is done.
          backfill.catch(() => undefined);
          backfills.push(backfill);
          continue;
        }

        // 3. Insert immediately without matching
        const newItem: InsertRssFeedItem = {
          feedId: feed.id,
          guid: normalized.guid,
          title: normalized.title,
          link: normalized.link,
          pubDate: normalized.pubDate,
          sourceName: feed.name,
          // Match asynchronously later
          igdbGameId: null,
          igdbGameName: null,
          coverUrl: null,
          magnetLink: extractMagnetLink(item as Record<string, unknown>),
          links: feed.extractLinks
            ? await extractItemLinks(
                item as Record<string, unknown>,
                feed.url,
                feed.mapping?.linksField
              )
            : null,
        };

        const created = await storage.addRssFeedItem(newItem);
        newIds.push(String(created.id)); // Convert number ID to string
      }
      await Promise.all(backfills);
    } finally {
      // 4. Trigger background matching, also when a later item failed: inserted items would
      // otherwise never be matched (the next refresh sees them as existing)
      if (newIds.length > 0) {
        this.processPendingItems(newIds).catch((err) => {
          rssLogger.error({ err }, "Error in background item processing");
        });
      }
    }

    await storage.updateRssFeed(feed.id, {
      lastCheck: new Date(),
      status: "ok",
      errorMessage: null,
    });
  }

  private async processPendingItems(itemIds: string[]) {
    rssLogger.info(`Starting background match for ${itemIds.length} items`);

    for (const id of itemIds) {
      try {
        // Assuming storage methods can handle string IDs or convert internally
        const item = await storage.getRssFeedItem(id);
        if (!item || item.igdbGameId) continue; // Already matched or gone

        const match = await this.matchGame(item.title);
        if (match) {
          await storage.updateRssFeedItem(id, {
            igdbGameId: match.id,
            igdbGameName: match.name,
            coverUrl: match.coverUrl,
          });
          rssLogger.debug(`Matched item ${id} to game ${match.name}`);
        }
      } catch (error) {
        rssLogger.warn({ itemId: id, error }, "Failed to process item match");
      }
    }

    rssLogger.info(`Completed background match for ${itemIds.length} items`);
  }

  private normalizeItem(
    feed: RssFeed,
    item: Record<string, unknown>
  ): { title: string; link: string; pubDate: Date; guid: string } | null {
    const titleField = feed.mapping?.titleField || "title";
    const linkField = feed.mapping?.linkField || "link";

    const title = item[titleField] || item.title;
    const link = item[linkField] || item.link;
    const guid = item.guid || item.id || link || title; // Fallback for GUID
    const pubDateStr = item.pubDate || item.isoDate;

    if (!title || !link) {
      rssLogger.warn(
        {
          feedId: feed.id,
          titleField,
          linkField,
          hasTitle: !!item[titleField],
          hasLink: !!item[linkField],
          hasStandardTitle: !!item.title,
          hasStandardLink: !!item.link,
        },
        "Skipping item missing title or link"
      );
      return null;
    }

    return {
      title: String(title).trim(),
      link: String(link).trim(),
      pubDate: pubDateStr ? new Date(String(pubDateStr)) : new Date(),
      guid: String(guid).trim(),
    };
  }

  private async matchGame(releaseTitle: string): Promise<IgdbCacheEntry | null> {
    // Extract potential game name
    const cleanName = this.extractGameName(releaseTitle);

    // Check cache
    const cached = igdbCache.get(cleanName.toLowerCase());
    if (cached) {
      if (Date.now() - cached.timestamp < CACHE_TTL) {
        return cached;
      }
      igdbCache.delete(cleanName.toLowerCase());
    }

    // Search IGDB
    try {
      const results = await igdbClient.searchGames(cleanName, 1);
      const [game] = results ?? [];
      if (game) {
        const entry: IgdbCacheEntry = {
          id: game.id,
          name: game.name,
          coverUrl: game.cover?.url?.replace("t_thumb", "t_cover_big"), // Better quality
          timestamp: Date.now(),
        };
        igdbCache.set(cleanName.toLowerCase(), entry);
        return entry;
      }
    } catch (error) {
      rssLogger.warn({ releaseTitle, cleanName, error }, "IGDB match failed");
    }

    return null;
  }

  private extractGameName(releaseTitle: string): string {
    // Heuristics for common release formats
    let name = releaseTitle;

    // Remove "FitGirl Repack" etc.
    name = name.replace(/FitGirl Repack/i, "");
    // DODI titles start with a post number ("880- Cyberpunk 2077 ...") and end with "[DODI Repack]"
    // Only DODI numbers its posts: a leading number on other feeds can be part of the game name
    if (/DODI Repack/i.test(name)) {
      name = name.replace(/^\s*\d+\s*-\s+/, "").replace(/DODI Repack/i, "");
    }

    // Split by common separators like " v1.0", " - ", " (2024)"
    const separators = [
      "[vV][0-9]", // Matches v1.0, V2, etc. - Check this first
      " - ",
      " \\(",
      " \\[",
    ];

    for (const sep of separators) {
      const regex = new RegExp(sep);
      const parts = name.split(regex);
      const [firstPart] = parts;
      if (parts.length > 1 && firstPart !== undefined && firstPart.length > 2) {
        name = firstPart;
        break; // Stop at first split match
      }
    }

    // The version splitter can leave a dangling "(" or "[" behind
    let end = name.length;
    while (end > 0 && " \t\n([-–".includes(name.charAt(end - 1))) end--;
    return name.slice(0, end).trim();
  }
}

export const rssService = new RssService();
