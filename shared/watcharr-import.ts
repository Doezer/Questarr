/**
 * Reads a Watcharr export (`watcharr-export.json`, the user's whole watched list) and keeps the
 * games. The export format is not documented, so every field is read defensively: an entry that
 * cannot be understood is skipped rather than failing the whole file.
 */
import type { GameStatus } from "./schema.js";

export type WatcharrStatus = "PLANNED" | "WATCHING" | "FINISHED" | "HOLD" | "DROPPED";

export interface WatcharrGameEntry {
  title: string;
  igdbId?: number | undefined;
  /** Questarr status the Watcharr status maps to. */
  status: GameStatus;
  /** Rating on Questarr's 0.5-10 scale, when Watcharr has one. */
  rating?: number | undefined;
}

export const WATCHARR_STATUS_MAP: Record<WatcharrStatus, GameStatus> = {
  PLANNED: "wanted",
  WATCHING: "playing",
  FINISHED: "completed",
  HOLD: "shelved",
  DROPPED: "shelved",
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const positiveInt = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
};

/** Game object of an entry: Watcharr nests it as `game`, `content` or `media` depending on version. */
function gameObject(entry: Record<string, unknown>): Record<string, unknown> | undefined {
  for (const key of ["game", "content", "media"]) {
    const candidate = entry[key];
    if (!isRecord(candidate)) continue;
    const type = candidate.type ?? candidate.contentType;
    if (type === undefined || String(type).toLowerCase().includes("game")) return candidate;
  }
  return undefined;
}

function normalizeRating(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return undefined;
  const rounded = Math.round(Math.min(raw, 10) * 2) / 2;
  return rounded >= 0.5 ? rounded : undefined;
}

export interface WatcharrParseResult {
  games: WatcharrGameEntry[];
  /** Entries that were not games (movies, shows, books). */
  skipped: number;
}

export function parseWatcharrExport(raw: unknown): WatcharrParseResult {
  if (!Array.isArray(raw)) throw new Error("Not a Watcharr export: expected a list of entries");
  const games: WatcharrGameEntry[] = [];
  let skipped = 0;
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const game = gameObject(entry);
    const title = game && [game.title, game.name].find((t) => typeof t === "string" && t.trim());
    if (!game || typeof title !== "string") {
      skipped += 1;
      continue;
    }
    const statusKey = String(entry.status ?? "").toUpperCase() as WatcharrStatus;
    games.push({
      title: title.trim().slice(0, 500),
      igdbId: positiveInt(game.igdbId ?? game.igdb_id ?? game.igdb),
      status: WATCHARR_STATUS_MAP[statusKey] ?? "owned",
      rating: normalizeRating(entry.rating),
    });
  }
  return { games, skipped };
}
