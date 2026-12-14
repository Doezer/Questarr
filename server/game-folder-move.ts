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
import { replaceGameFilesFromPath } from "./library-scanner.js";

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
  if ((await isSensitivePath(from)) || (await isSensitivePath(to))) {
    return "Refusing to process a sensitive system path";
  }
  if (!(await staysInLibrary(libraryRoot, from, to))) {
    return "The game's folder leads outside the library";
  }
  if (!(await fs.pathExists(from))) return "The game's files are missing";
  if (await fs.pathExists(to)) return `Destination already exists: ${to}`;
  await fs.ensureDir(path.dirname(to));
  // fs-extra renames on one filesystem and copies then removes across filesystems.
  await fs.move(from, to, { overwrite: false });
  try {
    await storage.updateGame(gameId, { libraryPath: to });
    await replaceGameFilesFromPath(gameId, to, from);
  } catch (dbError) {
    await storage.updateGame(gameId, { libraryPath: from }).catch(() => undefined);
    await fs
      .move(to, from, { overwrite: false })
      .then(() => replaceGameFilesFromPath(gameId, from, to))
      .catch((rollbackError) =>
        logger.error({ error: rollbackError, gameId }, "Could not roll back a game folder move")
      );
    throw dbError;
  }
  return null;
}
