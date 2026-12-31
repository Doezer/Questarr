// Library scanner: walks configured root folders looking for games that are
// already on disk but not yet tracked in Questarr (an older library, a
// secondary drive, a GameVault-style flat folder of installers). This is a
// discovery source only — it never touches the configured library root or
// the normal download-import pipeline.
//
// Design:
// - Every immediate child of a root folder (directory or standalone file) is
//   treated as one game candidate. We do not recurse looking for nested
//   games, so DLC/extras subfolders don't get mistaken for separate titles.
// - Matching against IGDB is deliberately conservative: only a strong match
//   is auto-linked. Everything else is queued as "unmatched" for the user to
//   resolve manually.
// - A matched game is created with `libraryPath` pointing at the discovered
//   folder, outside the configured library root. The existing delete-game
//   safety check (routes.ts) already refuses to delete files outside the
//   library root, so these discovered files are never touched by that flow.

import fs from "node:fs";
import path from "node:path";
import { storage } from "./storage.js";
import { isStrictlyInside } from "./root-folders.js";
import { igdbClient, type IGDBGame } from "./igdb.js";
import { toVideos } from "./igdb-videos.js";
import {
  normalizeTitle,
  cleanReleaseName,
  parseFolderHints,
  parseSwitchTitleId,
} from "../shared/title-utils.js";
import { categorizeDownload } from "../shared/download-categorizer.js";
import { igdbLogger, routesLogger } from "./logger.js";
import { notifyUser } from "./socket.js";
import { recordVersionFromInstallFolder } from "./game-version.js";
import type {
  Game,
  InsertGame,
  InsertGameFile,
  GameFile,
  GameFileCategory,
} from "../shared/schema.js";
import { isUserCuratedGameStatus } from "../shared/schema.js";

// ---------- Types ----------

export interface ScanProgress {
  rootFolderId: string;
  rootFolderPath: string;
  startedAt: string;
  finishedAt?: string;
  // "queued": waiting behind another scan in the same batch or a requested rescan.
  status: "queued" | "running" | "completed" | "failed";
  totalCandidates: number;
  processedCandidates: number;
  matched: number;
  unmatched: number;
  errors: number;
  currentCandidate?: string | undefined;
  errorMessage?: string;
}

export interface UnmatchedEntry {
  rootFolderId: string;
  rootFolderPath: string;
  folderName: string; // relative to the root folder (the leaf)
  absolutePath: string;
  candidates: Array<{
    igdbId: number;
    name: string;
    releaseYear: number | null;
    /** Small IGDB cover for the review list, or null when IGDB has none. */
    coverUrl: string | null;
  }>;
}

interface FolderCandidate {
  folderName: string;
  absolutePath: string;
  // A standalone file (e.g. `/games/Witcher 3.iso`) is treated as the game
  // itself rather than recursed into.
  isFile?: boolean;
  fileSize?: number;
}

// Extensions we never index as game assets (nfo/checksums/artwork/etc).
const IGNORED_EXTS = new Set([
  ".nfo",
  ".txt",
  ".md5",
  ".sha1",
  ".sfv",
  ".url",
  ".html",
  ".htm",
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".bmp",
  ".webp",
]);

function isIgnoredFile(filename: string): boolean {
  return IGNORED_EXTS.has(path.extname(filename).toLowerCase());
}

// ---------- Progress store (in-memory; scans are a foreground, single-instance operation) ----------

const progressByFolder = new Map<string, ScanProgress>();
const unmatchedByFolder = new Map<string, UnmatchedEntry[]>();
const activeScans = new Set<string>();
// Root folders whose settings changed while a scan of them was running. The
// running scan captured the old path, so they get one more scan when it ends.
const rescanRequested = new Map<string, string>(); // rootFolderId -> userId
// What a "queued" entry replaced, restored if the queued scan never starts.
const progressBeforeQueued = new Map<string, ScanProgress | undefined>();

/**
 * Show a folder as waiting for its scan, so scan status never looks idle
 * between two folders of a batch or before a requested rescan starts.
 */
function markQueued(rootFolderId: string, rootFolderPath: string): void {
  const previous = progressByFolder.get(rootFolderId);
  if (previous?.status !== "queued") progressBeforeQueued.set(rootFolderId, previous);
  const queued: ScanProgress = {
    rootFolderId,
    rootFolderPath,
    startedAt: new Date().toISOString(),
    status: "queued",
    totalCandidates: 0,
    processedCandidates: 0,
    matched: 0,
    unmatched: 0,
    errors: 0,
  };
  progressByFolder.set(rootFolderId, queued);
  emitProgress(queued);
}

/** Put back what a "queued" entry replaced when its scan did not run. */
function clearQueued(rootFolderId: string): void {
  if (progressByFolder.get(rootFolderId)?.status !== "queued") return;
  const previous = progressBeforeQueued.get(rootFolderId);
  if (previous) progressByFolder.set(rootFolderId, previous);
  else progressByFolder.delete(rootFolderId);
}

export function getAllScanProgress(): ScanProgress[] {
  return Array.from(progressByFolder.values());
}

export function getScanProgress(rootFolderId: string): ScanProgress | undefined {
  return progressByFolder.get(rootFolderId);
}

export function getAllUnmatched(): UnmatchedEntry[] {
  return Array.from(unmatchedByFolder.values()).flat();
}

export function clearUnmatched(rootFolderId: string, folderName: string): void {
  const list = unmatchedByFolder.get(rootFolderId);
  if (!list) return;
  const filtered = list.filter((e) => e.folderName !== folderName);
  if (filtered.length === 0) {
    unmatchedByFolder.delete(rootFolderId);
  } else {
    unmatchedByFolder.set(rootFolderId, filtered);
  }
}

/**
 * Skip a folder of Needs Review for good: it leaves the list now and later
 * scans no longer queue it. Resolved against the queued entry like
 * `matchUnmatchedFolder`, so client input never reaches the filesystem.
 */
export async function ignoreUnmatchedFolder(
  rootFolderId: string,
  folderName: string
): Promise<void> {
  if (!getUnmatchedEntry(rootFolderId, folderName)) {
    throw new Error("No matching unmatched entry for this root folder");
  }
  await storage.addIgnoredScanFolder(rootFolderId, folderName);
  clearUnmatched(rootFolderId, folderName);
}

/**
 * Look up a specific queued unmatched entry. Used to resolve a client-supplied
 * `folderName` to a server-trusted `absolutePath` without ever joining
 * client input onto a filesystem path (see `matchUnmatchedFolder`).
 */
function getUnmatchedEntry(rootFolderId: string, folderName: string): UnmatchedEntry | undefined {
  return unmatchedByFolder.get(rootFolderId)?.find((e) => e.folderName === folderName);
}

function emitProgress(p: ScanProgress) {
  notifyUser("library-scan-progress", p);
}

// ---------- Folder listing ----------

async function listCandidates(rootPath: string): Promise<FolderCandidate[]> {
  const entries = await fs.promises.readdir(rootPath, { withFileTypes: true });
  const candidates: FolderCandidate[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const abs = path.join(rootPath, e.name);
    if (e.isDirectory()) {
      candidates.push({ folderName: e.name, absolutePath: abs });
    } else if (e.isFile()) {
      if (isIgnoredFile(e.name)) continue;
      let size: number;
      try {
        const stat = await fs.promises.stat(abs);
        size = stat.size;
      } catch {
        continue; // Unreadable
      }
      candidates.push({
        // Keep the extension in the identity: two standalone files that
        // only differ by extension (e.g. "Game.iso" and "Game.zip") must
        // not collapse to the same folderName — that key is also what
        // getUnmatchedEntry/clearUnmatched use to disambiguate entries.
        folderName: e.name,
        absolutePath: abs,
        isFile: true,
        fileSize: size,
      });
    }
  }
  return candidates;
}

async function listFiles(
  folderAbsPath: string,
  maxDepth = 2
): Promise<Array<{ absolutePath: string; size: number }>> {
  const results: Array<{ absolutePath: string; size: number }> = [];
  async function walk(dir: string, depth: number) {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        await walk(abs, depth + 1);
      } else if (entry.isFile() && !isIgnoredFile(entry.name)) {
        try {
          const stat = await fs.promises.stat(abs);
          results.push({ absolutePath: abs, size: stat.size });
        } catch {
          // Unreadable file — skip
        }
      }
    }
  }
  await walk(folderAbsPath, 0);
  return results;
}

// ---------- IGDB matching ----------

/** Score how well an IGDB name matches the folder's cleaned title. 0..1, >= 0.85 auto-matches. */
function scoreMatch(folderClean: string, igdbName: string): number {
  const a = normalizeTitle(folderClean);
  const b = normalizeTitle(igdbName);
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;

  const aArr = a.split(" ").filter(Boolean);
  const bArr = b.split(" ").filter(Boolean);
  const aWords = new Set(aArr);
  const bWords = new Set(bArr);
  let inter = 0;
  aWords.forEach((w) => {
    if (bWords.has(w)) inter += 1;
  });
  const unionSet = new Set<string>([...aArr, ...bArr]);
  if (unionSet.size === 0) return 0;
  const jaccard = inter / unionSet.size;

  const prefixBonus = a.startsWith(b) || b.startsWith(a) ? 0.1 : 0;
  return Math.min(1, jaccard + prefixBonus);
}

const SWITCH_IGDB_PLATFORM_ID = 130;

/**
 * IGDB candidates asked for per folder. Short names ("Portal") are dominated by sequels, mods
 * and DLC, so the right game can sit beyond the first five results.
 */
const SCAN_CANDIDATE_LIMIT = 10;

function releaseYearOf(game: IGDBGame): number | null {
  return game.first_release_date ? new Date(game.first_release_date * 1000).getUTCFullYear() : null;
}

/** Looks up the game a folder names by id (`{igdb-1234}` or `{steam-620}`), if it does. */
async function matchByIdTag(folderName: string): Promise<IGDBGame | null> {
  const { igdbId, steamAppId } = parseFolderHints(folderName);
  try {
    let id = igdbId ?? null;
    if (id === null && steamAppId !== undefined) {
      id = await igdbClient.getGameIdBySteamAppId(steamAppId);
    }
    return id === null ? null : await igdbClient.getGameById(id);
  } catch (err) {
    igdbLogger.warn({ err, folderName }, "IGDB id lookup failed during library scan");
    return null;
  }
}

/**
 * A typed search is a title, not a release name: only id tags and a bracketed year go, so a
 * trailing "-Men" or "-Life" is not mistaken for a release group.
 */
function typedTitle(query: string): string {
  const stripped = query
    .replace(/[{[(]\s*(?:igdb|steam)[-:= ]?\d{1,10}\s*[}\])]/gi, " ")
    .replace(/[([]\s*(?:19|20)\d{2}\s*[)\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped || query;
}

/**
 * Orders IGDB results by how well their title matches `title`, best first. The year only breaks
 * ties between equally good titles: it never changes a score, so it cannot lift a poor title over
 * the auto-match threshold or hide a better one. Order: best title score, then a matching year,
 * then IGDB's own order.
 */
function rankByTitle(
  list: IGDBGame[],
  title: string,
  year?: number
): Array<{ game: IGDBGame; score: number; yearMatches: boolean; order: number }> {
  return list
    .map((game, order) => ({
      game,
      score: scoreMatch(title, game.name),
      yearMatches: year !== undefined && releaseYearOf(game) === year,
      order,
    }))
    .sort((a, b) => b.score - a.score || +b.yearMatches - +a.yearMatches || a.order - b.order);
}

async function bestIgdbMatch(
  folderName: string,
  platformId?: number
): Promise<{
  best: IGDBGame | null;
  candidates: IGDBGame[];
  cleaned: string;
  score: number;
  searchFailed: boolean;
}> {
  const cleaned = cleanReleaseName(folderName) || folderName;

  // An id the person wrote in the folder name is an exact match.
  const byId = await matchByIdTag(folderName);
  if (byId) return { best: byId, candidates: [byId], cleaned, score: 1, searchFailed: false };

  const { year } = parseFolderHints(folderName);
  const rank = (list: IGDBGame[]) => rankByTitle(list, cleaned, year);
  const pick = (list: IGDBGame[]) => {
    const ranked = rank(list);
    return {
      best: ranked[0]?.game ?? null,
      score: ranked[0]?.score ?? 0,
      yearMatches: ranked[0]?.yearMatches ?? false,
    };
  };
  // True when the first list's winner is strictly better: a higher title score, or the same
  // score with the folder's year matching only the first.
  const beats = (a: ReturnType<typeof pick>, b: ReturnType<typeof pick>) =>
    a.score > b.score || (a.score === b.score && a.yearMatches && !b.yearMatches);
  let candidates: IGDBGame[];
  try {
    // A platform hint (Switch title id in the name) narrows the search, but never replaces
    // it: IGDB's platform list can lag, so a weak filtered result also tries an unfiltered
    // search, and the better of the two wins.
    candidates = platformId
      ? await igdbClient.searchGames(cleaned, SCAN_CANDIDATE_LIMIT, { platformId })
      : [];
    if (pick(candidates).score < AUTO_MATCH_THRESHOLD) {
      const unfiltered = await igdbClient.searchGames(cleaned, SCAN_CANDIDATE_LIMIT);
      if (candidates.length === 0 || beats(pick(unfiltered), pick(candidates))) {
        candidates = unfiltered;
      }
    }
  } catch (err) {
    igdbLogger.warn({ err, query: cleaned }, "IGDB search failed during library scan");
    return { best: null, candidates: [], cleaned, score: 0, searchFailed: true };
  }
  // Best first, so the review list shows the likeliest games at the top.
  const ranked = rank(candidates);
  return {
    best: ranked[0]?.game ?? null,
    candidates: ranked.map((r) => r.game),
    cleaned,
    score: ranked[0]?.score ?? 0,
    searchFailed: false,
  };
}

/**
 * Why a folder was not auto-matched, for the scan log: the cleaned query IGDB saw, the number
 * of candidates, and the best one with its score against the threshold.
 */
function describeMatchFailure(
  folderName: string,
  match: { best: IGDBGame | null; candidates: IGDBGame[]; cleaned: string; score: number }
): { reason: string; details: Record<string, unknown> } {
  const { year } = parseFolderHints(folderName);
  const details: Record<string, unknown> = {
    folderName,
    query: match.cleaned,
    folderYear: year ?? null,
    candidates: match.candidates.length,
    threshold: AUTO_MATCH_THRESHOLD,
  };
  if (!match.best) return { reason: "IGDB returned no candidates", details };
  details.bestName = match.best.name;
  details.bestYear = releaseYearOf(match.best);
  details.bestScore = Number(match.score.toFixed(2));
  return { reason: "best candidate scored below the auto-match threshold", details };
}

// ---------- Ingestion ----------

/**
 * Maps IGDB metadata, including validated videos, to a game for the scanning user.
 * Sets the scanned game as owned and released, with its source marked as a library scan.
 */
function igdbToInsertGame(igdb: IGDBGame, userId: string): InsertGame {
  const releaseDate = igdb.first_release_date
    ? new Date(igdb.first_release_date * 1000).toISOString().slice(0, 10)
    : null;
  return {
    userId,
    igdbId: igdb.id,
    title: igdb.name,
    summary: igdb.summary ?? null,
    coverUrl: igdb.cover?.url ? `https:${igdb.cover.url.replace("t_thumb", "t_cover_big")}` : null,
    releaseDate,
    rating: igdb.rating ?? null,
    platforms: igdb.platforms?.map((p) => p.name) ?? [],
    genres: igdb.genres?.map((g) => g.name) ?? [],
    publishers:
      igdb.involved_companies?.filter((c) => c.publisher).map((c) => c.company.name) ?? [],
    gameModes: igdb.game_modes?.map((m) => m.name) ?? [],
    developers:
      igdb.involved_companies?.filter((c) => c.developer).map((c) => c.company.name) ?? [],
    screenshots:
      igdb.screenshots?.map((s) => `https:${s.url.replace("t_thumb", "t_screenshot_big")}`) ?? [],
    videos: toVideos(igdb.videos),
    status: "owned",
    releaseStatus: "released",
    source: "scan",
  } as InsertGame;
}

function normalizeCategory(category: string): GameFileCategory {
  // game_files only persists main | dlc | update | extra — "packs" folds into "extra".
  return category === "packs" ? "extra" : (category as GameFileCategory);
}

function categorizeFile(name: string, parentDir: string): GameFileCategory {
  // A Switch title id says exactly what the file is; titles like "Complete Edition" would
  // otherwise read as DLC.
  const switchKind = parseSwitchTitleId(name)?.kind;
  if (switchKind) return ({ base: "main", update: "update", dlc: "dlc" } as const)[switchKind];
  if (["dlc", "update", "extra", "packs"].includes(parentDir)) return normalizeCategory(parentDir);
  return normalizeCategory(categorizeDownload(path.parse(name).name).category);
}

/**
 * Record scanned files against a game, skipping ones already tracked
 * (matched by absolute path) so re-scans don't create duplicates.
 */
async function assignFilesToGame(
  gameId: string,
  files: Array<{ absolutePath: string; size: number }>
): Promise<number> {
  const existing = await storage.getGameFiles(gameId);
  const existingPaths = new Set(existing.map((f) => f.filePath));

  let added = 0;
  for (const f of files) {
    if (existingPaths.has(f.absolutePath)) continue;
    const name = path.basename(f.absolutePath);
    const parentDir = path.basename(path.dirname(f.absolutePath)).toLowerCase();
    const category = categorizeFile(name, parentDir);
    const insert: InsertGameFile = {
      gameId,
      downloadId: null,
      originalName: name,
      storedName: name,
      category,
      filePath: f.absolutePath,
      fileSize: f.size,
    };
    await storage.addGameFile(insert);
    added += 1;
  }
  return added;
}

// ---------- Public API ----------

type CategoryOverrides = {
  byRelativePath: Map<string, GameFile["category"]>;
  byName: Map<string, GameFile["category"] | undefined>;
};

/** The files recorded under the old location, and the categories set by hand on them. */
async function collectStaleFiles(gameId: string, previous: string) {
  // Categories the user set by hand are kept, matched by path relative to the old location.
  const overrides: CategoryOverrides = { byRelativePath: new Map(), byName: new Map() };
  const stale: string[] = [];
  for (const file of await storage.getGameFiles(gameId)) {
    const filePath = path.resolve(file.filePath);
    if (filePath !== previous && !isStrictlyInside(previous, filePath)) continue;
    if (file.categoryOverridden) {
      overrides.byRelativePath.set(path.relative(previous, filePath), file.category);
      const name = path.basename(filePath);
      // A name shared by several overridden files is ambiguous: drop it.
      overrides.byName.set(name, overrides.byName.has(name) ? undefined : file.category);
    }
    stale.push(file.id);
  }
  return { overrides, stale };
}

/** Puts the hand-set categories back on the files now recorded under the new location. */
async function reapplyCategoryOverrides(
  gameId: string,
  absolutePath: string,
  overrides: CategoryOverrides
): Promise<void> {
  const destination = path.resolve(absolutePath);
  const inside = (await storage.getGameFiles(gameId)).filter((file) => {
    const filePath = path.resolve(file.filePath);
    return filePath === destination || isStrictlyInside(destination, filePath);
  });
  const countByName = new Map<string, number>();
  for (const file of inside) {
    const name = path.basename(file.filePath);
    countByName.set(name, (countByName.get(name) ?? 0) + 1);
  }
  for (const file of inside) {
    const relative = path.relative(destination, path.resolve(file.filePath));
    const name = path.basename(file.filePath);
    // Sort Extras may have moved the file to a category subfolder: fall back to its
    // name, but only when that name identifies a single file on both sides.
    const category =
      overrides.byRelativePath.get(relative) ??
      (countByName.get(name) === 1 ? overrides.byName.get(name) : undefined);
    if (category) await storage.updateGameFileCategory(file.id, category);
  }
}

/**
 * Re-point a game's recorded files after its folder (or standalone file) was
 * copied or moved from `previousPath` to `absolutePath`. Only records that
 * belonged to `previousPath` are replaced: files tracked elsewhere (e.g. a
 * Switch update next to the base file) stay as they are.
 */
export async function replaceGameFilesFromPath(
  gameId: string,
  absolutePath: string,
  previousPath: string
): Promise<number> {
  const previous = path.resolve(previousPath);
  const { overrides, stale } = await collectStaleFiles(gameId, previous);
  const stat = await fs.promises.stat(absolutePath);
  const files = stat.isFile()
    ? [{ absolutePath, size: stat.size }]
    : await listFiles(absolutePath, Number.POSITIVE_INFINITY);
  // The new records go in before the old ones are removed: if recording fails, the old records
  // (and the categories set by hand on them) are still there.
  const added = await assignFilesToGame(gameId, files);
  for (const id of stale) await storage.removeGameFile(id);
  if (overrides.byRelativePath.size > 0) {
    await reapplyCategoryOverrides(gameId, absolutePath, overrides);
  }
  return added;
}

/**
 * Follows a moved folder: the game's file rows under `previousPath` get their path prefix
 * switched to `absolutePath`. Rows keep their id, download link, names, category and dates, so
 * moving a folder loses nothing recorded about its files. Returns the number of rows updated.
 */
export async function rebaseGameFiles(
  gameId: string,
  absolutePath: string,
  previousPath: string,
  // The same two folders spelled through symlinks: rows are stored under whichever spelling the
  // scan or import saw, so both are followed.
  canonical?: { from: string; to: string }
): Promise<number> {
  const moves = [{ from: path.resolve(previousPath), to: path.resolve(absolutePath) }];
  if (canonical) moves.push({ from: path.resolve(canonical.from), to: path.resolve(canonical.to) });
  let updated = 0;
  for (const file of await storage.getGameFiles(gameId)) {
    const filePath = path.resolve(file.filePath);
    const move = moves.find((m) => filePath === m.from || isStrictlyInside(m.from, filePath));
    if (!move) continue;
    await storage.updateGameFilePath(
      file.id,
      path.join(move.to, path.relative(move.from, filePath))
    );
    updated++;
  }
  return updated;
}

/** Force-assign an unmatched folder to a specific IGDB game (user override). */
/**
 * Search IGDB with a name the user typed for a folder awaiting review, when
 * none of the scan's candidates is right. The results replace the entry's
 * candidates shown in the list; every id offered so far stays accepted, so a
 * second tab still showing an earlier list can match from it.
 */
export async function searchUnmatchedFolder(
  rootFolderId: string,
  folderName: string,
  query: string
): Promise<UnmatchedEntry["candidates"]> {
  const entry = getUnmatchedEntry(rootFolderId, folderName);
  if (!entry) throw new Error("No matching unmatched entry for this root folder");
  const found = await igdbClient.searchGames(query, SCAN_CANDIDATE_LIMIT);
  // Best match first, like the scan's own candidates; a "(2018)" in the typed name breaks ties.
  const results = rankByTitle(found, typedTitle(query), parseFolderHints(query).year).map(
    (r) => r.game
  );
  // A rescan may have rebuilt the review list while IGDB answered; candidates
  // stored on the old entry would never be offered for matching.
  if (getUnmatchedEntry(rootFolderId, folderName) !== entry) {
    throw new Error("No matching unmatched entry for this root folder");
  }
  const accepted = offeredIds(entry);
  entry.candidates = toUnmatchedCandidates(results);
  for (const c of entry.candidates) accepted.add(c.igdbId);
  return entry.candidates;
}

/**
 * The game a matched IGDB entry belongs to: the one with that IGDB id, else the user's manual
 * game (no IGDB id) with the same title, which then adopts the id instead of being duplicated.
 */
async function findGameForIgdbMatch(
  igdb: IGDBGame,
  igdbId: number,
  userId: string
): Promise<Game | typeof AMBIGUOUS_MANUAL_MATCH | undefined> {
  // Serialize lookups: overlapping scans must not both adopt the same manual game.
  const run = adoptionQueue.then(() => lookupGameForIgdbMatch(igdb, igdbId, userId));
  adoptionQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/** Returned when several manual games match one IGDB entry, so no single game can be chosen. */
const AMBIGUOUS_MANUAL_MATCH = Symbol("ambiguous-manual-match");

let adoptionQueue: Promise<void> = Promise.resolve();

/** Adopts the IGDB identity and fills in metadata the manual entry lacks, keeping typed values. */
function buildManualAdoptionFill(
  manual: Game,
  meta: ReturnType<typeof igdbToInsertGame>,
  igdbId: number
): Partial<Game> {
  const fill: Partial<Game> = { igdbId };
  if (!manual.summary && meta.summary) fill.summary = meta.summary;
  if (!manual.coverUrl && meta.coverUrl) fill.coverUrl = meta.coverUrl;
  if (manual.rating == null && meta.rating != null) fill.rating = meta.rating;
  // The release date is left to the regular IGDB refresh once the game has an IGDB id. Start the
  // delay tracking from IGDB's date so the typed date is not mistaken for the original one.
  if (!manual.originalReleaseDate && meta.releaseDate) fill.originalReleaseDate = meta.releaseDate;
  for (const key of [
    "platforms",
    "genres",
    "publishers",
    "developers",
    "gameModes",
    "screenshots",
    "videos",
  ] as const) {
    if (!manual[key]?.length && meta[key]?.length) Object.assign(fill, { [key]: meta[key] });
  }
  return fill;
}

async function lookupGameForIgdbMatch(igdb: IGDBGame, igdbId: number, userId: string) {
  const byId = await storage.getGameByIgdbId(igdbId);
  if (byId) return byId;
  const wanted = manualTitleKey(igdb.name);
  // An empty key (a title with no letters or digits) never identifies a game.
  if (!wanted) return undefined;
  const userGames = await storage.getUserGames(userId, true);
  const candidates = userGames.filter(
    (g) => g.igdbId == null && manualTitleKey(g.title) === wanted
  );
  if (candidates.length === 0) return undefined;
  // Adopt only an unambiguous match; with several candidates the caller leaves the folder for review.
  if (candidates.length > 1) return AMBIGUOUS_MANUAL_MATCH;
  const manual = candidates[0]!;
  const fill = buildManualAdoptionFill(manual, igdbToInsertGame(igdb, userId), igdbId);
  return (await storage.updateGame(manual.id, fill)) ?? manual;
}

/** Unicode-aware comparison key, so non-Latin titles do not all collapse to the same value. */
function manualTitleKey(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Finds or creates the game picked for a folder, marking it owned and linking the folder. */
async function upsertMatchedGame(
  igdb: IGDBGame,
  igdbId: number,
  userId: string,
  absolutePath: string
): Promise<Game> {
  const found = await findGameForIgdbMatch(igdb, igdbId, userId);
  // The reviewer picked this IGDB entry explicitly: with several manual games sharing the
  // title none is adopted, and the folder is linked to a separate IGDB-backed game.
  let game = found === AMBIGUOUS_MANUAL_MATCH ? undefined : found;
  if (!game) {
    game = await storage.addGame(igdbToInsertGame(igdb, userId));
    await storage.updateGame(game.id, { libraryPath: absolutePath });
    return game;
  }
  if (game.status !== "owned" && !isUserCuratedGameStatus(game.status)) {
    await storage.updateGameStatus(game.id, { status: "owned" }, { preserveCurated: true });
  }
  if (!game.libraryPath) {
    await storage.updateGame(game.id, { libraryPath: absolutePath });
  }
  return game;
}

export async function matchUnmatchedFolder(
  rootFolderId: string,
  folderName: string,
  igdbId: number,
  userId: string
): Promise<{ gameId: string; filesAdded: number }> {
  const rootFolder = await storage.getRootFolder(rootFolderId);
  if (!rootFolder) throw new Error("Root folder not found");

  // Never join client-supplied `folderName` onto a filesystem path — resolve
  // it against the server-trusted list of folders/files this root folder's
  // own scan already discovered and queued for review.
  const entry = getUnmatchedEntry(rootFolderId, folderName);
  if (!entry) throw new Error("No matching unmatched entry for this root folder");
  const absolutePath = entry.absolutePath;

  const stat = await fs.promises.stat(absolutePath);
  if (!stat.isFile() && !stat.isDirectory()) {
    throw new Error("Path is neither a directory nor a file");
  }
  const isFile = stat.isFile();
  const standaloneSize = isFile ? stat.size : 0;

  // Only accept one of the candidates the scan itself offered for this folder,
  // then fetch it by id. Re-searching IGDB here with the raw folder name (the
  // scan searches with the cleaned release name) returned a different list for
  // names like "Absolum v1.01 [CUSA53342] [EUR]", so every pick was rejected.
  if (!offeredIds(entry).has(igdbId)) {
    throw new Error("Selected IGDB game not found in top candidates");
  }
  const igdb = await igdbClient.getGameById(igdbId);
  if (!igdb) throw new Error("Selected IGDB game not found in top candidates");

  const game = await upsertMatchedGame(igdb, igdbId, userId, absolutePath);

  const files = isFile ? [{ absolutePath, size: standaloneSize }] : await listFiles(absolutePath);
  const filesAdded = await assignFilesToGame(game.id, files);
  // The version of the folder the game keeps, not of one it was just matched with.
  if (!isFile)
    await recordVersionFromInstallFolder(storage, game.id, game.libraryPath ?? absolutePath);

  clearUnmatched(rootFolderId, folderName);
  return { gameId: game.id, filesAdded };
}

/**
 * Scan a single root folder. Runs to completion; progress/unmatched state is
 * available via `getScanProgress` / `getAllUnmatched` while it runs.
 */
export async function scanRootFolderById(rootFolderId: string, userId: string): Promise<void> {
  // Guard before the first await so two near-simultaneous requests for the
  // same root folder can't both pass this check and race on shared
  // progress/unmatched state or duplicate filesystem/IGDB work.
  if (activeScans.has(rootFolderId)) {
    igdbLogger.info({ rootFolderId }, "Skipping scan: already in progress for this root folder");
    return;
  }
  activeScans.add(rootFolderId);

  try {
    const rootFolder = await storage.getRootFolder(rootFolderId);
    if (!rootFolder) throw new Error("Root folder not found");
    if (!rootFolder.enabled) {
      igdbLogger.info({ rootFolderId }, "Skipping scan: root folder is disabled");
      return;
    }

    const progress: ScanProgress = {
      rootFolderId,
      rootFolderPath: rootFolder.path,
      startedAt: new Date().toISOString(),
      status: "running",
      totalCandidates: 0,
      processedCandidates: 0,
      matched: 0,
      unmatched: 0,
      errors: 0,
    };
    progressByFolder.set(rootFolderId, progress);
    progressBeforeQueued.delete(rootFolderId);
    unmatchedByFolder.set(rootFolderId, []);
    emitProgress(progress);

    await runScan(rootFolder, progress, userId);
  } finally {
    activeScans.delete(rootFolderId);
    // A missing or disabled folder never replaces its "queued" entry.
    clearQueued(rootFolderId);
    const rescanUserId = rescanRequested.get(rootFolderId);
    if (rescanUserId !== undefined) {
      rescanRequested.delete(rootFolderId);
      const finished = progressByFolder.get(rootFolderId);
      if (finished) markQueued(rootFolderId, finished.rootFolderPath);
      // Never let the follow-up scan's failure replace this scan's own error.
      try {
        await scanRootFolderById(rootFolderId, rescanUserId);
      } catch (err) {
        routesLogger.error({ err, rootFolderId }, "deferred root folder rescan failed");
      }
    }
  }
}

/**
 * Scan a root folder after its settings changed (added, enabled, path edited).
 * Unlike a plain `scanRootFolderById`, a scan already running for this folder
 * does not swallow the request: one more scan runs once it finishes, so a new
 * path is never left unscanned.
 */
export async function rescanRootFolderById(rootFolderId: string, userId: string): Promise<void> {
  if (activeScans.has(rootFolderId)) {
    rescanRequested.set(rootFolderId, userId);
    return;
  }
  await scanRootFolderById(rootFolderId, userId);
}

/**
 * Re-reads the install files of the games living under a root folder, so a game that was
 * patched in place gets its new version. Best-effort: one folder failing never stops the scan.
 */
async function refreshInstalledVersions(rootPath: string, userId: string): Promise<void> {
  try {
    const root = path.resolve(rootPath);
    const games = await storage.getUserGames(userId, true);
    for (const game of games) {
      if (!game.libraryPath || game.installedVersionSource === "manual") continue;
      const folder = path.resolve(game.libraryPath);
      if (folder !== root && !folder.startsWith(root + path.sep)) continue;
      await recordVersionFromInstallFolder(storage, game.id, folder);
    }
  } catch (err) {
    routesLogger.warn({ err, rootPath }, "scan: could not refresh installed versions");
  }
}

type RootFolderRow = NonNullable<Awaited<ReturnType<typeof storage.getRootFolder>>>;

/** Auto-link a strongly matched candidate to a game and record its files. */
async function recordMatchedCandidate(
  cand: FolderCandidate,
  best: IGDBGame,
  userId: string,
  files: Array<{ absolutePath: string; size: number }>,
  progress: ScanProgress
): Promise<string | null> {
  // Flag before the first write: any of the writes below can succeed before a
  // later one throws, and clients must still refresh. An extra refresh when
  // nothing ended up written is harmless.
  gamesChangedByScan.add(progress);
  const found = await findGameForIgdbMatch(best, best.id, userId);
  // Several manual games share this title: leave the folder in Needs Review.
  if (found === AMBIGUOUS_MANUAL_MATCH) return null;
  let game = found;
  if (!game) {
    game = await storage.addGame(igdbToInsertGame(best, userId));
    await storage.updateGame(game.id, { libraryPath: cand.absolutePath });
  } else {
    if (game.status !== "owned" && !isUserCuratedGameStatus(game.status)) {
      await storage.updateGameStatus(game.id, { status: "owned" }, { preserveCurated: true });
    }
    // An existing game (e.g. added manually or via wishlist) may not have a
    // discovered folder yet — set it without clobbering one already managed.
    if (!game.libraryPath) {
      await storage.updateGame(game.id, { libraryPath: cand.absolutePath });
    }
  }
  await assignFilesToGame(game.id, files);
  await recordVersionFromInstallFolder(storage, game.id, game.libraryPath ?? cand.absolutePath);
  return game.id;
}

// Every IGDB id offered for an entry (scan candidates plus each name search),
// kept off the entry itself so the review list API does not expose it.
const offeredIdsByEntry = new WeakMap<UnmatchedEntry, Set<number>>();

function offeredIds(entry: UnmatchedEntry): Set<number> {
  let ids = offeredIdsByEntry.get(entry);
  if (!ids) {
    ids = new Set(entry.candidates.map((c) => c.igdbId));
    offeredIdsByEntry.set(entry, ids);
  }
  return ids;
}

/** IGDB serves covers as protocol-relative `t_thumb` URLs; the review list wants the small cover. */
function smallCoverUrl(game: IGDBGame): string | null {
  const url = game.cover?.url;
  if (!url?.startsWith("//images.igdb.com/")) return null;
  return `https:${url.replace("t_thumb", "t_cover_small")}`;
}

function toUnmatchedCandidates(igdbCandidates: IGDBGame[]): UnmatchedEntry["candidates"] {
  return igdbCandidates.slice(0, SCAN_CANDIDATE_LIMIT).map((c) => ({
    igdbId: c.id,
    name: c.name,
    releaseYear: c.first_release_date
      ? new Date(c.first_release_date * 1000).getUTCFullYear()
      : null,
    coverUrl: smallCoverUrl(c),
  }));
}

/** Queue a weakly matched (or unmatched) candidate for manual review. */
function recordUnmatchedCandidate(
  rootFolder: RootFolderRow,
  cand: FolderCandidate,
  igdbCandidates: IGDBGame[]
): void {
  const rootFolderId = rootFolder.id;
  const list = unmatchedByFolder.get(rootFolderId) ?? [];
  list.push({
    rootFolderId,
    rootFolderPath: rootFolder.path,
    folderName: cand.folderName,
    absolutePath: cand.absolutePath,
    candidates: toUnmatchedCandidates(igdbCandidates),
  });
  unmatchedByFolder.set(rootFolderId, list);
}

const AUTO_MATCH_THRESHOLD = 0.85;

// Scans that wrote at least one game row, whether or not the candidate then
// finished matching.
const gamesChangedByScan = new WeakSet<ScanProgress>();

/**
 * Remember which game each Switch base title in `files` belongs to, so sibling update and DLC
 * candidates of the same scan attach to it. Reads the files, not the candidate name: a folder
 * named "Hades" holds "Hades [0100…].nsp".
 */
function registerSwitchFamilies(
  files: ReadonlyArray<{ absolutePath: string }>,
  gameId: string,
  switchFamilies: Map<string, string>
): void {
  for (const f of files) {
    const info = parseSwitchTitleId(path.basename(f.absolutePath));
    if (info?.kind === "base") switchFamilies.set(info.family, gameId);
  }
}

/** Adds a candidate's files to a game already known, counting it as matched. */
async function assignToExistingGame(
  gameId: string,
  files: Parameters<typeof assignFilesToGame>[1],
  progress: ScanProgress
): Promise<void> {
  const added = await assignFilesToGame(gameId, files);
  if (added > 0) gamesChangedByScan.add(progress);
  progress.matched += 1;
}

/** Classify and (auto-)resolve a single scan candidate, updating `progress` in place. */
async function processCandidate(
  rootFolder: RootFolderRow,
  cand: FolderCandidate,
  userId: string,
  progress: ScanProgress,
  knownGameIds: ReadonlyMap<string, string>,
  ignoredNames: ReadonlySet<string>,
  switchFamilies: Map<string, string>
): Promise<void> {
  // Ignored from Needs Review (e.g. a Proton build next to games): skip it
  // before walking its files. A folder linked to a game is still processed.
  const knownGameId = knownGameIds.get(cand.absolutePath);
  if (!knownGameId && ignoredNames.has(cand.folderName)) return;

  const files = cand.isFile
    ? [{ absolutePath: cand.absolutePath, size: cand.fileSize ?? 0 }]
    : await listFiles(cand.absolutePath);
  if (files.length === 0) return;

  // Already linked to a game by an earlier scan or a manual match: keep it out
  // of the review list and skip the IGDB lookup, but still pick up new files.
  if (knownGameId) {
    await assignToExistingGame(knownGameId, files, progress);
    registerSwitchFamilies(files, knownGameId, switchFamilies);
    return;
  }

  // Switch dumps are flat files: an update or DLC rarely carries the base game's title, so
  // it follows the base game found in this scan through its title id.
  const switchInfo = parseSwitchTitleId(cand.folderName);
  const familyGameId = switchInfo ? switchFamilies.get(switchInfo.family) : undefined;
  if (familyGameId) {
    await assignToExistingGame(familyGameId, files, progress);
    return;
  }

  const match = await bestIgdbMatch(
    cand.folderName,
    switchInfo ? SWITCH_IGDB_PLATFORM_ID : undefined
  );
  const { best, candidates: igdbCandidates, score } = match;

  const gameId =
    best && score >= AUTO_MATCH_THRESHOLD
      ? await recordMatchedCandidate(cand, best, userId, files, progress)
      : null;
  if (gameId) {
    registerSwitchFamilies(files, gameId, switchFamilies);
    progress.matched += 1;
  } else {
    // The search error itself is already logged by bestIgdbMatch.
    if (!match.searchFailed) {
      const { reason, details } = describeMatchFailure(cand.folderName, match);
      igdbLogger.info(details, `Library scan: folder left in Needs Review: ${reason}`);
    }
    recordUnmatchedCandidate(rootFolder, cand, igdbCandidates);
    progress.unmatched += 1;
  }
}

async function runScan(
  rootFolder: RootFolderRow,
  progress: ScanProgress,
  userId: string
): Promise<void> {
  const rootFolderId = rootFolder.id;
  try {
    const candidates = await listCandidates(rootFolder.path);
    progress.totalCandidates = candidates.length;
    emitProgress(progress);

    const knownGameIds = new Map<string, string>();
    for (const g of await storage.getAllGames()) {
      if (g.libraryPath && !knownGameIds.has(g.libraryPath)) knownGameIds.set(g.libraryPath, g.id);
    }

    // Base games first, so their updates and DLC can attach to them.
    const switchRank = { base: 0, update: 1, dlc: 2 } as const;
    const rank = (c: FolderCandidate) => {
      const kind = parseSwitchTitleId(c.folderName)?.kind;
      return kind ? switchRank[kind] : 0;
    };
    candidates.sort((a, b) => rank(a) - rank(b));
    const switchFamilies = new Map<string, string>();

    const ignoredNames = new Set(
      (await storage.getIgnoredScanFolders(rootFolderId)).map((r) => r.folderName)
    );

    for (const cand of candidates) {
      progress.currentCandidate = cand.folderName;
      emitProgress(progress);
      try {
        await processCandidate(
          rootFolder,
          cand,
          userId,
          progress,
          knownGameIds,
          ignoredNames,
          switchFamilies
        );
      } catch (err) {
        progress.errors += 1;
        routesLogger.error({ err, folder: cand.folderName }, "scan: error processing folder");
      }
      progress.processedCandidates += 1;
      emitProgress(progress);
    }

    await refreshInstalledVersions(rootFolder.path, userId);

    // Record the scan time first: the next folder of a batch is already
    // "queued", so nothing waits on I/O between this completion and its start.
    await storage.touchRootFolderScanned(rootFolderId);
    progress.status = "completed";
    progress.finishedAt = new Date().toISOString();
    progress.currentCandidate = undefined;
    emitProgress(progress);
  } catch (err) {
    progress.status = "failed";
    progress.finishedAt = new Date().toISOString();
    progress.errorMessage = err instanceof Error ? err.message : String(err);
    emitProgress(progress);
    routesLogger.error({ err, rootFolderId }, "library scan failed");
  }
  // Auto-matched games were added or updated, even if the scan failed later.
  // Tell every open client to refresh its games list, since only the Discover
  // tab watches scan progress.
  if (gamesChangedByScan.has(progress)) notifyUser("gameUpdated", rootFolderId);
}

/**
 * Scan every enabled root folder after a settings change (post-processing
 * switched on). Uses `rescanRootFolderById`, so a folder already being scanned
 * gets one more pass instead of being skipped.
 */
export async function rescanAllEnabledRootFolders(userId: string): Promise<void> {
  const folders = await storage.getEnabledRootFolders();
  for (const folder of folders) {
    if (!activeScans.has(folder.id)) markQueued(folder.id, folder.path);
  }
  for (const folder of folders) {
    // One folder failing (e.g. deleted mid-batch) must not stop the rest.
    try {
      await rescanRootFolderById(folder.id, userId);
    } catch (err) {
      routesLogger.error({ err, rootFolderId: folder.id }, "root folder scan failed");
    }
  }
}

export async function scanAllEnabledRootFolders(userId: string): Promise<void> {
  const folders = await storage.getEnabledRootFolders();
  for (const folder of folders) {
    if (!activeScans.has(folder.id)) markQueued(folder.id, folder.path);
  }
  for (const folder of folders) {
    // One folder failing (e.g. deleted mid-batch) must not stop the rest.
    try {
      await scanRootFolderById(folder.id, userId);
    } catch (err) {
      routesLogger.error({ err, rootFolderId: folder.id }, "root folder scan failed");
    }
  }
}

// Expose internals for testing.
export const __testing = { scoreMatch, isIgnoredFile };
