export const USENET_DOWNLOADER_TYPES = ["sabnzbd", "nzbget"] as const;

export const TORRENT_DOWNLOADER_TYPES = [
  "transmission",
  "rtorrent",
  "qbittorrent",
  "synology",
  "deluge",
  "realdebrid",
  "torbox",
] as const;

export function isUsenetDownloaderType(type: string): boolean {
  return (USENET_DOWNLOADER_TYPES as readonly string[]).includes(type);
}

export function isTorrentDownloaderType(type: string): boolean {
  return (TORRENT_DOWNLOADER_TYPES as readonly string[]).includes(type);
}

export type TorBoxFetchMode = "local" | "linkOnly";

/**
 * How a TorBox downloader delivers finished files, from its free-form `settings` JSON:
 * `local` copies them to the staging folder and imports them, `linkOnly` just exposes a
 * download link. Link-only is the default: only an explicit `local` copies files.
 */
export function getTorBoxFetchMode(settingsJson: string | null | undefined): TorBoxFetchMode {
  if (!settingsJson) return "linkOnly";
  try {
    const parsed: unknown = JSON.parse(settingsJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return (parsed as { fetchMode?: unknown }).fetchMode === "local" ? "local" : "linkOnly";
    }
  } catch {
    // Malformed settings fall back to the default.
  }
  return "linkOnly";
}

/** Whether a downloader only exposes links: nothing is fetched to this server or imported. */
export function isLinkOnlyDownloader(downloader: {
  type: string;
  settings?: string | null | undefined;
}): boolean {
  return downloader.type === "torbox" && getTorBoxFetchMode(downloader.settings) === "linkOnly";
}

/** Whether a downloader can fetch file-hoster (direct-download) links and stage them locally. */
export function canFetchHosterLinks(downloader: {
  type: string;
  settings?: string | null | undefined;
}): boolean {
  if (downloader.type === "realdebrid") return true;
  return downloader.type === "torbox" && !isLinkOnlyDownloader(downloader);
}

export type TorBoxSeedMode = "default" | "auto" | "seed" | "never";

export const TORBOX_SEED_MODES: readonly TorBoxSeedMode[] = ["default", "auto", "seed", "never"];

export interface TorBoxOptions {
  /** Only add torrents TorBox already has in its cache (`add_only_if_cached`). */
  cachedOnly: boolean;
  /** Seeding preference sent to TorBox; `default` leaves the account setting alone. */
  seedMode: TorBoxSeedMode;
  /** Send torrents flagged private by their .torrent file. Refused unless this is on. */
  allowPrivate: boolean;
}

/** The `seed` form value TorBox expects: 1 auto, 2 seed, 3 do not seed. */
export const TORBOX_SEED_VALUES: Record<Exclude<TorBoxSeedMode, "default">, number> = {
  auto: 1,
  seed: 2,
  never: 3,
};

/** TorBox add options from a downloader's `settings` JSON. Safe defaults: nothing special, no private torrents. */
export function getTorBoxOptions(settingsJson: string | null | undefined): TorBoxOptions {
  const options: TorBoxOptions = { cachedOnly: false, seedMode: "default", allowPrivate: false };
  if (!settingsJson) return options;
  try {
    const parsed: unknown = JSON.parse(settingsJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const raw = parsed as { cachedOnly?: unknown; seedMode?: unknown; allowPrivate?: unknown };
      options.cachedOnly = raw.cachedOnly === true;
      options.allowPrivate = raw.allowPrivate === true;
      if (TORBOX_SEED_MODES.includes(raw.seedMode as TorBoxSeedMode)) {
        options.seedMode = raw.seedMode as TorBoxSeedMode;
      }
    }
  } catch {
    // Malformed settings fall back to the defaults.
  }
  return options;
}
