/** The text fields of a parsed feed item that may carry a magnet link. */
export function itemContentText(item: Record<string, unknown>): string {
  return ["content:encoded", "content", "summary", "description", "contentSnippet"]
    .map((key) => item[key])
    .filter((value): value is string => typeof value === "string")
    .join("\n");
}

// A magnet URI ends at whitespace, a quote or the end of the tag that holds it.
const MAGNET_PATTERN = /magnet:\?xt=urn:bt(?:ih|mh):[^\s"'<>]+/i;
const MAX_MAGNET_LENGTH = 2000;

/**
 * The first magnet link of a feed item's content (HTML entities decoded: feeds write `&` as
 * `&#038;`). Null when it has none.
 */
export function extractMagnetLink(item: Record<string, unknown>): string | null {
  const text = itemContentText(item);
  const match = MAGNET_PATTERN.exec(text);
  if (!match) return null;
  const magnet = match[0].replaceAll(/&(?:#0*38|amp);/gi, "&");
  return magnet.length <= MAX_MAGNET_LENGTH ? magnet : null;
}
