import { createHash, type Hash } from "crypto";
import { createReadStream, promises as fsp } from "fs";
import { crc32 } from "zlib";
import path from "path";

/** Algorithms a checksum file shipped with a release can use. */
export type ChecksumAlgorithm = "crc32" | "md5" | "sha1" | "sha256";

export interface ExpectedChecksum {
  algorithm: ChecksumAlgorithm;
  /** Lower-case hex digest. */
  digest: string;
  /** The checksum file the value came from. */
  source: string;
}

const CHECKSUM_EXTENSIONS: Record<string, ChecksumAlgorithm | "auto"> = {
  ".sfv": "crc32",
  ".md5": "md5",
  ".sha1": "sha1",
  ".sha256": "sha256",
  // sha256sum-style files are named after the tool, with no fixed extension.
  ".sha256sum": "sha256",
  ".sha256sums": "sha256",
  ".md5sum": "md5",
  ".md5sums": "md5",
};

const HEX_LENGTH: Record<number, ChecksumAlgorithm> = {
  8: "crc32",
  32: "md5",
  40: "sha1",
  64: "sha256",
};

/** Checksum files larger than this are ignored (a real one is a few KB). */
const MAX_CHECKSUM_FILE_BYTES = 4 * 1024 * 1024;

function normaliseName(name: string): string {
  return name.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Parses an SFV line (`name CRC32`). The CRC is the last 8 hex digits, preceded by whitespace. */
function parseSfvLine(line: string): { name: string; digest: string } | null {
  // Slicing keeps this linear.
  const digest = line.slice(-8);
  const rawName = line.slice(0, -8);
  if (!/^[0-9a-fA-F]{8}$/.test(digest) || !/\s$/.test(rawName)) return null;
  const name = rawName.trim().replace(/^"|"$/g, "");
  return name ? { name, digest: digest.toLowerCase() } : null;
}

/** Parses an md5sum / sha*sum line (`digest *name` or `digest  name`) for the given algorithm. */
function parseDigestLine(
  line: string,
  algorithm: ChecksumAlgorithm
): { name: string; digest: string } | null {
  // Linear scan instead of one regex: digest, whitespace, optional `*` binary marker, name.
  let end = 0;
  while (end < line.length && /[0-9a-fA-F]/.test(line.charAt(end))) end++;
  let start = end;
  while (start < line.length && /\s/.test(line.charAt(start))) start++;
  if (end === 0 || start === end || start >= line.length) return null;
  const digest = line.slice(0, end).toLowerCase();
  let name = line.slice(start);
  // Keep the former regex behavior: `.` never matched CR, U+2028 or U+2029.
  if (/[\r\u2028\u2029]/.test(name)) return null;
  // A lone `*` is a literal file name, not a marker.
  if (name.length > 1 && name.startsWith("*")) name = name.slice(1);
  return HEX_LENGTH[digest.length] === algorithm ? { name, digest } : null;
}

/**
 * Parses an SFV file (`name CRC32`, `;` comments) or an md5sum / sha1sum / sha256sum style
 * file (`digest *name` or `digest  name`). Returns file name (case kept) -> digest. Entries
 * with a digest length that does not fit the file's algorithm are skipped.
 */
export function parseChecksumFile(
  text: string,
  algorithm: ChecksumAlgorithm
): Map<string, { algorithm: ChecksumAlgorithm; digest: string }> {
  const entries = new Map<string, { algorithm: ChecksumAlgorithm; digest: string }>();
  const body = text.codePointAt(0) === 0xfeff ? text.slice(1) : text;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const parsed = algorithm === "crc32" ? parseSfvLine(line) : parseDigestLine(line, algorithm);
    if (parsed) entries.set(normaliseName(parsed.name), { algorithm, digest: parsed.digest });
  }
  return entries;
}

function checksumAlgorithmFor(fileName: string): ChecksumAlgorithm | null {
  const algorithm = CHECKSUM_EXTENSIONS[path.extname(fileName).toLowerCase()];
  return algorithm && algorithm !== "auto" ? algorithm : null;
}

/** Per-directory cache so a folder with many files only parses its checksum files once. */
export type ChecksumDirCache = Map<
  string,
  Promise<Array<{ file: string; entries: ReturnType<typeof parseChecksumFile> }>>
>;

async function loadDirChecksums(dir: string) {
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return [];
  }
  const loaded: Array<{ file: string; entries: ReturnType<typeof parseChecksumFile> }> = [];
  for (const name of names) {
    const algorithm = checksumAlgorithmFor(name);
    if (!algorithm) continue;
    const full = path.join(dir, name);
    try {
      const stat = await fsp.stat(full);
      if (!stat.isFile() || stat.size > MAX_CHECKSUM_FILE_BYTES) continue;
      loaded.push({
        file: full,
        entries: parseChecksumFile(await fsp.readFile(full, "utf8"), algorithm),
      });
    } catch {
      // An unreadable checksum file is the same as no checksum file.
    }
  }
  return loaded;
}

/**
 * Looks next to `filePath` for an SFV / MD5 / SHA1 / SHA256 file that lists it, and returns the
 * expected digest. A checksum file is never matched against itself.
 */
export async function findExpectedChecksum(
  filePath: string,
  cache: ChecksumDirCache = new Map()
): Promise<ExpectedChecksum | null> {
  const dir = path.dirname(filePath);
  let pending = cache.get(dir);
  if (!pending) {
    pending = loadDirChecksums(dir);
    cache.set(dir, pending);
  }
  if (checksumAlgorithmFor(filePath)) return null;
  const key = normaliseName(path.basename(filePath));
  const loaded = await pending;
  for (const { file, entries } of loaded) {
    const entry = entries.get(key);
    if (entry) return { ...entry, source: file };
  }
  // Windows-made lists may differ in case: accept that only when exactly one entry matches.
  const lowerKey = key.toLowerCase();
  const matches = collectCaseInsensitiveMatches(loaded, lowerKey);
  if (matches.length !== 1) return null;
  // Only now list the folder: never accept the fallback when another file differs only in case.
  if (!(await isUniqueOnDiskIgnoringCase(dir, lowerKey))) return null;
  return matches[0] ?? null;
}

function collectCaseInsensitiveMatches(
  loaded: Array<{ file: string; entries: ReturnType<typeof parseChecksumFile> }>,
  lowerKey: string
): ExpectedChecksum[] {
  const matches: ExpectedChecksum[] = [];
  for (const { file, entries } of loaded) {
    for (const [name, entry] of entries) {
      if (name.toLowerCase() === lowerKey) matches.push({ ...entry, source: file });
    }
  }
  return matches;
}

async function isUniqueOnDiskIgnoringCase(dir: string, lowerKey: string): Promise<boolean> {
  try {
    const onDisk = (await fsp.readdir(dir)).filter((n) => n.toLowerCase() === lowerKey);
    return onDisk.length <= 1;
  } catch {
    return false;
  }
}

export interface HashOptions {
  /** Limits read speed in bytes per second; 0 or undefined is unlimited. */
  bytesPerSecond?: number;
  signal?: AbortSignal | undefined;
}

/** Sleeps until the average read speed falls back under the limit, so a NAS is not saturated. */
async function throttleReads(started: number, read: number, limit: number): Promise<void> {
  if (!limit) return;
  const wait = started + (read / limit) * 1000 - Date.now();
  if (wait > 5) await new Promise((resolve) => setTimeout(resolve, wait));
}

/** Streams a file once and returns the requested digests (hex, lower-case). */
export async function hashFile(
  filePath: string,
  algorithms: readonly ChecksumAlgorithm[],
  options: HashOptions = {}
): Promise<Record<string, string>> {
  const hashes = new Map<ChecksumAlgorithm, Hash>();
  let crc = 0;
  const wantsCrc = algorithms.includes("crc32");
  for (const algorithm of algorithms.filter((a) => a !== "crc32")) {
    hashes.set(algorithm, createHash(algorithm));
  }
  const limit = Math.max(options.bytesPerSecond ?? 0, 0);
  const started = Date.now();
  let read = 0;
  const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  for await (const chunk of stream) {
    options.signal?.throwIfAborted();
    const buffer = chunk as Buffer;
    for (const hash of hashes.values()) hash.update(buffer);
    if (wantsCrc) crc = crc32(buffer, crc);
    read += buffer.length;
    await throttleReads(started, read, limit);
  }
  const result: Record<string, string> = {};
  for (const [algorithm, hash] of hashes) result[algorithm] = hash.digest("hex");
  if (wantsCrc) result.crc32 = (crc >>> 0).toString(16).padStart(8, "0");
  return result;
}
