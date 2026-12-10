/** Most links one direct-download job may hold (a big repack is rarely over 100 parts). */
export const DDL_MAX_LINKS = 500;

/** The item fields a direct-download feed is scanned for hoster links when none is chosen. */
export const HOSTER_TEXT_FIELDS = [
  "content:encoded",
  "content",
  "summary",
  "description",
  "contentSnippet",
] as const;

// Square brackets end a match so BBCode ([url=LINK]label[/url]) never leaks into a link.
const URL_PATTERN = /https?:\/\/[^\s<>"'`[\]]+/gi;
// Punctuation that ends a sentence or closes a bracket around a pasted link, not part of it.
const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", ")", "]", "}", ">"]);

/** Linear-time trim (a `+$` regex backtracks quadratically on long runs of punctuation). */
function trimTrailingPunctuation(value: string): string {
  let end = value.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(value.charAt(end - 1))) end--;
  return value.slice(0, end);
}

/**
 * Pulls every http(s) link out of pasted text (one per line, a forum post, BBCode, HTML...),
 * removes trailing punctuation and duplicates, and keeps the order of first appearance.
 */
export function extractHosterLinks(text: string): string[] {
  const seen = new Set<string>();
  const links: string[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const candidate = trimTrailingPunctuation(match[0]).replace(/&amp;/g, "&");
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    const key = url.href;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(candidate);
  }
  return links;
}

/** A sanitized local file name for an unrestricted link (no path separators, never empty). */
export function safeDdlFileName(name: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : fallback;
}
