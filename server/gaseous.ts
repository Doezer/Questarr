import { readConfigSnapshot } from "./config-snapshot.js";
import { storage } from "./storage.js";
import { logger } from "./logger.js";
import { safeFetch } from "./ssrf.js";
import { readBoundedJson, ResponseTooLargeError } from "./bounded-body.js";
import { stripTrailingSlashes } from "./retrom.js";

/**
 * Gaseous (https://github.com/gaseous-project/gaseous-server) library target. Gaseous scans a
 * library folder on disk, so imports only need to land in a folder Gaseous watches (point the
 * library root at it) and Gaseous is then asked to scan: `POST /api/v1.1/Library/{id}/Scan`.
 *
 * Gaseous has no API tokens: the admin-only Library API sits behind its cookie login, so the
 * account's password is stored (encrypted) and exchanged for a session cookie when needed. An
 * account with two-factor authentication cannot be used; create a dedicated admin account.
 * Its ContentManager upload endpoints only attach images and manuals to a game's metadata (50 MB
 * limit), they cannot upload ROMs, so a shared folder is required.
 */

export const GASEOUS_CONFIG_KEYS = {
  enabled: "gaseous.enabled",
  url: "gaseous.url",
  username: "gaseous.username",
  password: "gaseous.password",
  libraryId: "gaseous.libraryId",
  scanAfterImport: "gaseous.scanAfterImport",
  syncOwned: "gaseous.syncOwned",
} as const;

export interface GaseousSettings {
  enabled: boolean;
  url: string;
  /** Email or username of a Gaseous administrator. */
  username: string;
  password: string | null;
  /** A password is stored, even if it cannot be decrypted right now (wrong key). */
  passwordStored: boolean;
  /** Library to scan; empty scans every library. */
  libraryId: string;
  scanAfterImport: boolean;
  /** Every 6 hours, mark wanted games that Gaseous already has as owned. */
  syncOwned: boolean;
}

export class GaseousError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

const RPC_TIMEOUT_MS = 15_000;
const MAX_SESSIONS = 20;
const SESSION_TTL_MS = 10 * 60 * 1000;

const GAME_PAGE_SIZE = 500;
const MAX_GAME_PAGES = 1000;
const MAX_LOGIN_BYTES = 1024 * 1024;
// One page of 500 minimal game items is well under this.
const MAX_PAGE_BYTES = 16 * 1024 * 1024;

/** Gaseous's `MetadataSources` enum (IGDB = 1) comes back as a number or, in some builds, a name. */
function isIgdbSource(source: unknown): boolean {
  return (
    source === 1 || (typeof source === "string" && ["1", "igdb"].includes(source.toLowerCase()))
  );
}

export async function readGaseousSettings(): Promise<GaseousSettings> {
  const [enabled, url, username, password, libraryId, scanAfterImport, syncOwned] =
    await readConfigSnapshot(Object.values(GASEOUS_CONFIG_KEYS));
  let plainPassword: string | null = null;
  if (password) {
    try {
      // Loaded on demand: the crypto module opens the database when imported.
      const { decryptCredential } = await import("./credential-crypto.js");
      plainPassword = (await decryptCredential(password)) || null;
    } catch (error) {
      logger.warn({ error }, "Could not decrypt the saved Gaseous password");
    }
  }
  return {
    enabled: enabled === "true",
    url: stripTrailingSlashes(url ?? ""),
    username: username ?? "",
    password: plainPassword,
    passwordStored: Boolean(password),
    libraryId: libraryId ?? "",
    scanAfterImport: scanAfterImport !== "false",
    syncOwned: syncOwned === "true",
  };
}

export interface GaseousSettingsUpdate {
  enabled?: boolean | undefined;
  url?: string | undefined;
  username?: string | undefined;
  /** Plain password; stored encrypted. Omit to keep the stored one. */
  password?: string | undefined;
  libraryId?: string | undefined;
  scanAfterImport?: boolean | undefined;
  syncOwned?: boolean | undefined;
}

export async function writeGaseousSettings(update: GaseousSettingsUpdate): Promise<void> {
  const entries: { key: string; value: string }[] = [];
  const K = GASEOUS_CONFIG_KEYS;
  if (update.enabled !== undefined) entries.push({ key: K.enabled, value: String(update.enabled) });
  if (update.scanAfterImport !== undefined)
    entries.push({ key: K.scanAfterImport, value: String(update.scanAfterImport) });
  if (update.syncOwned !== undefined)
    entries.push({ key: K.syncOwned, value: String(update.syncOwned) });
  if (update.url !== undefined)
    entries.push({ key: K.url, value: stripTrailingSlashes(update.url.trim()) });
  if (update.username !== undefined)
    entries.push({ key: K.username, value: update.username.trim() });
  if (update.libraryId !== undefined) entries.push({ key: K.libraryId, value: update.libraryId });
  if (update.password !== undefined) {
    const { encryptCredential } = await import("./credential-crypto.js");
    entries.push({
      key: K.password,
      value: update.password ? await encryptCredential(update.password) : "",
    });
  }
  if (entries.length > 0) await storage.setSystemConfigBatch(entries);
}

export interface GaseousLibrary {
  id: number;
  name: string;
  path?: string;
}

type Credentials = Pick<GaseousSettings, "url" | "username" | "password">;

// Session cookies by server and account; Gaseous rate-limits logins, so one is reused.
const sessions = new Map<string, { cookie: string; expires: number; password: string }>();

async function request(
  url: string,
  init: { method: "GET" | "POST"; cookie?: string; body?: unknown }
): Promise<Response> {
  try {
    return await safeFetch(url, {
      method: init.method,
      allowPrivate: true,
      // Credentials and the session cookie must not follow a redirect to another host.
      redirect: "error",
      timeoutMs: RPC_TIMEOUT_MS,
      headers: {
        Accept: "application/json",
        ...(init.cookie ? { Cookie: init.cookie } : {}),
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch (error) {
    throw new GaseousError(
      `Could not reach Gaseous: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function login(credentials: Credentials): Promise<string> {
  if (!credentials.url || !credentials.username || !credentials.password) {
    throw new GaseousError("Gaseous URL, username and password are required");
  }
  const response = await request(`${credentials.url}/api/v1.1/Account/Login`, {
    method: "POST",
    body: { email: credentials.username, password: credentials.password, rememberMe: false },
  });
  if (response.status === 401 || response.status === 403) {
    throw new GaseousError("Gaseous rejected the username or password");
  }
  if (response.status === 404) {
    throw new GaseousError("Gaseous password login is turned off, or this is not a Gaseous server");
  }
  if (!response.ok)
    throw new GaseousError(`Gaseous answered HTTP ${response.status}`, response.status);
  // The login answer is tiny; a server that sends more is not buffered.
  const result = (await readBoundedJson(response, MAX_LOGIN_BYTES).catch((error) => {
    // An oversized answer is refused outright, so it cannot slip past the two-factor check.
    if (error instanceof ResponseTooLargeError) {
      throw new GaseousError("Gaseous sent a login answer that is too large");
    }
    return null;
  })) as {
    requiresTwoFactor?: boolean;
  } | null;
  if (result?.requiresTwoFactor) {
    throw new GaseousError(
      "This Gaseous account uses two-factor authentication; use an admin account without it"
    );
  }
  const cookie = response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0] ?? "")
    .filter(Boolean)
    .join("; ");
  if (!cookie) throw new GaseousError("Gaseous did not return a session");
  return cookie;
}

/** Runs an authenticated call, logging in first and once more if the session had expired. */
async function authed(
  credentials: Credentials,
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<Response> {
  // A session is only reused for the password it was created with, so a changed or mistyped
  // password is never served a cached session.
  const key = `${credentials.url}\n${credentials.username}`;
  const password = credentials.password ?? "";
  const now = Date.now();
  for (const [k, v] of sessions) if (v.expires < now) sessions.delete(k);
  if (!sessions.has(key) && sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest !== undefined) sessions.delete(oldest);
  }
  let cached = sessions.get(key);
  if (cached && cached.password !== password) cached = undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const usedCache = cached !== undefined;
    const session = cached ?? {
      cookie: await login(credentials),
      expires: Date.now() + SESSION_TTL_MS,
      password,
    };
    sessions.set(key, session);
    const response = await request(`${credentials.url}${path}`, {
      method,
      cookie: session.cookie,
      body,
    });
    if (response.status !== 401 && response.status !== 403) return response;
    sessions.delete(key);
    cached = undefined;
    // A session that was just created and still got refused will not improve on a retry.
    if (!usedCache) break;
  }
  throw new GaseousError("This Gaseous account is not an administrator");
}

interface GaseousGameItem {
  id?: unknown;
  metadataSource?: unknown;
}

/** The games of one `POST /Games` answer; an answer without a games list is unreadable. */
function readGamesPage(result: unknown): GaseousGameItem[] {
  const games = (result as { games?: unknown } | null)?.games;
  if (!Array.isArray(games))
    throw new GaseousError("Gaseous sent a game list Questarr cannot read");
  return games as GaseousGameItem[];
}

async function readPage(response: Response): Promise<GaseousGameItem[]> {
  try {
    return readGamesPage(await readBoundedJson(response, MAX_PAGE_BYTES));
  } catch (error) {
    if (error instanceof GaseousError) throw error;
    throw new GaseousError("Gaseous sent a game list Questarr cannot read");
  }
}

export const gaseousClient = {
  /** Logs in and lists the libraries; returns them for the settings page. */
  async listLibraries(credentials: Credentials): Promise<GaseousLibrary[]> {
    const response = await authed(credentials, "GET", "/api/v1.1/Library");
    if (!response.ok)
      throw new GaseousError(`Gaseous answered HTTP ${response.status}`, response.status);
    const libraries = (await response.json()) as GaseousLibrary[];
    return Array.isArray(libraries) ? libraries : [];
  },

  /**
   * IGDB ids of the games Gaseous has ROMs for. The games list is a POST with a search body
   * (empty here) and 1-based pages; each item names the metadata source its `id` belongs to.
   */
  async listIgdbIds(credentials: Credentials): Promise<Set<number>> {
    const ids = new Set<number>();
    const seen = new Set<string>();
    let complete = false;
    for (let page = 1; page <= MAX_GAME_PAGES; page++) {
      const response = await authed(
        credentials,
        "POST",
        `/api/v1.1/Games?pageNumber=${page}&pageSize=${GAME_PAGE_SIZE}&returnSummary=false&returnGames=true`,
        {}
      );
      if (!response.ok)
        throw new GaseousError(`Gaseous answered HTTP ${response.status}`, response.status);
      const games = await readPage(response);
      let fresh = 0;
      for (const game of games) {
        const key = `${String(game.metadataSource)}:${String(game.id)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        fresh++;
        if (isIgdbSource(game.metadataSource) && typeof game.id === "number" && game.id > 0) {
          ids.add(game.id);
        }
      }
      // A server may cap the page size below the one asked for, or ignore paging and answer with
      // the same page every time: stop on an empty page or one that brings nothing new.
      if (fresh === 0) {
        complete = true;
        break;
      }
    }
    // A listing cut off by the page budget would pass for a whole one and leave games wanted.
    if (!complete) throw new GaseousError("Gaseous has more games than Questarr reads at once");
    return ids;
  },

  /** Starts a scan of one library, or of all of them when no id is given. */
  async scan(credentials: Credentials, libraryId: string): Promise<number> {
    const ids = libraryId
      ? [libraryId]
      : (await gaseousClient.listLibraries(credentials)).map((library) => String(library.id));
    for (const id of ids) {
      const response = await authed(
        credentials,
        "POST",
        `/api/v1.1/Library/${encodeURIComponent(id)}/Scan`
      );
      if (response.status === 404) throw new GaseousError(`Gaseous has no library ${id}`, 404);
      if (!response.ok)
        throw new GaseousError(`Gaseous answered HTTP ${response.status}`, response.status);
    }
    return ids.length;
  },
};

/** Detached, like the other targets: a Gaseous outage must never fail an import. */
export function requestGaseousScanAfterImport(): void {
  void (async () => {
    try {
      const settings = await readGaseousSettings();
      if (!settings.enabled || !settings.scanAfterImport || !settings.password) return;
      await gaseousClient.scan(settings, settings.libraryId);
      logger.info("Asked Gaseous to scan its library after an import");
    } catch (error) {
      logger.warn({ error }, "Could not ask Gaseous to scan after an import");
    }
  })();
}
