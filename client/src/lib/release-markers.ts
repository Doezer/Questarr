import { categorizeDownload } from "@shared/download-categorizer";
import {
  compareVersions,
  extractVersionFromReleaseName,
  inferReleaseCategory,
  isReleasePossiblyNewer,
  parseVersion,
} from "@shared/version-utils";

/**
 * Markers for a search result in the download dialog: whether the release was already grabbed
 * for the game, and whether it is newer than the version the user has installed. Pure, so the
 * rules can be tested without rendering the dialog.
 */

/** The fields of a tracked download (GET /api/games/:id/downloads) the markers need. */
export interface TrackedRelease {
  downloadTitle: string;
  downloadHash: string;
  status: string;
}

/** The fields of a search result the markers need. */
export interface SearchRelease {
  title: string;
  link: string;
  guid?: string;
}

export type GrabbedState = "downloaded" | "downloading" | "aborted" | "grabbed";

export type VersionMarker = "newer" | "maybe_newer";

// "xt=urn:btih:<40 hex>" or its 32-character base32 form (v1), and "xt=urn:btmh:1220<64 hex>"
// (v2, a multihash of a SHA-256 digest), in a magnet link or a guid. A hybrid magnet has both.
const V1_INFO_HASH = /(?:^|[?&])xt=urn:btih:([a-f0-9]{40}|[a-z2-7]{32})(?=&|$)/gi;
const V2_INFO_HASH = /(?:^|[?&])xt=urn:btmh:1220([a-f0-9]{64})(?=&|$)/gi;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** An info hash in upper-case hex: the 32-character base32 form is converted, hex is upper-cased. */
function toHexInfoHash(hash: string): string {
  const upper = hash.toUpperCase();
  if (upper.length !== 32) return upper;
  let bits = "";
  for (const char of upper) bits += BASE32_ALPHABET.indexOf(char).toString(2).padStart(5, "0");
  let hex = "";
  for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex.toUpperCase();
}

/**
 * The ids a download client may report for the torrent of a magnet link or guid, in upper-case
 * hex: the v1 info hash (a base32 one converted), the v2 digest, and that digest cut to 40
 * characters, which qBittorrent uses as the id of a v2-only torrent. Empty without a magnet hash.
 */
export function extractInfoHashes(value: string | null | undefined): string[] {
  if (!value) return [];
  const query = value.slice(value.indexOf("?") + 1);
  // Both patterns have exactly one capture group, which matches whenever the pattern does.
  const v1 = Array.from(query.matchAll(V1_INFO_HASH), ([, hash = ""]) => toHexInfoHash(hash));
  const v2 = Array.from(query.matchAll(V2_INFO_HASH), ([, digest = ""]) => digest.toUpperCase());
  return [...v1, ...v2, ...v2.map((digest) => digest.slice(0, 40))];
}

// What the server stores for a torrent: a v1 (40) or v2 (64) hex hash. Usenet ids and the
// "questarr-add-*" correlation tags are not torrent hashes.
const BARE_INFO_HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64}|[a-z2-7]{32})$/i;

/** A tracked download's hash in upper-case hex, when it is a torrent info hash. */
function trackedInfoHash(downloadHash: string): string | null {
  const trimmed = downloadHash.trim();
  return BARE_INFO_HASH.test(trimmed) ? toHexInfoHash(trimmed) : null;
}

function normalizeReleaseTitle(title: string): string {
  return title.trim().toLowerCase();
}

/**
 * The tracked download a search result was grabbed as, matched by torrent info hash when both
 * sides have one, otherwise by release title. When the same release was grabbed more than once,
 * the most advanced state wins (a later successful grab over an earlier aborted one).
 */
export function findGrabbedRelease<T extends TrackedRelease>(
  release: SearchRelease,
  tracked: readonly T[]
): T | null {
  const hashes = new Set([...extractInfoHashes(release.link), ...extractInfoHashes(release.guid)]);
  const title = normalizeReleaseTitle(release.title);
  const matches = tracked.filter((download) => {
    const trackedHash = trackedInfoHash(download.downloadHash);
    // Two torrents with the same title but different hashes are different releases.
    if (hashes.size > 0 && trackedHash !== null) return hashes.has(trackedHash);
    return normalizeReleaseTitle(download.downloadTitle) === title;
  });
  return matches.reduce<T | null>(
    (best, download) =>
      best === null ||
      STATE_RANK[grabbedState(download.status)] > STATE_RANK[grabbedState(best.status)]
        ? download
        : best,
    null
  );
}

const STATE_RANK: Record<GrabbedState, number> = {
  aborted: 0,
  grabbed: 1,
  downloading: 2,
  downloaded: 3,
};

/** How a tracked download's status reads on a search result. */
export function grabbedState(status: string): GrabbedState {
  switch (status) {
    case "completed":
    case "imported":
      return "downloaded";
    case "downloading":
    case "paused":
      return "downloading";
    case "failed":
      return "aborted";
    default:
      // Waiting for review, a game link, quarantine...: grabbed, but neither done nor running.
      return "grabbed";
  }
}

/**
 * Whether a release is newer than the installed version: "newer" when its name carries a
 * version that compares as newer (full game or update), "maybe_newer" for an update whose
 * version can't be read or compared, the same releases that raise the "update available"
 * badge on an owned game. null when nothing is installed or the release is not newer.
 */
export function versionMarker(
  title: string,
  installedVersion: string | null | undefined
): VersionMarker | null {
  if (!parseVersion(installedVersion)) return null;
  const category = inferReleaseCategory(title);
  if (category !== "main" && category !== "update") return null;
  const cmp = compareVersions(extractVersionFromReleaseName(title), installedVersion);
  if (cmp !== null) return cmp > 0 ? "newer" : null;
  // Mirrors the owned-game update check in server/cron.ts: only update releases count there.
  if (categorizeDownload(title).category !== "update") return null;
  return isReleasePossiblyNewer(title, installedVersion) ? "maybe_newer" : null;
}
