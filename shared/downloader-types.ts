export const USENET_DOWNLOADER_TYPES = ["sabnzbd", "nzbget"] as const;

export const TORRENT_DOWNLOADER_TYPES = [
  "transmission",
  "rtorrent",
  "qbittorrent",
  "synology",
  "deluge",
  "realdebrid",
  "torbox",
  "alldebrid",
] as const;

export function isUsenetDownloaderType(type: string): boolean {
  return (USENET_DOWNLOADER_TYPES as readonly string[]).includes(type);
}

/** Downloaders that accept NZBs: the usenet clients, plus TorBox which handles both kinds. */
export function isUsenetCapableDownloaderType(type: string): boolean {
  return isUsenetDownloaderType(type) || type === "torbox";
}

/** TorBox keeps torrents and usenet downloads in separate id spaces; usenet ids carry this prefix. */
export const TORBOX_USENET_ID_PREFIX = "nzb";

export function isTorBoxUsenetId(id: string): boolean {
  return /^nzb[0-9]+$/.test(id);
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
  if (downloader.type === "realdebrid" || downloader.type === "alldebrid") return true;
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

// -- Per-hoster daily traffic caps ---------------------------------------------------------------

const BYTES_PER_GB = 1024 ** 3;

/** A daily traffic limit for one file hoster (a domain), in bytes. */
export interface HosterCap {
  host: string;
  bytesPerDay: number;
}

/** Longest hostname DNS allows; anything longer is not a hoster. */
const MAX_HOSTNAME_LENGTH = 253;

/**
 * A hoster domain as written by the user ("https://www.Rapidgator.net:443/file" ->
 * "rapidgator.net"): lowercase, no scheme, credentials, port, path or leading "www.". Empty when
 * the input cannot be a hostname.
 */
export function normalizeHosterName(input: string): string {
  // Linear-time steps only: this runs on every saved cap key.
  let host = input.trim().toLowerCase();
  const scheme = host.indexOf("://");
  if (scheme > 0 && scheme <= 10) host = host.slice(scheme + 3);
  for (const separator of ["/", "?", "#"]) {
    const at = host.indexOf(separator);
    if (at >= 0) host = host.slice(0, at);
  }
  const credentials = host.lastIndexOf("@");
  if (credentials >= 0) host = host.slice(credentials + 1);
  const port = host.lastIndexOf(":");
  if (port >= 0 && /^[0-9]*$/.test(host.slice(port + 1))) host = host.slice(0, port);
  if (host.startsWith("www.")) host = host.slice(4);
  let end = host.length;
  while (end > 0 && host.charAt(end - 1) === ".") end--;
  host = host.slice(0, end);
  return host.length > MAX_HOSTNAME_LENGTH ? "" : host;
}

/**
 * Per-hoster daily traffic caps from a downloader's `settings` JSON (`hosterCaps`, a map of hoster
 * domain to gigabytes per day). Entries that are not a positive number are ignored.
 */
export function getHosterCaps(settingsJson: string | null | undefined): HosterCap[] {
  if (!settingsJson) return [];
  try {
    const parsed: unknown = JSON.parse(settingsJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const raw = (parsed as { hosterCaps?: unknown }).hosterCaps;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const caps: HosterCap[] = [];
    for (const [name, gigabytes] of Object.entries(raw)) {
      const host = normalizeHosterName(name);
      if (host && typeof gigabytes === "number" && Number.isFinite(gigabytes) && gigabytes > 0) {
        caps.push({ host, bytesPerDay: Math.round(gigabytes * BYTES_PER_GB) });
      }
    }
    return caps;
  } catch {
    // Malformed settings mean no caps.
    return [];
  }
}

/** The cap that applies to a link's hostname (an exact domain or one of its subdomains). */
export function findHosterCap(caps: HosterCap[], hostname: string): HosterCap | undefined {
  const host = normalizeHosterName(hostname);
  return caps.find((cap) => host === cap.host || host.endsWith(`.${cap.host}`));
}

/** Today's date in UTC (YYYY-MM-DD): the day a daily cap counts in. */
export function capDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Whether a part of `size` bytes still fits in a cap that has `used` bytes used today. */
export function fitsHosterCap(cap: HosterCap, used: number, size: number): boolean {
  // The first part of a day always goes through, even one bigger than the whole cap.
  return used === 0 || used + size <= cap.bytesPerDay;
}

export function formatGigabytes(bytes: number): string {
  const value = bytes / BYTES_PER_GB;
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} GB`;
}
