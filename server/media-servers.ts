/**
 * Plex and Jellyfin as media-server targets. When an import brings a soundtrack into the library,
 * the server is asked to rescan, so the album shows up without a manual scan. Only soundtracks
 * trigger it: Questarr's other media (manuals, trailers) never land in a media-server library.
 *
 * Settings live in system_config, one row per server, with the credential encrypted. Off by default.
 */
import { storage } from "./storage.js";
import { logger } from "./logger.js";
import { safeFetch } from "./ssrf.js";
import path from "node:path";
import fs from "fs-extra";
import { AUDIO_MIME_TYPES, musicOnly, scanSoundtrack, SOUNDTRACK_FOLDER_RE } from "./soundtrack.js";

export const MEDIA_SERVER_KINDS = ["plex", "jellyfin"] as const;
export type MediaServerKind = (typeof MEDIA_SERVER_KINDS)[number];

export interface MediaServerSettings {
  enabled: boolean;
  url: string;
  /** Plex token, or Jellyfin API key. */
  secret: string;
  /** Library names to rescan. Empty means every library. */
  libraries: string[];
}

export class MediaServerError extends Error {}

/** A server that does not answer must not hold a detached task for long. Tests shorten it. */
export const mediaServerTimeouts = { requestMs: 15_000 };
const MAX_LIBRARIES = 50;

export const EMPTY_MEDIA_SERVER: MediaServerSettings = {
  enabled: false,
  url: "",
  secret: "",
  libraries: [],
};

const configKey = (kind: MediaServerKind) => `mediaserver.${kind}`;

/** Drops trailing slashes without a regex (a long run of slashes backtracks badly). */
export function normalizeMediaServerUrl(url: string): string {
  let result = url.trim();
  while (result.endsWith("/")) result = result.slice(0, -1);
  return result;
}

/** Trims, drops blanks and repeats (case-insensitively), and caps the list. */
export function normalizeLibraryNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    result.push(name);
    if (result.length >= MAX_LIBRARIES) break;
  }
  return result;
}

// Loaded on demand: credential-crypto opens the database, and ImportManager (which imports this
// module) is loaded by code that must not touch it at import time.
const credentials = () => import("./credential-crypto.js");

export async function readMediaServerSettings(kind: MediaServerKind): Promise<MediaServerSettings> {
  const raw = await storage.getSystemConfig(configKey(kind));
  let saved: Partial<MediaServerSettings> = {};
  try {
    saved = (raw ? (JSON.parse(raw) as Partial<MediaServerSettings> | null) : null) ?? {};
  } catch {
    // An unreadable row counts as not configured.
  }
  return {
    enabled: saved.enabled === true,
    url: typeof saved.url === "string" ? saved.url : "",
    secret:
      (await (
        await credentials()
      ).decryptCredential(typeof saved.secret === "string" ? saved.secret : "")) ?? "",
    libraries: Array.isArray(saved.libraries)
      ? normalizeLibraryNames(saved.libraries.filter((n): n is string => typeof n === "string"))
      : [],
  };
}

export async function writeMediaServerSettings(
  kind: MediaServerKind,
  settings: MediaServerSettings
): Promise<void> {
  await storage.setSystemConfig(
    configKey(kind),
    JSON.stringify({
      ...settings,
      url: normalizeMediaServerUrl(settings.url),
      libraries: normalizeLibraryNames(settings.libraries),
      secret: await (await credentials()).encryptCredential(settings.secret),
    })
  );
}

export function isMediaServerConfigured(settings: MediaServerSettings): boolean {
  return settings.url !== "" && settings.secret !== "";
}

/** Fetch errors are reduced to their code: the URL may carry a token and must not be echoed. */
async function call(
  url: string,
  init: { method?: string; headers: Record<string, string> },
  what: string
): Promise<Response> {
  let response: Response;
  try {
    response = await safeFetch(url, {
      allowPrivate: true,
      // The credential must not follow a redirect to another address.
      redirect: "error",
      timeoutMs: mediaServerTimeouts.requestMs,
      ...init,
    });
  } catch (error) {
    const cause = (error as { cause?: { code?: unknown; message?: unknown } }).cause;
    if (/redirect/i.test(String(cause?.message ?? (error as Error).message))) {
      throw new MediaServerError(
        `${what} redirected the request. Use the address it redirects to (for example its https address)`
      );
    }
    const code = cause?.code;
    const codeSuffix = typeof code === "string" ? ` (${code})` : "";
    throw new MediaServerError(`Could not reach ${what}${codeSuffix}`);
  }
  if (response.status === 401 || response.status === 403) {
    throw new MediaServerError(`${what} refused the credentials`);
  }
  if (!response.ok) throw new MediaServerError(`${what} answered ${response.status}`);
  return response;
}

/** A library listing is a few kilobytes; anything near this is not a media server. */
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new RangeError("response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function json(response: Response, what: string): Promise<unknown> {
  try {
    return JSON.parse(await readLimited(response));
  } catch {
    throw new MediaServerError(`This address does not look like ${what}`);
  }
}

interface Library {
  /** What the server wants in the refresh call. */
  id: string;
  name: string;
}

interface MediaServerClient {
  libraries(): Promise<Library[]>;
  /** Asks for a rescan of these libraries, or of everything when `only` is null. */
  refresh(only: Library[] | null): Promise<void>;
}

/** Called before each request that changes something; throws to stop a rescan that is out of date. */
type Guard = () => Promise<void>;

/** The saved settings no longer allow this rescan. It is dropped without a status. */
class RescanSuperseded extends Error {}

function plexClient(settings: MediaServerSettings, guard?: Guard): MediaServerClient {
  const headers = { "X-Plex-Token": settings.secret, Accept: "application/json" };
  return {
    async libraries() {
      const body = (await json(
        await call(`${settings.url}/library/sections`, { headers }, "Plex"),
        "a Plex server"
      )) as { MediaContainer?: { Directory?: { key?: string; title?: string }[] } };
      const directories = body?.MediaContainer?.Directory;
      if (!Array.isArray(directories)) {
        throw new MediaServerError("This address does not look like a Plex server");
      }
      return directories.flatMap((d) =>
        d.key && d.title ? [{ id: String(d.key), name: String(d.title) }] : []
      );
    },
    async refresh(only) {
      const targets = only ?? (await this.libraries());
      // Nothing to ask is not a success: say so instead of reporting a sent request.
      if (targets.length === 0) throw new MediaServerError("Plex has no libraries to rescan");
      for (const library of targets) {
        await guard?.();
        await call(
          `${settings.url}/library/sections/${encodeURIComponent(library.id)}/refresh`,
          { headers },
          "Plex"
        );
      }
    },
  };
}

function jellyfinClient(settings: MediaServerSettings, guard?: Guard): MediaServerClient {
  // The header form: Jellyfin 12 no longer accepts the legacy api_key query parameter by default.
  const headers = {
    Authorization: `MediaBrowser Token="${encodeURIComponent(settings.secret)}"`,
    Accept: "application/json",
  };
  return {
    async libraries() {
      const body = (await json(
        await call(`${settings.url}/Library/VirtualFolders`, { headers }, "Jellyfin"),
        "a Jellyfin server"
      )) as { ItemId?: string; Name?: string }[];
      if (!Array.isArray(body)) {
        throw new MediaServerError("This address does not look like a Jellyfin server");
      }
      return body.flatMap((f) =>
        f.ItemId && f.Name ? [{ id: String(f.ItemId), name: String(f.Name) }] : []
      );
    },
    async refresh(only) {
      if (only === null) {
        await guard?.();
        await call(`${settings.url}/Library/Refresh`, { method: "POST", headers }, "Jellyfin");
        return;
      }
      for (const library of only) {
        await guard?.();
        await call(
          `${settings.url}/Items/${encodeURIComponent(library.id)}/Refresh?Recursive=true`,
          { method: "POST", headers },
          "Jellyfin"
        );
      }
    },
  };
}

export function createMediaServerClient(
  kind: MediaServerKind,
  settings: MediaServerSettings,
  guard?: Guard
): MediaServerClient {
  return kind === "plex" ? plexClient(settings, guard) : jellyfinClient(settings, guard);
}

/** Matches the configured names to the server's libraries, case-insensitively. */
function pickLibraries(all: Library[], wanted: string[]): { found: Library[]; missing: string[] } {
  const found: Library[] = [];
  const missing: string[] = [];
  for (const name of wanted) {
    const match = all.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (match) found.push(match);
    else missing.push(name);
  }
  return { found, missing };
}

/**
 * Checks the address, the credential and the library names without starting a scan. Returns the
 * server's library names, so the page can show what to type.
 */
export async function testMediaServer(
  kind: MediaServerKind,
  settings: MediaServerSettings
): Promise<string[]> {
  const all = await createMediaServerClient(kind, settings).libraries();
  const { missing } = pickLibraries(all, settings.libraries);
  if (missing.length > 0) {
    const missingNames = missing.map((n) => `"${n}"`).join(", ");
    const available = all.map((l) => l.name).join(", ") || "none";
    throw new MediaServerError(`No library named ${missingNames}. Available: ${available}`);
  }
  return all.map((l) => l.name);
}

export interface MediaServerStatus {
  /** The address the request went to: a status for another address is not shown. */
  url: string;
  /** ISO time of the last automatic refresh, or null when none ran yet. */
  at: string | null;
  ok: boolean;
  error: string | null;
}

const statusKey = (kind: MediaServerKind) => `mediaserver.${kind}.status`;

export async function readMediaServerStatus(
  kind: MediaServerKind,
  currentUrl: string
): Promise<MediaServerStatus> {
  const none = { url: currentUrl, at: null, ok: true, error: null };
  try {
    const raw = await storage.getSystemConfig(statusKey(kind));
    const saved = (raw ? JSON.parse(raw) : null) as Partial<MediaServerStatus> | null;
    if (!saved || typeof saved.at !== "string" || saved.url !== currentUrl) return none;
    return {
      url: currentUrl,
      at: saved.at,
      ok: saved.ok !== false,
      error: typeof saved.error === "string" ? saved.error : null,
    };
  } catch {
    return none;
  }
}

async function recordStatus(kind: MediaServerKind, url: string, error: unknown): Promise<void> {
  const status: MediaServerStatus = {
    url,
    at: new Date().toISOString(),
    ok: error === null,
    error: null,
  };
  if (error !== null) status.error = error instanceof Error ? error.message : "Refresh failed";
  try {
    await storage.setSystemConfig(statusKey(kind), JSON.stringify(status));
  } catch (statusError) {
    logger.debug({ statusError }, "Could not record the media server status");
  }
}

/** Rescans the configured libraries (all of them when none are named). */
export async function refreshMediaServer(
  kind: MediaServerKind,
  settings: MediaServerSettings,
  guard?: Guard
): Promise<void> {
  const client = createMediaServerClient(kind, settings, guard);
  if (settings.libraries.length === 0) {
    await client.refresh(null);
    return;
  }
  const { found, missing } = pickLibraries(await client.libraries(), settings.libraries);
  // Reported, not skipped: a misspelled name must show in the settings, not look like success.
  if (found.length > 0) await client.refresh(found);
  if (missing.length > 0) {
    const missingNames = missing.map((n) => `"${n}"`).join(", ");
    const rescanNote = found.length > 0 ? " (the others were rescanned)" : "";
    throw new MediaServerError(`No library named ${missingNames}${rescanNote}`);
  }
}

/** True when what was imported is, or holds, a soundtrack. */
async function importedSoundtrack(imported: string): Promise<boolean> {
  const stat = await fs.stat(imported).catch(() => null);
  if (!stat) return false;
  // A single audio file has no folder to walk.
  if (stat.isFile()) return path.extname(imported).toLowerCase() in AUDIO_MIME_TYPES;
  const tracks = await scanSoundtrack(imported);
  if (musicOnly(tracks).length > 0) return true;
  // A large album placed straight into a folder named like a soundtrack still counts.
  return tracks.length > 0 && SOUNDTRACK_FOLDER_RE.test(path.basename(imported));
}

/**
 * Detached, like the other library targets: a media-server outage never fails an import. Does
 * nothing unless a server is enabled and the imported folder holds a soundtrack.
 */
export function requestMediaServerRefreshAfterImport(libraryPath: string): void {
  void (async () => {
    try {
      const enabled: [MediaServerKind, MediaServerSettings][] = [];
      for (const kind of MEDIA_SERVER_KINDS) {
        const settings = await readMediaServerSettings(kind);
        if (settings.enabled && isMediaServerConfigured(settings)) enabled.push([kind, settings]);
      }
      if (enabled.length === 0) return;
      if (!(await importedSoundtrack(libraryPath))) return;
      for (const [kind] of enabled) {
        // The detection above takes a while: use what is saved now, and skip a server that was
        // disabled in the meantime. Settings are read again before every request that changes
        // something, so that disabling or repointing during a rescan stops the rest of it.
        const settings = await readMediaServerSettings(kind);
        if (!settings.enabled || !isMediaServerConfigured(settings)) continue;
        const guard: Guard = async () => {
          const now = await readMediaServerSettings(kind);
          if (!now.enabled || !isMediaServerConfigured(now) || now.url !== settings.url) {
            throw new RescanSuperseded();
          }
        };
        try {
          await refreshMediaServer(kind, settings, guard);
          await recordStatus(kind, settings.url, null);
          logger.info({ kind }, "Asked the media server to rescan after a soundtrack import");
        } catch (error) {
          if (error instanceof RescanSuperseded) continue;
          await recordStatus(kind, settings.url, error);
          logger.warn({ kind, error }, "Could not ask the media server to rescan");
        }
      }
    } catch (error) {
      logger.warn({ error }, "Media server refresh after an import failed");
    }
  })();
}
