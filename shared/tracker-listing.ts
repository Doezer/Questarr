import { joinSpacedVersions } from "./spaced-version.js";

/**
 * Topic titles of trackers such as RuTracker, which describe a release in brackets instead of
 * dot-separated tags:
 *
 *   [DL] Game / Second Title [P] [RUS + ENG + 9 / ENG] (2026, Adventure) (1.1.0071) [Portable]
 *
 * The "(year, genre)" group next to square-bracket tags is what tells this format apart from
 * scene and repack names.
 */
export interface TrackerListing {
  /** The game's names: the topic title lists translations separated by " / ". */
  titles: string[];
  /** Version in display form ("v1.1.0071" or "Build 12345"), or null when none is given. */
  version: string | null;
  /** Where the range starts ("v1.0" in "(1.0 - 1.2)"), or null when no range is given. */
  baseVersion: string | null;
  /** Everything around the titles: the tags and the groups after the genre. */
  tags: string;
}

const YEAR_AND_GENRE = /\((?:19|20)\d\d,[^()]*\)/;
const BRACKETED = /\(([^()]*)\)/g;
// A number that is a size ("4.2 GB", "4.2.GB") rather than a version.
export const NOT_A_SIZE = String.raw`(?![\s._-]*(?:[kmgt]i?b|[кмгт]б)(?![a-zа-я]))`;
// Without a "v" a version needs a dot.
const VERSION = String.raw`(?:v\s?(\d+(?:\.\d+)*)|(\d+(?:\.\d+)+))(?![\w.])${NOT_A_SIZE}`;
const RANGE = String.raw`\s*(?:to|[-–]>?|→)\s*`;
// The version leads its group ("(1.2.3 + 2 DLC)"); a range ("(v1.0 to v1.2)") leads to its far end.
const LISTED_VERSION = new RegExp(String.raw`^\s*${VERSION}(?:${RANGE}${VERSION})?`, "i");
const LISTED_BUILD = new RegExp(
  String.raw`^\s*build[\s._-]?(\d+)(?![\w.])${NOT_A_SIZE}(?:${RANGE}(?:build[\s._-]?)?(\d+)(?![\w.])${NOT_A_SIZE})?`,
  "i"
);
// After "Update" or "Patch" dots and underscores separate words too ("Update.v1.0.to.v1.2"). The
// last group is a further end ("1.0 to 1.2 to 2.0"), which leaves the target unknown. Only a bare
// number can be a size: in "v1.2.GB" or "Build.1200.GB" the "GB" is another tag.
const UPDATE_NUMBER_END = String.raw`(?![a-z0-9]|\.\d)`;
const UPDATE_NUMBER = String.raw`(?:v\s?(\d+(?:\.\d+)*)|(\d+(?:\.\d+)+)(?!\d|\.\d)${NOT_A_SIZE})${UPDATE_NUMBER_END}`;
const UPDATE_RANGE = String.raw`[\s._]*(?:to|[-–]>?|→)[\s._]*`;
const UPDATE_VERSION_END = `${UPDATE_RANGE}${UPDATE_NUMBER}`;
const UPDATE_BUILD_END = String.raw`${UPDATE_RANGE}(?:build[\s._-]?|(?=\d+(?!\d)${NOT_A_SIZE}))(\d+)${UPDATE_NUMBER_END}`;
const UPDATE_VERSIONS = new RegExp(
  `^${UPDATE_NUMBER}(?:${UPDATE_VERSION_END})?(${UPDATE_VERSION_END})?`,
  "i"
);
const UPDATE_BUILDS = new RegExp(
  String.raw`^build[\s._-]?(\d+)${UPDATE_NUMBER_END}(?:${UPDATE_BUILD_END})?(${UPDATE_BUILD_END})?`,
  "i"
);
// "Hades [II]", "Dishonored [2]": a sequel number in brackets is part of the title, not a tag.
const SEQUEL_MARKER = /\s*\[(\d{1,2}|(?!i\])[ivx]+)\]/gi;
const UNCLOSED_BRACKET = /\[[^\]]*$/;

type ListedVersion = Pick<TrackerListing, "version" | "baseVersion">;

/** Reads the version, build or range that `text` starts with, or returns null. */
function parseLeadingVersion(text: string, versions: RegExp, builds: RegExp): ListedVersion | null {
  const version = versions.exec(text);
  if (version) {
    if (version[5]) return null;
    const first = `v${version[1] ?? version[2]}`;
    const target = version[3] ?? version[4];
    return target
      ? { version: `v${target}`, baseVersion: first }
      : { version: first, baseVersion: null };
  }
  const build = builds.exec(text);
  if (build) {
    if (build[3]) return null;
    const first = `Build ${build[1]}`;
    return build[2]
      ? { version: `Build ${build[2]}`, baseVersion: first }
      : { version: first, baseVersion: null };
  }
  return null;
}

/** Reads what follows "Update" or "Patch"; null when it names no version or more than two. */
export function parseUpdateVersion(text: string): ListedVersion | null {
  return parseLeadingVersion(text, UPDATE_VERSIONS, UPDATE_BUILDS);
}

function listedVersion(text: string): ListedVersion {
  for (const match of joinSpacedVersions(text).matchAll(BRACKETED)) {
    const listed = parseLeadingVersion(match[1] ?? "", LISTED_VERSION, LISTED_BUILD);
    if (listed) return listed;
  }
  return { version: null, baseVersion: null };
}

/** Reads a tracker topic title, or returns null when the name is not in that format. */
export function parseTrackerListing(name: string): TrackerListing | null {
  const details = YEAR_AND_GENRE.exec(name);
  if (!details) return null;

  let head = name.slice(0, details.index).trim();
  if (!head.includes("[")) return null;
  let leadingTags = "";
  while (head.startsWith("[")) {
    const close = head.indexOf("]");
    if (close === -1) return null;
    leadingTags += head.slice(0, close + 1);
    head = head.slice(close + 1).trimStart();
  }
  if (UNCLOSED_BRACKET.test(head)) return null;
  head = head.replace(SEQUEL_MARKER, " $1");
  const nextTag = head.indexOf("[");
  const titles = (nextTag === -1 ? head : head.slice(0, nextTag))
    .split(" / ")
    .map((title) => title.trim())
    .filter(Boolean);
  if (titles.length === 0) return null;

  const trailingTags = nextTag === -1 ? "" : head.slice(nextTag);
  const rest = name.slice(details.index + details[0].length);
  return { titles, ...listedVersion(rest), tags: `${leadingTags} ${trailingTags} ${rest}` };
}
