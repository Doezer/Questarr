import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { readConfigSnapshot } from "./config-snapshot.js";
import { storage } from "./storage.js";
import { logger } from "./logger.js";
import { safeFetch } from "./ssrf.js";
import { stripTrailingSlashes } from "./retrom.js";
import { renderName } from "../shared/naming.js";

/**
 * GameVault (https://gamevau.lt) library target. GameVault indexes a `/files` folder of archives
 * (or single-file installers) named `Title (vVersion) (Year).ext`, so unlike the folder-per-game
 * targets Questarr places a *copy or hardlink of the game's archive* there under that name, then
 * asks GameVault to reindex (`PUT /api/games/reindex`, administrators only, Basic auth).
 *
 * Only a single archive or installer can be placed: GameVault has one file per game version, so a
 * folder of loose game files (an extracted release) or a multi-part archive is reported and
 * skipped. Keep archives (leave auto-unpack off) for the games you want in GameVault.
 */

export const GAMEVAULT_CONFIG_KEYS = {
  enabled: "gamevault.enabled",
  url: "gamevault.url",
  username: "gamevault.username",
  password: "gamevault.password",
  filesFolder: "gamevault.filesFolder",
  placement: "gamevault.placement",
  syncAfterImport: "gamevault.syncAfterImport",
} as const;

export type GameVaultPlacement = "hardlink" | "copy";

export interface GameVaultSettings {
  enabled: boolean;
  url: string;
  username: string;
  password: string | null;
  /** A password is stored, even if it cannot be decrypted right now (wrong key). */
  passwordStored: boolean;
  /** GameVault's `/files` folder as Questarr sees it. */
  filesFolder: string;
  /** Hardlink falls back to a copy when the folders are on different volumes. */
  placement: GameVaultPlacement;
  syncAfterImport: boolean;
}

export class GameVaultError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

const REQUEST_TIMEOUT_MS = 30_000;
// Reindexing walks every game, which can take a while on a large library.
const REINDEX_TIMEOUT_MS = 120_000;

export async function readGameVaultSettings(): Promise<GameVaultSettings> {
  const [enabled, url, username, password, filesFolder, placement, syncAfterImport] =
    await readConfigSnapshot(Object.values(GAMEVAULT_CONFIG_KEYS));
  let plainPassword: string | null = null;
  if (password) {
    try {
      // Loaded on demand: the crypto module opens the database when imported.
      const { decryptCredential } = await import("./credential-crypto.js");
      plainPassword = (await decryptCredential(password)) || null;
    } catch (error) {
      logger.warn({ error }, "Could not decrypt the saved GameVault password");
    }
  }
  return {
    enabled: enabled === "true",
    url: stripTrailingSlashes(url ?? ""),
    username: username ?? "",
    password: plainPassword,
    passwordStored: Boolean(password),
    filesFolder: filesFolder ?? "",
    placement: placement === "copy" ? "copy" : "hardlink",
    syncAfterImport: syncAfterImport !== "false",
  };
}

export interface GameVaultSettingsUpdate {
  enabled?: boolean | undefined;
  url?: string | undefined;
  username?: string | undefined;
  /** Plain password; stored encrypted. Omit to keep the stored one. */
  password?: string | undefined;
  filesFolder?: string | undefined;
  placement?: GameVaultPlacement | undefined;
  syncAfterImport?: boolean | undefined;
}

export async function writeGameVaultSettings(update: GameVaultSettingsUpdate): Promise<void> {
  const K = GAMEVAULT_CONFIG_KEYS;
  const entries: { key: string; value: string }[] = [];
  if (update.enabled !== undefined) entries.push({ key: K.enabled, value: String(update.enabled) });
  if (update.syncAfterImport !== undefined)
    entries.push({ key: K.syncAfterImport, value: String(update.syncAfterImport) });
  if (update.url !== undefined)
    entries.push({ key: K.url, value: stripTrailingSlashes(update.url.trim()) });
  if (update.username !== undefined)
    entries.push({ key: K.username, value: update.username.trim() });
  if (update.filesFolder !== undefined)
    entries.push({ key: K.filesFolder, value: update.filesFolder.trim() });
  if (update.placement !== undefined) entries.push({ key: K.placement, value: update.placement });
  if (update.password !== undefined) {
    const { encryptCredential } = await import("./credential-crypto.js");
    entries.push({
      key: K.password,
      value: update.password ? await encryptCredential(update.password) : "",
    });
  }
  if (entries.length > 0) await storage.setSystemConfigBatch(entries);
}

// --- Naming and source discovery -------------------------------------------------------------

const ARCHIVE_EXTENSIONS = [
  ".zip",
  ".7z",
  ".rar",
  ".iso",
  ".tar",
  ".tgz",
  ".gz",
  ".bz2",
  ".xz",
  ".tbz2",
  ".txz",
  ".wim",
  ".cab",
  ".img",
  ".dmg",
] as const;
const INSTALLER_EXTENSIONS = [".exe", ".sh", ".appimage"] as const;
// Parts of a split archive; GameVault cannot index them as one game.
/** Notes, checksums and artwork that ship with a release. */
const IGNORED_EXTENSIONS: readonly string[] = [
  ".nfo",
  ".txt",
  ".diz",
  ".url",
  ".sfv",
  ".md5",
  ".sha1",
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
];
/** Metadata files the operating system adds to a folder; they have no extension to match. */
const IGNORED_NAMES: readonly string[] = [".ds_store", "thumbs.db", "desktop.ini"];
const MULTIPART = /\.(?:part\d+\.rar|7z\.\d{3}|zip\.\d{3}|z\d{2}|r\d{2})$/i;
const COMPOUND_EXTENSIONS = [".tar.gz", ".tar.bz2", ".tar.xz"] as const;

export interface ImportedGame {
  title: string;
  year?: string | null;
  version?: string | null;
  /** Folder the import ended in. */
  libraryPath: string;
}

/** `Title (v1.2) (2011)`: GameVault's file name without the extension. */
export function gameVaultBaseName(game: Pick<ImportedGame, "title" | "year" | "version">): string {
  // GameVault adds the "v" itself, so a version that already has one must not get a second.
  const version = (game.version ?? "").trim().replace(/^v(?=\d)/i, "");
  return renderName(version ? "{Title} (v{Version}) ({Year})" : "{Title} ({Year})", {
    title: game.title,
    version: version || null,
    year: game.year ?? null,
  });
}

function extensionOf(file: string): string {
  const lower = file.toLowerCase();
  const compound = COMPOUND_EXTENSIONS.find((ext) => lower.endsWith(ext));
  return compound ?? path.extname(lower);
}

export type SourceResult =
  | { kind: "file"; file: string; extension: string; candidates: string[] }
  | { kind: "ambiguous"; detail: string; candidates: string[] }
  | { kind: "none" | "multipart"; detail: string };

/**
 * The one archive or installer a game folder holds (the folder itself and one level below), or why
 * there is not exactly one. Links and anything GameVault would not recognise are ignored.
 */
function isInside(file: string, dir: string): boolean {
  const relative = path.relative(path.resolve(dir), path.resolve(file));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export async function findGameVaultSource(
  folder: string,
  /** Count only this extension (".zip" for LANCommander); other archives and installers are ignored. Multi-part archives still block. */
  onlyExtension?: string,
  /** A file to leave out, such as the copy this publish just placed when the files folder sits inside the library. */
  exclude?: string,
  /**
   * When several archives are found, the ones outside this folder win: a copy an earlier publish
   * placed in a files folder inside the library is not the import's archive. An archive that sits
   * only inside it still counts.
   */
  preferOutside?: string
): Promise<SourceResult> {
  const found: string[] = [];
  // Files that ride along with a release and say nothing about whether it is an extracted game.
  const otherFiles: string[] = [];
  let multipart = false;
  let unreadable = false;
  const consider = (full: string, name: string): void => {
    if (full === exclude) return;
    if (MULTIPART.test(name)) {
      multipart = true;
      return;
    }
    const ext = extensionOf(name);
    const wanted = !onlyExtension || ext === onlyExtension;
    const candidate =
      (ARCHIVE_EXTENSIONS as readonly string[]).includes(ext) ||
      (INSTALLER_EXTENSIONS as readonly string[]).includes(ext) ||
      (COMPOUND_EXTENSIONS as readonly string[]).includes(ext);
    if (wanted && candidate) {
      found.push(full);
    } else if (!IGNORED_EXTENSIONS.includes(ext) && !IGNORED_NAMES.includes(name.toLowerCase())) {
      otherFiles.push(full);
    }
  };
  const scan = async (dir: string, depth: number): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      // The top folder missing is "nothing here"; a folder inside it we cannot read may hold more.
      if (depth > 0) unreadable = true;
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (depth < 1) await scan(full, depth + 1);
        continue;
      }
      if (entry.isFile()) consider(full, entry.name);
    }
  };
  // A standalone archive or installer is imported as the file itself, not a folder around it.
  const top = await fs.lstat(folder).catch(() => null);
  if (top?.isFile()) consider(folder, path.basename(folder));
  else await scan(folder, 0);
  if (multipart) {
    return { kind: "multipart", detail: "the release is a multi-part archive" };
  }
  if (found.length === 0) {
    return { kind: "none", detail: "no archive or installer was found (turn auto-unpack off)" };
  }
  let chosen = found;
  if (preferOutside && found.length > 1) {
    const outside = found.filter((f) => !isInside(f, preferOutside));
    if (outside.length > 0) chosen = outside;
  }
  if (unreadable) {
    return {
      kind: "ambiguous",
      detail: "a folder inside the release could not be read",
      candidates: found,
    };
  }
  if (chosen.length > 1) {
    return {
      kind: "ambiguous",
      detail: `${chosen.length} archives or installers were found`,
      candidates: found,
    };
  }
  const file = chosen[0] as string;
  const extension = extensionOf(file);
  if (otherFiles.length > 0 && (INSTALLER_EXTENSIONS as readonly string[]).includes(extension)) {
    // Game.exe next to its data files is an extracted game: copying the .exe alone would break it.
    return { kind: "none", detail: "the folder is an extracted game, not a single installer" };
  }
  return { kind: "file", file, extension, candidates: found };
}

async function signatureOf(file: string): Promise<string | null> {
  try {
    const stat = await fs.stat(file);
    return `${file}:${stat.size}:${stat.mtimeMs}:${stat.ino}`;
  } catch {
    return null;
  }
}

/** Identifies the archive a game folder holds right now, so a later replacement can be told apart. */
export async function captureSourceSignature(
  folder: string,
  exclude?: string,
  preferOutside?: string
): Promise<string | null> {
  const source = await findGameVaultSource(folder, undefined, exclude, preferOutside);
  return source.kind === "file" ? signatureOf(source.file) : null;
}

export interface SourceCandidate {
  file: string;
  /** Null when the file could not be read; it still counts as a candidate. */
  signature: string | null;
}

/**
 * Every archive the folder holds right now, with its signature. Taken without any settings so it
 * can run the moment an import finishes; pickSourceSignature narrows it once settings are known.
 */
export async function captureSourceCandidates(folder: string): Promise<SourceCandidate[] | null> {
  const source = await findGameVaultSource(folder);
  if (source.kind !== "file" && source.kind !== "ambiguous") return null;
  const candidates: SourceCandidate[] = [];
  for (const file of source.candidates) {
    // A file that cannot be read stays in the list: it still counts when deciding which archive is
    // the import's, and the import is refused only if the chosen one is the unreadable one.
    candidates.push({ file, signature: await signatureOf(file) });
  }
  return candidates;
}

/** The signature of the import's archive among the candidates, or null when there is not exactly one. */
export function pickSourceSignature(
  candidates: SourceCandidate[] | null,
  filesFolder?: string
): string | null {
  if (!candidates) return null;
  const outside = filesFolder ? candidates.filter((c) => !isInside(c.file, filesFolder)) : [];
  const pool = outside.length > 0 ? outside : candidates;
  return pool.length === 1 ? (pool[0] as SourceCandidate).signature : null;
}

/** Who a placed file is, so a withdrawal removes that file and not one that took its name. */
async function fileIdentity(file: string, method: "hardlink" | "copy"): Promise<string | null> {
  try {
    // Exact numbers: a plain number loses precision on very large inode values (NTFS).
    const stat = await fs.lstat(file, { bigint: true });
    return method === "copy" ? `${stat.dev}:${stat.ino}:${stat.size}` : `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

export type PlacementOutcome =
  | {
      placed: true;
      target: string;
      method: "hardlink" | "copy";
      /** Null when it could not be read; such a file is never withdrawn. */
      identity: string | null;
    }
  | { placed: false; reason: string };

/** Links or copies the game's archive into GameVault's files folder under its naming convention. */
export async function placeInGameVault(
  settings: Pick<GameVaultSettings, "filesFolder" | "placement">,
  game: ImportedGame,
  /** The archive this import produced (see captureSourceSignature); another one is not placed. */
  expectedSignature?: string | null
): Promise<PlacementOutcome> {
  const root = settings.filesFolder;
  if (!root || !path.isAbsolute(root)) {
    return { placed: false, reason: "the GameVault files folder is not set to an absolute path" };
  }
  try {
    if (!(await fs.stat(root)).isDirectory()) throw new Error("not a folder");
  } catch {
    return { placed: false, reason: `the GameVault files folder ${root} is not reachable` };
  }
  const source = await findGameVaultSource(game.libraryPath, undefined, undefined, root);
  if (source.kind !== "file") return { placed: false, reason: source.detail };
  if (expectedSignature && (await signatureOf(source.file)) !== expectedSignature) {
    return { placed: false, reason: "the archive changed after this import finished" };
  }

  const name = gameVaultBaseName(game) + source.extension;
  const target = path.join(root, name);
  // The name comes out of a sanitizer, so it stays inside the folder; verify anyway.
  if (path.dirname(target) !== path.resolve(root)) {
    return { placed: false, reason: "the file name was not safe to use" };
  }
  try {
    if (settings.placement === "hardlink") {
      try {
        const before = await fileIdentity(source.file, "hardlink");
        await fs.link(source.file, target);
        // A link shares the source's identity. Anything else at the name is not ours to withdraw.
        const after = await fileIdentity(target, "hardlink");
        return {
          placed: true,
          target,
          method: "hardlink",
          identity: before !== null && after === before ? after : null,
        };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EEXIST") return { placed: false, reason: `${name} already exists` };
        // Another volume, or a file system without hardlinks: copy instead.
        if (code === "ENOENT") throw error;
      }
    }
    // Copy beside the target and publish with an exclusive link, so a half-written archive is never
    // visible and a failure only ever removes the temporary file this attempt created.
    const temp = path.join(root, `.${name}.${randomUUID()}.part`);
    let linkedIdentity: string | null = null;
    try {
      await fs.copyFile(source.file, temp, fs.constants.COPYFILE_EXCL);
      try {
        const before = await fileIdentity(temp, "copy");
        await fs.link(temp, target);
        const after = await fileIdentity(target, "copy");
        linkedIdentity = before !== null && after === before ? after : null;
      } catch (linkError) {
        if ((linkError as NodeJS.ErrnoException).code === "EEXIST") throw linkError;
        // A file system without hardlinks: free the temporary copy first, then claim the name with
        // an exclusive create and copy into it once. Only a name this attempt created is ours to
        // remove again.
        await fs.rm(temp, { force: true });
        // Read before copying: a later upgrade may move the source folder while the copy runs.
        const mode = (await fs.stat(source.file)).mode & 0o7777;
        await (await fs.open(target, "wx")).close();
        try {
          await fs.copyFile(source.file, target);
          // The claimed file was created with the process umask; give it the source's mode.
          await fs.chmod(target, mode);
          linkedIdentity = await fileIdentity(target, "copy");
        } catch (copyError) {
          await fs.rm(target, { force: true }).catch(() => undefined);
          throw copyError;
        }
      }
    } finally {
      await fs.rm(temp, { force: true }).catch(() => undefined);
    }
    return { placed: true, target, method: "copy", identity: linkedIdentity };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return { placed: false, reason: `${name} already exists` };
    }
    return {
      placed: false,
      reason: `could not place the file: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

// --- API -------------------------------------------------------------------------------------

type Credentials = Pick<GameVaultSettings, "url" | "username" | "password">;

async function call(
  credentials: Credentials,
  method: "GET" | "PUT",
  apiPath: string,
  timeoutMs: number
): Promise<Response> {
  if (!credentials.url || !credentials.username || !credentials.password) {
    throw new GameVaultError("GameVault URL, username and password are required");
  }
  const basicToken = Buffer.from(`${credentials.username}:${credentials.password}`).toString(
    "base64"
  );
  let response: Response;
  try {
    response = await safeFetch(`${credentials.url}${apiPath}`, {
      method,
      allowPrivate: true,
      // The credentials must not follow a redirect to another host.
      redirect: "error",
      timeoutMs,
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${basicToken}`,
      },
    });
  } catch (error) {
    throw new GameVaultError(
      `Could not reach GameVault: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (response.status === 401)
    throw new GameVaultError("GameVault rejected the username or password");
  if (response.status === 403)
    throw new GameVaultError("This GameVault account is not an administrator");
  if (!response.ok)
    throw new GameVaultError(`GameVault answered HTTP ${response.status}`, response.status);
  return response;
}

export const gameVaultClient = {
  /** Checks the login and the administrator role; returns the signed-in username. */
  async testConnection(credentials: Credentials): Promise<string> {
    const response = await call(credentials, "GET", "/api/users/me", REQUEST_TIMEOUT_MS);
    const me = (await response.json().catch(() => null)) as {
      username?: string;
      role?: number;
    } | null;
    // /users/me answers for any role; the reindex endpoint is the admin-only one, but calling it
    // would start an index, so the role is read instead (GameVault: 0 guest .. 3 admin).
    if (typeof me?.role !== "number") {
      throw new GameVaultError("GameVault did not report this account's role");
    }
    if (me.role < 3) {
      throw new GameVaultError("This GameVault account is not an administrator");
    }
    return me.username ?? credentials.username;
  },

  /** Asks GameVault to index its files folder now instead of waiting for its file watcher. */
  async reindex(credentials: Credentials): Promise<void> {
    await call(credentials, "PUT", "/api/games/reindex", REINDEX_TIMEOUT_MS);
  },
};

/** Publishes in flight per game folder, so two imports of one folder never place files at the same time. */
const publishTails = new Map<string, Promise<void>>();
/** The newest import requested per game folder; an older publish that is no longer it must not go out. */
const latestPublish = new Map<string, symbol>();

/**
 * Places the imported game's archive in GameVault's files folder and reindexes. Detached like the
 * other targets: a GameVault problem must never fail an import. A game that cannot be placed is
 * logged with the reason.
 *
 * Publishes of one game run one after the other, and a newer import supersedes an older one: the
 * folder is read when a publish runs, so an older publish that overlapped a replacement would
 * otherwise file the new release's archive under the old release's name and version.
 */
export function requestGameVaultSyncAfterImport(game?: ImportedGame): void {
  if (!game) return;
  // The folder, not the title: a PC and a Switch release of one game are different imports.
  const key = path.resolve(game.libraryPath);
  const token = Symbol(key);
  latestPublish.set(key, token);
  const superseded = () => latestPublish.get(key) !== token;
  // Taken right away, not when the queue reaches this publish: the archive this import produced is
  // what gets published, even when a later import replaces it while earlier publishes are running.
  const prepared = captureSourceCandidates(game.libraryPath).catch(() => null);
  const place = async (): Promise<GameVaultSettings | null> => {
    try {
      const candidates = await prepared;
      // Settings are read when the queue reaches this publish, so a switch-off or a new
      // destination saved while it waited is honoured.
      const settings = await readGameVaultSettings();
      if (!settings.enabled || !settings.syncAfterImport || !settings.filesFolder) return null;
      const signature = pickSourceSignature(candidates, settings.filesFolder);
      if (!signature) {
        // Nothing can be shown to belong to this import, so nothing is published.
        logger.warn(
          { title: game.title },
          `Not adding "${game.title}" to GameVault: the folder did not hold exactly one archive when the import finished`
        );
        return null;
      }
      if (superseded()) {
        logger.info(
          { title: game.title },
          "Skipped a GameVault publish: a newer import replaced it"
        );
        return null;
      }
      const outcome = await placeInGameVault(settings, game, signature);
      if (!outcome.placed) {
        logger.warn(
          { title: game.title },
          `Not adding "${game.title}" to GameVault: ${outcome.reason}`
        );
        return null;
      }
      // The archive is read by path while placing; a replacement in that gap is caught here.
      // A source that is gone for a moment (the importer moves it aside while replacing it) gets a
      // few short retries to settle; one that stays missing or ambiguous counts as replaced.
      let current = await captureSourceSignature(
        game.libraryPath,
        outcome.target,
        settings.filesFolder
      );
      for (let attempt = 0; attempt < 5 && current === null; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        current = await captureSourceSignature(
          game.libraryPath,
          outcome.target,
          settings.filesFolder
        );
      }
      const changed = current !== signature;
      if (superseded() || changed) {
        // The newer import publishes its own archive under its own metadata. Remove what this
        // publish created (the name was claimed exclusively) so the two never coexist.
        // Only a file that matches what this publish created: the importer may have put another
        // file (even the new release's only copy) at that name, and an unreadable identity is not
        // proof either, so those stay. Node has no compare-and-unlink, so a swap between this
        // check and the removal is still possible; the check sits right before the removal to keep
        // that window as small as it can be.
        try {
          const now = await fileIdentity(outcome.target, outcome.method);
          if (outcome.identity === null || now !== outcome.identity) {
            logger.warn(
              { target: outcome.target },
              "Left a GameVault file in place: it could not be confirmed as the one this publish created"
            );
          } else {
            await fs.rm(outcome.target, { force: true });
            logger.info(
              { title: game.title },
              "Withdrew a GameVault publish: a newer import replaced it while it ran"
            );
          }
        } catch (error) {
          logger.warn(
            { error, target: outcome.target },
            "Could not remove a superseded GameVault publish"
          );
        }
        return null;
      }
      logger.info(
        { title: game.title, method: outcome.method },
        "Placed a game in GameVault's files folder"
      );
      return settings;
    } catch (error) {
      logger.warn({ error }, "Could not sync an import to GameVault");
      return null;
    }
  };
  // Only placing is queued. The reindex is a network call and must not hold up the next publish.
  const tail = (publishTails.get(key) ?? Promise.resolve()).then(place);
  const queued = tail.then(() => {
    if (publishTails.get(key) === queued) publishTails.delete(key);
  });
  publishTails.set(key, queued);
  void tail
    .then(async (settings) => {
      if (!settings) return;
      if (settings.password && settings.url && settings.username) {
        await gameVaultClient.reindex(settings);
        logger.info("Asked GameVault to reindex after an import");
      } else {
        logger.warn(
          {
            title: game.title,
            hasUrl: Boolean(settings.url),
            hasUsername: Boolean(settings.username),
            hasPassword: Boolean(settings.password),
          },
          "Placed the game in GameVault, but skipped the reindex: the URL, username or saved password is missing or unreadable"
        );
      }
    })
    .catch((error) => logger.warn({ error }, "Could not sync an import to GameVault"))
    .finally(() => {
      if (latestPublish.get(key) === token) latestPublish.delete(key);
    });
}
