import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { type Game, type InsertGame } from "@shared/schema";
import type { z } from "zod";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Formats bytes to a human-readable string (e.g., "1.5 GB")
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Number.parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

/**
 * Creates a type-safe wrapper for zodResolver to work with drizzle-zod 0.8.x schemas.
 *
 * drizzle-zod 0.8.x uses zod/v4 types internally, which are not directly compatible
 * with the standard zod types expected by @hookform/resolvers. This helper provides
 * the necessary type assertion while maintaining type safety for the output type.
 *
 * @param schema - A drizzle-zod schema or any zod-compatible schema
 * @returns The schema cast to a standard zod type for use with zodResolver
 */
export function asZodType<T>(schema: unknown): z.ZodType<T, T> {
  return schema as z.ZodType<T, T>;
}

/**
 * Checks if a game ID is a temporary ID from IGDB discovery results.
 * Temporary IDs are prefixed with 'igdb-' followed by numeric digits.
 */
export function isDiscoveryId(id: string | number | null | undefined): boolean {
  if (typeof id !== "string") return false;
  return id.startsWith("igdb-");
}

/**
 * Maps a Game object to an InsertGame object by filtering out fields
 * that should not be sent to the POST /api/games endpoint.
 *
 * Removes:
 * - id: Generated server-side
 * - isReleased: Client-only field for Discovery games
 * - inCollection: Client-only field for search results
 * - releaseYear: Client-only field for Discovery games
 * - addedAt: Generated server-side
 * - completedAt: Generated server-side
 */
export function mapGameToInsertGame(game: Game): InsertGame {
  // Pick only the fields that are part of InsertGame schema
  return {
    igdbId: game.igdbId,
    title: game.title,
    summary: game.summary,
    coverUrl: game.coverUrl,
    releaseDate: game.releaseDate || null,
    rating: game.rating,
    platforms: game.platforms,
    targetPlatformId: game.targetPlatformId,
    targetPlatformName: game.targetPlatformName,
    genres: game.genres,
    themes: game.themes,
    gameModes: game.gameModes,
    ageRatings: game.ageRatings,
    screenshots: game.screenshots,
    videos: game.videos,
    igdbWebsites: game.igdbWebsites,
    aggregatedRating: game.aggregatedRating,
    source: game.source,
    status: game.status,
    hidden: game.hidden || false,
    isAdultContent: game.isAdultContent || false,
    isAgeRestricted: game.isAgeRestricted || false,
    earlyAccess: game.earlyAccess || false,
  };
}

export type EnabledPriorityNamed = {
  enabled: boolean;
  priority: number;
  name: string;
};

/**
 * Comparator for objects with enabled, priority, and name fields.
 *
 * Sorts items in the following order:
 * - Enabled items first (enabled: true before enabled: false)
 * - Then by priority in ascending order (lower numbers first)
 * - Then by name in alphabetical order (case-insensitive)
 *
 * @typeParam T - An object type that includes enabled, priority, and name fields.
 * @param a - The first value to compare.
 * @param b - The second value to compare.
 * @returns A negative number if a should come before b, a positive number if a should come after b, or 0 if they are considered equal.
 */
export function compareEnabledPriorityName<T extends EnabledPriorityNamed>(a: T, b: T): number {
  if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;

  const priorityDiff = a.priority - b.priority;
  if (priorityDiff !== 0) return priorityDiff;

  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

/**
 * Ensures a URL is using HTTP or HTTPS protocols to prevent XSS attacks (e.g. via javascript: protocol).
 * Returns the original URL if safe, otherwise returns "#".
 */
export function safeUrl(url: string, fallback = "#"): string {
  try {
    const origin =
      globalThis.window === undefined ? "http://localhost" : globalThis.window.location.origin;
    const parsedUrl = new URL(url, origin);
    if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
      return url;
    }
  } catch {
    // Ignore invalid URLs
  }
  return fallback;
}

/**
 * Copies text to the clipboard, falling back to the legacy `document.execCommand("copy")`
 * approach when the async Clipboard API is unavailable (e.g. non-secure/plain-HTTP contexts,
 * where `navigator.clipboard` is `undefined`).
 *
 * Resolves `true` on success, `false` if every copy method failed or is unsupported.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy fallback below.
    }
  }

  if (typeof document === "undefined") return false;

  const textarea = document.createElement("textarea");
  textarea.value = text;
  // Keep the textarea out of view and out of the tab/scroll flow.
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();

  let succeeded: boolean;
  try {
    succeeded = document.execCommand("copy");
  } catch {
    succeeded = false;
  } finally {
    document.body.removeChild(textarea);
  }

  return succeeded;
}

/**
 * Parses an ISO release date string into a display year and an optional full date.
 * IGDB represents year-only known dates as YYYY-12-31; fullDate is null in that case.
 * fullDate is formatted as dd/mm/yyyy using UTC to avoid timezone shifts.
 */
export function parseReleaseDate(isoDate: string | null | undefined): {
  year: string;
  fullDate: string | null;
} {
  if (!isoDate) return { year: "TBA", fullDate: null };
  const year = isoDate.slice(0, 4);
  if (isoDate.endsWith("-12-31")) return { year, fullDate: null };
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return { year, fullDate: null };
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  return { year, fullDate: `${dd}/${mm}/${date.getUTCFullYear()}` };
}
