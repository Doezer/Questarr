import { type Indexer } from "../shared/schema.js";
import { torznabLogger } from "./logger.js";
import { safeFetch } from "./ssrf.js";
import { normalizeProwlarrUrl } from "./url-utils.js";
import { ProwlarrRequestError } from "./prowlarr-errors.js";

// The few fields this client reads; anything else in the reply is passed through untouched.
function isIndexerLike(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "number" &&
    typeof item.name === "string" &&
    typeof item.protocol === "string"
  );
}

interface ProwlarrIndexer {
  id: number;
  name: string;
  fields: Array<{ name: string; value?: string }>;
  implementationName: string;
  implementation: string;
  configContract: string;
  infoLink: string;
  message: {
    title: string;
    text: string;
    link: string;
  };
  tags: number[];
  added: string;
  appProfileId: number;
  protocol: string;
  priority: number;
  enable: boolean;
  indexerUrls: string[];
  apiKey?: string; // Sometimes exposed
}

/** Settings the user chose in the sync dialog, applied to every imported indexer. */
export interface ProwlarrSyncOverrides {
  allowInsecureLan?: boolean | undefined;
  priority?: number | undefined;
  categories?: string[] | undefined;
}

export class ProwlarrClient {
  /**
   * Fetch all indexers from Prowlarr and convert them to Questarr Indexer format
   */
  async getIndexers(
    prowlarrUrl: string,
    apiKey: string,
    overrides: ProwlarrSyncOverrides = {}
  ): Promise<Partial<Indexer>[]> {
    // Normalize URL
    const baseUrl = normalizeProwlarrUrl(prowlarrUrl);

    const apiUrl = `${baseUrl}/api/v1/indexer`;

    try {
      const response = await safeFetch(apiUrl, {
        headers: {
          "X-Api-Key": apiKey,
          "User-Agent": "Questarr/1.0",
        },
        signal: AbortSignal.timeout(30000),
        requireHttps: overrides.allowInsecureLan !== true,
        // The key is scoped to this configured endpoint, even when HTTP is opted in.
        redirect: "manual",
      }).catch((error: unknown) => {
        // A wrong host or port, a timeout, or an http:// URL without the opt-in
        throw new ProwlarrRequestError(0, error instanceof Error ? error.message : String(error));
      });

      if (!response.ok) {
        throw new ProwlarrRequestError(response.status, response.statusText);
      }

      const body: unknown = await response.json().catch(() => {
        throw new ProwlarrRequestError(0, "the reply was not a list of indexers");
      });
      if (!Array.isArray(body) || !body.every(isIndexerLike)) {
        throw new ProwlarrRequestError(0, "the reply was not a list of indexers");
      }
      const prowlarrIndexers = body as ProwlarrIndexer[];

      torznabLogger.info(
        {
          count: prowlarrIndexers.length,
          details: prowlarrIndexers.map((i) => ({
            name: i.name,
            protocol: i.protocol,
            appProfileId: i.appProfileId,
          })),
        },
        "Fetched indexers from Prowlarr"
      );

      // Filter for Torznab (torrent) and Newznab (usenet) compatible indexers
      // We accept both torrent and usenet protocol indexers.
      // appProfileId check removed as it might filter out valid indexers assigned to profiles.
      const compatibleIndexers = prowlarrIndexers.filter(
        (idx) => idx.protocol === "torrent" || idx.protocol === "usenet"
      );

      torznabLogger.info(
        {
          count: compatibleIndexers.length,
          torrent: compatibleIndexers.filter((i) => i.protocol === "torrent").length,
          usenet: compatibleIndexers.filter((i) => i.protocol === "usenet").length,
        },
        "Filtered compatible Torznab and Newznab indexers"
      );

      // Sending the key over plain HTTP needs the user's explicit opt-in from
      // the sync dialog; it is never inferred from the URL scheme. Left
      // undefined, an existing indexer keeps whatever it had.
      const { allowInsecureLan } = overrides;

      return compatibleIndexers.map((idx) => {
        // Construct Torznab/Newznab URL
        // Prowlarr exposes Torznab feed at /<indexerId>/api for torrents
        // and Newznab feed at /<indexerId>/api for usenet
        const indexerUrl = `${baseUrl}/${idx.id}/api`;

        // Determine protocol: torrent -> torznab, usenet -> newznab
        const protocol = idx.protocol === "usenet" ? "newznab" : "torznab";

        return {
          name: idx.name,
          url: indexerUrl,
          apiKey: apiKey, // Prowlarr uses the main API key for all indexer feeds by default
          protocol: protocol as "torznab" | "newznab",
          enabled: idx.enable,
          priority: overrides.priority ?? idx.priority,
          rssEnabled: true,
          autoSearchEnabled: true,
          ...(allowInsecureLan === undefined ? {} : { allowInsecureLan }),
          // Categories differ per indexer, so they are only set when the user
          // picked some in the dialog. Leaving them out keeps the categories
          // already chosen on an existing indexer instead of wiping them.
          ...(overrides.categories?.length ? { categories: overrides.categories } : {}),
        };
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown error";
      torznabLogger.error(
        { error: errorMessage, url: prowlarrUrl },
        "Failed to sync from Prowlarr"
      );
      throw error;
    }
  }
}

export const prowlarrClient = new ProwlarrClient();
