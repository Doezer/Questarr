// Root folders: additional directories scanned for games already present on
// disk outside the configured library root (e.g. an older library, a
// secondary drive). Health-probing is kept separate from the scanner itself
// so both the HTTP handlers and a future cron job can share the same logic.

import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { storage } from "./storage.js";
import { routesLogger } from "./logger.js";

const statfsAsync = (fs as unknown as { statfs?: typeof fs.statfs }).statfs
  ? promisify((fs as unknown as { statfs: typeof fs.statfs }).statfs.bind(fs))
  : null;

export interface RootFolderHealth {
  accessible: boolean;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  error?: string;
}

/**
 * Inspect a path on disk.
 * - `accessible` is true iff the path exists, is a directory, and is readable.
 * - Disk stats are best-effort: uses fs.statfs when available (Node 18.15+),
 *   otherwise returns nulls rather than blocking on unsupported platforms.
 */
export async function probeRootFolder(folderPath: string): Promise<RootFolderHealth> {
  try {
    const resolved = path.resolve(folderPath);
    const stat = await fs.promises.stat(resolved);
    if (!stat.isDirectory()) {
      return {
        accessible: false,
        diskFreeBytes: null,
        diskTotalBytes: null,
        error: "Path exists but is not a directory",
      };
    }

    // Readability probe — root folders are scan-only, so unlike the library
    // root we don't require write access.
    await fs.promises.access(resolved, fs.constants.R_OK);

    let diskFreeBytes: number | null = null;
    let diskTotalBytes: number | null = null;
    if (statfsAsync) {
      try {
        const s = (await statfsAsync(resolved)) as {
          bsize: number;
          bavail: number;
          blocks: number;
        };
        diskFreeBytes = Number(s.bavail) * Number(s.bsize);
        diskTotalBytes = Number(s.blocks) * Number(s.bsize);
      } catch (err) {
        routesLogger.debug({ err, folderPath }, "statfs failed, returning null disk stats");
      }
    }

    return { accessible: true, diskFreeBytes, diskTotalBytes };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      accessible: false,
      diskFreeBytes: null,
      diskTotalBytes: null,
      error: message,
    };
  }
}

/** Refresh health stats for every configured root folder. */
export async function refreshAllRootFoldersHealth(): Promise<void> {
  const folders = await storage.getAllRootFolders();
  for (const folder of folders) {
    const health = await probeRootFolder(folder.path);
    await storage.updateRootFolderHealth(folder.id, {
      accessible: health.accessible,
      diskFreeBytes: health.diskFreeBytes,
      diskTotalBytes: health.diskTotalBytes,
    });
  }
}

/**
 * Whether `resolvedTarget` (an already `path.resolve`d path) sits inside a
 * root folder the user has explicitly opted in to deletion for
 * (`allowDelete: true`). Used by the game-delete flow to extend its
 * "inside the configured library root" safety check to cover discovered
 * folders too, but only for folders the user deliberately authorized —
 * discovery itself never grants delete access.
 */
export async function isWithinDeletableRootFolder(resolvedTarget: string): Promise<boolean> {
  const folders = await storage.getAllRootFolders();
  for (const folder of folders) {
    if (!folder.allowDelete) continue;
    const resolvedFolder = path.resolve(folder.path);
    // Strictly inside the root folder, never the root folder itself.
    if (
      isStrictlyInside(resolvedFolder, resolvedTarget) &&
      (await deletionStaysInRoot(resolvedFolder, resolvedTarget))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether removing `target` (already known to be lexically inside `root`)
 * can only touch files that belong to that root, once symlinks are followed.
 *
 * Linking a disk or NAS share into the library is a normal layout, so this
 * does not refuse symlinks outright:
 * - the root itself may be a symlink (it is resolved first);
 * - a symlink directly below the root (a platform folder pointing at another
 *   disk) is trusted: the game must then lie inside what it points to;
 * - a symlink deeper down is only followed while it stays inside that same
 *   platform folder. One that leads anywhere else refuses the deletion, since
 *   it was not placed by the library layout and would remove files that
 *   Questarr never organised.
 * A final component that is itself a symlink is fine: removing it only removes
 * the link.
 */
export async function deletionStaysInRoot(root: string, target: string): Promise<boolean> {
  const lexicalRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  if (!isStrictlyInside(lexicalRoot, resolvedTarget)) return false;

  // A root that cannot be resolved (missing, dangling link, I/O error) is not
  // one we can vouch for, and removing a missing path would report success.
  const realRoot = await fs.promises.realpath(lexicalRoot).catch(() => null);
  if (realRoot === null) return false;

  const verdict = await walkPathLinks(
    lexicalRoot,
    realRoot,
    path.relative(lexicalRoot, resolvedTarget).split(path.sep)
  );
  if (verdict !== null) return verdict;

  // A trusted platform link can lead back up to the root or above it.
  try {
    const realTarget = await fs.promises.realpath(resolvedTarget);
    return realTarget !== realRoot && !isStrictlyInside(realTarget, realRoot);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/**
 * Walks the path components below the root and checks every symlink on the
 * way. Returns a definitive verdict when one is reached, or `null` when the
 * whole path was walked and the final target still needs checking.
 */
async function walkPathLinks(
  lexicalRoot: string,
  realRoot: string,
  segments: string[]
): Promise<boolean | null> {
  let allowed = realRoot;
  let current = lexicalRoot;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(current);
    } catch (error) {
      // Nothing further exists, so nothing further can be followed. Any other
      // failure (EIO, ESTALE...) leaves the rest unchecked, so refuse.
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (!stat.isSymbolicLink()) {
      // A plain platform folder: later links must stay inside it.
      if (index === 0) allowed = path.join(allowed, segment);
      continue;
    }
    // Removing the final link does not touch what it points to.
    if (index === segments.length - 1) return true;
    const step = await followLink(current, index === 0, allowed);
    if (step.verdict !== null) return step.verdict;
    allowed = step.allowed;
  }
  return null;
}

/**
 * Resolves one symlink met while walking a path. A link directly below the root
 * is trusted and becomes the new allowed area; a deeper one must stay inside
 * the area allowed so far, otherwise the deletion is refused.
 */
async function followLink(
  link: string,
  isPlatformLink: boolean,
  allowed: string
): Promise<{ verdict: false | null; allowed: string }> {
  const real = await fs.promises.realpath(link).catch(() => null);
  if (!real) return { verdict: false, allowed };
  if (isPlatformLink) return { verdict: null, allowed: real };
  if (real !== allowed && !isStrictlyInside(allowed, real)) return { verdict: false, allowed };
  return { verdict: null, allowed };
}

/**
 * True when `target` lies strictly below `root` (never `root` itself or a
 * sibling that merely shares its prefix). Uses `path.relative` so a
 * filesystem-root `root` ("/" or "C:\\") still contains its children.
 */
export function isStrictlyInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
