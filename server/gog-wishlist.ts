import { safeFetch } from "./ssrf.js";

/** A GOG username as the site allows it: letters, digits and a few separators. */
const GOG_USERNAME = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_PAGES = 20;

export class GogWishlistError extends Error {
  constructor(
    message: string,
    readonly code: "invalid_username" | "not_found" | "unavailable" | "unreadable"
  ) {
    super(message);
    this.name = "GogWishlistError";
  }
}

export function isValidGogUsername(username: string): boolean {
  return GOG_USERNAME.test(username);
}

type GogWishlistPage = { totalPages: number; titles: string[] };

/**
 * Returns the index just past the object starting at `start`, found by balancing braces outside
 * of string literals, or -1 when the object never closes.
 */
function findJsonObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

function extractGameTitles(products: readonly unknown[]): string[] {
  const titles: string[] = [];
  for (const product of products) {
    if (typeof product !== "object" || product === null) {
      throw new GogWishlistError("GOG wishlist has an invalid product", "unreadable");
    }
    const { title, isGame } = product as { title?: unknown; isGame?: unknown };
    if (typeof title === "string" && title.trim() && isGame !== false) titles.push(title.trim());
  }
  return titles;
}

/**
 * The public wishlist page (gog.com/u/<name>/wishlist) embeds its first page of products as a
 * `gogData = {...}` JSON literal. There is no documented API, so this reads that literal and fails
 * with "unreadable" when the page no longer has it, rather than guessing.
 */
export function parseGogWishlistPage(html: string): GogWishlistPage {
  const marker = "gogData = ";
  const start = html.indexOf(marker);
  if (start === -1) throw new GogWishlistError("GOG wishlist page has no data", "unreadable");
  const jsonStart = start + marker.length;
  const end = findJsonObjectEnd(html, jsonStart);
  if (end === -1) throw new GogWishlistError("GOG wishlist data is truncated", "unreadable");
  let data: { products?: unknown; totalPages?: unknown };
  try {
    data = JSON.parse(html.slice(jsonStart, end));
  } catch {
    throw new GogWishlistError("GOG wishlist data is not valid JSON", "unreadable");
  }
  if (!Array.isArray(data.products)) {
    throw new GogWishlistError("GOG wishlist data has no product list", "unreadable");
  }
  const titles = extractGameTitles(data.products as unknown[]);
  const totalPages = typeof data.totalPages === "number" ? data.totalPages : 1;
  return { totalPages, titles };
}

/** Titles on a user's public GOG wishlist; empty when it is empty or not public. */
export async function fetchGogWishlist(username: string): Promise<string[]> {
  if (!isValidGogUsername(username)) {
    throw new GogWishlistError("Invalid GOG username", "invalid_username");
  }
  const titles: string[] = [];
  let totalPages = 1;
  for (let page = 1; page <= Math.min(totalPages, MAX_PAGES); page++) {
    const url = `https://www.gog.com/u/${encodeURIComponent(username)}/wishlist?page=${page}`;
    let response: Response;
    try {
      response = await safeFetch(url, { requireHttps: true, headers: { "Accept-Language": "en" } });
    } catch {
      throw new GogWishlistError("Could not reach GOG", "unavailable");
    }
    if (response.status === 404) throw new GogWishlistError("GOG user not found", "not_found");
    if (!response.ok) throw new GogWishlistError(`GOG answered ${response.status}`, "unavailable");
    let html: string;
    try {
      html = await response.text();
    } catch {
      throw new GogWishlistError("Could not read the GOG response", "unavailable");
    }
    const parsed = parseGogWishlistPage(html);
    totalPages = parsed.totalPages;
    titles.push(...parsed.titles);
  }
  return [...new Set(titles)];
}
