// Shared, safe relocation of a game's folder inside the library root. Used by the RomM folder
// repair and by the "correct the platform of an imported game" flow.
//
// Safety rules (the caller supplies a validated source and destination, this module re-checks):
// - both ends must stay strictly inside the library root, links resolved;
// - sensitive system paths are refused;
// - an existing destination is never overwritten;
// - files and database stay in agreement: a failed database write moves everything back.

import fs from "fs-extra";
import path from "node:path";
import { storage } from "./storage.js";
import { routesLogger as logger } from "./logger.js";
import { isStrictlyInside } from "./root-folders.js";
import { isSensitivePath } from "./path-security.js";
import { rebaseGameFiles } from "./library-scanner.js";
import { importManager } from "./services/index.js";

/** Real location of a path, resolving links through its nearest existing ancestor. */
async function realLocation(target: string): Promise<string> {
  const missing: string[] = [];
  let current = path.resolve(target);
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...[...missing].reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** A linked platform folder must not lead the move outside the library. */
async function staysInLibrary(libraryRoot: string, from: string, to: string): Promise<boolean> {
  const root = await realLocation(libraryRoot);
  return (
    isStrictlyInside(root, await realLocation(from)) &&
    isStrictlyInside(root, await realLocation(to))
  );
}

/** Every file under `dir` with its size, keyed by path relative to `dir`. */
async function listSizes(dir: string): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  const walk = async (current: string): Promise<void> => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else sizes.set(path.relative(dir, full), (await fs.stat(full)).size);
    }
  };
  const stat = await fs.stat(dir);
  if (stat.isDirectory()) await walk(dir);
  else sizes.set("", stat.size);
  return sizes;
}

/**
 * A failed cross-device move can leave a partial copy at the destination, which would block
 * every retry. The destination did not exist before this move, so it is ours to clean up, but
 * only when it is not a complete copy: when the copy finished and only removing the source
 * failed, the destination holds the data and stays.
 */
async function discardIncompleteCopy(from: string, to: string): Promise<void> {
  try {
    if (!(await fs.pathExists(to))) return;
    const copied = await listSizes(to);
    const remaining = await fs.pathExists(from).then((exists) => (exists ? listSizes(from) : null));
    const complete =
      remaining === null || [...remaining].every(([name, size]) => copied.get(name) === size);
    if (!complete) await fs.remove(to);
  } catch (cleanupError) {
    logger.error({ error: cleanupError, to }, "Could not clean up a partial game folder copy");
  }
}

/**
 * Moving a link keeps its text, so a relative link would point somewhere else (or nowhere) from
 * the new place. A real folder, an absolute link, or a relative link that still leads to the same
 * target from the destination can move.
 */
async function linkSurvivesMove(from: string, to: string): Promise<boolean> {
  const stat = await fs.lstat(from);
  if (!stat.isSymbolicLink()) return true;
  const target = await fs.readlink(from);
  if (path.isAbsolute(target)) return true;
  const atSource = path.resolve(path.dirname(from), target);
  const atDestination = path.resolve(path.dirname(to), target);
  if (atSource === atDestination) return true;
  // Different spellings can still reach one folder when parents are links themselves.
  const [sourceReal, destinationReal] = await Promise.all([
    fs.realpath(atSource).catch(() => null),
    fs.realpath(atDestination).catch(() => null),
  ]);
  return sourceReal !== null && sourceReal === destinationReal;
}

/**
 * Moves a game's folder and updates its stored path and file rows. Returns an error message
 * when nothing was moved, or null on success. The caller holds the game's import lock.
 */
export async function moveGameFolder(
  gameId: string,
  libraryRoot: string,
  from: string,
  to: string
): Promise<string | null> {
  // Two moves into one folder must not run side by side: the loser's cleanup would otherwise
  // delete what the winner just moved there. Imports take the same lock on the same key.
  const releaseDestination = await importManager.acquireDestinationLock(await realLocation(to));
  try {
    return await moveUnderLock(gameId, libraryRoot, from, to);
  } finally {
    releaseDestination();
  }
}

async function moveUnderLock(
  gameId: string,
  libraryRoot: string,
  from: string,
  to: string
): Promise<string | null> {
  if ((await isSensitivePath(from)) || (await isSensitivePath(to))) {
    return "Refusing to process a sensitive system path";
  }
  if (!(await staysInLibrary(libraryRoot, from, to))) {
    return "The game's folder leads outside the library";
  }
  if (!(await fs.pathExists(from))) return "The game's files are missing";
  if (await fs.pathExists(to)) return `Destination already exists: ${to}`;
  if (!(await linkSurvivesMove(from, to))) {
    return "The game's folder is a relative link that would break when moved";
  }
  const canonicalFrom = await realLocation(from);
  const movesLink = (await fs.lstat(from)).isSymbolicLink();
  await fs.ensureDir(path.dirname(to));
  // fs-extra renames on one filesystem and copies then removes across filesystems.
  try {
    await fs.move(from, to, { overwrite: false });
  } catch (moveError) {
    await discardIncompleteCopy(from, to);
    throw moveError;
  }
  // A link can resolve through itself, so the check made before the move is not conclusive.
  if (movesLink && (await realLocation(to)) !== canonicalFrom) {
    await fs.move(to, from, { overwrite: false }).catch((restoreError) => {
      logger.error(
        { error: restoreError, gameId, from, to },
        "Could not restore a moved game link"
      );
      throw restoreError;
    });
    return "The game's folder is a relative link that would break when moved";
  }
  try {
    await storage.updateGame(gameId, { libraryPath: to });
    await rebaseGameFiles(gameId, to, from, {
      from: canonicalFrom,
      to: await realLocation(to),
    });
  } catch (dbError) {
    await storage.updateGame(gameId, { libraryPath: from }).catch(() => undefined);
    await fs
      .move(to, from, { overwrite: false })
      .then(async () =>
        rebaseGameFiles(gameId, from, to, { from: await realLocation(to), to: canonicalFrom })
      )
      .catch((rollbackError) =>
        logger.error({ error: rollbackError, gameId }, "Could not roll back a game folder move")
      );
    throw dbError;
  }
  return null;
}
