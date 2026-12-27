/**
 * Reads a Grouvee library export (the CSV from the profile's export page) and keeps the games.
 * The format is not documented by Grouvee; it is taken from public parsers of the same export
 * (Ryot's importer, connorshea's Grouvee-to-vglist script, purarue/grouvee_export): columns `id`,
 * `name`, `dates`, `shelves`, `statuses`, `review`, `rating`, `platforms`, `giantbomb_id`, where
 * `shelves` is a JSON object keyed by shelf name and `rating` is 1-5. There is no IGDB id column.
 * Columns are found by name (case-insensitive) and every cell is read defensively: a row that
 * cannot be understood is skipped, but a file without the Grouvee columns is rejected whole.
 * The result has the same shape as other list imports, so the server side is shared with them.
 */
import type { GameStatus } from "./schema.js";

export interface GrouveeGameEntry {
  title: string;
  igdbId?: number | undefined;
  /** Questarr status the Grouvee shelves map to. */
  status: GameStatus;
  /** Rating on Questarr's 0.5-10 scale (Grouvee rates 1-5 stars). */
  rating?: number | undefined;
}

export interface GrouveeParseResult {
  games: GrouveeGameEntry[];
  /** Rows without a usable title. */
  skipped: number;
}

/** Shelf name (lower case) to status. Grouvee's default shelves are Played, Playing, Backlog, Wish List. */
const SHELF_STATUS: Array<[RegExp, GameStatus]> = [
  [/^playing$|^currently playing$|^in progress$/, "playing"],
  [/^played$|^completed$|^finished$|^beaten$/, "completed"],
  [/^dropped$|^abandoned$|^on hold$|^shelved$|^paused$/, "shelved"],
  [/^backlog$|^owned$|^collection$/, "owned"],
  [/^(?:wish list|wishlist|wishlisted)$/, "wanted"],
];

/** A game on several shelves takes the most advanced one. */
const STATUS_PRIORITY: GameStatus[] = ["playing", "completed", "shelved", "owned", "wanted"];

/** RFC 4180 CSV: quoted fields may hold commas, doubled quotes and line breaks (reviews do). */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    // A quote inside an unquoted field (5" Screen) stays literal.
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  // An unclosed quote would swallow every later row into one field without any error.
  if (quoted) throw new Error("Malformed CSV: unterminated quoted field");
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

/** Shelf names of a cell: a JSON object keyed by shelf, a JSON list, or plain comma/semicolon text. */
function shelfNames(cell: string): string[] {
  const trimmed = cell.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.flatMap((item) => {
        if (typeof item === "string") return [item];
        if (item && typeof item === "object") {
          const name = (item as Record<string, unknown>).name;
          return typeof name === "string" ? [name] : [];
        }
        return [];
      });
    }
    if (parsed && typeof parsed === "object") return Object.keys(parsed);
  } catch {
    // Not JSON: fall through to plain text.
  }
  return trimmed.split(/[,;|]/).map((s) => s.trim());
}

/** Status texts of the `statuses` column: a JSON list of `{status, date}` objects. */
function statusNames(cell: string): string[] {
  try {
    const parsed: unknown = JSON.parse(cell.trim());
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      const status =
        item && typeof item === "object" ? (item as Record<string, unknown>).status : item;
      return typeof status === "string" ? [status] : [];
    });
  } catch {
    return [];
  }
}

/** Status a list of shelf or status names maps to, or undefined when none is recognized. */
function recognizedStatus(shelves: string[]): GameStatus | undefined {
  const found = new Set<GameStatus>();
  for (const shelf of shelves) {
    const key = shelf.trim().toLowerCase();
    const hit = SHELF_STATUS.find(([re]) => re.test(key));
    if (hit) found.add(hit[1]);
  }
  return STATUS_PRIORITY.find((s) => found.has(s));
}

/**
 * Shelves decide; the `statuses` history (every status the game ever had) is only a fallback when
 * no shelf is recognized, so an old "Playing" entry never overrides a game now on "Played", and a
 * historical Wish List entry never makes a game "wanted". A custom shelf only: the game is tracked
 * on Grouvee, which says nothing about wanting it.
 */
export function statusFromShelves(shelves: string[], statuses: string[] = []): GameStatus {
  const fromShelves = recognizedStatus(shelves);
  if (fromShelves) return fromShelves;
  // An old Wish List entry in the history is not a current wish: it never makes a game "wanted".
  return recognizedStatus(statuses.filter((s) => recognizedStatus([s]) !== "wanted")) ?? "owned";
}

/** Grouvee rates in whole stars (1-5); Questarr uses 0.5-10. A 0 or blank means unrated. */
export function ratingFromGrouvee(raw: string): number | undefined {
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const scaled = n <= 5 ? n * 2 : n;
  return Math.max(Math.round(Math.min(scaled, 10) * 2) / 2, 0.5);
}

const positiveInt = (v: string | undefined): number | undefined => {
  const n = Number((v ?? "").trim());
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

export function parseGrouveeExport(csv: string): GrouveeParseResult {
  const rows = parseCsvRows(csv);
  const header = rows.shift()?.map((h) => h.trim().toLowerCase()) ?? [];
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const nameCol = col("name", "title", "game");
  const shelvesCol = col("shelves", "shelf");
  // `name` and `shelves` together are what marks a Grouvee export; any other CSV is refused.
  if (nameCol < 0 || shelvesCol < 0) {
    throw new Error("Not a Grouvee export: expected the name and shelves columns");
  }
  const statusesCol = col("statuses");
  const ratingCol = col("rating", "my rating");
  const igdbCol = col("igdb_id", "igdb id", "igdbid");

  const games: GrouveeGameEntry[] = [];
  let skipped = 0;
  for (const row of rows) {
    const title = (row[nameCol] ?? "").trim();
    if (!title) {
      skipped += 1;
      continue;
    }
    games.push({
      title: title.slice(0, 500),
      igdbId: igdbCol >= 0 ? positiveInt(row[igdbCol]) : undefined,
      status: statusFromShelves(
        shelfNames(row[shelvesCol] ?? ""),
        statusesCol >= 0 ? statusNames(row[statusesCol] ?? "") : []
      ),
      rating: ratingCol >= 0 ? ratingFromGrouvee(row[ratingCol] ?? "") : undefined,
    });
  }
  return { games, skipped };
}
