// Correcting the platform of an already imported game: the stored target platform changes and,
// when the user asks for it, the game's folder moves to the folder of the new platform.
//
// Safety rules:
// - The source is the game's stored `libraryPath`, never a client-supplied path. The client only
//   sends the new platform and whether to move.
// - Only games stored as `<library root>/<platform folder>/...` are moved, and only to
//   `<library root>/<new platform folder>/...`: the rest of the path is kept as is.
// - An existing destination is never overwritten (see game-folder-move.ts).

import fs from "fs-extra";
import path from "node:path";
import type { Game } from "../shared/schema.js";
import { storage } from "./storage.js";
import { isStrictlyInside } from "./root-folders.js";
import { moveGameFolder } from "./game-folder-move.js";
import { importManager } from "./services/index.js";
import { isRommPlatformFoldersEnabled, requestRommScanAfterImport } from "./romm.js";

export class PlatformRelocationError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 = 409
  ) {
    super(message);
  }
}

export interface PlatformRelocationProposal {
  from: string;
  to: string;
  currentFolder: string;
  newFolder: string;
  destinationExists: boolean;
}

/** Id of the platform the game should be filed under; null means "use the game's own platforms". */
export type NewTargetPlatform = number | null;

export async function previewPlatformRelocation(
  game: Pick<Game, "libraryPath" | "platforms">,
  userId: string,
  newTargetPlatformId: NewTargetPlatform
): Promise<PlatformRelocationProposal | null> {
  if (!game.libraryPath) return null;
  const config = await storage.getImportConfig(userId);
  const libraryRoot = path.resolve(config.libraryRoot || "/data");
  const source = path.resolve(game.libraryPath);
  if (!isStrictlyInside(libraryRoot, source)) return null;
  const [currentFolder, ...rest] = path.relative(libraryRoot, source).split(path.sep);
  if (!currentFolder || rest.length === 0 || !importManager.isPlatformFolderName(currentFolder)) {
    return null;
  }
  const newFolder = await importManager.resolveLibraryPlatformFolder(
    { platforms: game.platforms, targetPlatformId: newTargetPlatformId },
    config.importPlatformIds
  );
  if (!newFolder || newFolder === currentFolder) return null;
  const destination = path.join(libraryRoot, newFolder, ...rest);
  return {
    from: source,
    to: destination,
    currentFolder,
    newFolder,
    destinationExists: await fs.pathExists(destination),
  };
}

/**
 * Moves the game's folder to the folder of its new platform. Resolves to the new library path,
 * or null when there is nothing to move. Throws a PlatformRelocationError when the move is
 * refused, in which case nothing has changed.
 */
export async function relocateGameToPlatform(
  gameId: string,
  userId: string,
  newTargetPlatformId: NewTargetPlatform
): Promise<string | null> {
  const release = await importManager.acquireGameLock(gameId);
  try {
    // Read after the lock: an import that just finished may have changed the game's path.
    const game = await storage.getGame(gameId);
    if (game?.userId !== userId) throw new PlatformRelocationError("Game not found", 404);
    const proposal = await previewPlatformRelocation(game, userId, newTargetPlatformId);
    if (!proposal) return null;
    const config = await storage.getImportConfig(userId);
    const error = await moveGameFolder(
      game.id,
      path.resolve(config.libraryRoot || "/data"),
      proposal.from,
      proposal.to
    );
    if (error) throw new PlatformRelocationError(error);
    // RomM keeps the game under its old platform until it scans the new folder.
    if (await isRommPlatformFoldersEnabled()) requestRommScanAfterImport();
    return proposal.to;
  } finally {
    release();
  }
}
