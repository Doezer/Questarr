import { categorizeDownload, type DownloadCategory } from "./download-categorizer.js";
import { joinSpacedVersions } from "./spaced-version.js";
import {
  NOT_A_SIZE,
  parseTrackerListing,
  parseUpdateVersion,
  type TrackerListing,
} from "./tracker-listing.js";
import type { ReleaseType } from "./typesafe-types.js";

/**
 * Game version helpers: detect a version in a release name, and compare two versions.
 *
 * Versions are free text on the game (users can type anything), so every function here is
 * conservative: when two versions can't be meaningfully compared, the answer is "unknown"
 * (null) rather than a guess, and callers treat unknown as "might be newer".
 */

export type ParsedVersionKind = "version" | "build";

export interface ParsedVersion {
  kind: ParsedVersionKind;
  parts: number[];
}

// A version token must not be glued to a preceding letter/digit ("dev1.2", "x64v2"), but `_`,
// `.`, `-`, `(`, `[` and spaces are all used as separators in release names.
const NOT_PRECEDED_BY_ALNUM = "(?<![a-z0-9])";
const NOT_FOLLOWED_BY_ALNUM = "(?![a-z0-9])";
// A dotted version must also not stop short of a further ".<digit>": otherwise "v1.2b" would
// backtrack to "v1" (the "." after it satisfies the boundary). Such a version reads as none.
const VERSION_END = String.raw`(?![a-z0-9]|\.\d)`;

// "v1.2.3", "v123456", "v1.0.2.34567", "v 1.05"
const V_VERSION = new RegExp(
  String.raw`${NOT_PRECEDED_BY_ALNUM}v\s?(\d+(?:\.\d+)*)${VERSION_END}`,
  "i"
);
const V_VERSION_ALL = new RegExp(V_VERSION.source, "gi");
// "Build 12345", "Build.12345", "build_12345". A dotted build ("Build.1491.50") is not cut down
// to its first number: it reads as no version.
const BUILD_VERSION = new RegExp(
  String.raw`${NOT_PRECEDED_BY_ALNUM}build[\s._-]?(\d+)${VERSION_END}`,
  "i"
);
// "Update.v2", "Update.1.05", "Patch 2.1.3" -- a version right after "Update" or "Patch". Without a "v" it
// needs a dot, so "Update 2" (the second update pack) isn't read as version 2.
const UPDATE_VERSION = new RegExp(
  String.raw`${NOT_PRECEDED_BY_ALNUM}(?:update|patch)[\s._-](?:v\s?(\d+(?:\.\d+)*)|(\d+(?:\.\d+)+))${VERSION_END}`,
  "i"
);
// "Update.Build.5000" -- an update whose target is a build number.
const UPDATE_BUILD_VERSION = new RegExp(
  String.raw`${NOT_PRECEDED_BY_ALNUM}(?:update|patch)[\s._-]build[\s._-]?(\d+)${VERSION_END}`,
  "i"
);

// "v1.2-beta", "1.2.RC1", "v2.0 Preview", "v1.2.Early.Access", "v1.2.Hotfix": a qualifier whose
// ordering against the bare number ("v1.2") isn't captured by it -- a later stable release or a
// hotfix of the same number differs. Names carrying one are treated as having no readable version.
// The qualifier can also come first ("Game.Hotfix.v1.2", "Game.Early.Access.v1.2").
const QUALIFIER = String.raw`(?:alpha|beta|rc|pre|preview|dev|early[\s._-]?access|hot[\s._-]?fix|fix)`;
const QUALIFIED_VERSION = new RegExp(
  String.raw`\d[\s._-]?${QUALIFIER}(?![a-z])|(?<![a-z])${QUALIFIER}[\s._-]?v?\s?\d`,
  "i"
);
// The number a qualified version is built on: "v1.2.Hotfix.3", "v.1.2 hotfix 3", "v1 2 Hotfix"
// (spaced), "1.2 hotfix 3", or "Hotfix.v1.2" with the qualifier first. Without a "v" the number
// needs a dot, must come right before the qualifier and must not be a dotted build number
// ("Build.42.50.Hotfix"), so a hotfix count ("Hotfix 3") or a sequel number is never taken for it.
const QUALIFIED_BASE = new RegExp(
  String.raw`${NOT_PRECEDED_BY_ALNUM}(?:v[\s.]?(\d+(?:[._ ]\d+)*)|(?<!build[\s._-]?(?:\d+\.)*)(\d+(?:\.\d+)+))[\s._-]?${QUALIFIER}(?![a-z])` +
    String.raw`|(?<![a-z])${QUALIFIER}[\s._-]?v[\s.]?(\d+(?:\.\d+)*)${VERSION_END}`,
  "i"
);
const BUILD_VERSION_ALL = new RegExp(BUILD_VERSION.source, "gi");
// The far end of a range, "to.1.1" or "to.v1.1". Without a "v" a number only counts there, so
// a platform or other number elsewhere ("Game.Update.v1.2.Win.11.0") is never taken for it.
const RANGE_TARGET_ALL = new RegExp(
  String.raw`${NOT_PRECEDED_BY_ALNUM}to[\s._-](?:v\s?(\d+(?:\.\d+)*)|(\d+(?:\.\d+)+))${VERSION_END}`,
  "gi"
);
// "to.1200" or "to.Build.1200", the far end of a build range.
const BUILD_RANGE_TARGET_ALL = new RegExp(
  String.raw`${NOT_PRECEDED_BY_ALNUM}to[\s._-](?:build[\s._-]?)?(\d+)${VERSION_END}`,
  "gi"
);
// "Update " or "Patch " right before a version or a build, also when brackets separate them
// ("[Update] (v2.0 to v2.1)"). A size there ("[Update] [4.2 GB]") is not a version.
const NUMBERED_UPDATE_ALL = new RegExp(
  String.raw`${NOT_PRECEDED_BY_ALNUM}(?:update|patch)[\s._()[\]-]+(?=v\s?\d|build[\s._-]?\d|\d+(?:\.\d+)+(?!\d|\.\d)${NOT_A_SIZE})`,
  "gi"
);
const UPDATE_MARKER = new RegExp(
  `${NOT_PRECEDED_BY_ALNUM}(?:update|patch)${NOT_FOLLOWED_BY_ALNUM}`,
  "i"
);

/**
 * Finds a version in a release name and returns it in display form ("v1.2.3" or
 * "Build 12345"), or null when the name carries none.
 */
export function extractVersionFromReleaseName(rawName: string): string | null {
  const releaseName = joinSpacedVersions(rawName);
  if (QUALIFIED_VERSION.test(releaseName)) return null;
  // Tracker topic titles give the version in its own brackets, usually without a "v". A range there
  // names its target, unless the text after "Update" names another one.
  const listing = parseTrackerListing(rawName);
  if (listing?.baseVersion) {
    return contradictsListedRange(releaseName, listing) ? null : listing.version;
  }
  // An update names the version it brings the game to, so what follows "Update" wins over the
  // base version before it ("Game.v1.0.Update.v1.1"), and its highest version wins over its
  // starting one ("Game.Update.v1.0.to.v1.1").
  const update = UPDATE_VERSION.exec(releaseName);
  const updateVersion = update?.[1] ?? update?.[2];
  if (update && updateVersion) {
    const rest = releaseName.slice(update.index);
    const best = highestVVersion(rest, `v${updateVersion}`);
    // Either end of the range may lack the "v" ("Update.1.0.to.1.1", "Update.v1.0.to.1.1").
    return highestRangeTarget(rest, best);
  }
  // Likewise for builds: "Update.Build.1000.to.Build.1200" brings the game to Build 1200.
  const updateBuild = UPDATE_BUILD_VERSION.exec(releaseName);
  if (updateBuild) return highestBuild(releaseName.slice(updateBuild.index));
  // In a tracker topic "Update" or "Patch" counts only outside the game's title ("Patch Quest").
  if (listing?.version && !UPDATE_MARKER.test(listing.tags)) return listing.version;
  // An update or patch with no target named carries the base game's version at most
  // ("Game.v1.2.Update"), which says nothing about where it leads; only a range does
  // ("Game.v1.0.to.v1.1.Patch", "Patch.Build.1000.to.Build.1200").
  if (UPDATE_MARKER.test(releaseName)) {
    if (countMatches(releaseName, RANGE_TARGET_ALL) > 0) {
      return highestRangeTarget(releaseName, highestVVersion(releaseName, null));
    }
    if (countMatches(releaseName, V_VERSION_ALL) > 1) return highestVVersion(releaseName, null);
    if (buildNumbers(releaseName).length > 1) return highestBuild(releaseName);
    return null;
  }
  // Otherwise the highest of the versions named, then of the builds.
  return highestVVersion(releaseName, null) ?? highestBuild(releaseName);
}

/**
 * Whether a version after "Update" or "Patch" disagrees with the range a tracker topic lists
 * ("(1.0 - 1.2) (Update 2.0 to 2.1)"). Which of them the patch applies to is then unknown.
 */
function contradictsListedRange(releaseName: string, listing: TrackerListing): boolean {
  return Array.from(releaseName.matchAll(NUMBERED_UPDATE_ALL)).some((match) => {
    const update = parseUpdateVersion(releaseName.slice(match.index + match[0].length));
    if (!update || compareVersions(update.version, listing.version) !== 0) return true;
    return (
      update.baseVersion !== null && compareVersions(update.baseVersion, listing.baseVersion) !== 0
    );
  });
}

function countMatches(text: string, pattern: RegExp): number {
  return Array.from(text.matchAll(pattern)).length;
}

function highestVVersion(text: string, initial: string | null): string | null {
  let best = initial;
  for (const match of text.matchAll(V_VERSION_ALL)) {
    const candidate = `v${match[1]}`;
    if (best === null || (compareVersions(candidate, best) ?? 0) > 0) best = candidate;
  }
  return best;
}

function highestRangeTarget(text: string, initial: string | null): string | null {
  let best = initial;
  for (const match of text.matchAll(RANGE_TARGET_ALL)) {
    const candidate = `v${match[1] ?? match[2]}`;
    if (best === null || (compareVersions(candidate, best) ?? 0) > 0) best = candidate;
  }
  return best;
}

// Builds named in `text`, plus, once a build is named, a bare target after "to"
// ("Build.1000.to.1200").
function buildNumbers(text: string): number[] {
  const builds = Array.from(text.matchAll(BUILD_VERSION_ALL), (match) => Number(match[1]));
  if (builds.length === 0) return builds;
  return builds.concat(Array.from(text.matchAll(BUILD_RANGE_TARGET_ALL), (m) => Number(m[1])));
}

function highestBuild(text: string): string | null {
  const builds = buildNumbers(text);
  return builds.length === 0 ? null : `Build ${Math.max(...builds)}`;
}

/**
 * Parses a version as typed by a user or produced by extractVersionFromReleaseName:
 * "1.2.3", "v1.2.3", "V 1.05", "Build 12345". Anything else returns null.
 */
export function parseVersion(input: string | null | undefined): ParsedVersion | null {
  const trimmed = input?.trim();
  if (!trimmed) return null;
  const build = /^build[\s._-]?(\d+)$/i.exec(trimmed);
  if (build?.[1]) return { kind: "build", parts: [Number(build[1])] };
  const version = /^v?\s?(\d+(?:\.\d+)*)$/i.exec(trimmed);
  if (version?.[1]) return { kind: "version", parts: version[1].split(".").map(Number) };
  return null;
}

// "v5" against "v7.3" is clearly older even though the two schemes can't be fully compared; only
// a differing major number settles it. A large bare number is a date or build id.
function compareByMajor(a: number[], b: number[]): number | null {
  const aIsSingle = a.length === 1;
  const single = aIsSingle ? a : b;
  const multi = aIsSingle ? b : a;
  const major = single[0] ?? 0;
  if (major >= 1000 || major === multi[0]) return null;
  const result = major > (multi[0] ?? 0) ? 1 : -1;
  return aIsSingle ? result : -result;
}

/**
 * Compares two versions: positive when `a` is newer, negative when older, 0 when equal, and
 * null when they can't be compared (unparseable, a build number against a dotted version, or a
 * bare number like "v20231005" against a dotted "v1.2" -- those are different numbering schemes).
 */
export function compareVersions(
  a: string | null | undefined,
  b: string | null | undefined
): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb || pa.kind !== pb.kind) return null;
  if (pa.kind === "version" && (pa.parts.length === 1) !== (pb.parts.length === 1)) {
    return compareByMajor(pa.parts, pb.parts);
  }

  const length = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < length; i++) {
    const diff = (pa.parts[i] ?? 0) - (pb.parts[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Whether a release may hold something newer than the version the user has installed. True
 * unless the release name carries a version that is provably equal to or older than it.
 */
export function isReleasePossiblyNewer(
  releaseName: string,
  installedVersion: string | null | undefined
): boolean {
  const installed = parseVersion(installedVersion);
  if (!installed) return true;
  const releaseVersion = extractVersionFromReleaseName(releaseName);
  if (!releaseVersion) return !isQualifiedReleaseBehind(releaseName, installed);
  const cmp = compareVersions(releaseVersion, installedVersion);
  return cmp === null || cmp > 0;
}

/**
 * Whether a release with a qualified version ("v7.10.Hotfix.2", "v2.0.RC1") is provably older
 * than the installed version, though its version can't be read (extractVersionFromReleaseName
 * stays null for it, so nothing is ever grabbed on this basis).
 *
 * Whatever the qualifier means, the release sits next to the number it is built on: a
 * pre-release before it, a hotfix after it. A hotfix of 7.10 may be numbered 7.10.1 or even
 * 7.11, but not 8.0, so only the parts above the base's last one are compared: an installed
 * v9.00 is past "v7.10 hotfix 2", an installed v7.11 is not known to be. A single-part base
 * ("v5 hotfix") is compared by itself.
 */
function isQualifiedReleaseBehind(releaseName: string, installed: ParsedVersion): boolean {
  if (installed.kind !== "version") return false;
  const name = joinSpacedVersions(releaseName);
  const match = QUALIFIED_BASE.exec(name);
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!match || !raw) return false;
  // An update or patch after the qualified version doesn't say where it leads ("Game.v1.2.
  // Hotfix.Update"), as for an unqualified one. A range or another version after it may lead
  // past the installed one ("Game.v1.0.Beta.to.v2.1").
  const rest = name.slice(match.index + match[0].length);
  if (
    UPDATE_MARKER.test(rest) ||
    countMatches(rest, RANGE_TARGET_ALL) > 0 ||
    countMatches(rest, V_VERSION_ALL) > 0
  ) {
    return false;
  }
  const base = raw.split(/[._ ]/).map(Number);
  // A large single number is a date or build id, not a major version (see compareByMajor).
  if ((base[0] ?? 0) >= 1000 || (installed.parts[0] ?? 0) >= 1000) return false;
  const depth = Math.max(1, base.length - 1);
  for (let i = 0; i < depth; i++) {
    const diff = (installed.parts[i] ?? 0) - (base[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/**
 * Whether detection may write a game's installed version: not when the user typed it, nor when
 * a version is set with no source recorded (a value that predates source tracking was typed).
 */
export function canAutoWriteVersion(game: {
  installedVersion?: string | null;
  installedVersionSource?: string | null;
}): boolean {
  if (game.installedVersionSource === "manual") return false;
  if (!game.installedVersionSource) return !game.installedVersion?.trim();
  return true;
}

// The categorizer files edition names ("Deluxe", "GOTY", "Complete") under DLC because those
// releases bundle DLC, but they are full games and their version is the base game's. Only these
// words mark a release that is DLC alone, once bundle mentions ("incl.DLC", "+ all DLCs") are
// set aside.
const DLC_ONLY = /\b(?:dlc|downloadable content|expansion|season pass)\b/i;
const BUNDLED_DLC = /(?:\bincl(?:uding)?|\bwith|\+)[\s._-]*(?:all[\s._-]*)?dlcs?\b/gi;

/**
 * The category to store with a download grabbed from search results: the categorizer's (title,
 * or AI classification when more confident), except that a title filed under DLC only for its
 * edition words ("Complete.Edition", "GOTY.incl.DLC") is the full game.
 */
export function inferReleaseCategory(
  downloadTitle: string,
  aiReleaseType?: ReleaseType | null,
  aiReleaseTypeConfidence?: number | null
): DownloadCategory {
  // The categorizer matches words, some multiword ("season pass"), which release separators
  // hide ("Game_DLC_v5.0", "Game.Season.Pass.v5.0"); a spaced title is tried when the raw one
  // reads as the full game, so markers spelled with a separator ("Add-On") still match.
  const spaced = downloadTitle.replace(/[._-]+/g, " ");
  const title = categorizeDownload(downloadTitle).category === "main" ? spaced : downloadTitle;
  const byTitle = categorizeDownload(title);
  const result = categorizeDownload(title, aiReleaseType, aiReleaseTypeConfidence);
  const titleDecided =
    result.category === byTitle.category && result.confidence === byTitle.confidence;
  if (
    titleDecided &&
    result.category === "dlc" &&
    !DLC_ONLY.test(spaced.replace(BUNDLED_DLC, ""))
  ) {
    return "main";
  }
  return result.category;
}

/**
 * Whether a download's version is the base game's: true for the full game (editions included)
 * and updates, false for DLC, packs and extras. `category` is the one stored with the download
 * (picked by the user, or inferred when it was grabbed); without it, the title decides.
 */
export function carriesBaseGameVersion(
  downloadTitle: string,
  category: string | null | undefined
): boolean {
  const effective = category || inferReleaseCategory(downloadTitle);
  return effective === "main" || effective === "update";
}
