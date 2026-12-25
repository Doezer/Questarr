import fs from "fs-extra";
import path from "node:path";
import { assertWithinRoots } from "./path-security.js";

/** Audio formats a browser's <audio> element can usually play, with their MIME types. */
export const AUDIO_MIME_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
};

/** Folder names (lowercase) that mark a soundtrack directory. */
const SOUNDTRACK_FOLDER_RE = /(sound\s*track|\bost\b|\bbgm\b|music|audio)/i;

const MAX_DEPTH = 4;
const MAX_TRACKS = 500;
const SKIP_DIRS = new Set(["node_modules", ".git", "__macosx"]);
const CACHE_TTL_MS = 60_000;

export interface SoundtrackTrack {
  /** Opaque id: the path relative to the game folder, base64url-encoded. */
  id: string;
  title: string;
  /** Folder relative to the game folder ("" when the file sits at the top). */
  folder: string;
  format: string;
  size: number;
  /** From the file's embedded tags, when it has them. */
  artist?: string;
  album?: string;
}

export function encodeTrackId(relativePath: string): string {
  return Buffer.from(relativePath, "utf8").toString("base64url");
}

export function decodeTrackId(id: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(id) || id.length > 2048) return null;
  const decoded = Buffer.from(id, "base64url").toString("utf8");
  if (!decoded || decoded.includes("\0")) return null;
  return decoded;
}

/** "03 - Main Theme.flac" -> "Main Theme" */
export function titleFromFileName(fileName: string): string {
  const base = fileName.slice(0, fileName.length - path.extname(fileName).length);
  const cleaned = base
    .replace(/^\s*disc\s*\d+[\s\-_.]*(?<=[-_. ])(?=\d{1,3}[\s\-_.)])/i, "")
    .replace(/^\s*\d{1,3}(?:[-_.)]+\s*|\s+(?:[-_.)]+\s*)?)/, "")
    .replaceAll("_", " ")
    .trim();
  return cleaned || base;
}

interface RawFile {
  relative: string;
  size: number;
}

interface WalkState {
  files: RawFile[];
  /** Directories left to visit, so a huge tree cannot keep the scan busy. */
  dirBudget: number;
}

const MAX_DIRS = 5000;

/**
 * Walks the folder once. With `onlySoundtrackFolders` set it records audio only inside folders that
 * look like a soundtrack folder, however deep they sit; otherwise it records every audio file.
 * Both modes stop recording at `limit` files and stop descending once it is reached.
 */
async function walk(
  root: string,
  dir: string,
  depth: number,
  inSoundtrackFolder: boolean,
  onlySoundtrackFolders: boolean,
  limit: number,
  state: WalkState
): Promise<void> {
  if (depth > MAX_DEPTH || state.files.length >= limit || state.dirBudget <= 0) return;
  state.dirBudget -= 1;
  let entries: fs.Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    // A game folder that cannot be listed is not an empty one: say so. ENOTDIR is a game
    // stored as a single file. Unreadable subfolders are skipped.
    if (depth === 0 && (error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const entry of entries) {
    if (state.files.length >= limit) return;
    await visitEntry(
      root,
      dir,
      entry,
      depth,
      inSoundtrackFolder,
      onlySoundtrackFolders,
      limit,
      state
    );
  }
}

/** Handles one directory entry of the walk: descends into folders, records audio files. */
async function visitEntry(
  ctx: { root: string; onlySoundtrackFolders: boolean; limit: number; state: WalkState },
  dir: string,
  entry: fs.Dirent,
  depth: number,
  inSoundtrackFolder: boolean
): Promise<void> {
  const { root, onlySoundtrackFolders, limit, state } = ctx;
  if (entry.isSymbolicLink()) return;
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) {
    if (SKIP_DIRS.has(entry.name.toLowerCase())) return;
    await walk(
      root,
      full,
      depth + 1,
      inSoundtrackFolder || SOUNDTRACK_FOLDER_RE.test(entry.name),
      onlySoundtrackFolders,
      limit,
      state
    );
  } else if (
    entry.isFile() &&
    (inSoundtrackFolder || !onlySoundtrackFolders) &&
    AUDIO_MIME_TYPES[path.extname(entry.name).toLowerCase()]
  ) {
    await recordAudioFile(root, full, state);
  }
}

/** Adds one audio file to the scan state, skipping anything that is not a plain readable file. */
async function recordAudioFile(root: string, full: string, state: WalkState): Promise<void> {
  try {
    // lstat, so a file swapped for a link after the listing is not followed.
    const stat = await fs.lstat(full);
    if (stat.isFile()) state.files.push({ relative: path.relative(root, full), size: stat.size });
  } catch {
    // Unreadable file: skip it.
  }
}

/**
 * Finds audio files in a game's folder. Folders that look like a soundtrack folder (Soundtrack,
 * OST, Music, BGM, Audio) are looked for first, at any depth, so voice-over and sound-effect
 * files in the game data stay out of the list. Only when there is none does it fall back to
 * every audio file, which covers a loose album dropped into the game folder.
 */
export async function scanSoundtrack(gameFolder: string): Promise<SoundtrackTrack[]> {
  const root = path.resolve(gameFolder);
  let state: WalkState = { files: [], dirBudget: MAX_DIRS };
  await walk(root, root, 0, false, true, MAX_TRACKS, state);
  if (state.files.length === 0) {
    state = { files: [], dirBudget: MAX_DIRS };
    await walk(root, root, 0, false, false, MAX_TRACKS, state);
  }
  return state.files.map((f) => ({
    id: encodeTrackId(f.relative),
    title: titleFromFileName(path.basename(f.relative)),
    folder: path.dirname(f.relative) === "." ? "" : path.dirname(f.relative),
    format: path.extname(f.relative).slice(1).toLowerCase(),
    size: f.size,
  }));
}

/** A folder with more audio than this, and no soundtrack folder, is game data rather than an album. */
const LOOSE_ALBUM_MAX = 60;

/**
 * The tracks worth playing unasked: those in a soundtrack folder, or a small loose album. The
 * radio uses it so that voice lines and sound effects do not end up on air.
 */
export function musicOnly(tracks: SoundtrackTrack[]): SoundtrackTrack[] {
  const inSoundtrackFolder = tracks.filter((t) =>
    t.folder.split(/[\\/]/).some((part) => SOUNDTRACK_FOLDER_RE.test(part))
  );
  if (inSoundtrackFolder.length > 0) return inSoundtrackFolder;
  return tracks.length <= LOOSE_ALBUM_MAX ? tracks : [];
}

const cache = new Map<string, { at: number; tracks: SoundtrackTrack[] }>();

// Scans already running, so simultaneous requests for one folder share a single walk.
const inFlight = new Map<string, Promise<SoundtrackTrack[]>>();

/** scanSoundtrack with a short in-memory cache, so a track list refresh does not re-walk the disk. */
export async function getSoundtrack(gameFolder: string): Promise<SoundtrackTrack[]> {
  const key = path.resolve(gameFolder);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.tracks;
  const running = inFlight.get(key);
  if (running) return running;
  const scan: Promise<SoundtrackTrack[]> = scanSoundtrack(key)
    .then((tracks) => {
      // A clear while this scan ran invalidated its result: do not cache it.
      if (inFlight.get(key) === scan) {
        cache.set(key, { at: Date.now(), tracks });
        if (cache.size > 200) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
      }
      return tracks;
    })
    .finally(() => {
      if (inFlight.get(key) === scan) inFlight.delete(key);
    });
  inFlight.set(key, scan);
  return scan;
}

export function clearSoundtrackCache(): void {
  cache.clear();
  inFlight.clear();
}

/**
 * True when the track sits inside the game folder and no part of its path is a link, matching the
 * discovery policy that skips symlinks even when they stay inside the game folder.
 */
export async function isUnlinkedTrackPath(filePath: string, root: string): Promise<boolean> {
  try {
    await assertWithinRoots(filePath, [root], "Track is outside the game folder");
    const [realFile, realRoot] = await Promise.all([fs.realpath(filePath), fs.realpath(root)]);
    return realFile === path.join(realRoot, path.relative(root, filePath));
  } catch {
    return false;
  }
}

/**
 * Opens a track to read it, or null when it is not a plain file inside the game folder. Read from
 * the returned descriptor, so the file cannot be swapped for a link between the checks and the read.
 */
export async function openTrack(
  filePath: string,
  root: string
): Promise<fs.promises.FileHandle | null> {
  // Resolved before the checks, to compare with where the descriptor really ended up.
  const realRoot = await fs.realpath(root).catch(() => null);
  if (!realRoot || !(await isUnlinkedTrackPath(filePath, root))) return null;
  let handle: fs.promises.FileHandle;
  try {
    // Without following a link in the last path segment.
    handle = await fs.promises.open(
      filePath,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP" || code === "EACCES") {
      return null;
    }
    throw error;
  }
  let same = false;
  try {
    const stat = await handle.stat();
    // The descriptor must still be the file the checks above looked at.
    const onDisk = await fs.lstat(filePath).catch(() => null);
    // Linux says which file a descriptor holds. That is the only check a parent folder swapped for
    // a link just before the open cannot pass, so there a failed lookup refuses the file (undefined
    // matches nothing). Other systems (null) have only the checks above and below.
    const opened =
      process.platform === "linux"
        ? await fs.promises.readlink(`/proc/self/fd/${handle.fd}`).catch(() => undefined)
        : null;
    same =
      stat.isFile() &&
      !!onDisk?.isFile() &&
      onDisk.ino === stat.ino &&
      onDisk.dev === stat.dev &&
      (opened === null || opened === path.join(realRoot, path.relative(root, filePath)));
    return same ? handle : null;
  } finally {
    if (!same) await handle.close().catch(() => undefined);
  }
}
