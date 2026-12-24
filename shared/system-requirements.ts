/**
 * Parsing of Steam's `pc_requirements` into structured system requirements.
 *
 * Steam returns each requirement set as free-text HTML (a `<ul>` of "Label: value" items, or
 * `<br>`-separated lines). Nothing is guaranteed to be present or well formed, so every field is
 * nullable and the raw text of the hardware lines is kept for display and later matching.
 */

export interface RequirementSet {
  os: string | null;
  cpu: string | null;
  gpu: string | null;
  ramMb: number | null;
  /** Dedicated video memory, only when the text states it explicitly. */
  vramMb: number | null;
  diskMb: number | null;
  notes: string | null;
}

/** Raised when fetching or parsing changes, so that stored requirements are read again. */
export const REQUIREMENTS_VERSION = 2;

export interface SystemRequirements {
  /** The Steam app the requirements were fetched for; a game relinked to another app is stale. */
  steamAppId: number;
  minimum: RequirementSet | null;
  recommended: RequirementSet | null;
  source: "steam";
  version?: number;
}

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
  "&reg;": "",
  "&trade;": "",
};

/** Remove one pass of "<...>" tags in a single linear scan (an unclosed "<" stays as text). */
function stripTagsOnce(html: string): string {
  let out = "";
  let pos = 0;
  while (pos < html.length) {
    const open = html.indexOf("<", pos);
    if (open === -1) break;
    const close = html.indexOf(">", open + 1);
    if (close === -1) break;
    out += html.slice(pos, open);
    pos = close + 1;
  }
  return out + html.slice(pos);
}

/** Remove tags repeatedly, so nested fragments such as "<<b>script>" cannot survive one pass. */
function stripTags(html: string): string {
  let current = html;
  for (;;) {
    const next = stripTagsOnce(current);
    if (next === current) return current;
    current = next;
  }
}

/** Turn a Steam requirements HTML fragment into plain text lines. */
export function requirementsHtmlToLines(html: string): string[] {
  const withBreaks = html.replace(/<\/li>|<br\s*\/?>|<\/p>/gi, "\n");
  // Entities are decoded after the tags are gone, so an encoded "&lt;" stays plain text.
  const text = stripTags(withBreaks).replace(
    /&(?:amp|lt|gt|quot|#39|nbsp|reg|trade);/g,
    (entity) => HTML_ENTITIES[entity] ?? ""
  );
  return text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
}

const UNIT_TO_MB: Record<string, number> = { kb: 1 / 1024, mb: 1, gb: 1024, tb: 1024 * 1024 };

/** First "<number> <unit>" amount found in a text, in megabytes. */
export function parseSizeMb(text: string): number | null {
  // The number may not start inside a longer numeric token, so "1,000,000" is read whole.
  const match = /(?<![\d.,])(\d+(?:[.,]\d+)*)\s*(?:ssd\s+)?([tgmk]b)\b/i.exec(text);
  if (!match?.[1] || !match[2]) return null;
  // "1,500" and "1,000,000" use thousands separators; "1,5" is a decimal comma.
  const grouped = /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(match[1]);
  // Anything else with several separators ("1.234.567") is not a number we can read.
  if (!grouped && !/^\d+(?:[.,]\d+)?$/.test(match[1])) return null;
  const digits = grouped ? match[1].replaceAll(",", "") : match[1].replace(",", ".");
  const amount = Number.parseFloat(digits);
  const factor = UNIT_TO_MB[match[2].toLowerCase()];
  if (!Number.isFinite(amount) || factor === undefined) return null;
  return Math.round(amount * factor);
}

/** Dedicated memory mentioned next to a graphics card ("8 GB VRAM", "with 4GB of video memory"). */
export function parseVramMb(text: string): number | null {
  for (const match of text.matchAll(/(?<![\d.,])(\d+(?:[.,]\d+)*)\s*([gm]b)\+?/gi)) {
    const rest = text.slice(match.index + match[0].length);
    if (/^\s*(?:of\s+)?(?:dedicated\s+)?(?:vram|video\s+memory)/i.test(rest)) {
      return parseSizeMb(`${match[1]} ${match[2]}`);
    }
  }
  return null;
}

/** The amount after its label, as notes often write it: "VRAM 6 GB". */
function parseNotedVramMb(notes: string): number | null {
  for (const match of notes.matchAll(/\bvram\b[\s:]*(\d+(?:[.,]\d+)?)\s*([gm]b)\b/gi)) {
    // Shared memory is not the card's own, which is what vramMb holds.
    if (/shared\s*$/i.test(notes.slice(0, match.index))) continue;
    return parseSizeMb(`${match[1]} ${match[2]}`);
  }
  return null;
}

function emptySet(): RequirementSet {
  return { os: null, cpu: null, gpu: null, ramMb: null, vramMb: null, diskMb: null, notes: null };
}

function labelKind(label: string): keyof RequirementSet | "ignored" {
  const key = label.toLowerCase().replace(/[*()]/g, "").trim();
  if (key === "os" || key.startsWith("os ") || key === "operating system") return "os";
  if (key.startsWith("processor") || key === "cpu") return "cpu";
  if (key.startsWith("graphics memory") || key === "vram" || key.startsWith("video memory")) {
    return "vramMb";
  }
  if (key.startsWith("graphics") || key === "gpu" || key === "video card") return "gpu";
  if (key.startsWith("memory") || key === "ram") return "ramMb";
  if (
    key.startsWith("storage") ||
    key.startsWith("hard drive") ||
    key.startsWith("hard disk") ||
    key.startsWith("disk")
  ) {
    return "diskMb";
  }
  if (key.startsWith("additional notes") || key === "notes") return "notes";
  return "ignored";
}

/** Parse one requirement set (minimum or recommended). Returns null when nothing usable is in it. */
export function parseRequirementSet(html: string | undefined | null): RequirementSet | null {
  if (!html || typeof html !== "string") return null;
  const set = emptySet();
  let found = false;
  for (const line of requirementsHtmlToLines(html)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const kind = labelKind(line.slice(0, colon));
    const value = line.slice(colon + 1).trim();
    if (kind === "ignored" || value.length === 0) continue;
    if (kind === "ramMb" || kind === "diskMb" || kind === "vramMb") {
      const size = parseSizeMb(value);
      if (size === null) continue;
      set[kind] = size;
    } else if (kind === "gpu") {
      // Only the first graphics line names the card; "Graphics Memory" lines are VRAM, handled above.
      set.gpu ??= value;
      set.vramMb = parseVramMb(value) ?? set.vramMb;
    } else {
      set[kind] = value;
    }
    found = true;
  }
  set.vramMb ??= set.notes === null ? null : parseNotedVramMb(set.notes);
  return found ? set : null;
}

/**
 * Build structured requirements from the `pc_requirements` value of Steam's appdetails answer.
 * Steam sends an empty array instead of an object when a game lists none.
 */
export function parseSteamPcRequirements(value: unknown, steamAppId: number): SystemRequirements {
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as { minimum?: unknown; recommended?: unknown })
      : {};
  return {
    steamAppId,
    minimum: parseRequirementSet(typeof record.minimum === "string" ? record.minimum : null),
    recommended: parseRequirementSet(
      typeof record.recommended === "string" ? record.recommended : null
    ),
    source: "steam",
    version: REQUIREMENTS_VERSION,
  };
}
