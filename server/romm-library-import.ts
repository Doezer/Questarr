import path from "node:path";
import { scryptSync } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { storage } from "./storage.js";
import { withLibraryWriteLock } from "./library-write-lock.js";
import { igdbClient, type IGDBGame } from "./igdb.js";
import { getContentFilterFlags, isContentFiltered } from "./content-filter.js";
import { normalizeInitialReleaseStatus } from "./game-status.js";
import { insertGameSchema } from "../shared/schema.js";
import { resolveTargetPlatform } from "../shared/title-utils.js";
import { ROMM_SLUG_BY_IGDB_PLATFORM_ID, isValidRommSlug } from "../shared/romm-platforms.js";
import { notifyUser } from "./socket.js";
import { routesLogger } from "./logger.js";
import { readRommSettings, rommClient, type RommRom } from "./romm.js";
import type { RommOwnedGame } from "../shared/romm-library.js";

// One import operation per user, shared by the job and any other start.
export const rommLibraryImporting = new Set<string>();

/** A RomM game with the ROMs it groups, kept server-side to link files. */
export interface RommGroup extends RommOwnedGame {
  roms: RommRom[];
}

/** Group the ROMs RomM matched to IGDB by IGDB id; ROMs without one cannot be imported. */
export function groupRoms(roms: RommRom[]): RommGroup[] {
  const groups = new Map<number, RommGroup>();
  for (const rom of roms) {
    if (rom.igdb_id == null || rom.igdb_id <= 0) continue;
    let group = groups.get(rom.igdb_id);
    if (!group) {
      group = {
        rommGameId: rom.igdb_id,
        // Kept within what the saved job progress accepts.
        title: (rom.name?.trim() || `IGDB ${rom.igdb_id}`).slice(0, 500),
        romCount: 0,
        platforms: [],
        roms: [],
      };
      groups.set(rom.igdb_id, group);
    }
    group.romCount++;
    group.roms.push(rom);
    const platform = rom.platform_display_name ?? rom.platform_slug;
    if (platform && !group.platforms.includes(platform)) group.platforms.push(platform);
  }
  return [...groups.values()];
}

/** ROMs without an IGDB id: they cannot be matched exactly, so they are never imported. */
export const countUnmatchedRoms = (roms: RommRom[]) =>
  roms.filter((rom) => rom.igdb_id == null || rom.igdb_id <= 0).length;

/** Every RomM game with an IGDB id, or null when RomM is not connected. */
export async function getRommLibrary(): Promise<{
  groups: RommGroup[];
  unmatchedRoms: number;
} | null> {
  const settings = await readRommSettings();
  if (!settings.enabled || !settings.url || !settings.apiToken) return null;
  const roms = await rommClient.listAllRoms(settings);
  return { groups: groupRoms(roms), unmatchedRoms: countUnmatchedRoms(roms) };
}

export async function getRommOwnedGames(): Promise<RommGroup[] | null> {
  return (await getRommLibrary())?.groups ?? null;
}

/** Identity of the RomM connection, so a job stops when RomM is pointed elsewhere. */
export async function rommAccountKey(): Promise<string | null> {
  const settings = await readRommSettings();
  if (!settings.enabled || !settings.url || !settings.apiToken) return null;
  // The token is part of the identity: another RomM account on the same URL is another connection.
  // Only used to tell connections apart, never stored; scrypt keeps the token un-hashed-cheaply.
  const tokenId = scryptSync(settings.apiToken, settings.url, 12).toString("hex");
  return `${settings.url}#${tokenId}`;
}

const exists = (target: string) =>
  stat(target).then(
    () => true,
    () => false
  );

/** The real location of a path, or the path itself when it cannot be resolved. */
const canonical = (target: string) => realpath(target).catch(() => target);

/** True when the real location of `target` (symlinks resolved) is inside the real `root`. */
async function staysInside(root: string, target: string): Promise<boolean> {
  try {
    const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)]);
    const relative = path.relative(realRoot, realTarget);
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  } catch {
    return false;
  }
}

/** Whether `inner` is somewhere below `outer`. */
function nests(outer: string, inner: string): boolean {
  const relative = path.relative(outer, inner);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * The first ROM file or folder of the game that sits under a library root folder, in the layouts
 * RomM reads (`<root>/<platform>/<rom>` or `<root>/roms/<platform>/<rom>`). Nothing is created.
 */
export async function findRomPath(
  roms: RommRom[],
  roots: string[],
  /** Paths other games already use: one path never belongs to two games. */
  taken: ReadonlySet<string> = new Set()
): Promise<string | null> {
  for (const rom of roms) {
    const folder = rom.platform_fs_slug ?? rom.platform_slug;
    const name = rom.fs_name;
    if (!folder || !name || !isValidRommSlug(folder)) continue;
    if (name.includes("/") || name.includes("\\") || name === "." || name === "..") continue;
    // `fs_path` is the folder holding the ROM, relative to RomM's library (e.g. `roms/lynx`).
    const rommFolder = (rom.fs_path ?? "").split(/[\\/]/).filter(Boolean);
    const safeFolder = rommFolder.length > 0 && rommFolder.every(isValidRommSlug);
    // Every different file this ROM could be, by its real path.
    const matches = new Map<string, string>();
    for (const root of roots) {
      // The folder RomM reported is the only authority; a platform-and-name guess is used only
      // when RomM sent no folder, so two lookalike paths can never be mixed up.
      const candidates: string[] = [];
      if (rommFolder.length > 0) {
        if (!safeFolder) continue;
        candidates.push(path.join(root, ...rommFolder, name));
        // The library root may already be RomM's `roms` folder.
        // Only with a platform folder left: a bare `roms` would put the ROM name at the root.
        if (rommFolder[0] === "roms" && rommFolder.length > 1)
          candidates.push(path.join(root, ...rommFolder.slice(1), name));
      } else {
        candidates.push(path.join(root, folder, name), path.join(root, "roms", folder, name));
      }
      for (const candidate of candidates) {
        // Two names for one file (a link and its target) are one ROM.
        const real = await canonical(candidate);
        if (taken.has(candidate) || taken.has(real)) continue;
        // Nor a folder that holds, or sits inside, another game's link: removing one would
        // remove the other's files.
        if ([...taken].some((other) => nests(real, other) || nests(other, real))) continue;
        // A symlink must not lead out of the root: the link may later authorize a file deletion.
        if ((await exists(candidate)) && (await staysInside(root, candidate))) {
          if (!matches.has(real)) matches.set(real, candidate);
        }
      }
    }
    // The same name in two places: nothing says which one RomM means, and the link may later
    // authorize a file deletion, so the game is added without a file link instead of guessing.
    if (matches.size > 1) return null;
    const [only] = matches.values();
    if (only) return only;
  }
  return null;
}

/** The one library platform of the ROMs, or null when they span several or none is known. */
function singleTarget(group: RommGroup, igdb: IGDBGame) {
  const slugs = new Set(group.roms.map((rom) => rom.platform_slug).filter(Boolean));
  if (slugs.size !== 1) return null;
  const [slug] = [...slugs];
  const match = igdb.platforms?.find((p) => ROMM_SLUG_BY_IGDB_PLATFORM_ID[p.id] === slug);
  if (!match || !resolveTargetPlatform(match.id, match.name)) return null;
  return { targetPlatformId: match.id, targetPlatformName: match.name };
}

interface RommBatchResult {
  rommGameId: number;
  title: string;
  outcome: "added" | "duplicate" | "not_found" | "failed";
}

/**
 * Import one bounded batch. Writes are sequential and successful rows survive a partial failure.
 * Games already in the library are left untouched, files and statuses included.
 */
async function importRommLibraryBatchUnlocked(
  userId: string,
  selected: RommGroup[]
): Promise<RommBatchResult[]> {
  const library = await storage.getUserGames(userId, true);
  const known = new Set(library.filter((g) => g.igdbId != null).map((g) => g.igdbId!));
  const filterFlags = await getContentFilterFlags(userId);
  const importConfig = await storage.getImportConfig(userId);
  const roots = [
    ...new Set([
      importConfig.libraryRoot,
      ...(await storage.getAllRootFolders())
        .filter((folder) => folder.enabled)
        .map((folder) => folder.path),
    ]),
  ].filter(Boolean);
  const takenPaths = new Set(
    await Promise.all(library.flatMap((g) => (g.libraryPath ? [canonical(g.libraryPath)] : [])))
  );
  // Games an earlier run of this import created whose file link did not save.
  const unlinked = new Map(
    library
      .filter((g) => g.source === "romm" && g.igdbId != null && !g.libraryPath)
      .map((g) => [g.igdbId!, g.id])
  );
  const results: RommBatchResult[] = [];
  let changedGameId: string | undefined;
  let igdbGames: Map<number, IGDBGame>;
  try {
    const found = await igdbClient.getGamesByIds(
      selected.filter((g) => !known.has(g.rommGameId)).map((g) => g.rommGameId),
      { strict: true }
    );
    igdbGames = new Map(found.map((g) => [g.id, g]));
  } catch {
    // A game that is already in the library needs no IGDB answer: only the others failed.
    return selected.map((g) => ({
      rommGameId: g.rommGameId,
      title: g.title,
      outcome: known.has(g.rommGameId) ? ("duplicate" as const) : ("failed" as const),
    }));
  }
  for (const group of selected) {
    const base = { rommGameId: group.rommGameId, title: group.title };
    try {
      if (known.has(group.rommGameId)) {
        // Repair the link of a game this import created when it could not be saved then.
        const unlinkedId = unlinked.get(group.rommGameId);
        if (unlinkedId) {
          const repaired = await findRomPath(group.roms, roots, takenPaths);
          if (repaired) {
            await storage.updateGame(unlinkedId, { libraryPath: repaired });
            takenPaths.add(await canonical(repaired));
            changedGameId ??= unlinkedId;
          }
        }
        results.push({ ...base, outcome: "duplicate" });
        continue;
      }
      const igdb = igdbGames.get(group.rommGameId);
      if (!igdb) {
        results.push({ ...base, outcome: "not_found" });
        continue;
      }
      const libraryPath = await findRomPath(group.roms, roots, takenPaths);
      const data = insertGameSchema.parse({
        ...igdbClient.formatGameData(igdb),
        userId,
        igdbId: igdb.id,
        status: "owned",
        source: "romm",
        ...(singleTarget(group, igdb) ?? {}),
      });
      if (isContentFiltered(data, filterFlags)) {
        results.push({ ...base, outcome: "not_found" });
        continue;
      }
      const added = await storage.addGame(normalizeInitialReleaseStatus(data));
      // The insert schema leaves the path out: link the files once the game exists.
      if (libraryPath) {
        // The game is saved: a failed link must not turn it into a failure a retry cannot repair.
        await storage.updateGame(added.id, { libraryPath }).catch(() => {
          // Never log provider details; the game id is enough to find the row.
          routesLogger.warn({ gameId: added.id }, "RomM game saved but its library link failed");
        });
      }
      if (libraryPath) takenPaths.add(await canonical(libraryPath));
      changedGameId ??= added.id;
      known.add(igdb.id);
      results.push({ ...base, outcome: "added" });
    } catch {
      // Keep successful rows so only the failures are retried. Never log provider details.
      results.push({ ...base, outcome: "failed" });
    }
  }
  if (changedGameId) notifyUser("gameUpdated", changedGameId, userId);
  return results;
}

/** One batch at a time per user, across every store's import. */
export const importRommLibraryBatch = (
  userId: string,
  selected: RommGroup[],
  guard?: () => Promise<void>
) =>
  withLibraryWriteLock(userId, async () => {
    await guard?.();
    return importRommLibraryBatchUnlocked(userId, selected);
  });
