import { categorizeDownload } from "../shared/download-categorizer.js";
import { isLinkOnlyDownloader } from "../shared/downloader-types.js";
import { isUserCuratedGameStatus } from "../shared/schema.js";
import { extractPatchBaseVersion } from "../shared/upgrade-decision.js";
import { compareVersions } from "../shared/version-utils.js";
import { recordVersionFromCompletedDownload } from "./game-version.js";
import { logger } from "./logger.js";
import type { IStorage } from "./storage.js";

/**
 * Whether the base release of a game stands in the way of a patch or extra turning the game
 * "owned": "active" while another main release of the game is still on its way; "none" when this is a
 * main release itself or one was delivered; "failed" when every other main release failed.
 * A game must not be owned with only a patch on disk: a failed base would never be searched for
 * again, since owned games keep their status.
 */
export type MainReleaseGate = "none" | "active" | "failed";

const DELIVERED = new Set(["completed", "imported", "seeding"]);
// Only releases still on their way count as active: a main parked for review or quarantined is
// not coming by itself and must not keep another delivered main from owning the game.
const IN_FLIGHT = new Set([
  "downloading",
  "paused",
  "repairing",
  "unpacking",
  "completed_pending_import",
]);

type GateDownload = {
  id: string;
  gameId: string;
  category?: string | null;
  downloadTitle?: string | null;
};

/** The stored category, or the one the release name says when a client left it out. */
function resolvedCategory(download: Pick<GateDownload, "category" | "downloadTitle">): string {
  return download.category ?? categorizeDownload(download.downloadTitle ?? "").category;
}

export async function mainReleaseGate(
  storage: Pick<IStorage, "getDownloadsByGameId">,
  download: GateDownload
): Promise<MainReleaseGate> {
  const mains = (await storage.getDownloadsByGameId(download.gameId)).filter(
    (d) => d.id !== download.id && resolvedCategory(d) === "main"
  );
  // Another main release still on its way comes first, whether this download is a patch or a
  // main itself: an older delivered main does not make the game complete while a newer one may
  // yet fail.
  if (mains.some((d) => IN_FLIGHT.has(d.status))) return "active";
  if (resolvedCategory(download) === "main") return "none";
  if (mains.length === 0 || mains.some((d) => DELIVERED.has(d.status))) return "none";
  return "failed";
}

/**
 * Game status once a download has been delivered: "owned" unless the user already moved the game
 * past that. A patch or extra only gets there once a main release was delivered; while one is on
 * its way the status stays, and when every main release failed the game goes back to "wanted"
 * so the base is searched for again.
 */
export async function applyDeliveredStatus(
  storage: Pick<IStorage, "getDownloadsByGameId" | "updateGameStatus">,
  download: GateDownload,
  game: { status: string | null } | null | undefined
): Promise<void> {
  if (isUserCuratedGameStatus(game?.status)) return;
  const gate = await mainReleaseGate(storage, download);
  if (gate === "active") return;
  if (gate === "failed") {
    if (game?.status === "downloading") {
      await storage.updateGameStatus(
        download.gameId,
        { status: "wanted" },
        { preserveCurated: true }
      );
    }
    return;
  }
  await storage.updateGameStatus(download.gameId, { status: "owned" }, { preserveCurated: true });
}

/**
 * Game status once a download failed and no other download of the game is in flight: "owned"
 * when a main release of it was delivered meanwhile (the install on disk must not be searched
 * for again), otherwise "wanted". Statuses the user chose and "owned" are left alone.
 */
export async function applyFailureStatus(
  storage: Pick<IStorage, "updateGameStatus" | "getDownloadsByGameId">,
  download: GateDownload,
  game: { status: string | null } | null | undefined
): Promise<void> {
  if (isUserCuratedGameStatus(game?.status)) return;
  const deliveredMain = (await storage.getDownloadsByGameId(download.gameId)).some(
    (d) => d.id !== download.id && DELIVERED.has(d.status) && resolvedCategory(d) === "main"
  );
  await storage.updateGameStatus(
    download.gameId,
    { status: deliveredMain ? "owned" : "wanted" },
    { preserveCurated: true }
  );
}

/** Whether another main release of the download's game is still on its way. */
export async function hasMainReleaseInFlight(
  storage: Pick<IStorage, "getDownloadsByGameId">,
  download: GateDownload
): Promise<boolean> {
  return (await storage.getDownloadsByGameId(download.gameId)).some(
    (d) => d.id !== download.id && resolvedCategory(d) === "main" && IN_FLIGHT.has(d.status)
  );
}

type VersionStorage = Pick<
  IStorage,
  "getGame" | "replaceGameInstalledVersion" | "getDownloadsByGameId" | "getDownloader"
>;

/**
 * Whether a completed row sits on a link-only downloader (TorBox in link mode): its files stay
 * on the remote side, so it never describes what is installed. Rows completed since the delivery
 * mode is recorded carry it; older rows only carry the downloader id, so the mode is read from
 * the downloader as configured now.
 */
export async function isLinkOnlyRow(
  storage: Pick<IStorage, "getDownloader">,
  download: { downloaderId: string; linkOnly?: boolean | null }
): Promise<boolean> {
  // The delivery mode recorded at completion wins over the downloader's current setting.
  if (typeof download.linkOnly === "boolean") return download.linkOnly;
  try {
    return await readLinkOnlyMode(storage, download);
  } catch (error) {
    logger.warn(
      { error, downloaderId: download.downloaderId },
      "Could not read the downloader for the link-only check; leaving the patch out of replay"
    );
    // A failed lookup must not strand the completion that is being settled: when unsure,
    // leave the patch out of the replay so the baseline never moves on a guess.
    return true;
  }
}

/**
 * Same check, but a failed lookup throws: for callers that want to tell "could not read" apart
 * from "confirmed link-only" and decide for themselves.
 */
export async function readLinkOnlyMode(
  storage: Pick<IStorage, "getDownloader">,
  download: { downloaderId: string }
): Promise<boolean> {
  const downloader = await storage.getDownloader(download.downloaderId);
  return !!downloader && isLinkOnlyDownloader(downloader);
}

/** False when the patch names a base version that is not the installed one (or none is known). */
async function baseMatchesInstall(
  storage: Pick<IStorage, "getGame">,
  gameId: string,
  title: string
): Promise<boolean> {
  const base = extractPatchBaseVersion(title);
  if (!base) return true;
  const installed = (await storage.getGame(gameId))?.installedVersion?.trim();
  return !!installed && compareVersions(base, installed) === 0;
}

type DownloadRow = Awaited<ReturnType<IStorage["getDownloadsByGameId"]>>[number];

async function filterFetchedPatches(
  storage: VersionStorage,
  candidates: DownloadRow[]
): Promise<DownloadRow[]> {
  const waiting: DownloadRow[] = [];
  for (const patch of candidates) {
    // A manually imported patch has its files on disk, whatever the downloader's mode.
    if (patch.status === "imported" || !(await isLinkOnlyRow(storage, patch))) waiting.push(patch);
  }
  return waiting;
}

async function recordPatchChain(
  storage: VersionStorage,
  gameId: string,
  waiting: DownloadRow[]
): Promise<void> {
  let pending = waiting;
  let progressed = true;
  while (pending.length > 0 && progressed) {
    progressed = false;
    const skipped: typeof pending = [];
    for (const patch of pending) {
      if (!(await baseMatchesInstall(storage, gameId, patch.downloadTitle ?? ""))) {
        skipped.push(patch);
        continue;
      }
      await recordVersionFromCompletedDownload(
        storage,
        gameId,
        patch.downloadTitle,
        patch.category ?? null
      );
      progressed = true;
    }
    pending = skipped;
  }
}

/**
 * Records the versions of delivered patches that waited for a base. Nothing happens while a main
 * release is still in flight; without a delivered main the game must already have its base (a
 * version, or the owned status). The version only ever moves forward.
 */
async function replayPatchVersions(
  storage: VersionStorage,
  download: GateDownload,
  mainDelivered = false
): Promise<void> {
  const siblings = (await storage.getDownloadsByGameId(download.gameId)).filter(
    (d) => d.id !== download.id
  );
  const mains = siblings.filter((d) => resolvedCategory(d) === "main");
  if (mains.some((d) => IN_FLIGHT.has(d.status))) return;
  const candidates = siblings.filter(
    (d) => DELIVERED.has(d.status) && resolvedCategory(d) !== "main"
  );
  // A patch that was only made available through a link was never fetched: it must not move
  // the installed version.
  const waiting = await filterFetchedPatches(storage, candidates);
  if (waiting.length === 0) return;
  if (!mainDelivered && !mains.some((d) => DELIVERED.has(d.status))) {
    const game = await storage.getGame(download.gameId);
    if (!game?.installedVersion?.trim() && game?.status !== "owned") return;
  }
  // A patch that names its base only describes the install when that base is the one on disk.
  // Passes repeat while one applies, so a chain (1.0 to 1.1, then 1.1 to 1.2) lands in order
  // whatever order the rows come in.
  await recordPatchChain(storage, download.gameId, waiting);
}

/**
 * Call when a main release failed, whatever the game's status: patch versions that waited for
 * it are recorded if no other main is in flight and the game already has its base.
 */
export async function replayAfterMainFailure(
  storage: VersionStorage,
  download: GateDownload
): Promise<void> {
  if (resolvedCategory(download) === "main") await replayPatchVersions(storage, download);
}

/**
 * Records the version a delivered download carries. A patch does not move the installed version
 * until a main release of the game was delivered: its base may still fail, and the version
 * would then describe files that are not there. A main release records its own version and
 * then the versions of the patches that were delivered before it, unless another main is still
 * in flight (the version only ever moves forward). Returns false when the patch had to wait.
 */
export async function recordDeliveredVersion(
  storage: VersionStorage,
  download: GateDownload & { downloadTitle: string }
): Promise<boolean> {
  if (resolvedCategory(download) !== "main") {
    const gate = await mainReleaseGate(storage, download);
    if (gate === "active") return false;
    if (gate === "failed") {
      // Every main row failed: a game that already has its base (it is owned, or has a version)
      // still takes the patch's version; otherwise there is no base for the version to describe.
      const game = await storage.getGame(download.gameId);
      if (!game?.installedVersion?.trim() && game?.status !== "owned") return false;
    }
    if (!(await baseMatchesInstall(storage, download.gameId, download.downloadTitle))) return false;
    await recordVersionFromCompletedDownload(
      storage,
      download.gameId,
      download.downloadTitle,
      download.category ?? null
    );
    // The new version may make a patch that was rejected earlier (its base was not installed
    // yet) eligible: 1.1 to 1.2 finishing before 1.0 to 1.1.
    await replayPatchVersions(storage, download);
    return true;
  }
  await recordVersionFromCompletedDownload(
    storage,
    download.gameId,
    download.downloadTitle,
    download.category ?? null
  );
  await replayPatchVersions(storage, download, true);
  return true;
}
