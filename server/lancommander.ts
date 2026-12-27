import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { readConfigSnapshot } from "./config-snapshot.js";
import { storage } from "./storage.js";
import { logger } from "./logger.js";
import { safeFetch } from "./ssrf.js";
import { stripTrailingSlashes } from "./retrom.js";
import { findGameVaultSource, type ImportedGame } from "./gamevault.js";
import { normalizeTitleForMatch } from "../shared/title-utils.js";

export const LANCOMMANDER_CONFIG_KEYS = {
  enabled: "lancommander.enabled",
  url: "lancommander.url",
  username: "lancommander.username",
  password: "lancommander.password",
  uploadAfterImport: "lancommander.uploadAfterImport",
} as const;

export interface LanCommanderSettings {
  enabled: boolean;
  url: string;
  username: string;
  password: string | null;
  /** True when a password is saved, even if it cannot be decrypted. */
  passwordStored: boolean;
  uploadAfterImport: boolean;
}

export class LanCommanderError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

const REQUEST_TIMEOUT_MS = 30_000;
const CHUNK_TIMEOUT_MS = 120_000;
/** LANCommander's SDK uploads in chunks; 8 MiB keeps each request well under proxy body limits. */
export const CHUNK_SIZE = 8 * 1024 * 1024;

export async function readLanCommanderSettings(): Promise<LanCommanderSettings> {
  const [enabled, url, username, password, uploadAfterImport] = await readConfigSnapshot(
    Object.values(LANCOMMANDER_CONFIG_KEYS)
  );
  let plainPassword: string | null = null;
  if (password) {
    try {
      const { decryptCredential } = await import("./credential-crypto.js");
      plainPassword = (await decryptCredential(password)) || null;
    } catch (error) {
      logger.warn({ error }, "Could not decrypt the saved LANCommander password");
    }
  }
  return {
    enabled: enabled === "true",
    url: stripTrailingSlashes(url ?? ""),
    username: username ?? "",
    password: plainPassword,
    passwordStored: Boolean(password),
    uploadAfterImport: uploadAfterImport !== "false",
  };
}

export interface LanCommanderSettingsUpdate {
  enabled?: boolean | undefined;
  url?: string | undefined;
  username?: string | undefined;
  /** Plain password; stored encrypted. Omit to keep the stored one. */
  password?: string | undefined;
  uploadAfterImport?: boolean | undefined;
}

export async function writeLanCommanderSettings(update: LanCommanderSettingsUpdate): Promise<void> {
  const K = LANCOMMANDER_CONFIG_KEYS;
  const entries: { key: string; value: string }[] = [];
  if (update.enabled !== undefined) entries.push({ key: K.enabled, value: String(update.enabled) });
  if (update.uploadAfterImport !== undefined)
    entries.push({ key: K.uploadAfterImport, value: String(update.uploadAfterImport) });
  if (update.url !== undefined)
    entries.push({ key: K.url, value: stripTrailingSlashes(update.url.trim()) });
  if (update.username !== undefined)
    entries.push({ key: K.username, value: update.username.trim() });
  if (update.password !== undefined) {
    const { encryptCredential } = await import("./credential-crypto.js");
    entries.push({
      key: K.password,
      value: update.password ? await encryptCredential(update.password) : "",
    });
  }
  if (entries.length > 0) await storage.setSystemConfigBatch(entries);
}

interface Credentials {
  url: string;
  username: string;
  password: string | null;
}

interface LanCommanderGame {
  id: string;
  title: string;
}

async function send(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  what: string
): Promise<Response> {
  let response: Response;
  try {
    // Credentials and the bearer token must not follow a redirect to another host.
    response = await safeFetch(url, { ...init, allowPrivate: true, redirect: "error", timeoutMs });
  } catch (error) {
    throw new LanCommanderError(
      `Could not reach LANCommander: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (response.status === 401) throw new LanCommanderError(`LANCommander rejected ${what}`, 401);
  if (response.status === 403)
    throw new LanCommanderError("This LANCommander account is not an administrator", 403);
  if (!response.ok)
    throw new LanCommanderError(
      `LANCommander answered HTTP ${response.status} for ${what}`,
      response.status
    );
  return response;
}

/** Logs in and returns the bearer token. */
async function login(credentials: Credentials): Promise<string> {
  if (!credentials.url || !credentials.username || !credentials.password) {
    throw new LanCommanderError("LANCommander URL, username and password are required");
  }
  let response: Response;
  try {
    response = await send(
      `${credentials.url}/api/Auth/Login`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ Username: credentials.username, Password: credentials.password }),
      },
      REQUEST_TIMEOUT_MS,
      "the username or password"
    );
  } catch (error) {
    // LANCommander 2.x answers HTTP 400 (AuthenticationFailed), not 401, for a wrong login.
    if (error instanceof LanCommanderError && error.status === 400) {
      throw new LanCommanderError("LANCommander rejected the username or password", 401);
    }
    throw error;
  }
  const body = (await response.json().catch(() => null)) as {
    accessToken?: string;
    AccessToken?: string;
  } | null;
  const token = body?.accessToken ?? body?.AccessToken;
  if (!token) throw new LanCommanderError("LANCommander did not return an access token");
  return token;
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, Accept: "application/json" };
}

async function listGames(url: string, token: string): Promise<LanCommanderGame[]> {
  const response = await send(
    `${url}/api/Games`,
    { method: "GET", headers: authHeaders(token) },
    REQUEST_TIMEOUT_MS,
    "the game list"
  );
  const games = (await response.json().catch(() => null)) as
    { id?: string; Id?: string; title?: string; Title?: string }[] | null;
  if (!Array.isArray(games)) throw new LanCommanderError("LANCommander returned no game list");
  return games.flatMap((game) => {
    const id = game.id ?? game.Id;
    const title = game.title ?? game.Title;
    return id && title ? [{ id, title }] : [];
  });
}

/** Matches on the normalized title; an ambiguous or missing match returns null. */
export function findLanCommanderGame(
  games: readonly LanCommanderGame[],
  title: string
): LanCommanderGame | null {
  const wanted = normalizeTitleForMatch(title);
  if (!wanted) return null;
  const matches = games.filter((game) => normalizeTitleForMatch(game.title) === wanted);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/** A multipart/form-data body built by hand, so the binary chunk needs no FormData brand checks. */
function multipartBody(
  fields: Record<string, string>,
  file: { name: string; data: Buffer }
): { body: Buffer; contentType: string } {
  const boundary = `----questarr${randomUUID().replaceAll("-", "")}`;
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      )
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="File"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`
    ),
    file.data,
    Buffer.from(`\r\n--${boundary}--\r\n`)
  );
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

export interface UploadOptions {
  gameId: string;
  version: string;
  changelog: string;
  /** Path of the archive on disk (LANCommander archives are zip files). */
  filePath: string;
}

/**
 * Init, then chunked uploads, then attaches the archive to the game. `Start` is the chunk's first
 * byte offset and `End` is its exclusive end offset; `End == Total` marks the last chunk. Only
 * tested against mocks so far: verify the offsets against a real LANCommander.
 */
async function uploadArchive(url: string, token: string, options: UploadOptions): Promise<void> {
  let key: string;
  const handle = await fs.open(options.filePath, "r");
  try {
    const total = (await handle.stat()).size;
    if (total === 0) throw new LanCommanderError("The archive is empty");
    // Only start an upload on the server once the local file is known to be usable.
    const initResponse = await send(
      `${url}/api/Upload/Init`,
      {
        method: "POST",
        headers: { ...authHeaders(token), "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
      REQUEST_TIMEOUT_MS,
      "the upload start"
    );
    const init = (await initResponse.json().catch(() => null)) as {
      key?: string;
      Key?: string;
    } | null;
    const uploadKey = init?.key ?? init?.Key;
    if (!uploadKey) throw new LanCommanderError("LANCommander did not return an upload key");
    key = uploadKey;
    let start = 0;
    while (start < total) {
      const length = Math.min(CHUNK_SIZE, total - start);
      const data = Buffer.alloc(length);
      const { bytesRead } = await handle.read(data, 0, length, start);
      if (bytesRead !== length) {
        throw new LanCommanderError("The archive changed on disk while it was being uploaded");
      }
      const end = start + length;
      const { body, contentType } = multipartBody(
        { Start: String(start), End: String(end), Total: String(total), Key: key },
        { name: "chunk", data }
      );
      await send(
        `${url}/api/Upload/Chunk`,
        {
          method: "POST",
          headers: { ...authHeaders(token), "Content-Type": contentType },
          body: new Uint8Array(body),
        },
        CHUNK_TIMEOUT_MS,
        "an upload chunk"
      );
      start = end;
    }
  } finally {
    await handle.close();
  }

  await send(
    `${url}/api/Games/UploadArchive`,
    {
      method: "POST",
      headers: { ...authHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({
        Id: options.gameId,
        ObjectKey: key,
        Version: options.version,
        Changelog: options.changelog,
      }),
    },
    REQUEST_TIMEOUT_MS,
    "the archive upload"
  );
}

export const lanCommanderClient = {
  /** Checks the login; the administrator role is only known when an upload is refused. */
  async testConnection(credentials: Credentials): Promise<{ games: number }> {
    const token = await login(credentials);
    return { games: (await listGames(credentials.url, token)).length };
  },

  async uploadForGame(
    credentials: Credentials,
    title: string,
    options: Omit<UploadOptions, "gameId">
  ): Promise<{ uploaded: boolean; reason?: string }> {
    const token = await login(credentials);
    const match = findLanCommanderGame(await listGames(credentials.url, token), title);
    if (!match) {
      return {
        uploaded: false,
        reason: "no single game with this title exists in LANCommander (it cannot create games)",
      };
    }
    await uploadArchive(credentials.url, token, { ...options, gameId: match.id });
    return { uploaded: true };
  },
};

/**
 * Uploads the imported game's zip to the matching LANCommander game. Detached like the other
 * targets: a LANCommander problem never fails an import. Only a single `.zip` is uploaded.
 */
export function requestLanCommanderUploadAfterImport(game?: ImportedGame): void {
  if (!game) return;
  void (async () => {
    try {
      const settings = await readLanCommanderSettings();
      if (!settings.enabled || !settings.uploadAfterImport || !settings.url) return;
      if (!settings.username || !settings.password) {
        logger.warn(
          {
            title: game.title,
            hasUsername: Boolean(settings.username),
            passwordStored: settings.passwordStored,
          },
          "Skipped the LANCommander upload: the username or saved password is missing or unreadable"
        );
        return;
      }
      const source = await findGameVaultSource(game.libraryPath, ".zip");
      if (source.kind !== "file" || source.extension !== ".zip") {
        logger.warn(
          { title: game.title },
          `Not uploading "${game.title}" to LANCommander: it needs exactly one .zip in the import folder${
            source.kind === "file" ? "" : ` (${source.detail})`
          }`
        );
        return;
      }
      const outcome = await lanCommanderClient.uploadForGame(settings, game.title, {
        filePath: source.file,
        version: game.version?.replace(/^v/i, "") || "1.0",
        changelog: "Imported by Questarr",
      });
      if (!outcome.uploaded) {
        logger.warn({ title: game.title }, `Not uploading "${game.title}": ${outcome.reason}`);
        return;
      }
      logger.info({ title: game.title }, "Uploaded a game archive to LANCommander");
    } catch (error) {
      logger.warn({ error }, "Could not upload an import to LANCommander");
    }
  })();
}
