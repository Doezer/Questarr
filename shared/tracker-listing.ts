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
}

const YEAR_AND_GENRE = /\((?:19|20)\d\d,[^()]*\)/;
const BRACKETED = /\(([^()]*)\)/g;
// The version leads its group ("(1.2.3 + 2 DLC)") and needs a dot, or the word "build".
const LISTED_VERSION = /^\s*v?\s?(\d+(?:\.\d+)+)(?![\w.])/i;
const LISTED_BUILD = /^\s*build[\s._-]?(\d+)(?![\w.])/i;

function listedVersion(text: string): string | null {
  for (const match of text.matchAll(BRACKETED)) {
    const group = match[1] ?? "";
    const version = LISTED_VERSION.exec(group)?.[1];
    if (version) return `v${version}`;
    const build = LISTED_BUILD.exec(group)?.[1];
    if (build) return `Build ${build}`;
  }
  return null;
}

/** Reads a tracker topic title, or returns null when the name is not in that format. */
export function parseTrackerListing(name: string): TrackerListing | null {
  const details = YEAR_AND_GENRE.exec(name);
  if (!details) return null;

  let head = name.slice(0, details.index).trim();
  if (!head.includes("[")) return null;
  while (head.startsWith("[")) {
    const close = head.indexOf("]");
    if (close === -1) return null;
    head = head.slice(close + 1).trimStart();
  }
  const nextTag = head.indexOf("[");
  const titles = (nextTag === -1 ? head : head.slice(0, nextTag))
    .split(" / ")
    .map((title) => title.trim())
    .filter(Boolean);
  if (titles.length === 0) return null;

  return { titles, version: listedVersion(name.slice(details.index + details[0].length)) };
}
