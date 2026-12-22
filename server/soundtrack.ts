import fs from "fs-extra";
import path from "node:path";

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
    .replace(/^\s*(?:disc\s*\d+\s*[-_. ]+)?\d{1,3}(?:\s*[-_.)]+\s*|\s+)/i, "")
    .replace(/_/g, " ")
    .trim();
  return cleaned || base;
}

interface RawFile {
  relative: string;
  size: number;
  inSoundtrackFolder: boolean;
}

async function walk(
  root: string,
  dir: string,
  depth: number,
  inSoundtrackFolder: boolean,
  out: RawFile[]
): Promise<void> {
  if (depth > MAX_DEPTH || out.length >= MAX_TRACKS * 4) return;
  let entries: fs.Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  // Soundtrack-named folders first, so the file cap cannot run out in a large voice or SFX folder
  // before the real soundtrack folder is reached.
  const rank = (e: fs.Dirent) => (e.isDirectory() && SOUNDTRACK_FOLDER_RE.test(e.name) ? 0 : 1);
  entries.sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true })
  );
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
      await walk(
        root,
        full,
        depth + 1,
        inSoundtrackFolder || SOUNDTRACK_FOLDER_RE.test(entry.name),
        out
      );
    } else if (entry.isFile() && AUDIO_MIME_TYPES[path.extname(entry.name).toLowerCase()]) {
      try {
        const stat = await fs.stat(full);
        out.push({
          relative: path.relative(root, full),
          size: stat.size,
          inSoundtrackFolder,
        });
      } catch {
        // Unreadable file: skip it.
      }
    }
  }
}

/**
 * Finds audio files in a game's folder. When any of them sits inside a folder that looks like a
 * soundtrack folder (Soundtrack, OST, Music, BGM, Audio), only those are returned: that keeps
 * voice-over and sound-effect files in the game data out of the list. Otherwise every audio file
 * is returned, which covers a loose album dropped at the top of the folder.
 */
export async function scanSoundtrack(gameFolder: string): Promise<SoundtrackTrack[]> {
  const root = path.resolve(gameFolder);
  const files: RawFile[] = [];
  await walk(root, root, 0, false, files);
  const preferred = files.filter((f) => f.inSoundtrackFolder);
  const selected = (preferred.length > 0 ? preferred : files).slice(0, MAX_TRACKS);
  return selected.map((f) => ({
    id: encodeTrackId(f.relative),
    title: titleFromFileName(path.basename(f.relative)),
    folder: path.dirname(f.relative) === "." ? "" : path.dirname(f.relative),
    format: path.extname(f.relative).slice(1).toLowerCase(),
    size: f.size,
  }));
}

const cache = new Map<string, { at: number; tracks: SoundtrackTrack[] }>();

/** scanSoundtrack with a short in-memory cache, so a track list refresh does not re-walk the disk. */
export async function getSoundtrack(gameFolder: string): Promise<SoundtrackTrack[]> {
  const key = path.resolve(gameFolder);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.tracks;
  const tracks = await scanSoundtrack(key);
  cache.set(key, { at: Date.now(), tracks });
  if (cache.size > 200) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return tracks;
}

export function clearSoundtrackCache(): void {
  cache.clear();
}
