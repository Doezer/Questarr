import { promises as fsp } from "fs";
import path from "path";

/** A split archive is described by a stem and the part numbers found on disk. */
interface PartInfo {
  stem: string;
  /** Pattern that picks the sibling parts of the same set. */
  match: (name: string) => number | null;
  /** First number the set must start at. */
  first: number;
}

function partInfo(fileName: string): PartInfo | null {
  const lower = fileName.toLowerCase();
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // name.part01.rar, name.part1.rar
  let m = /^(.*)\.part(\d+)\.rar$/.exec(lower);
  if (m?.[1] !== undefined) {
    const re = new RegExp(`^${escape(m[1])}\\.part(\\d+)\\.rar$`);
    return {
      stem: m[1],
      first: 1,
      match: (n) => (re.exec(n)?.[1] ? Number(re.exec(n)![1]) : null),
    };
  }
  // name.7z.001, name.zip.001, name.rar.001
  m = /^(.*)\.(7z|zip|rar)\.(\d{3})$/.exec(lower);
  if (m?.[1] !== undefined && m[2]) {
    const re = new RegExp(`^${escape(m[1])}\\.${m[2]}\\.(\\d{3})$`);
    return {
      stem: m[1],
      first: 1,
      match: (n) => (re.exec(n)?.[1] ? Number(re.exec(n)![1]) : null),
    };
  }
  // name.rar + name.r00, name.r01 ...  (the .rar is volume 0, .r00 volume 1)
  m = /^(.*)\.(rar|r(\d{2}))$/.exec(lower);
  if (m?.[1] !== undefined) {
    const re = new RegExp(`^${escape(m[1])}\\.(rar|r(\\d{2}))$`);
    return {
      stem: m[1],
      first: 0,
      match: (n) => {
        const hit = re.exec(n);
        if (!hit) return null;
        return hit[1] === "rar" ? 0 : Number(hit[2]) + 1;
      },
    };
  }
  // name.z01, name.z02 ... + name.zip (the .zip is the last volume)
  m = /^(.*)\.z(\d{2})$/.exec(lower);
  if (m?.[1] !== undefined) {
    const re = new RegExp(`^${escape(m[1])}\\.z(\\d{2})$`);
    return {
      stem: m[1],
      first: 1,
      match: (n) => (re.exec(n)?.[1] ? Number(re.exec(n)![1]) : null),
    };
  }
  return null;
}

/** How many missing part numbers are reported; a hostile file name cannot make this grow. */
const MAX_REPORTED_PARTS = 6;

/**
 * Part numbers that are absent from a split archive's sequence, or [] when it is whole. Gaps are
 * read off the sorted numbers found, so a huge part number costs nothing; at most
 * MAX_REPORTED_PARTS are returned.
 */
export function findMissingParts(fileName: string, siblings: readonly string[]): number[] {
  const info = partInfo(fileName);
  if (!info) return [];
  const found = new Set<number>();
  for (const sibling of siblings) {
    const n = info.match(sibling.toLowerCase());
    if (n !== null) found.add(n);
  }
  const missing: number[] = [];
  let expected = info.first;
  for (const n of [...found].sort((a, b) => a - b)) {
    while (expected < n && missing.length < MAX_REPORTED_PARTS) missing.push(expected++);
    if (missing.length >= MAX_REPORTED_PARTS) break;
    expected = n + 1;
  }
  return missing;
}

async function readAt(filePath: string, position: number, length: number): Promise<Buffer> {
  const handle = await fsp.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** A zip ends with an "end of central directory" record; a truncated download lacks it. */
async function zipLooksComplete(filePath: string, size: number): Promise<boolean> {
  if (size < 22) return false;
  const tailStart = Math.max(0, size - 65_557);
  const tail = await readAt(filePath, tailStart, size - tailStart);
  const signature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  // Walk back over signature look-alikes inside the comment until a record fits the file.
  for (
    let at = tail.lastIndexOf(signature);
    at !== -1;
    // Stop at 0: a negative offset would count from the end and restart the walk.
    at = at === 0 ? -1 : tail.lastIndexOf(signature, at - 1)
  ) {
    if (at + 22 > tail.length) continue;
    const commentLength = tail.readUInt16LE(at + 20);
    if (at + 22 + commentLength > tail.length) continue;
    const directorySize = tail.readUInt32LE(at + 12);
    const directoryOffset = tail.readUInt32LE(at + 16);
    const recordStart = tailStart + at;
    // 0xFFFFFFFF means zip64: the real values live elsewhere, so only the record is checked.
    if (directoryOffset === 0xffffffff || directorySize === 0xffffffff) return true;
    if (directoryOffset + directorySize <= recordStart) return true;
  }
  return false;
}

/** A 7z start header says where the end header sits, so a short file is detectable. */
async function sevenZipLooksComplete(filePath: string, size: number): Promise<boolean> {
  const header = await readAt(filePath, 0, 32);
  if (header.length < 32) return false;
  const signature = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
  if (!header.subarray(0, 6).equals(signature)) return true; // not a plain 7z: do not guess
  const offset = Number(header.readBigUInt64LE(12));
  const length = Number(header.readBigUInt64LE(20));
  if (offset === 0 && length === 0) return true; // empty archive
  return 32 + offset + length <= size;
}

async function listSiblings(filePath: string): Promise<string[]> {
  try {
    return await fsp.readdir(path.dirname(filePath));
  } catch {
    return [];
  }
}

function describeMissing(missing: readonly number[]): string {
  const shown = missing.slice(0, 5).join(", ");
  return `Missing archive part${missing.length > 1 ? "s" : ""}: ${shown}${missing.length > 5 ? ", ..." : ""}`;
}

/**
 * Looks for the damage a checksum cannot name: parts missing from a split archive and a zip or
 * 7z cut short. Returns a human-readable reason, or null when nothing is wrong (or the file is
 * not an archive this check understands).
 */
export async function checkArchiveStructure(
  filePath: string,
  size: number
): Promise<string | null> {
  const name = path.basename(filePath);
  const ext = path.extname(name).toLowerCase();

  const lowerName = name.toLowerCase();
  if (ext === ".zip") {
    // A split zip is name.z01, name.z02 ... name.zip: every numbered volume must be there.
    const stem = lowerName.slice(0, -4);
    const siblings = await listSiblings(filePath);
    const firstVolume = siblings.find(
      (s) =>
        s.toLowerCase().startsWith(`${stem}.z`) &&
        /^\.z\d{2}$/.test(s.slice(stem.length).toLowerCase())
    );
    if (firstVolume) {
      const missing = findMissingParts(firstVolume, siblings);
      if (missing.length > 0) return describeMissing(missing);
    }
  } else if (/\.z\d{2}$/.test(lowerName)) {
    const siblings = await listSiblings(filePath);
    const stem = lowerName.slice(0, -4);
    if (siblings.length > 0 && !siblings.some((s) => s.toLowerCase() === `${stem}.zip`)) {
      return "Missing archive part: the final .zip volume";
    }
  }

  if (partInfo(name)) {
    const missing = findMissingParts(name, await listSiblings(filePath));
    return missing.length > 0 ? describeMissing(missing) : null;
  }
  if (ext === ".zip" && !(await zipLooksComplete(filePath, size))) {
    return "The zip archive is truncated (no end of central directory)";
  }
  if (ext === ".7z" && !(await sevenZipLooksComplete(filePath, size))) {
    return "The 7z archive is truncated (shorter than its header declares)";
  }
  return null;
}
