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
/** Returns the disk number from the end record (0 for a single-file zip), or null when the record is missing or damaged. */
async function zipEndRecordDisk(filePath: string, size: number): Promise<number | null> {
  if (size < 22) return null;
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
    if (directoryOffset === 0xffffffff || directorySize === 0xffffffff)
      return tail.readUInt16LE(at + 4);
    const disk = tail.readUInt16LE(at + 4);
    const directoryDisk = tail.readUInt16LE(at + 6);
    // The offset is relative to the disk the directory starts on; the bound against the record
    // only holds when that is the final volume (a directory spanning volumes ends before it).
    if (directoryDisk !== disk || directoryOffset + directorySize <= recordStart) return disk;
  }
  return null;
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

  const splitZipProblem = await checkSplitZipVolumes(filePath, ext, lowerName);
  if (splitZipProblem) return splitZipProblem;

  if (partInfo(name)) {
    const missing = findMissingParts(name, await listSiblings(filePath));
    return missing.length > 0 ? describeMissing(missing) : null;
  }
  if (ext === ".zip") {
    const zipProblem = await checkZipEndRecord(filePath, size, lowerName);
    if (zipProblem) return zipProblem;
  }
  if (ext === ".7z" && !(await sevenZipLooksComplete(filePath, size))) {
    return "The 7z archive is truncated (shorter than its header declares)";
  }
  return null;
}

/** Checks the numbered volumes next to a `.zip` (or the `.zip` next to a `.zNN` volume). */
async function checkSplitZipVolumes(
  filePath: string,
  ext: string,
  lowerName: string
): Promise<string | null> {
  if (ext === ".zip") {
    // A split zip is name.z01, name.z02 ... name.zip: every numbered volume must be there.
    const stem = lowerName.slice(0, -4);
    const siblings = await listSiblings(filePath);
    const firstVolume = siblings.find(
      (s) =>
        s.toLowerCase().startsWith(`${stem}.z`) &&
        /^\.z\d{2}$/.test(s.slice(stem.length).toLowerCase())
    );
    if (!firstVolume) return null;
    const missing = findMissingParts(firstVolume, siblings);
    return missing.length > 0 ? describeMissing(missing) : null;
  }
  if (/\.z\d{2}$/.test(lowerName)) {
    const siblings = await listSiblings(filePath);
    const stem = lowerName.slice(0, -4);
    if (siblings.length > 0 && !siblings.some((s) => s.toLowerCase() === `${stem}.zip`)) {
      return "Missing archive part: the final .zip volume";
    }
  }
  return null;
}

/** Detects a truncated zip, or one whose end record names volumes that are not on disk. */
async function checkZipEndRecord(
  filePath: string,
  size: number,
  lowerName: string
): Promise<string | null> {
  const disk = await zipEndRecordDisk(filePath, size);
  if (disk === null) return "The zip archive is truncated (no end of central directory)";
  // 0xFFFF is the zip64 "look elsewhere" marker, not a disk count.
  if (disk <= 0 || disk === 0xffff) return null;
  // The end record names the last disk, so volumes .z01 ... .z<disk> must all exist.
  const names = new Set((await listSiblings(filePath)).map((n) => n.toLowerCase()));
  const stem = lowerName.slice(0, -4);
  const absent: number[] = [];
  for (let n = 1; n <= disk && absent.length < MAX_REPORTED_PARTS; n++) {
    if (!names.has(`${stem}.z${String(n).padStart(2, "0")}`)) absent.push(n);
  }
  return absent.length > 0 && names.size > 0 ? describeMissing(absent) : null;
}
