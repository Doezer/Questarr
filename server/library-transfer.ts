// Library transfer: bring a game discovered in an external root folder into the
// configured library root, using the import pipeline's strategy (naming
// pattern, copy / move / hardlink). Root folders are discovery-only on their
// own; this is the explicit, per-game action that moves data.
//
// Safety rules (see Questarr-mgmt #49):
// - The source is always the stored `libraryPath` of the game, which must sit
//   strictly inside a configured root folder. No client input is ever joined
//   onto a path.
// - The source must not be inside the library root (and must not contain it).
// - An existing destination is never overwritten.
// - A copy (or a move across filesystems) needs enough free space first.
// - A move across filesystems is copy → verify → delete source.

import fs from "fs-extra";
import nodeFs from "node:fs";
import path from "node:path";
import { storage } from "./storage.js";
import { routesLogger } from "./logger.js";
import { isStrictlyInside } from "./root-folders.js";
import { isSensitivePath } from "./path-security.js";
import { replaceGameFilesFromPath } from "./library-scanner.js";
import { importManager } from "./services/index.js";
import { PCImportStrategy, gatherFiles, type TransferMode } from "./services/ImportStrategies.js";
import { isUserCuratedGameStatus, type Game, type RootFolder } from "../shared/schema.js";

export type LibraryTransferMode = Extract<TransferMode, "copy" | "move" | "hardlink">;
export const LIBRARY_TRANSFER_MODES: readonly LibraryTransferMode[] = ["copy", "move", "hardlink"];

export class LibraryTransferError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 507 = 400
  ) {
    super(message);
  }
}

export interface ExternalGame {
  gameId: string;
  title: string;
  libraryPath: string;
  rootFolderId: string;
  rootFolderPath: string;
}

export interface TransferPreview {
  gameId: string;
  title: string;
  sourcePath: string;
  destinationPath: string;
  sizeBytes: number;
  freeBytes: number | null;
  needsSpace: boolean;
  crossFilesystem: boolean;
  destinationExists: boolean;
  defaultMode: LibraryTransferMode;
}

const inFlight = new Set<string>();
// Destinations being written right now: two games can resolve to the same one.
const reservedDestinations = new Set<string>();

/** Root folder strictly containing `resolvedPath`, preferring the deepest match. */
function findContainingRootFolder(folders: RootFolder[], resolvedPath: string): RootFolder | null {
  const matches = folders
    .filter((f) => isStrictlyInside(path.resolve(f.path), resolvedPath))
    .sort((a, b) => path.resolve(b.path).length - path.resolve(a.path).length);
  return matches[0] ?? null;
}

function overlaps(a: string, b: string): boolean {
  return a === b || isStrictlyInside(a, b) || isStrictlyInside(b, a);
}

/**
 * Real path of `target`, following symlinks. A path that does not exist yet
 * (a library root not created so far) resolves through its closest existing
 * ancestor, so a symlinked parent cannot hide an overlap.
 */
async function canonicalize(target: string): Promise<string> {
  const resolved = path.resolve(target);
  const rest: string[] = [];
  let probe = resolved;
  for (;;) {
    try {
      return path.join(await fs.realpath(probe), ...[...rest].reverse());
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) return resolved;
      rest.push(path.basename(probe));
      probe = parent;
    }
  }
}

async function overlapsLibraryRoot(libraryRoot: string, source: string): Promise<boolean> {
  if (overlaps(path.resolve(libraryRoot), path.resolve(source))) return true;
  return overlaps(await canonicalize(libraryRoot), await canonicalize(source));
}

/** Games whose files live in a root folder rather than in the library root. */
export async function listExternalGames(userId: string): Promise<ExternalGame[]> {
  const [folders, games, config] = await Promise.all([
    storage.getAllRootFolders(),
    storage.getUserGames(userId, true),
    storage.getImportConfig(userId),
  ]);
  const libraryRoot = path.resolve(config.libraryRoot || "/data");
  const result: ExternalGame[] = [];
  for (const game of games) {
    if (!game.libraryPath) continue;
    const folder = findContainingRootFolder(folders, path.resolve(game.libraryPath));
    if (!folder) continue;
    // A root folder can contain the library root: games already in the library
    // are not "external" and could never be transferred.
    if (await overlapsLibraryRoot(libraryRoot, game.libraryPath)) continue;
    result.push({
      gameId: game.id,
      title: game.title,
      libraryPath: game.libraryPath,
      rootFolderId: folder.id,
      rootFolderPath: folder.path,
    });
  }
  return result.sort((a, b) => a.title.localeCompare(b.title));
}

async function directorySize(target: string): Promise<number> {
  const stat = await fs.stat(target);
  if (stat.isFile()) return stat.size;
  let total = 0;
  for (const file of await gatherFiles(target)) {
    try {
      total += (await fs.stat(file)).size;
    } catch {
      // vanished mid-walk: ignore, the transfer itself reports real problems
    }
  }
  return total;
}

interface ResolvedTransfer {
  game: Game;
  rootFolder: RootFolder;
  source: string;
  libraryRoot: string;
  strategy: PCImportStrategy;
  plan: Awaited<ReturnType<PCImportStrategy["planImport"]>>;
  config: Awaited<ReturnType<typeof storage.getImportConfig>>;
}

async function resolveTransfer(gameId: string, userId: string): Promise<ResolvedTransfer> {
  const game = await storage.getGame(gameId);
  if (!game || game.userId !== userId) throw new LibraryTransferError("Game not found", 404);
  if (!game.libraryPath) throw new LibraryTransferError("This game has no files on disk", 400);

  const folders = await storage.getAllRootFolders();
  const source = path.resolve(game.libraryPath);
  const rootFolder = findContainingRootFolder(folders, source);
  if (!rootFolder) {
    throw new LibraryTransferError("This game is not stored in a root folder", 400);
  }
  if (await isSensitivePath(source)) {
    throw new LibraryTransferError("Refusing to process a sensitive system path", 400);
  }
  if (!(await fs.pathExists(source))) {
    throw new LibraryTransferError("The game's folder no longer exists on disk", 404);
  }

  const config = await storage.getImportConfig(userId);
  const libraryRoot = path.resolve(config.libraryRoot || "/data");
  if (await overlapsLibraryRoot(libraryRoot, source)) {
    throw new LibraryTransferError("The game is already inside the library root", 409);
  }

  const strategy = new PCImportStrategy([rootFolder.path]);
  // Never let the general "overwrite existing" import setting reach this flow:
  // an existing destination must always be reported as a collision.
  const platformDir = await importManager.resolveLibraryPlatformFolder(
    game,
    config.importPlatformIds
  );
  const plan = await strategy.planImport(
    source,
    game,
    libraryRoot,
    { ...config, overwriteExisting: false },
    platformDir
  );
  // A platform folder inside the library can itself be a symlink into the source.
  if (overlaps(await canonicalize(plan.proposedPath), await canonicalize(source))) {
    throw new LibraryTransferError("The library destination overlaps the game's folder", 409);
  }
  return { game, rootFolder, source, libraryRoot, strategy, plan, config };
}

async function freeBytesAt(dir: string): Promise<number | null> {
  // The library root may not exist yet: measure the closest existing parent.
  let probe = dir;
  while (!(await fs.pathExists(probe))) {
    const parent = path.dirname(probe);
    if (parent === probe) return null;
    probe = parent;
  }
  try {
    const s = await nodeFs.promises.statfs(probe);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

async function onDifferentDevices(source: string, destinationDir: string): Promise<boolean> {
  let probe = destinationDir;
  while (!(await fs.pathExists(probe))) {
    const parent = path.dirname(probe);
    if (parent === probe) return true;
    probe = parent;
  }
  return (await fs.stat(source)).dev !== (await fs.stat(probe)).dev;
}

export async function previewLibraryTransfer(
  gameId: string,
  userId: string
): Promise<TransferPreview> {
  const t = await resolveTransfer(gameId, userId);
  const sizeBytes = await directorySize(t.source);
  const freeBytes = await freeBytesAt(path.dirname(t.plan.proposedPath));
  const crossFilesystem = await onDifferentDevices(t.source, path.dirname(t.plan.proposedPath));
  return {
    gameId,
    title: t.game.title,
    sourcePath: t.source,
    destinationPath: t.plan.proposedPath,
    sizeBytes,
    freeBytes,
    needsSpace: freeBytes !== null && sizeBytes > freeBytes,
    crossFilesystem,
    destinationExists: t.plan.needsReview,
    defaultMode: "copy",
  };
}

async function containsSymlink(target: string): Promise<boolean> {
  const stat = await fs.lstat(target);
  if (stat.isSymbolicLink()) return true;
  if (!stat.isDirectory()) return false;
  for (const entry of await fs.readdir(target)) {
    if (await containsSymlink(path.join(target, entry))) return true;
  }
  return false;
}

/**
 * The destination holds as many files and bytes as the source. Layout-agnostic
 * on purpose: with Sort Extras the import places files in category subfolders.
 */
async function verifyCopy(source: string, destination: string): Promise<boolean> {
  try {
    const [src, dest] = await Promise.all([gatherFiles(source), gatherFiles(destination)]);
    if (src.length !== dest.length) return false;
    const total = async (files: string[]) =>
      (await Promise.all(files.map((f) => fs.stat(f)))).reduce((sum, st) => sum + st.size, 0);
    const [a, b] = await Promise.all([total(src), total(dest)]);
    return a === b;
  } catch {
    return false;
  }
}

export interface TransferOutcome {
  gameId: string;
  taskId: string;
  destinationPath: string;
  modeUsed: TransferMode;
  filesPlaced: number;
}

async function assertEnoughSpace(source: string, destinationParent: string): Promise<void> {
  const [size, free] = await Promise.all([directorySize(source), freeBytesAt(destinationParent)]);
  if (free !== null && size > free) {
    throw new LibraryTransferError(
      `Not enough free space in the library root (${size} bytes needed, ${free} available)`,
      507
    );
  }
}

/**
 * Claim the destination atomically (non-recursive mkdir fails with EEXIST):
 * anything cleaned up afterwards was created by this call, never by another import.
 */
async function claimDestination(source: string, proposedPath: string): Promise<void> {
  await fs.ensureDir(path.dirname(proposedPath));
  try {
    // Keep the destination's type: a standalone file source gets a file placeholder.
    if ((await fs.stat(source)).isFile()) {
      await (await nodeFs.promises.open(proposedPath, "wx")).close();
    } else {
      await nodeFs.promises.mkdir(proposedPath);
    }
  } catch {
    throw new LibraryTransferError(
      `Destination already exists in the library: ${proposedPath}`,
      409
    );
  }
}

/** Run the import strategy, removing only what this call created if it fails. */
async function executeWithCleanup(
  t: ResolvedTransfer,
  mode: LibraryTransferMode,
  crossMove: boolean,
  sourceUntouched: boolean
) {
  try {
    return await t.strategy.executeImport(t.plan, crossMove ? "copy" : mode);
  } catch (error) {
    const target = t.plan.proposedPath;
    if (sourceUntouched) {
      await fs.remove(target).catch(() => undefined);
    } else {
      // Same-disk move failed before taking anything: drop only our empty placeholder.
      await nodeFs.promises.rmdir(target).catch(() => undefined);
      const left = await nodeFs.promises.stat(target).catch(() => null);
      if (left?.isFile() && left.size === 0) {
        await nodeFs.promises.unlink(target).catch(() => undefined);
      }
    }
    throw error;
  }
}

async function recordTransferFailure(
  taskId: string,
  gameId: string,
  error: unknown
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  routesLogger.error({ error, gameId }, "library transfer failed");
  await storage
    .addImportTaskItem({
      taskId,
      itemName: gameId,
      result: "failed",
      gameId,
      gameTitle: null,
      errorMessage: message,
    })
    .catch(() => undefined);
  await storage
    .updateImportTask(taskId, {
      status: "failed",
      completedAt: new Date(),
      failedItems: 1,
      errorMessage: message,
    })
    .catch(() => undefined);
}

/** Reserves the destination for this transfer, rejecting conflicting or existing ones. */
function reserveDestination(t: ResolvedTransfer): string {
  const destination = path.resolve(t.plan.proposedPath);
  if (reservedDestinations.has(destination)) {
    throw new LibraryTransferError(
      `Another transfer is already writing to ${t.plan.proposedPath}`,
      409
    );
  }
  reservedDestinations.add(destination);
  return destination;
}

/** Marks the game as owned and points it at the verified copy, then lists its files. */
async function recordPlacedGame(t: ResolvedTransfer, destDir: string): Promise<number> {
  await storage.updateGame(t.game.id, { libraryPath: destDir });
  if (t.game.status !== "owned" && !isUserCuratedGameStatus(t.game.status)) {
    await storage.updateGameStatus(t.game.id, { status: "owned" }, { preserveCurated: true });
  }
  return replaceGameFilesFromPath(t.game.id, destDir, t.source);
}

/** Drops the source after a verified cross-filesystem move; a leftover is only a warning. */
async function removeMovedSource(source: string): Promise<void> {
  await fs
    .remove(source)
    .catch((error) =>
      routesLogger.warn({ error, source }, "moved game but could not remove the source")
    );
}

/**
 * Transfer one external game into the library root. Recorded as an import
 * task so it shows up in Import History.
 */
export async function transferExternalGame(
  gameId: string,
  mode: LibraryTransferMode,
  userId: string
): Promise<TransferOutcome> {
  if (inFlight.has(gameId)) {
    throw new LibraryTransferError("This game is already being transferred", 409);
  }
  inFlight.add(gameId);
  let taskId: string | null = null;
  let reserved: string | null = null;
  try {
    const t = await resolveTransfer(gameId, userId);
    reserved = reserveDestination(t);
    if (t.plan.needsReview) {
      throw new LibraryTransferError(
        `Destination already exists in the library: ${t.plan.proposedPath}`,
        409
      );
    }

    const crossFilesystem = await onDifferentDevices(t.source, path.dirname(t.plan.proposedPath));
    // A hardlink across filesystems falls back to a copy, so it needs space too.
    const needsSpace = mode === "copy" || crossFilesystem;
    if (needsSpace) await assertEnoughSpace(t.source, path.dirname(t.plan.proposedPath));

    const task = await storage.createImportTask({
      userId,
      taskType: "library_transfer",
      triggeredBy: "manual",
    });
    taskId = task.id;
    await storage.startImportTask(task.id);
    await storage.updateImportTask(task.id, { totalItems: 1 });

    await fs.ensureDir(t.libraryRoot);

    // A move across filesystems is copy + verify + delete: never remove the
    // source until the destination is confirmed complete.
    const crossMove = mode === "move" && crossFilesystem;
    // Copied links keep pointing at the source, which a move then deletes.
    if (crossMove && (await containsSymlink(t.source))) {
      throw new LibraryTransferError(
        "This game contains symbolic links, so it cannot be moved across filesystems. Use copy instead.",
        409
      );
    }
    // The destination did not exist (checked above) and is reserved, so a
    // half-written copy can be removed safely. A same-disk move is a rename
    // that already took files out of the source: never delete those.
    const sourceUntouched = mode !== "move" || crossMove;
    await claimDestination(t.source, t.plan.proposedPath);
    const result = await executeWithCleanup(t, mode, crossMove, sourceUntouched);
    if (crossMove && !(await verifyCopy(t.source, result.destDir))) {
      await fs.remove(result.destDir).catch(() => undefined);
      throw new Error("Copy verification failed; the source was left untouched");
    }

    const filesPlaced = await recordPlacedGame(t, result.destDir);
    // The game already points at the verified copy: only now drop the source.
    if (crossMove) await removeMovedSource(t.source);

    await storage.addImportTaskItem({
      taskId: task.id,
      itemName: path.basename(t.source),
      result: "added",
      gameId: t.game.id,
      gameTitle: t.game.title,
      errorMessage: null,
    });
    await storage.updateImportTask(task.id, {
      status: "completed",
      completedAt: new Date(),
      addedItems: 1,
    });

    return {
      gameId: t.game.id,
      taskId: task.id,
      destinationPath: result.destDir,
      modeUsed: crossMove ? "move" : result.modeUsed,
      filesPlaced,
    };
  } catch (error) {
    if (taskId) await recordTransferFailure(taskId, gameId, error);
    throw error;
  } finally {
    if (reserved) reservedDestinations.delete(reserved);
    inFlight.delete(gameId);
  }
}
