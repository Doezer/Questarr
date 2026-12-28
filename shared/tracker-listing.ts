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
// A number that is a size ("4.2 GB") rather than a version.
const NOT_A_SIZE = String.raw`(?![\s_-]*(?:[kmgt]i?b|[кмгт]б)(?![a-zа-я]))`;
// Without a "v" a version needs a dot.
const VERSION = String.raw`(?:v\s?(\d+(?:\.\d+)*)|(\d+(?:\.\d+)+))(?![\w.])${NOT_A_SIZE}`;
const RANGE = String.raw`\s*(?:to|[-–]>?|→)\s*`;
// The version leads its group ("(1.2.3 + 2 DLC)"); a range ("(v1.0 to v1.2)") leads to its far end.
const LISTED_VERSION = new RegExp(String.raw`^\s*${VERSION}(?:${RANGE}${VERSION})?`, "i");
const LISTED_BUILD = new RegExp(
  String.raw`^\s*build[\s._-]?(\d+)(?![\w.])${NOT_A_SIZE}(?:${RANGE}(?:build[\s._-]?)?(\d+)(?![\w.])${NOT_A_SIZE})?`,
  "i"
);
// "Hades [II]", "Dishonored [2]": a sequel number in brackets is part of the title, not a tag.
const SEQUEL_MARKER = /\s*\[(\d{1,2}|(?!i\])[ivx]+)\]/gi;
const UNCLOSED_BRACKET = /\[[^\]]*$/;

type ListedVersion = Pick<TrackerListing, "version" | "baseVersion">;

/** Reads the version, build or range that `text` starts with, or returns null. */
export function parseLeadingVersion(text: string): ListedVersion | null {
  const version = LISTED_VERSION.exec(text);
  if (version) {
    const first = `v${version[1] ?? version[2]}`;
    const target = version[3] ?? version[4];
    return target
      ? { version: `v${target}`, baseVersion: first }
      : { version: first, baseVersion: null };
  }
  const build = LISTED_BUILD.exec(text);
  if (build) {
    const first = `Build ${build[1]}`;
    return build[2]
      ? { version: `Build ${build[2]}`, baseVersion: first }
      : { version: first, baseVersion: null };
  }
  return null;
}

function listedVersion(text: string): ListedVersion {
  for (const match of joinSpacedVersions(text).matchAll(BRACKETED)) {
    const listed = parseLeadingVersion(match[1] ?? "");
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
