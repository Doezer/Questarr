import { safeFetch } from "./ssrf.js";
import { matchByTitleAndPlatform, squash } from "./achievement-matching.js";

/**
 * GOG achievements, read with the user's own GOG sign-in. GOG has no public achievements API:
 * this uses the same unofficial endpoints as the GOG Galaxy client (documented by the community
 * at https://gogapidocs.readthedocs.io), so GOG can change them without notice. An answer shaped
 * differently than expected is reported as an unreadable answer instead of being guessed at.
 *
 * Sign-in: the user opens GOG's login page, signs in, and pastes the address the browser ends on
 * (it carries a one-time `code`). The code is traded for a refresh token, which is the only thing
 * stored (encrypted). An access token lasts about an hour and is never stored. GOG's token
 * endpoint takes its parameters in the query string, so those requests are never logged; tokens
 * never appear in an error message or in an answer of this server.
 */

const AUTH_BASE = "https://auth.gog.com";
const EMBED_BASE = "https://embed.gog.com";
const GAMEPLAY_BASE = "https://gameplay.gog.com";

/** The client of GOG Galaxy itself; the community docs publish both values. */
const CLIENT_ID = "46899977096215655";
const CLIENT_SECRET = "9d85c43b1482497dbbce61f6e4aa173a433796eeae2ca8c5f6129f2dc4de46d9";
const REDIRECT_URI = "https://embed.gog.com/on_login_success?origin=client";

const MAX_PRODUCT_PAGES = 50;
/** Games read per run: one request each, so a very large library is read over several runs. */
const MAX_ACHIEVEMENT_REQUESTS = 400;

/** Where the user signs in. */
export const GOG_LOGIN_URL =
  `${AUTH_BASE}/auth?client_id=${CLIENT_ID}` +
  `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&layout=client2`;

export class GogAuthError extends Error {
  constructor(
    message = "GOG refused the sign-in. Sign in to GOG again and paste the new address."
  ) {
    super(message);
  }
}

export class GogRequestError extends Error {}

export interface GogTokens {
  accessToken: string;
  refreshToken: string;
  userId: string;
}

export interface GogProfile {
  username: string;
  userId: string;
}

export interface GogProduct {
  id: string;
  title: string;
  /** Not known before the achievements are read; lets the shared matcher rank candidates. */
  unlocked: number;
}

export interface GogAchievementSummary {
  unlocked: number;
  total: number;
  lastUnlockedAt: Date | null;
}

async function request(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await safeFetch(url, { requireHttps: true, redirect: "error", ...init });
  } catch {
    // The error text can carry the request: say only that GOG could not be reached.
    throw new GogRequestError("Could not reach GOG.");
  }
}

async function readJson<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch {
    throw new GogRequestError("GOG sent an unreadable answer.");
  }
}

function failOn(response: Response): never {
  if (response.status === 401 || response.status === 403) throw new GogAuthError();
  if (response.status === 429) {
    throw new GogRequestError("GOG rate limit reached. Try again later.");
  }
  throw new GogRequestError(`GOG answered ${response.status}.`);
}

/** The one-time code in what the user pasted: the whole address, or the bare code. */
export function extractLoginCode(input: string): string | null {
  const text = input.trim();
  const inAddress = /[?&]code=([A-Za-z0-9_-]+)/.exec(text);
  if (inAddress?.[1]) return inAddress[1];
  return /^[A-Za-z0-9_-]{20,512}$/.test(text) ? text : null;
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  user_id?: unknown;
}

async function requestTokens(params: Record<string, string>): Promise<GogTokens> {
  const query = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    ...params,
  });
  const response = await request(`${AUTH_BASE}/token?${query.toString()}`, {
    headers: { Accept: "application/json" },
  });
  // A refused code or refresh token answers 400 as well as 401.
  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw new GogAuthError();
  }
  if (!response.ok) return failOn(response);
  const body = await readJson<TokenResponse>(response);
  const { access_token: access, refresh_token: refresh, user_id: user } = body;
  if (typeof access !== "string" || typeof refresh !== "string" || !access || !refresh) {
    throw new GogRequestError("GOG sent an unreadable answer.");
  }
  if (typeof user !== "string" && typeof user !== "number") {
    throw new GogRequestError("GOG did not say which account signed in.");
  }
  return { accessToken: access, refreshToken: refresh, userId: String(user) };
}

/** Trade the one-time login code for tokens. */
export function exchangeLoginCode(code: string): Promise<GogTokens> {
  return requestTokens({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT_URI,
  });
}

/** Trade a refresh token for a fresh access token (and, usually, a new refresh token). */
export function refreshTokens(refreshToken: string): Promise<GogTokens> {
  return requestTokens({ grant_type: "refresh_token", refresh_token: refreshToken });
}

const bearer = (accessToken: string) => ({
  Authorization: `Bearer ${accessToken}`,
  Accept: "application/json",
});

/** The account the access token belongs to. */
export async function fetchGogProfile(accessToken: string): Promise<GogProfile> {
  const response = await request(`${EMBED_BASE}/userData.json`, { headers: bearer(accessToken) });
  if (!response.ok) return failOn(response);
  const body = await readJson<{ isLoggedIn?: unknown; username?: unknown; userId?: unknown }>(
    response
  );
  if (body.isLoggedIn === false) throw new GogAuthError();
  if (typeof body.username !== "string" || !body.username || body.userId == null) {
    throw new GogRequestError("GOG did not say which account signed in.");
  }
  return { username: body.username, userId: String(body.userId) };
}

interface ProductsPage {
  totalPages?: unknown;
  products?: { id?: unknown; title?: unknown }[];
}

/** The games the account owns, with their titles. */
export async function fetchOwnedProducts(accessToken: string): Promise<GogProduct[]> {
  const products: GogProduct[] = [];
  let totalPages = 1;
  for (let page = 1; page <= Math.min(totalPages, MAX_PRODUCT_PAGES); page++) {
    const response = await request(
      `${EMBED_BASE}/account/getFilteredProducts?mediaType=1&page=${page}`,
      { headers: bearer(accessToken) }
    );
    if (!response.ok) return failOn(response);
    const body = await readJson<ProductsPage>(response);
    if (!Array.isArray(body.products)) {
      throw new GogRequestError("GOG sent an unreadable answer.");
    }
    if (typeof body.totalPages === "number" && Number.isFinite(body.totalPages)) {
      totalPages = Math.max(1, Math.floor(body.totalPages));
    }
    for (const p of body.products) {
      if ((typeof p.id === "number" || typeof p.id === "string") && typeof p.title === "string") {
        products.push({ id: String(p.id), title: p.title, unlocked: 0 });
      }
    }
  }
  return products;
}

interface AchievementsBody {
  items?: { date_unlocked?: unknown }[];
}

/**
 * The progress of one game, or null when the game has no achievements. An unlock date GOG sends
 * as null means locked; a date that does not parse is reported as unreadable.
 */
export async function fetchGogAchievements(
  accessToken: string,
  userId: string,
  productId: string
): Promise<GogAchievementSummary | null> {
  const response = await request(
    `${GAMEPLAY_BASE}/clients/${encodeURIComponent(productId)}/users/${encodeURIComponent(userId)}/achievements`,
    { headers: bearer(accessToken) }
  );
  if (response.status === 404) return null;
  if (!response.ok) return failOn(response);
  const body = await readJson<AchievementsBody>(response);
  if (!Array.isArray(body.items)) throw new GogRequestError("GOG sent an unreadable answer.");
  if (body.items.length === 0) return null;
  let unlocked = 0;
  let last: Date | null = null;
  for (const item of body.items) {
    const value = item.date_unlocked;
    if (value === null || value === undefined || value === "") continue;
    const date = typeof value === "string" ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) {
      throw new GogRequestError("GOG sent an unreadable answer.");
    }
    unlocked++;
    if (!last || date > last) last = date;
  }
  return { unlocked, total: body.items.length, lastUnlockedAt: last };
}

/** GOG sells PC games: a library copy on a PC platform is the copy the account owns. */
const PC_PLATFORMS = new Set(["pcmicrosoftwindows", "windows", "pc", "linux", "mac", "macos"]);

export function gogPlatformMatches(_product: GogProduct, platforms: string[]): boolean {
  return platforms.some((p) => PC_PLATFORMS.has(squash(p)));
}

/** The owned GOG game that is the same title as the library game, or null. */
export function matchGogGame(
  game: { title: string; platforms: string[] | null; targetPlatformName?: string | null },
  products: GogProduct[]
): GogProduct | null {
  return matchByTitleAndPlatform(game, products, gogPlatformMatches);
}

/**
 * Read the progress of the matched games: one request per game, at most MAX_ACHIEVEMENT_REQUESTS
 * per run. A game GOG cannot read counts as failed and never stops the others.
 */
export async function readGogProgress(
  accessToken: string,
  userId: string,
  matches: { gameId: string; product: GogProduct }[]
): Promise<{
  progress: Map<string, GogAchievementSummary | null>;
  failed: number;
}> {
  const progress = new Map<string, GogAchievementSummary | null>();
  let failed = 0;
  for (const { gameId, product } of matches.slice(0, MAX_ACHIEVEMENT_REQUESTS)) {
    try {
      progress.set(gameId, await fetchGogAchievements(accessToken, userId, product.id));
    } catch (error) {
      // The token expired or was revoked: every other game would fail the same way.
      if (error instanceof GogAuthError) throw error;
      failed++;
    }
  }
  return { progress, failed };
}
