import { type Indexer } from "@shared/schema";
import {
  DEFAULT_GAME_CATEGORIES,
  discoverCapsCategories,
  indexerAllowsApiKey,
  withheldApiKeyHint,
  resolveSearchCategories,
} from "./indexer-caps.js";
import { torznabLogger } from "./logger.js";
import { isPrivateNetworkAddress, isSafeUrl, safeFetch } from "./ssrf.js";
import {
  getIndexerTimeoutMs,
  IndexerRateLimitedError,
  parseRetryAfter,
  guardedIndexerSearch,
  type SearchGuardOptions,
} from "./search-guard.js";
import { XMLParser } from "fast-xml-parser";
import { normalizeReleaseTitle } from "../shared/title-utils.js";

interface TorznabItem {
  title: string;
  link: string;
  pubDate: string;
  description?: string;
  category?: string;
  size?: number | undefined;
  seeders?: number;
  leechers?: number;
  grabs?: number;
  /** The original (pre-rewrite) link or enclosure type says this is an NZB file. */
  isNzb?: boolean;
  downloadVolumeFactor?: number;
  uploadVolumeFactor?: number;
  guid?: string;
  comments?: string;
  attributes?: { [key: string]: string };
  indexerId?: string | undefined;
  indexerName?: string | undefined;
  indexerUrl?: string | undefined;
}

interface TorznabSearchParams {
  query?: string;
  category?: string[] | undefined;
  limit?: number;
  offset?: number;
  imdbid?: string;
  season?: number;
  episode?: number;
}

interface TorznabResponse {
  items: TorznabItem[];
  total?: number;
  offset?: number;
}

interface TorznabServerInfo {
  title?: string | undefined;
  version?: string | undefined;
}

/** True when a download link points at an .nzb file (`/get/abc.nzb`, `?t=get&file=x.nzb`). */
export function isNzbLink(link: string | undefined): boolean {
  if (!link) return false;
  try {
    const url = new URL(link);
    return (
      url.pathname.toLowerCase().endsWith(".nzb") ||
      [...url.searchParams.values()].some((value) => value.toLowerCase().endsWith(".nzb"))
    );
  } catch {
    return false;
  }
}

export class TorznabClient {
  private readonly parser: XMLParser;

  constructor() {
    this.parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      textNodeName: "#text",
      isArray: (name: string) => ["item", "category"].includes(name),
    });
  }

  private buildApiUrl(indexerUrl: string): URL {
    const url = new URL(indexerUrl);

    if (!url.pathname.endsWith("/")) {
      url.pathname += "/";
    }
    if (!url.pathname.includes("/api")) {
      url.pathname += "api/";
    }

    return url;
  }

  private isSameProwlarrHost(candidate: URL, configured: URL): boolean {
    // Prowlarr builds its download links from the address the request arrived on,
    // which is rarely the address we configured: a Docker service name resolves to
    // the container IP, `localhost` to `127.0.0.1`, a reverse-proxy hostname to the
    // internal container. Any of those forms still points at the same Prowlarr, so a
    // link that already carries its /{id}/download proxy path must not be re-wrapped
    // — Prowlarr rejects a nested link with "Failed to normalize provided link".
    //
    // Only the returned link can carry that signal. A loopback or private address
    // there can only be the Prowlarr we just queried, since no public indexer hands
    // back a download link on one, and scheme and port may still differ — a reverse
    // proxy terminating TLS on 443 fronts a container answering HTTP on 9696. The
    // configured host being private says nothing about a candidate on a public host:
    // that is an external link Prowlarr still has to fetch on our behalf.
    if (candidate.hostname === "localhost" || isPrivateNetworkAddress(candidate.hostname)) {
      return true;
    }

    // Any other host has to be the configured Prowlarr hostname. Scheme and port are
    // allowed to differ: a proxy terminating TLS for `https://prowlarr.example.com`
    // forwards plain HTTP, so Prowlarr reflects `http://prowlarr.example.com/...` (and
    // sometimes its own port) back. The caller already requires this indexer's exact
    // /{id}/download path and a `link` parameter, so the hostname is what still has
    // to rule out an external link that merely mimics the proxy shape.
    return candidate.hostname === configured.hostname;
  }

  /**
   * Search for games using a Torznab indexer
   */
  async searchGames(
    indexer: Indexer,
    params: TorznabSearchParams,
    signal?: AbortSignal
  ): Promise<TorznabResponse> {
    if (!indexer.enabled) {
      throw new Error(`Indexer ${indexer.name} is disabled`);
    }

    const searchUrl = this.buildSearchUrl(indexer, params);

    torznabLogger.info(
      { indexer: indexer.name, url: searchUrl, params },
      "searching torznab indexer"
    );

    try {
      const originUrl = new URL(searchUrl);
      const sendsApiKey = indexerAllowsApiKey(indexer);
      const requireHttps = sendsApiKey && originUrl.protocol === "https:";

      const response = await safeFetch(searchUrl, {
        headers: {
          "User-Agent": "Questarr/1.0",
        },
        timeoutMs: getIndexerTimeoutMs(indexer),
        ...(signal ? { signal } : {}),
        requireHttps,
      });

      if (response.status === 429) {
        throw new IndexerRateLimitedError(
          "HTTP 429: Too Many Requests",
          parseRetryAfter(response.headers.get("Retry-After"))
        );
      }

      if (!response.ok) {
        const errorText = await response.text().catch(() => "No error details available");
        throw new Error(
          `HTTP ${response.status}: ${response.statusText} - ${errorText}` +
            withheldApiKeyHint(indexer, response.status)
        );
      }

      const xmlData = await response.text();
      torznabLogger.debug(
        { indexer: indexer.name, responseLength: xmlData.length },
        "received torznab response"
      );
      const result = this.parseResponse(xmlData, indexer.url, indexer);

      if (params.category && params.category.length > 0) {
        const requestedCats = params.category;
        const initialCount = result.items.length;

        result.items = result.items.filter((item) => {
          if (!item.category) return true;
          // Note: TorznabItem.category is a string (single category?)
          // or did I define it as string[]? Interface says string | undefined.
          // But parsing might put a single value.

          return requestedCats.some((reqCat) => {
            if (item.category === reqCat) return true;
            if (reqCat.endsWith("000") && item.category!.startsWith(reqCat.substring(0, 1))) {
              return true;
            }
            return false;
          });
        });

        if (result.items.length < initialCount) {
          torznabLogger.info(
            {
              indexer: indexer.name,
              filtered: initialCount - result.items.length,
              remaining: result.items.length,
            },
            "filtered torznab results by category"
          );
          result.total = result.items.length;
        }
      }

      return result;
    } catch (error) {
      torznabLogger.error({ indexerName: indexer.name, error }, `error searching indexer`);
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      throw new Error(`Failed to search indexer ${indexer.name}: ${errorMessage}`, {
        cause: error,
      });
    }
  }

  /**
   * Search multiple indexers and aggregate results
   */
  async searchMultipleIndexers(
    indexers: Indexer[],
    params: TorznabSearchParams,
    guard: SearchGuardOptions = {}
  ): Promise<{ results: TorznabResponse; errors: string[] }> {
    const enabledIndexers = indexers.filter((indexer) => indexer.enabled);

    if (enabledIndexers.length === 0) {
      throw new Error("No enabled indexers available");
    }

    const promises = enabledIndexers.map(async (indexer) => {
      try {
        const result = await guardedIndexerSearch(
          indexer.id,
          JSON.stringify([params.query, params.category, params.limit, params.offset]),
          guard,
          (signal) => this.searchGames(indexer, params, signal)
        );
        return { indexer: indexer.name, result, error: null };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : "Unknown error";
        return { indexer: indexer.name, result: null, error: errorMessage };
      }
    });

    const results = await Promise.allSettled(promises);
    const aggregatedItems: TorznabItem[] = [];
    const errors: string[] = [];

    results.forEach((result) => {
      if (result.status === "fulfilled") {
        const { indexer, result: searchResult, error } = result.value;
        if (error) {
          errors.push(`${indexer}: ${error}`);
        } else if (searchResult) {
          aggregatedItems.push(...searchResult.items);
        }
      } else {
        errors.push(`Unknown error: ${result.reason}`);
      }
    });

    // Sort by seeders (descending) and then by title
    aggregatedItems.sort((a, b) => {
      const seedersA = a.seeders || 0;
      const seedersB = b.seeders || 0;
      if (seedersA !== seedersB) {
        return seedersB - seedersA;
      }
      return a.title.localeCompare(b.title);
    });

    return {
      results: {
        items: aggregatedItems,
        total: aggregatedItems.length,
        offset: params.offset || 0,
      },
      errors,
    };
  }

  async logVersionInfo(indexer: Indexer): Promise<void> {
    try {
      const serverInfo = await this.fetchServerInfo(indexer);
      if (!serverInfo.title && !serverInfo.version) {
        torznabLogger.debug(
          { indexerId: indexer.id, indexer: indexer.name },
          "Torznab caps response did not expose version info"
        );
        return;
      }

      torznabLogger.info(
        {
          indexerId: indexer.id,
          indexer: indexer.name,
          protocol: indexer.protocol,
          serverTitle: serverInfo.title,
          serverVersion: serverInfo.version,
        },
        "Indexer version probe completed"
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      torznabLogger.warn(
        { indexerId: indexer.id, indexer: indexer.name, error: errorMessage },
        "Indexer version probe failed"
      );
    }
  }

  /**
   * Builds a Torznab search URL, omitting the API key when the indexer's transport
   * policy forbids sending it.
   */
  private buildSearchUrl(indexer: Indexer, params: TorznabSearchParams): string {
    const url = this.buildApiUrl(indexer.url);

    // Set common Torznab parameters
    url.searchParams.set("t", "search");
    if (indexerAllowsApiKey(indexer)) {
      url.searchParams.set("apikey", indexer.apiKey);
    }

    if (params.query) {
      url.searchParams.set("q", params.query);
    }

    url.searchParams.set(
      "cat",
      resolveSearchCategories(params.category, indexer.categories).join(",")
    );

    if (params.limit) {
      url.searchParams.set("limit", params.limit.toString());
    }

    if (params.offset) {
      url.searchParams.set("offset", params.offset.toString());
    }

    return url.toString();
  }

  /**
   * Reads server identity fields from a Torznab caps response, omitting the API key
   * when the indexer's transport policy forbids sending it.
   *
   * @throws When URL validation or the caps request fails.
   */
  private async fetchServerInfo(indexer: Indexer): Promise<TorznabServerInfo> {
    const url = this.buildApiUrl(indexer.url);
    url.searchParams.set("t", "caps");
    const sendsApiKey = indexerAllowsApiKey(indexer);
    if (sendsApiKey) {
      url.searchParams.set("apikey", indexer.apiKey);
    }

    if (!(await isSafeUrl(url.toString()))) {
      throw new Error(`Unsafe URL detected: ${url.toString()}`);
    }

    const response = await safeFetch(url.toString(), {
      headers: { "User-Agent": "Questarr/1.0" },
      signal: AbortSignal.timeout(30000),
      requireHttps: sendsApiKey && url.protocol === "https:",
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "No error details available");
      throw new Error(
        `HTTP ${response.status}: ${response.statusText} - ${errorText}` +
          withheldApiKeyHint(indexer, response.status)
      );
    }

    const xmlData = await response.text();
    const parsed = this.parser.parse(xmlData);
    const server = parsed.caps?.server;

    return {
      title: typeof server?.["@_title"] === "string" ? server["@_title"] : undefined,
      version: typeof server?.["@_version"] === "string" ? server["@_version"] : undefined,
    };
  }

  /**
   * Parse Torznab XML response
   */
  private parseResponse(xmlData: string, indexerUrl: string, indexer?: Indexer): TorznabResponse {
    try {
      const parsed = this.parser.parse(xmlData);

      if (!parsed.rss || !parsed.rss.channel) {
        // Some indexers return a Torznab <error> element instead of an RSS feed
        if (parsed.error) {
          const description =
            parsed.error["@_description"] ||
            parsed.error.description ||
            `Error code ${parsed.error["@_code"] ?? "unknown"}`;
          throw new Error(description);
        }
        throw new Error("Invalid Torznab response format");
      }

      const channel = parsed.rss.channel;
      let items: unknown[] = [];
      if (Array.isArray(channel.item)) items = channel.item;
      else if (channel.item) items = [channel.item];

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const torznabItems: TorznabItem[] = items.map((item: any) =>
        this.parseItem(item, indexerUrl, indexer)
      );

      const finalItems = torznabItems;

      // Filter results by category if specific categories were requested
      // We do this here because we have access to the params via closure if we move this logic up,
      // but parseResponse doesn't have params.
      // Wait, parseResponse doesn't accept params.
      // I need to filter in searchGames instead.

      return {
        items: finalItems,
        total: finalItems.length,
        offset: 0,
      };
    } catch (error) {
      torznabLogger.error({ error }, "error parsing Torznab response");
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      throw new Error(`Failed to parse response: ${errorMessage}`, { cause: error });
    }
  }

  /**
   * Points a download link at the configured indexer URL. Invalid URLs and non-HTTP links are
   * returned unchanged.
   */
  private rewriteLinkToIndexer(
    link: string,
    title: string,
    indexerUrl: string,
    indexer?: Indexer
  ): string {
    try {
      const linkUrl = new URL(link);
      // Only rewrite HTTP/HTTPS links
      if (linkUrl.protocol !== "http:" && linkUrl.protocol !== "https:") return link;
      const indexerUrlObj = new URL(indexerUrl);
      // Compare origins, not just hosts: a link that differs from the configured
      // URL only by scheme (Prowlarr behind TLS termination reflects http://) still
      // needs normalizing onto the endpoint we were told to use.
      // If the origin already matches (e.g. Prowlarr already returned its own proxy URL),
      // leave the link unchanged.
      if (linkUrl.origin === indexerUrlObj.origin) return link;

      // Check if this is a Prowlarr indexer URL (pattern: /{numericId}/api).
      // When Prowlarr returns a raw external download URL (e.g. from a Cloudflare-protected
      // indexer), a naive host swap would produce an invalid path on Prowlarr. Instead,
      // construct a proper Prowlarr download proxy URL so the request goes through
      // Prowlarr — which has FlareSolverr configured to bypass Cloudflare.
      const prowlarrMatch = /(?:^|\/)(\d+)\/api\/?$/i.exec(indexerUrlObj.pathname);
      if (prowlarrMatch && indexer?.apiKey) {
        return this.rewriteProwlarrLink(link, linkUrl, title, indexerUrlObj, indexer);
      }
      // Standard host rewrite for reverse-proxy / seedbox setups where the indexer
      // returns its internal address but should be reached via the configured URL.
      linkUrl.protocol = indexerUrlObj.protocol;
      linkUrl.host = indexerUrlObj.host;
      return linkUrl.toString();
    } catch {
      // Ignore invalid URLs or parsing errors
      return link;
    }
  }

  /** Rewrites a link for a Prowlarr indexer, wrapping external URLs in Prowlarr's proxy. */
  private rewriteProwlarrLink(
    link: string,
    linkUrl: URL,
    title: string,
    indexerUrlObj: URL,
    indexer: Indexer
  ): string {
    const expectedProxyPath = indexerUrlObj.pathname
      .replace(/\/api\/?$/i, "/download")
      .replace(/\/+$/, "");
    const normalizedLinkPath = linkUrl.pathname.replace(/\/+$/, "");
    const isProwlarrProxyUrl =
      /\/download$/i.test(normalizedLinkPath) &&
      linkUrl.searchParams.has("link") &&
      normalizedLinkPath.toLowerCase() === expectedProxyPath.toLowerCase() &&
      this.isSameProwlarrHost(linkUrl, indexerUrlObj);

    if (isProwlarrProxyUrl) {
      // Prowlarr already returned a proxy URL. Avoid double-wrapping when only
      // the host form differs (localhost vs 127.0.0.1, a Docker service name vs
      // the container IP it resolves to) by doing a host rewrite only.
      if (!indexerAllowsApiKey(indexer)) {
        linkUrl.searchParams.delete("apikey");
      }
      linkUrl.protocol = indexerUrlObj.protocol;
      linkUrl.host = indexerUrlObj.host;
      // Assigning `host` without a port leaves the previous port in place, which
      // would keep Prowlarr's internal port on a reverse-proxied configured URL.
      linkUrl.port = indexerUrlObj.port;
      return linkUrl.toString();
    }
    const prowlarrUrl = new URL(`${indexerUrlObj.protocol}//${indexerUrlObj.host}`);
    prowlarrUrl.pathname = indexerUrlObj.pathname.replace(/\/api\/?$/i, "/download");
    prowlarrUrl.searchParams.set("file", title || "download");
    prowlarrUrl.searchParams.set("link", Buffer.from(link).toString("base64"));
    if (indexerAllowsApiKey(indexer)) {
      prowlarrUrl.searchParams.set("apikey", indexer.apiKey);
    }
    return prowlarrUrl.toString();
  }

  /** Copies known Torznab attributes onto the item and returns the raw name/value map. */
  private applyTorznabAttributes(
    torznabItem: TorznabItem,
    attributes: Array<Record<string, string | undefined>>
  ) {
    const parsedAttributes: { [key: string]: string } = {};
    for (const attr of attributes) {
      const name = attr["@_name"];
      const value = attr["@_value"];
      if (!name || !value) continue;
      parsedAttributes[name] = value;
      switch (name) {
        case "size":
          torznabItem.size = parseInt(value);
          break;
        case "seeders":
          {
            const seeders = Number.parseInt(value, 10);
            if (Number.isFinite(seeders)) torznabItem.seeders = seeders;
          }
          break;
        case "grabs": {
          const grabs = Number.parseInt(value, 10);
          if (Number.isFinite(grabs)) torznabItem.grabs = grabs;
          break;
        }
        case "peers":
        case "leechers":
          torznabItem.leechers = parseInt(value);
          break;
        case "downloadvolumefactor":
          torznabItem.downloadVolumeFactor = parseFloat(value);
          break;
        case "uploadvolumefactor":
          torznabItem.uploadVolumeFactor = parseFloat(value);
          break;
        case "category":
          torznabItem.category = value;
          break;
        case "comments":
          torznabItem.comments = value;
          break;
      }
    }
    return parsedAttributes;
  }

  /**
   * Normalizes one Torznab item and rewrites download links to the configured indexer.
   * Generated Prowlarr proxy URLs include the API key only when transport policy permits it.
   */
  // XML parsing requires any due to dynamic structure
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private parseItem(item: any, indexerUrl: string, indexer?: Indexer): TorznabItem {
    const torznabItem: TorznabItem = {
      title: normalizeReleaseTitle(item.title) || "Unknown",
      link: item.link || item.guid || "",
      pubDate: item.pubDate || new Date().toISOString(),
      description: item.description,
      comments: item.comments,
      guid: item.guid,
      indexerId: indexer?.id,
      indexerName: indexer?.name,
      indexerUrl: indexer?.url,
    };

    // Parse enclosure for download link and size
    if (item.enclosure) {
      torznabItem.link = item.enclosure["@_url"] || torznabItem.link;
      torznabItem.size = parseInt(item.enclosure["@_length"]) || undefined;
    }

    // A usenet indexer added as Torznab still hands out .nzb files. Decide before the link is
    // rewritten: a Prowlarr proxy link wraps the original in base64.
    const enclosureType = String(item.enclosure?.["@_type"] ?? "").toLowerCase();
    if (enclosureType.includes("nzb") || isNzbLink(torznabItem.link)) {
      torznabItem.isNzb = true;
    }

    // Rewrite link to use indexer's configured URL (fix for proxies/seedboxes)
    if (torznabItem.link && indexerUrl) {
      torznabItem.link = this.rewriteLinkToIndexer(
        torznabItem.link,
        torznabItem.title,
        indexerUrl,
        indexer
      );
    }

    // Parse Torznab attributes
    if (item["torznab:attr"]) {
      const attributes = Array.isArray(item["torznab:attr"])
        ? item["torznab:attr"]
        : [item["torznab:attr"]];

      const parsedAttributes = this.applyTorznabAttributes(torznabItem, attributes);
      torznabItem.attributes = parsedAttributes;
    }

    if (torznabItem.category) {
      torznabLogger.debug(
        { title: torznabItem.title, category: torznabItem.category, indexer: indexer?.name },
        "parsed torznab item category"
      );
    }

    return torznabItem;
  }

  /**
   * Test connection to an indexer
   */
  async testConnection(indexer: Indexer): Promise<{ success: boolean; message: string }> {
    try {
      const testParams: TorznabSearchParams = {
        query: "test",
        limit: 1,
      };

      await this.searchGames(indexer, testParams);
      return { success: true, message: `Successfully connected to ${indexer.name}` };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      return { success: false, message: errorMessage };
    }
  }

  /**
   * Recursively collects <category>/<subcat> entries into a flat list,
   * composing each descendant's name as "parent > child" at every level --
   * caps responses can nest subcategories more than one level deep (e.g.
   * category > subcat > subcat), and earlier only direct children of the
   * top-level category were visited, silently dropping grandchildren.
   */
  private collectCapsCategories(
    node: unknown,
    parentName: string | undefined,
    categories: { id: string; name: string }[]
  ): void {
    const nodes = Array.isArray(node) ? node : [node];
    nodes.forEach((cat: unknown) => {
      if (!this.isRecord(cat)) return;
      const id = this.asScalarString(cat["@_id"]);
      const ownName =
        this.asScalarString(cat["@_name"]) ?? this.asScalarString(cat["#text"]) ?? `Category ${id}`;
      const fullName = parentName ? `${parentName} > ${ownName}` : ownName;
      if (id) {
        categories.push({ id, name: fullName });
      }

      // Torznab caps commonly nest subcategories under a parent category
      // (e.g. parent "PC" containing subcat "PC/Games" id 4050) -- descend
      // into them too, since these are the specific, useful IDs indexers
      // actually expect in search requests.
      const subcatNode = cat["subcat"];
      if (subcatNode !== undefined) {
        this.collectCapsCategories(subcatNode, fullName, categories);
      }
    });
  }

  private parseCapsCategories(xmlData: string): { id: string; name: string }[] {
    const parsed: unknown = this.parser.parse(xmlData);
    const categories: { id: string; name: string }[] = [];

    const categoryNode = this.getCapsCategoryNode(parsed);
    if (!categoryNode) {
      return categories;
    }

    this.collectCapsCategories(categoryNode, undefined, categories);

    return categories;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }

  /** Narrows a caps XML attribute value to a string, accepting only string/number scalars. */
  private asScalarString(value: unknown): string | undefined {
    if (typeof value === "string") return value;
    if (typeof value === "number") return String(value);
    return undefined;
  }

  private getCapsCategoryNode(parsed: unknown): unknown {
    if (!this.isRecord(parsed)) return undefined;
    const caps = parsed["caps"];
    if (!this.isRecord(caps)) return undefined;
    const categories = caps["categories"];
    if (!this.isRecord(categories)) return undefined;
    return categories["category"];
  }

  /**
   * Get available categories from an indexer. See discoverCapsCategories
   * for the retry/fallback behavior.
   */
  async getCategories(indexer: Indexer): Promise<{ id: string; name: string }[]> {
    return discoverCapsCategories({
      indexer,
      buildApiUrl: this.buildApiUrl.bind(this),
      assertAllowed: () => {
        if (!indexer.enabled) {
          throw new Error(`Indexer ${indexer.name} is disabled`);
        }
      },
      fetchHeaders: { "User-Agent": "Questarr/1.0" },
      parseCaps: (xmlData) => this.parseCapsCategories(xmlData),
      fallback: DEFAULT_GAME_CATEGORIES,
      logger: torznabLogger,
      protocolName: "torznab",
    });
  }
}

export const torznabClient = new TorznabClient();
