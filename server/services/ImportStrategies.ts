import { Game, ImportConfig } from "../../shared/schema.js";
import { categorizeDownload, type DownloadCategory } from "../../shared/download-categorizer.js";
import fs from "fs-extra";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { randomBytes } from "node:crypto";
import { logger } from "../logger.js";
import { isSensitivePath, assertWithinRoots } from "../path-security.js";
import { EXTRACT_STAGING_PREFIX } from "./extract-staging.js";
import {
  buildNamingContext,
  DEFAULT_NAMING_PATTERN,
  renderNameOrFallback,
} from "../../shared/naming.js";
export type TransferMode = "copy" | "move" | "hardlink" | "symlink";

export function sanitizeFsName(name: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex
  return (name ?? "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
}

export interface ImportResult {
  platformSlug?: string;
  platformDir?: string;
  destDir: string;
  filesPlaced: string[];
  modeUsed: TransferMode;
  conflictsResolved: string[];
  // The game's own entry in the library when it is not destDir: an update or DLC placed in
  // a subfolder of the game's folder.
  libraryEntry?: string;
}

export interface ImportReview {
  needsReview: boolean;
  reviewReason?: string | undefined;
  originalPath: string;
  proposedPath: string;
  strategy: "pc";
  ignoredExtensions?: string[];
  fileCategories?: FileCategoryEntry[] | undefined;
  importResult?: ImportResult;
  // The folder a single file was wrapped in (see folderForSingleFiles); the game's own entry
  // in the library is then this folder, not the file inside it.
  wrapperFolder?: string | undefined;
  // Set when the release goes to `update/` or `dlc/` inside this game folder.
  addonGameFolder?: string | undefined;
  // Set by a confirmed import while "Overwrite Existing Files" is off and the destination already
  // exists: a directory source is merged into it file by file (a same-named file is refused) and a
  // single file is refused, instead of replacing the destination. Decided by the caller, which has
  // checked the paths against the library and downloader roots.
  destinationExists?: boolean | undefined;
}

export interface FileCategoryEntry {
  name: string;
  category: DownloadCategory;
}

export interface PlanImportOptions {
  // Force the destination to be treated as a directory (no extension), used
  // when a single-file archive source will be unpacked before landing in
  // the library — the destination is a directory of extracted files, not a
  // file sharing the archive's own extension.
  treatAsDirectory?: boolean;
  // Release name the game was downloaded as; feeds the {Version}, {Group} and {Source}
  // tokens of the naming template.
  downloadTitle?: string | null;
  // Category of the release. An update or DLC goes to a subfolder of the game's folder when
  // the user turned that on; any other category is placed as usual.
  releaseCategory?: DownloadCategory | null;
}

/** Subfolder of the game folder an update or DLC release goes to, when the user asked for it. */
export function addonSubfolderFor(
  config: Pick<ImportConfig, "addonSubfolders">,
  category: DownloadCategory | null | undefined,
  releaseTitle?: string | null
): "update" | "dlc" | undefined {
  if (!config.addonSubfolders) return undefined;
  if (category !== "update" && category !== "dlc") return undefined;
  if (releaseTitle && COMBINED_PACK_PATTERNS.some((pattern) => pattern.test(releaseTitle))) {
    return undefined;
  }
  return category;
}

// A pack that carries the base game next to its update or DLC ("Base.Game.+.Update.v1.2",
// "Game.incl.Update") is the game itself: it is not filed in a subfolder.
const COMBINED_PACK_PATTERNS = [
  /\bbase[\s._-]*game\b/i,
  /\b(?:incl(?:uding|\.)?|with)[\s._-]*(?:all[\s._-]*)?(?:updates?|patch(?:es)?|dlcs?)\b/i,
  /\+[\s._-]*(?:all[\s._-]*)?(?:updates?|patch(?:es)?|dlcs?)\b/i,
  /\b(?:game|base)[\s._-]*\+/i,
];

/**
 * Path of a game under the library root, "/"-separated, rendered from the naming pattern. Its
 * last segment is the game's folder (or the file of a single-file release); any platform folder
 * comes from a {Platform} token in the pattern, never implicitly.
 */
export function resolveLibraryLeafName(
  game: Game,
  config: Pick<ImportConfig, "renamePattern">,
  platformDir?: string,
  downloadTitle?: string | null
): string {
  return renderNameOrFallback(
    config.renamePattern || DEFAULT_NAMING_PATTERN,
    buildNamingContext(game, platformDir ?? "PC", downloadTitle)
  );
}

export interface ImportStrategy {
  planImport(
    sourcePath: string,
    game: Game,
    targetRoot: string,
    config: ImportConfig,
    platformDir?: string,
    options?: PlanImportOptions
  ): Promise<ImportReview>;
  executeImport(
    review: ImportReview,
    transferMode: TransferMode,
    excludePaths?: Set<string>,
    hardlinkOnly?: boolean
  ): Promise<ImportResult>;
}

// Walks from root down to filePath's parent one segment at a time, using lstat (which
// reports a symlink's own type rather than following it) rather than fs.ensureDir's
// plain mkdir -p semantics. An archive can extract a symlinked directory into a
// transfer's destination root before this runs; fs.ensureDir would silently follow
// that symlink for any later loose-file transfer sharing its name, writing outside
// root. Refusing to proceed through anything that isn't a genuine directory closes
// that path, whether the symlink is planted at root's immediate child or several
// segments down.
async function ensureParentDir(filePath: string, root: string): Promise<void> {
  const resolvedRoot = path.resolve(root);
  const parentDir = path.dirname(path.resolve(filePath));
  const relativeToRoot = path.relative(resolvedRoot, parentDir);
  const segments =
    relativeToRoot === "" || relativeToRoot === "." ? [] : relativeToRoot.split(path.sep);

  let current = resolvedRoot;
  await fs.ensureDir(current);
  for (const segment of segments) {
    current = path.join(current, segment);
    let stats;
    try {
      stats = await fs.lstat(current);
    } catch {
      await fs.mkdir(current);
      continue;
    }
    if (!stats.isDirectory()) {
      throw new Error(`Refusing to transfer through a non-directory or symlinked path: ${current}`);
    }
  }
}

interface WalkOptions {
  // Set only when walking a library folder: skips ArchiveService's .questarr-extract-*
  // staging and backup directories, which only ever sit directly under that folder. Never
  // set for a download's source tree, where a directory with that name is ordinary content
  // that must be transferred.
  skipExtractStaging?: boolean;
}

function isSkippedStagingDir(name: string, rel: string, options: WalkOptions): boolean {
  return Boolean(options.skipExtractStaging) && !rel && name.startsWith(EXTRACT_STAGING_PREFIX);
}

async function walkRelative(rootPath: string, options: WalkOptions = {}): Promise<string[]> {
  const stats = await fs.stat(rootPath);
  if (!stats.isDirectory()) return [path.basename(rootPath)];

  const collected: string[] = [];
  const stack: string[] = [""];

  while (stack.length > 0) {
    const rel = stack.pop() as string;
    const current = rel ? path.join(rootPath, rel) : rootPath;
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const entryRel = rel ? path.join(rel, entry.name) : entry.name;
      if (!entry.isDirectory()) {
        collected.push(entryRel);
      } else if (!isSkippedStagingDir(entry.name, rel, options)) {
        stack.push(entryRel);
      }
    }
  }

  return collected;
}

function isHardlinkFallbackErrno(code: string | undefined): boolean {
  return (
    code === "EXDEV" ||
    code === "EPERM" ||
    code === "EACCES" ||
    code === "ENOTSUP" ||
    code === "EOPNOTSUPP"
  );
}

// Shared by both hardlink paths below: try the hardlink, and on a fallback-eligible
// errno (EXDEV/EPERM/EACCES/ENOTSUP/EOPNOTSUPP), log once and copy instead. `cleanup`
// runs before the copy — needed for the whole-tree path, where a failure can leave a
// partial tree behind that would otherwise merge into the copy fallback's output.
async function withHardlinkFallback(
  source: string,
  destination: string,
  attemptHardlink: (target: string) => Promise<void>,
  cleanup?: () => Promise<void>,
  hardlinkOnly?: boolean
): Promise<"hardlink" | "copy"> {
  if (hardlinkOnly) return stagedHardlink(source, destination, attemptHardlink);
  if (await fs.pathExists(destination)) {
    await fs.remove(destination);
  }
  try {
    await attemptHardlink(destination);
    return "hardlink";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!isHardlinkFallbackErrno(code)) throw error;
    logger.warn(
      { source, destination, code },
      "[ImportStrategies] Hardlink failed, falling back to copy"
    );
    if (cleanup) await cleanup();
    await fs.copy(source, destination, { overwrite: true });
    return "copy";
  }
}

// Hardlink only: the links are made under a temporary name next to the destination and moved
// into place once they all exist. A failure removes only that temporary output, and whatever was
// at the destination before (an overwrite of an installed game) is put back, so it is only ever
// replaced by a complete set of links. The temporary names are short and independent of the
// destination's own name, which can already be close to the filesystem's limit.
async function stagedHardlink(
  source: string,
  destination: string,
  attemptHardlink: (target: string) => Promise<void>
): Promise<"hardlink"> {
  const parent = path.dirname(destination);
  const token = `${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
  const staged = path.join(parent, `.questarr-link-${token}`);
  const backup = path.join(parent, `.questarr-old-${token}`);
  try {
    await attemptHardlink(staged);
  } catch (error) {
    await fs.remove(staged).catch(() => undefined);
    throw hardlinkOnlyError(error, source);
  }
  let setAside = false;
  try {
    if (await fs.pathExists(destination)) {
      await fs.rename(destination, backup);
      setAside = true;
    }
    await fs.rename(staged, destination);
  } catch (error) {
    await fs.remove(staged).catch(() => undefined);
    if (setAside) {
      await fs.remove(destination).catch(() => undefined);
      await fs.rename(backup, destination).catch((restoreError: unknown) => {
        logger.error(
          { backup, destination, err: restoreError },
          "[ImportStrategies] Could not restore the previous destination; it is still at the backup path"
        );
      });
    }
    throw error;
  }
  if (setAside) await fs.remove(backup).catch(() => undefined);
  return "hardlink";
}

async function linkOrCopyFallback(
  source: string,
  destination: string,
  hardlinkOnly?: boolean
): Promise<"hardlink" | "copy"> {
  return withHardlinkFallback(
    source,
    destination,
    (target) => fs.link(source, target),
    undefined,
    hardlinkOnly
  );
}

/** The error of a failed link in "Hardlink only" mode, which never falls back to a copy. */
function hardlinkOnlyError(cause: unknown, source: string): Error {
  const code = (cause as NodeJS.ErrnoException).code ?? "unknown error";
  const hint =
    code === "EXDEV"
      ? "the download folder and the library are on different filesystems or mounts; mount one parent folder that contains both"
      : "check that the library filesystem supports hardlinks and that Questarr can write there";
  return new Error(
    `Hardlink only: could not link ${source} (${code}); ${hint}. Nothing was copied and the source was left in place.`,
    { cause }
  );
}

// Linux's link(2) always rejects a directory target with EPERM — hard links
// only ever point at a single inode (a file), never a directory tree. So a
// directory source has to be walked and linked file-by-file (mirroring what
// `cp -al` does on the CLI), rather than handed to fs.link() as one call,
// which would otherwise always fail for a multi-file torrent/release.
async function hardlinkTree(source: string, destination: string): Promise<void> {
  const stats = await fs.lstat(source);
  if (!stats.isDirectory()) {
    await fs.link(source, destination);
    return;
  }

  await fs.ensureDir(destination);
  const entries = await fs.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    await hardlinkTree(path.join(source, entry.name), path.join(destination, entry.name));
  }
}

function isPathContainedIn(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))
  );
}

async function transferDirectoryHardlink(
  source: string,
  destination: string,
  hardlinkOnly?: boolean
): Promise<TransferMode> {
  // withHardlinkFallback removes destination before linking — if destination is an
  // ancestor of source, that removal deletes source (and anything else already under
  // destination) before the hardlink is even attempted. And if destination is nested
  // inside source, hardlinkTree's own ensureDir(destination) plus its walk of source
  // would recurse into the very directory it just created. Reject both directions
  // before going anywhere near the filesystem.
  const resolvedSource = path.resolve(source);
  const resolvedDestination = path.resolve(destination);
  if (
    isPathContainedIn(resolvedDestination, resolvedSource) ||
    isPathContainedIn(resolvedSource, resolvedDestination)
  ) {
    throw new Error(
      `Source and destination directories must not overlap for a hardlink transfer: ${source} -> ${destination}`
    );
  }

  return withHardlinkFallback(
    source,
    destination,
    (target) => hardlinkTree(source, target),
    () => fs.remove(destination).catch(() => undefined),
    hardlinkOnly
  );
}

async function transferSingleFile(
  source: string,
  destination: string,
  mode: TransferMode,
  root: string,
  guardRoot?: string,
  hardlinkOnly?: boolean
): Promise<TransferMode> {
  await ensureParentDir(destination, root);

  if (guardRoot) {
    return transferSingleFileExclusive(source, destination, mode, guardRoot, hardlinkOnly);
  }

  if (mode === "move") {
    await fs.move(source, destination, { overwrite: true });
    return "move";
  }

  if (mode === "copy") {
    await fs.copy(source, destination, { overwrite: true });
    return "copy";
  }

  if (mode === "symlink") {
    if (await fs.pathExists(destination)) await fs.remove(destination);
    await fs.symlink(source, destination);
    return "symlink";
  }

  return linkOrCopyFallback(source, destination, hardlinkOnly);
}

/**
 * Copies a file into a name that is claimed with an exclusive create (`wx`), so nothing that
 * exists, or that appears meanwhile, is replaced. A failure removes only what was created here.
 */
async function copyFileExclusive(source: string, target: string): Promise<void> {
  const sourceMode = (await fs.stat(source)).mode & 0o777;
  const claimed = await fs.open(target, "wx", sourceMode);
  let streamOwnsFd = false;
  try {
    // The create mode is cut by the umask: an updater keeps its executable bits where the
    // filesystem can store them (vfat and exFAT refuse mode changes, which is not an error)
    await fs.fchmod(claimed, sourceMode).catch(() => undefined);
    const out = fs.createWriteStream(target, { fd: claimed });
    streamOwnsFd = true;
    await pipeline(fs.createReadStream(source), out);
  } catch (err) {
    // A write stream closes the descriptor itself; closing it twice could hit another file
    if (!streamOwnsFd) await fs.close(claimed).catch(() => undefined);
    await fs.remove(target).catch(() => undefined);
    throw err;
  }
}

/**
 * Places one file without ever replacing what is at the destination, even when something
 * appears there after the last check: each call fails if the destination exists.
 */
async function transferSingleFileExclusive(
  source: string,
  destination: string,
  mode: TransferMode,
  guardRoot: string,
  hardlinkOnly?: boolean
): Promise<TransferMode> {
  // Written inline, nesting every filesystem call, so the destination is checked against the
  // game folder right where it is used (same shape as assertWithinRoots in path-security.ts).
  const target = path.resolve(destination);
  const relative = path.relative(path.resolve(guardRoot), target);
  if (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)) {
    if (mode === "symlink") {
      await fs.symlink(source, target);
      return "symlink";
    }
    if (mode === "move" || mode === "hardlink") {
      // A hard link is an atomic create-if-absent; a move is that link followed by dropping
      // the source. fs.move would check, then rename over whatever appeared in between.
      let linked = false;
      try {
        await fs.link(source, target);
        linked = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") throw err;
        if (mode === "hardlink" && hardlinkOnly) throw hardlinkOnlyError(err, source);
        // another device or a filesystem without links: copy instead, still without replacing
      }
      if (linked) {
        // outside the try: a failure to drop the source is not a failed link
        if (mode === "move") await fs.remove(source);
        return mode;
      }
    }
    // Copied under a temporary name and then linked into place without replacing: a copy that
    // fails halfway leaves only the temporary file, which is ours to remove, and an entry that
    // appears at the destination meanwhile is never touched.
    const partial = `${target}.questarr-part-${process.pid}-${Date.now()}`;
    try {
      await fs.copy(source, partial, { overwrite: false, errorOnExist: true });
      try {
        await fs.link(partial, target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") throw err;
        await fs.remove(partial).catch(() => undefined);
        await copyFileExclusive(source, target);
      }
    } finally {
      await fs.remove(partial).catch(() => undefined);
    }
    if (mode === "move") {
      await fs.remove(source);
      return "move";
    }
    return "copy";
  }
  throw new Error(`Refusing to place a file outside the game folder: ${destination}`);
}

// Resolves the directory alias but keeps the entry name, so a symlink entry is not followed.
async function resolvedEntryPath(entryPath: string): Promise<string> {
  return path.join(await fs.realpath(path.dirname(entryPath)), path.basename(entryPath));
}

/**
 * True when `destination` is already the file a previous, interrupted run of this same
 * transfer placed for `source`: the same inode (hardlink) or a symlink pointing at it.
 * Anything else at the destination is an unrelated file and must still be refused.
 */
async function isAlreadyPlacedFrom(source: string, destination: string): Promise<boolean> {
  try {
    const destLstat = await fs.lstat(destination);
    const [realSource, realDestination, sourceEntry, destinationEntry] = await Promise.all([
      fs.realpath(source),
      fs.realpath(destination),
      resolvedEntryPath(source),
      resolvedEntryPath(destination),
    ]);
    // Same directory entry: this is the source itself, never an earlier placement.
    if (sourceEntry === destinationEntry) return false;
    if (destLstat.isSymbolicLink()) return realDestination === realSource;
    // The source itself, under any alias (symlinked parent, `..`), is never "already
    // placed": removing it would destroy the only copy.
    if (realDestination === realSource) return false;
    // BigInt: inode numbers can exceed Number.MAX_SAFE_INTEGER (NTFS), where distinct files collide.
    const [srcStat, destStat] = await Promise.all([
      fs.stat(source, { bigint: true }),
      fs.stat(destination, { bigint: true }),
    ]);
    return srcStat.isFile() && srcStat.dev === destStat.dev && srcStat.ino === destStat.ino;
  } catch {
    return false;
  }
}

// An existing destination nested inside its own source would have its files walked and
// moved onto themselves one level deeper; refuse before touching anything.
async function assertDestinationOutsideSource(source: string, destination: string): Promise<void> {
  // Compare canonical paths: a symlinked library folder can hide that the destination
  // physically lives inside the source.
  const canonical = (target: string): Promise<string> =>
    fs.realpath(target).catch(() => path.resolve(target));
  const resolvedSource = await canonical(source);
  const resolvedDestination = await canonical(destination);
  if (resolvedDestination.startsWith(resolvedSource + path.sep)) {
    throw new Error(`Destination is inside the source, refusing to merge: ${destination}`);
  }
}

// The update/ or dlc/ folder of an add-on merge must be a real folder: a link there would lead
// the files outside the library.
async function assertRealFolderOrMissing(destination: string): Promise<void> {
  const existing = await fs.lstat(destination).catch(() => undefined);
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
    throw new Error(`Refusing to merge into a link or a file: ${destination}`);
  }
}

// Throws on the first destination that exists and is not our own earlier placement; returns the
// destinations that are (links from an interrupted run).
async function collectStaleLinks(
  planned: Array<{ srcFile: string; destFile: string }>
): Promise<string[]> {
  const staleLinks: string[] = [];
  for (const { srcFile, destFile } of planned) {
    if (!(await fs.pathExists(destFile))) continue;
    if (!(await isAlreadyPlacedFrom(srcFile, destFile))) {
      throw new Error(`Destination already exists, refusing to overwrite: ${destFile}`);
    }
    staleLinks.push(destFile);
  }
  return staleLinks;
}

// Only the entries this merge completed: the one that failed cleaned up after itself.
// A link that an earlier run had already placed is put back by this attempt and kept: it
// pointed at the source before and does so after.
async function removePlacedEntries(
  placedNow: string[],
  hardlinkOnly: boolean | undefined,
  staleLinkSet: Set<string>
): Promise<void> {
  await Promise.all(
    placedNow
      // Only a hardlink-only attempt puts the link back as a link; any other mode may have
      // copied it, and a copy would make the retry refuse the destination.
      .filter((file) => !(hardlinkOnly && staleLinkSet.has(file)))
      .map((file) => fs.remove(file).catch(() => undefined))
  );
}

// Hardlinks can't target a directory as one call, and excluding specific
// files (e.g. a raw archive whose contents were already extracted straight
// to the destination) requires acting per-file rather than on the
// directory as a whole.
async function transferDirectoryPerFile(
  source: string,
  destination: string,
  mode: TransferMode,
  excludePaths: Set<string>,
  guardRoot?: string,
  mergeIntoExisting?: boolean,
  hardlinkOnly?: boolean
): Promise<TransferMode> {
  const cleanupOnFailure = !!guardRoot || !!mergeIntoExisting || !!hardlinkOnly;
  if (guardRoot) await assertRealFolderOrMissing(destination);
  if (mergeIntoExisting) await assertDestinationOutsideSource(source, destination);
  const relFiles = await walkRelative(source);
  const plannedTransfers = relFiles
    .map((rel) => ({
      rel,
      srcFile: path.join(source, rel),
      destFile: path.join(destination, rel),
    }))
    .filter(({ srcFile }) => !excludePaths.has(path.resolve(srcFile)));

  // destination can already hold files by the time this runs — e.g. an archive's
  // volumes are excluded here because they were already extracted straight into
  // destination, and transferSingleFile's unconditional overwrite would otherwise
  // silently replace an extracted file with an unrelated loose one of the same name.
  // Validate every entry before removing anything, so a refused merge leaves the
  // destination untouched.
  const staleLinks = await collectStaleLinks(plannedTransfers);
  // A link to the source from an interrupted run: drop it so a copy or move retry
  // doesn't see source and destination as the same file.
  // Hardlink only replaces such a link once its new link exists (see stagedHardlink), so a
  // failure later in the loop leaves it in place; the add-on path claims names exclusively and
  // still needs it gone first.
  if (!hardlinkOnly || guardRoot) {
    for (const destFile of staleLinks) {
      await fs.remove(destFile);
    }
  }
  const staleLinkSet = new Set(staleLinks);

  let usedCopyFallback = false;
  let transferredAny = false;

  const placedNow: string[] = [];
  try {
    for (const { srcFile, destFile } of plannedTransfers) {
      const entryMode = await transferSingleFile(
        srcFile,
        destFile,
        mode,
        destination,
        guardRoot,
        hardlinkOnly
      );
      placedNow.push(destFile);
      if (mode === "hardlink" && entryMode === "copy") usedCopyFallback = true;
      transferredAny = true;
    }
  } catch (err) {
    // A merge into an existing folder leaves no half-placed files behind: they would make the
    // retry refuse to overwrite them. A move already took them from the source, so they stay.
    if (cleanupOnFailure && mode !== "move") {
      await removePlacedEntries(placedNow, hardlinkOnly, staleLinkSet);
    }
    throw err;
  }

  if (!transferredAny) {
    throw new Error("No files to transfer after applying exclusions");
  }

  if (mode === "move") {
    const resolvedSource = path.resolve(source);
    const resolvedDestination = path.resolve(destination);
    const destinationInsideSource = resolvedDestination.startsWith(resolvedSource + path.sep);
    // A destination nested inside its own source (e.g. hardlink/symlink extraction
    // landing inside the source directory) must not have that source removed out from
    // under it — the per-entry loop above already transferred everything worth keeping.
    if (resolvedSource !== resolvedDestination && !destinationInsideSource) {
      await fs.remove(source).catch(() => undefined);
    }
  }

  return mode === "hardlink" && usedCopyFallback ? "copy" : mode;
}

async function transferFile(
  source: string,
  destination: string,
  mode: TransferMode,
  excludePaths?: Set<string>,
  addonRoot?: string,
  mergeIntoExisting?: boolean,
  hardlinkOnly?: boolean
): Promise<TransferMode> {
  if (path.resolve(source) === path.resolve(destination)) {
    return mode;
  }

  const stats = await fs.stat(source);
  const hasExcludes = !!excludePaths && excludePaths.size > 0;

  if (mergeIntoExisting && !stats.isDirectory()) {
    // A single file would replace what is already at the destination.
    throw new Error(`Destination already exists, refusing to overwrite: ${destination}`);
  }

  if (stats.isDirectory() && (hasExcludes || !!addonRoot || mergeIntoExisting)) {
    // An update or DLC joining an `update/` or `dlc/` folder is merged file by file and never
    // overwritten: the whole-tree paths below replace the destination.
    return transferDirectoryPerFile(
      source,
      destination,
      mode,
      excludePaths ?? new Set(),
      addonRoot,
      mergeIntoExisting,
      hardlinkOnly
    );
  }

  if (mode === "hardlink" && stats.isDirectory()) {
    return transferDirectoryHardlink(source, destination, hardlinkOnly);
  }

  if (addonRoot) {
    // The update/ or dlc/ folder of a single add-on file must not be a link or a file: the file
    // would follow it out of the game folder. The game folder itself may be a link.
    const addonDir = await fs.lstat(path.dirname(destination)).catch(() => undefined);
    if (addonDir && (addonDir.isSymbolicLink() || !addonDir.isDirectory())) {
      throw new Error(`Refusing to place a file in a link or a file: ${path.dirname(destination)}`);
    }
  }

  return transferSingleFile(
    source,
    destination,
    mode,
    path.dirname(destination),
    addonRoot,
    hardlinkOnly
  );
}

export async function gatherFiles(rootPath: string, options: WalkOptions = {}): Promise<string[]> {
  if (await isSensitivePath(rootPath)) {
    throw new Error("Refusing to process a sensitive system path");
  }

  const stats = await fs.stat(rootPath);
  if (!stats.isDirectory()) return [rootPath];

  const relFiles = await walkRelative(rootPath, options);
  return relFiles.map((rel) => path.join(rootPath, rel));
}

const CATEGORY_DIR_MAP: Record<DownloadCategory, string> = {
  main: "",
  dlc: "dlc",
  update: "update",
  extra: "extra",
  packs: "packs",
};

const SORT_EXTRAS_RESERVED_DIRS = new Set(["dlc", "update", "extra", "packs"]);
// Loose files a release folder commonly ships next to its single content directory.
// Their presence alone doesn't make that directory anything other than a wrapper.
const RELEASE_METADATA_FILE = /\.(nfo|sfv|md5|sha1|diz|txt|url|jpe?g|png)$/i;
// Edition words ("Foo.GOTY.Edition") trip the DLC patterns but name the whole game.
const EDITION_WORDS = /\b(goty|deluxe|complete|edition|repack)\b/gi;

/** Whether a release's only directory is a plain wrapper rather than an extra in itself. */
function isWrapperDirectory(name: string): boolean {
  if (SORT_EXTRAS_RESERVED_DIRS.has(name.toLowerCase())) return false;
  return categorizeDownload(name.replace(EDITION_WORDS, " ")).category === "main";
}

/**
 * An item's category from its name. An explicit type found once edition words are
 * set aside wins ("Game.GOTY.Edition.Update.v1.2" is an update); otherwise edition
 * words still count as the DLC signal they are ("Deluxe Content/").
 */
function categorizeItemName(name: string): DownloadCategory {
  const withoutEdition = categorizeDownload(name.replace(EDITION_WORDS, " ")).category;
  return withoutEdition === "main" ? categorizeDownload(name).category : withoutEdition;
}

/**
 * Assigns a Sort Extras category to every file of a release, given its paths
 * relative to the release root.
 *
 * Categories are decided per top-level item, from that item's own name, and every
 * file inside it inherits the result: matching the full relative path would let a
 * folder name ("Foo.GOTY.Edition/") or a game's internal layout ("Data/Patch/x.pak")
 * pull files out of the game and break it. A release wrapped in a single directory
 * (optionally next to .nfo/.sfv-style files) is descended into first, so the items
 * judged are the ones inside it rather than the wrapper itself, unless that
 * directory's own name marks it as an extra ("Update v1.2/", "Bonus Soundtrack/").
 */
export function categorizeRelativeFiles(relFiles: string[]): FileCategoryEntry[] {
  const split = relFiles.map((name) => ({ name, segments: name.split(path.sep) }));

  // Only the release's own outer wrapper is skipped: descending further would walk
  // into the game's internal layout ("Game/Data/Patch/") and judge its folders.
  const children = new Map<string, boolean>();
  for (const { segments } of split) {
    const child = segments[0];
    if (child === undefined) continue;
    children.set(child, (children.get(child) ?? false) || segments.length > 1);
  }
  const dirs = [...children].filter(([, isDir]) => isDir).map(([child]) => child);
  const files = [...children].filter(([, isDir]) => !isDir).map(([child]) => child);
  const wrapper = dirs.length === 1 ? dirs[0] : undefined;
  // A release wrapper holds the game itself, so it has files of its own. A sole
  // directory with only subdirectories ("Data/Patch/x.pak" at the game root) is
  // more likely the game's internal layout, which must not be judged item by item.
  const wrapperHasFiles = split.some(
    ({ segments }) => segments.length === 2 && segments[0] === wrapper
  );
  const depth =
    wrapper !== undefined &&
    wrapperHasFiles &&
    isWrapperDirectory(wrapper) &&
    files.every((file) => RELEASE_METADATA_FILE.test(file))
      ? 1
      : 0;

  const categoryByItem = new Map<string, DownloadCategory>();
  return split.map(({ name, segments }) => {
    // Metadata files sitting next to a wrapper belong to the release, not to an extra.
    if (segments.length <= depth) return { name, category: "main" };
    const item = segments[depth] ?? name;
    let category = categoryByItem.get(item);
    if (category === undefined) {
      // At the release root, an item already named after a category folder is left
      // where it is. Inside a wrapper ("Game/DLC/") it gets that folder's category,
      // so it is moved into the matching category folder like any other item.
      const reserved = item.toLowerCase();
      if (!SORT_EXTRAS_RESERVED_DIRS.has(reserved)) {
        category = categorizeItemName(item);
      } else if (depth === 0) {
        category = "main";
      } else {
        category = reserved as DownloadCategory;
      }
      categoryByItem.set(item, category);
    }
    return { name, category };
  });
}

async function categorizeSourceFiles(
  sourcePath: string,
  options: WalkOptions = {}
): Promise<FileCategoryEntry[]> {
  const files = await gatherFiles(sourcePath, options);
  return categorizeRelativeFiles(files.map((filePath) => path.relative(sourcePath, filePath)));
}

function resolveContainedPath(root: string, candidate: string): string {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  if (
    resolvedCandidate !== resolvedRoot &&
    !resolvedCandidate.startsWith(resolvedRoot + path.sep)
  ) {
    throw new Error(`Import path escapes review root: ${candidate}`);
  }
  return resolvedCandidate;
}

function destinationForFile(gameDir: string, entry: FileCategoryEntry): string {
  const firstSegment = entry.name.split(path.sep)[0]?.toLowerCase();
  if (["dlc", "update", "extra", "packs"].includes(firstSegment ?? "")) {
    return path.join(gameDir, entry.name);
  }

  const subdir = CATEGORY_DIR_MAP[entry.category];
  if (!subdir) return path.join(gameDir, entry.name);
  return path.join(gameDir, subdir, entry.name);
}

// An archive's final layout only exists once it's been extracted, so sortExtras
// categorization for an unpacked archive can't happen up front the way it does for a
// plain directory source (planImport/executeImport's fileCategories path, which reads
// the source before any transfer). Instead this runs as a cheap same-filesystem
// reorganization pass over the destination directory after extraction has already
// placed everything there.
export async function reorganizeBySortExtras(destDir: string): Promise<void> {
  const entries = await categorizeSourceFiles(destDir, { skipExtractStaging: true });
  const moves = entries.map((entry) => ({
    currentPath: path.resolve(path.join(destDir, entry.name)),
    desiredPath: path.resolve(destinationForFile(destDir, entry)),
  }));

  // Resolve every destination before moving anything: two entries landing on the same
  // categorized path (e.g. a root-level file and an identically-named one already
  // sitting in that category's subfolder) would otherwise have the second `fs.move`
  // silently overwrite the first with `overwrite: true`.
  const desiredPaths = new Set<string>();
  for (const { desiredPath } of moves) {
    if (desiredPaths.has(desiredPath)) {
      throw new Error(`Duplicate sortExtras destination: ${desiredPath}`);
    }
    desiredPaths.add(desiredPath);
  }

  for (const { currentPath, desiredPath } of moves) {
    if (currentPath === desiredPath) continue;
    await fs.ensureDir(path.dirname(desiredPath));
    await fs.move(currentPath, desiredPath, { overwrite: true });
  }
}

/**
 * An update goes next to the base game already in the library, whatever the new release's own
 * name says (a "{Title} {Version}" pattern would otherwise start a new folder).
 */
async function resolveAddonGameFolder(
  game: Game,
  targetRoot: string,
  cleanTitle: string
): Promise<string> {
  const fallback = path.join(targetRoot, cleanTitle);
  if (!game.libraryPath) return fallback;
  const existing = path.resolve(game.libraryPath);
  const relativeToRoot = path.relative(targetRoot, existing);
  const insideLibrary =
    relativeToRoot !== "" && !relativeToRoot.startsWith("..") && !path.isAbsolute(relativeToRoot);
  if (!insideLibrary) return fallback;
  const stat = await fs.stat(existing).catch(() => undefined);
  return stat?.isDirectory() ? existing : fallback;
}

interface PcDestinationParts {
  addonSubfolder: string | undefined;
  isDirectorySource: boolean;
  gameFolder: string;
  sourcePath: string;
  wrapInFolder: boolean;
  targetRoot: string;
  cleanTitle: string;
  ext: string;
}

function computePcDestination(p: PcDestinationParts): string {
  if (p.addonSubfolder) {
    // A folder (or an archive to unpack) fills the subfolder; a single file keeps its name.
    return p.isDirectorySource
      ? path.join(p.gameFolder, p.addonSubfolder)
      : path.join(p.gameFolder, p.addonSubfolder, path.basename(p.sourcePath));
  }
  return p.wrapInFolder
    ? path.join(p.gameFolder, path.posix.basename(p.cleanTitle) + p.ext)
    : path.join(p.targetRoot, p.cleanTitle + p.ext);
}

export class PCImportStrategy implements ImportStrategy {
  // Local filesystem roots a source path is allowed to live under, derived from
  // configured path mappings (see PathMappingService.getConfiguredRoots). Left empty
  // by default: with no mappings configured, translatePath() already passes remote
  // paths through unchanged and trusts the local filesystem wholesale, so there is no
  // meaningful root set to restrict against — the checks below are a no-op in that
  // case rather than fighting that existing trust model.
  constructor(private readonly sourceRoots: string[] = []) {}

  async planImport(
    sourcePath: string,
    game: Game,
    targetRoot: string,
    config: ImportConfig,
    platformDir?: string,
    options?: PlanImportOptions
  ): Promise<ImportReview> {
    if (await isSensitivePath(sourcePath)) {
      throw new Error("Refusing to process a sensitive system path");
    }

    await assertWithinRoots(
      sourcePath,
      this.sourceRoots,
      "Refusing to process a path outside the configured downloader roots"
    );

    const stats = await fs.stat(sourcePath);
    const cleanTitle = resolveLibraryLeafName(game, config, platformDir, options?.downloadTitle);
    const ext = options?.treatAsDirectory || stats.isDirectory() ? "" : path.extname(sourcePath);
    // A single file gets the folder a multi-file release has, when the user asked for it.
    const wrapInFolder =
      config.folderForSingleFiles && !stats.isDirectory() && !options?.treatAsDirectory;
    const addonSubfolder = addonSubfolderFor(
      config,
      options?.releaseCategory,
      options?.downloadTitle
    );
    // An update goes next to the base game already in the library, whatever the new release's
    // own name says (a "{Title} {Version}" pattern would otherwise start a new folder).
    const gameFolder = addonSubfolder
      ? await resolveAddonGameFolder(game, targetRoot, cleanTitle)
      : path.join(targetRoot, cleanTitle);
    const isDirectorySource = stats.isDirectory() || !!options?.treatAsDirectory;
    const destination = computePcDestination({
      addonSubfolder,
      isDirectorySource,
      gameFolder,
      sourcePath,
      wrapInFolder,
      targetRoot,
      cleanTitle,
      ext,
    });

    // sanitizeFsName strips filesystem-illegal characters but not ".." segments, so a
    // game title alone doesn't guarantee destination stays under targetRoot. Verify
    // containment the same way resolveContainedPath does below, rather than trusting
    // the title never contains a traversal sequence.
    const relativeToRoot = path.relative(targetRoot, destination);
    if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
      throw new Error("Computed destination escapes the configured library root");
    }

    const fileCategories =
      stats.isDirectory() && config.sortExtras && !addonSubfolder
        ? await categorizeSourceFiles(sourcePath)
        : undefined;

    const destinationExists = await fs.pathExists(destination);
    // A second update lands in the `update/` folder the first one made: files are checked one
    // by one, and never overwritten, when they are placed.
    // With auto-unpack on, an archive extracted into an existing folder could replace what is
    // there, so that case waits for the user's review.
    const mergesIntoSubfolder = !!addonSubfolder && isDirectorySource && !config.autoUnpack;
    // An add-on never replaces a file already in its subfolder, whatever "overwrite" says.
    const needsReview =
      destinationExists && !mergesIntoSubfolder && (!config.overwriteExisting || !!addonSubfolder);

    return {
      needsReview,
      reviewReason: needsReview ? "Destination already exists" : undefined,
      originalPath: sourcePath,
      proposedPath: destination,
      strategy: "pc",
      fileCategories,
      wrapperFolder: wrapInFolder && !addonSubfolder ? path.dirname(destination) : undefined,
      addonGameFolder: addonSubfolder ? gameFolder : undefined,
    };
  }

  async executeImport(
    review: ImportReview,
    transferMode: TransferMode,
    excludePaths?: Set<string>,
    hardlinkOnly?: boolean
  ): Promise<ImportResult> {
    // Only the Hardlink mode has a copy fallback to switch off.
    const strictLinks = transferMode === "hardlink" && hardlinkOnly === true;
    // Checked once here rather than in transferFile/gatherFiles individually: the
    // categorized branch below calls transferSingleFile directly (bypassing
    // transferFile's own checks), so a single guard at this shared entry point is what
    // actually covers every branch, including that one.
    if (
      (await isSensitivePath(review.originalPath)) ||
      (await isSensitivePath(review.proposedPath))
    ) {
      throw new Error("Refusing to process a sensitive system path");
    }

    // Same containment check as planImport, applied here too since executeImport is a
    // second, independent entry point: a confirmImport call can supply review.originalPath
    // directly, without ever going through planImport first.
    await assertWithinRoots(
      review.originalPath,
      this.sourceRoots,
      "Refusing to process a path outside the configured downloader roots"
    );

    if (review.fileCategories && review.fileCategories.length > 0) {
      if (review.destinationExists) {
        await assertDestinationOutsideSource(review.originalPath, review.proposedPath);
      }
      const filesPlaced: string[] = [];
      const conflictsResolved: string[] = [];
      // Keep modeUsed as the originally-requested batch mode: a per-file fallback
      // (e.g. hardlink -> copy for one file among many) is recorded per-entry in
      // conflictsResolved instead, so it isn't lost by being overwritten here.
      const modeUsed: TransferMode = transferMode;

      const plannedTransfers = review.fileCategories
        .map((entry) => ({
          entry,
          sourceFile: resolveContainedPath(
            review.originalPath,
            path.join(review.originalPath, entry.name)
          ),
          destinationFile: resolveContainedPath(
            review.proposedPath,
            destinationForFile(review.proposedPath, entry)
          ),
        }))
        // Excluded entries (e.g. a raw archive already extracted straight to the
        // destination) stay untransferred — same as the plain-directory path below.
        .filter(({ sourceFile }) => !excludePaths?.has(path.resolve(sourceFile)));

      // If exclusions consumed the entire plan (isAlreadyExtracted's match doesn't
      // guarantee any file survives outside the excluded volume set), fail loudly the
      // same way transferDirectoryPerFile does — silently "succeeding" with an empty
      // filesPlaced would still finalize the import and, in move mode, remove
      // originalPath below despite having transferred nothing.
      if (plannedTransfers.length === 0) {
        throw new Error("No files to transfer after applying exclusions");
      }

      const destinations = new Set<string>();
      for (const { destinationFile } of plannedTransfers) {
        const resolvedDestination = path.resolve(destinationFile);
        if (destinations.has(resolvedDestination)) {
          throw new Error(`Duplicate import destination: ${resolvedDestination}`);
        }
        destinations.add(resolvedDestination);
      }

      // The check above only catches planned destinations colliding with each other.
      // For this transfer mode (unpackViaLinkedExtraction), destination can already
      // hold files an archive extracted straight into it before this runs, and
      // transferSingleFile's unconditional overwrite would otherwise silently replace
      // an extracted file with an unrelated loose one of the same name — the same
      // failure mode transferDirectoryPerFile guards against above.
      const earlierLinks = new Set<string>();
      for (const { sourceFile, destinationFile } of plannedTransfers) {
        if (await fs.pathExists(destinationFile)) {
          if (!(await isAlreadyPlacedFrom(sourceFile, destinationFile))) {
            throw new Error(
              `Destination already exists, refusing to overwrite: ${destinationFile}`
            );
          }
          earlierLinks.add(destinationFile);
          // Hardlink only swaps it for the new link once that exists (see stagedHardlink).
          if (!strictLinks) await fs.remove(destinationFile);
        }
      }

      try {
        for (const { entry, sourceFile, destinationFile } of plannedTransfers) {
          const entryMode = await transferSingleFile(
            sourceFile,
            destinationFile,
            transferMode,
            review.proposedPath,
            undefined,
            strictLinks
          );
          filesPlaced.push(destinationFile);
          if (entryMode !== transferMode) {
            conflictsResolved.push(`${entry.name} (mode fallback: ${entryMode})`);
          }
        }
      } catch (err) {
        // Hardlink only: the links made by this attempt go, so the retry starts clean.
        if (strictLinks) {
          await Promise.all(
            filesPlaced
              .filter((file) => !earlierLinks.has(file))
              .map((file) => fs.remove(file).catch(() => undefined))
          );
        }
        throw err;
      }

      const resolvedSource = path.resolve(review.originalPath);
      const resolvedDestination = path.resolve(review.proposedPath);
      const destinationInsideSource = resolvedDestination.startsWith(resolvedSource + path.sep);
      if (
        transferMode === "move" &&
        resolvedSource !== resolvedDestination &&
        !destinationInsideSource
      ) {
        await fs.remove(review.originalPath);
      }

      return {
        destDir: review.proposedPath,
        filesPlaced,
        modeUsed,
        conflictsResolved,
      };
    }

    if (review.addonGameFolder) {
      const addonTarget = path.resolve(review.proposedPath);
      const addonRelative = path.relative(path.resolve(review.addonGameFolder), addonTarget);
      if (
        addonRelative === ".." ||
        addonRelative.startsWith(".." + path.sep) ||
        path.isAbsolute(addonRelative)
      ) {
        throw new Error(`Refusing to place a file outside the game folder: ${review.proposedPath}`);
      }
      if (await fs.pathExists(addonTarget)) {
        const sourceStats = await fs.stat(review.originalPath);
        // An add-on file is checked again here: it may have appeared since the plan was made.
        if (!sourceStats.isDirectory()) {
          throw new Error(
            `Destination already exists, refusing to overwrite: ${review.proposedPath}`
          );
        }
      }
    }
    await fs.ensureDir(path.dirname(review.proposedPath));
    if (review.wrapperFolder) {
      // a game folder that is a link could send the file outside the library
      const wrapper = await fs.lstat(review.wrapperFolder);
      if (wrapper.isSymbolicLink()) {
        throw new Error(`Refusing to import into a symlinked game folder: ${review.wrapperFolder}`);
      }
    }
    // The whole-tree move/copy below replaces an existing destination, deleting what was in it:
    // with overwriting off, merge file by file instead (a same-named file is refused).
    const mergeIntoExisting = review.destinationExists === true;
    const modeUsed = await transferFile(
      review.originalPath,
      review.proposedPath,
      transferMode,
      excludePaths,
      review.addonGameFolder,
      mergeIntoExisting,
      strictLinks
    );
    const filesPlaced = await gatherFiles(review.proposedPath, { skipExtractStaging: true });
    return {
      destDir: review.proposedPath,
      filesPlaced,
      modeUsed,
      conflictsResolved: [],
    };
  }
}
