/**
 * Self-hosted music servers (Subsonic API such as Navidrome, or Jellyfin) used to play a game's
 * soundtrack when it has none on disk. Settings live in system_config with the secret encrypted;
 * audio is proxied, so the browser never sees the server's address or credentials.
 *
 * Another source can be added by implementing MusicProvider.
 */
import crypto from "node:crypto";
import { storage } from "./storage.js";
import { safeFetch } from "./ssrf.js";
import { decryptCredential, encryptCredential } from "./credential-crypto.js";

export const MUSIC_PROVIDERS = ["subsonic", "jellyfin"] as const;
export type MusicProviderId = (typeof MUSIC_PROVIDERS)[number];

export interface MusicServerSettings {
  provider: MusicProviderId;
  url: string;
  /** Subsonic only. */
  username: string;
  /** Subsonic password, or Jellyfin API key. */
  secret: string;
}

export interface MusicAlbum {
  id: string;
  name: string;
  artist: string;
  trackCount: number | null;
}

export interface MusicTrack {
  id: string;
  title: string;
  folder: string;
  format: string;
  size: number;
}

export interface MusicProvider {
  test(): Promise<void>;
  searchAlbums(query: string): Promise<MusicAlbum[]>;
  albumTracks(albumId: string): Promise<MusicTrack[]>;
  openStream(trackId: string, range: string | undefined, signal: AbortSignal): Promise<Response>;
}

export class MusicServerError extends Error {}

const KEYS = {
  provider: "music.provider",
  url: "music.url",
  username: "music.username",
  secret: "music.secret",
} as const;

export const MUSIC_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const SEARCH_LIMIT = 20;

export function normalizeServerUrl(url: string): string {
  let result = url.trim();
  // A loop, not /\/+$/: that pattern backtracks badly on a long run of slashes.
  while (result.endsWith("/")) result = result.slice(0, -1);
  return result;
}

export async function readMusicServerSettings(): Promise<MusicServerSettings> {
  const [provider, url, username, secret] = await Promise.all(
    [KEYS.provider, KEYS.url, KEYS.username, KEYS.secret].map((k) => storage.getSystemConfig(k))
  );
  return {
    provider: provider === "jellyfin" ? "jellyfin" : "subsonic",
    url: url ?? "",
    username: username ?? "",
    secret: (await decryptCredential(secret ?? "")) ?? "",
  };
}

export async function writeMusicServerSettings(settings: MusicServerSettings): Promise<void> {
  await storage.setSystemConfigBatch([
    { key: KEYS.provider, value: settings.provider },
    { key: KEYS.url, value: normalizeServerUrl(settings.url) },
    { key: KEYS.username, value: settings.username },
    { key: KEYS.secret, value: await encryptCredential(settings.secret) },
  ]);
}

export function isConfigured(settings: MusicServerSettings): boolean {
  if (!settings.url || !settings.secret) return false;
  return settings.provider === "jellyfin" || settings.username !== "";
}

/**
 * The request URL can carry an auth token (Subsonic), so failures are reported without it: fetch
 * errors are reduced to their code and never passed on.
 */
async function request(url: string, init: Parameters<typeof safeFetch>[1]): Promise<Response> {
  try {
    return await safeFetch(url, {
      allowPrivate: true,
      // Credentials must not follow a redirect to another address.
      redirect: "error",
      ...init,
    });
  } catch (error) {
    const code = (error as { cause?: { code?: unknown } }).cause?.code;
    throw new MusicServerError(
      `Could not reach the music server${typeof code === "string" ? ` (${code})` : ""}`
    );
  }
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    throw new MusicServerError(
      response.status === 401 || response.status === 403
        ? "The music server refused the credentials"
        : `The music server answered ${response.status}`
    );
  }
  try {
    return await response.json();
  } catch {
    throw new MusicServerError("The music server did not answer with JSON. Check the address.");
  }
}

interface SubsonicSong {
  id: string;
  title?: string;
  suffix?: string;
  size?: number;
  discNumber?: number;
}

interface SubsonicBody {
  status?: string;
  error?: { message?: string };
  searchResult3?: {
    album?: { id: string; name?: string; title?: string; artist?: string; songCount?: number }[];
  };
  album?: { song?: SubsonicSong[] };
}

function subsonicProvider(settings: MusicServerSettings): MusicProvider {
  const url = (method: string, params: Record<string, string>) => {
    const salt = crypto.randomBytes(12).toString("hex");
    // MD5 is what the Subsonic token scheme prescribes; the password itself is never sent.
    const token = crypto
      .createHash("md5") // NOSONAR
      .update(settings.secret + salt)
      .digest("hex");
    const query = new URLSearchParams({
      ...params,
      u: settings.username,
      t: token,
      s: salt,
      v: "1.16.1",
      c: "questarr",
      f: "json",
    });
    return `${settings.url}/rest/${method}.view?${query.toString()}`;
  };

  const call = async (method: string, params: Record<string, string>): Promise<SubsonicBody> => {
    const json = (await readJson(await request(url(method, params), {}))) as {
      "subsonic-response"?: SubsonicBody;
    };
    const body = json?.["subsonic-response"];
    if (!body) throw new MusicServerError("This address does not speak the Subsonic API");
    if (body.status !== "ok") {
      throw new MusicServerError(body.error?.message ?? "The music server reported an error");
    }
    return body;
  };

  return {
    async test() {
      await call("ping", {});
    },
    async searchAlbums(query) {
      const body = await call("search3", {
        query,
        albumCount: String(SEARCH_LIMIT),
        artistCount: "0",
        songCount: "0",
      });
      return (body.searchResult3?.album ?? []).map((a) => ({
        id: String(a.id),
        name: a.name ?? a.title ?? "",
        artist: a.artist ?? "",
        trackCount: a.songCount ?? null,
      }));
    },
    async albumTracks(albumId) {
      const body = await call("getAlbum", { id: albumId });
      return (body.album?.song ?? []).map((s) => ({
        id: String(s.id),
        title: s.title ?? "Untitled",
        folder: (s.discNumber ?? 1) > 1 ? `Disc ${s.discNumber}` : "",
        format: s.suffix ?? "",
        size: s.size ?? 0,
      }));
    },
    openStream(trackId, range, signal) {
      // format=raw: no transcoding, so byte ranges keep working.
      return request(url("stream", { id: trackId, format: "raw" }), {
        headers: { "Accept-Encoding": "identity", ...(range ? { Range: range } : {}) },
        signal,
        timeoutMs: 0,
      });
    },
  };
}

interface JellyfinItem {
  Id: string;
  Name?: string;
  AlbumArtist?: string;
  Container?: string;
  ParentIndexNumber?: number;
}

/** Jellyfin names an MP4 file by every format ffmpeg knows it as: "mov,mp4,m4a,3gp,...". */
function containerName(container = ""): string {
  const names = container.split(",");
  return names.includes("m4a") ? "m4a" : (names[0] ?? "");
}

function jellyfinProvider(settings: MusicServerSettings): MusicProvider {
  // The header form: Jellyfin 12 no longer accepts the legacy api_key query parameter by default.
  const headers = {
    Authorization: `MediaBrowser Token="${encodeURIComponent(settings.secret)}"`,
    Accept: "application/json",
  };
  const get = async (path: string) =>
    readJson(await request(`${settings.url}${path}`, { headers }));
  const items = async (params: Record<string, string>): Promise<JellyfinItem[]> => {
    const body = (await get(`/Items?${new URLSearchParams(params).toString()}`)) as {
      Items?: JellyfinItem[];
    };
    if (!Array.isArray(body?.Items)) {
      throw new MusicServerError("This address does not look like a Jellyfin server");
    }
    return body.Items;
  };

  return {
    async test() {
      await get("/System/Info");
    },
    async searchAlbums(query) {
      const found = await items({
        searchTerm: query,
        IncludeItemTypes: "MusicAlbum",
        Recursive: "true",
        Limit: String(SEARCH_LIMIT),
      });
      return found.map((a) => ({
        id: a.Id,
        name: a.Name ?? "",
        artist: a.AlbumArtist ?? "",
        // Jellyfin does not count an album's tracks in search results.
        trackCount: null,
      }));
    },
    async albumTracks(albumId) {
      const found = await items({
        ParentId: albumId,
        IncludeItemTypes: "Audio",
        Recursive: "true",
        SortBy: "ParentIndexNumber,IndexNumber,SortName",
      });
      return found.map((t) => ({
        id: t.Id,
        title: t.Name ?? "Untitled",
        folder: (t.ParentIndexNumber ?? 1) > 1 ? `Disc ${t.ParentIndexNumber}` : "",
        format: containerName(t.Container),
        size: 0,
      }));
    },
    openStream(trackId, range, signal) {
      return request(`${settings.url}/Audio/${encodeURIComponent(trackId)}/stream?static=true`, {
        headers: {
          Authorization: headers.Authorization,
          "Accept-Encoding": "identity",
          ...(range ? { Range: range } : {}),
        },
        signal,
        timeoutMs: 0,
      });
    },
  };
}

export function createMusicProvider(settings: MusicServerSettings): MusicProvider {
  return settings.provider === "jellyfin" ? jellyfinProvider(settings) : subsonicProvider(settings);
}

function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim();
}

const ALBUM_QUALIFIER =
  /(?: (?:the )?(?:official |original )?(?:video ?game |game )?(?:motion picture )?(?:soundtrack|sound track|score|ost))+$/;

/**
 * Picks an album automatically only when its name is the game's title, give or take "Original
 * Soundtrack" and the like. Anything looser is left to the user, so a sequel's music is never
 * silently played for the first game.
 */
export function matchAlbum(title: string, albums: readonly MusicAlbum[]): MusicAlbum | null {
  const wanted = normalizeName(title);
  if (!wanted) return null;
  return (
    albums.find((album) => normalizeName(album.name).replace(ALBUM_QUALIFIER, "") === wanted) ??
    null
  );
}

/** The album remembered for a game is only valid on the server it was picked on. */
const albumKey = (gameId: string) => `music.album.${gameId}`;
const serverId = (s: MusicServerSettings) => `${s.provider}:${s.url}`;

export async function readChosenAlbum(
  gameId: string,
  settings: MusicServerSettings
): Promise<MusicAlbum | null> {
  const raw = await storage.getSystemConfig(albumKey(gameId));
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as { server?: string; album?: MusicAlbum };
    return saved.server === serverId(settings) && saved.album ? saved.album : null;
  } catch {
    return null;
  }
}

export async function writeChosenAlbum(
  gameId: string,
  settings: MusicServerSettings,
  album: MusicAlbum | null
): Promise<void> {
  await storage.setSystemConfig(
    albumKey(gameId),
    album ? JSON.stringify({ server: serverId(settings), album }) : ""
  );
}
