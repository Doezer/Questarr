import { safeFetch } from "./ssrf.js";
import { libraryPlatforms, squash, titleKeys } from "./achievement-matching.js";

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
/** Achievement requests of one run; later games are read by the next runs. */
export const MAX_ACHIEVEMENT_REQUESTS = 400;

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
}

export interface GogAchievementSummary {
  unlocked: number;
  total: number;
  lastUnlockedAt: Date | null;
  /** The unlocked achievement the fewest players have, when GOG sends rarities. */
  rarestName: string | null;
  rarestPercent: number | null;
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
  const id = body.userId;
  if (
    typeof body.username !== "string" ||
    !body.username ||
    (typeof id !== "string" && typeof id !== "number")
  ) {
    throw new GogRequestError("GOG did not say which account signed in.");
  }
  return { username: body.username, userId: String(id) };
}

interface ProductsPage {
  totalPages?: unknown;
  products?: { id?: unknown; title?: unknown; isGame?: unknown; isMovie?: unknown }[];
}

/** A game of the library page, or null for a film, an extra or an entry without id and title. */
function toProduct(p: NonNullable<ProductsPage["products"]>[number]): GogProduct | null {
  if (p.isGame === false || p.isMovie === true) return null;
  if ((typeof p.id !== "number" && typeof p.id !== "string") || typeof p.title !== "string") {
    return null;
  }
  return { id: String(p.id), title: p.title };
}

/** The games the account owns, with their titles. */
export async function fetchOwnedProducts(accessToken: string): Promise<GogProduct[]> {
  const products: GogProduct[] = [];
  let totalPages = 1;
  for (let page = 1; page <= totalPages; page++) {
    // A catalogue cut short would look like games the account no longer owns.
    if (page > MAX_PRODUCT_PAGES) {
      throw new GogRequestError("Your GOG library is too large to read completely.");
    }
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
      const product = toProduct(p);
      if (product) products.push(product);
    }
  }
  return products;
}

interface AchievementsBody {
  items?: { date_unlocked?: unknown; name?: unknown; rarity?: unknown }[];
}

type AchievementItem = NonNullable<AchievementsBody["items"]>[number];

/** The unlock date of an item, null while locked. An unreadable date is reported as unreadable. */
function unlockDate(item: AchievementItem): Date | null {
  const value = item.date_unlocked;
  if (value === null || value === undefined || value === "") return null;
  const date = typeof value === "string" ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new GogRequestError("GOG sent an unreadable answer.");
  }
  return date;
}

/** A rarity (percent of players) next to a name, or null when GOG did not send both. */
function rarityOf(item: AchievementItem): { name: string; percent: number } | null {
  const { rarity, name } = item;
  if (typeof rarity !== "number" || !Number.isFinite(rarity)) return null;
  if (typeof name !== "string" || !name) return null;
  return { name, percent: Math.round(rarity * 10) / 10 };
}

function summarizeItems(items: AchievementItem[]): GogAchievementSummary {
  let unlocked = 0;
  let last: Date | null = null;
  let rarest: { name: string; percent: number } | null = null;
  for (const item of items) {
    const date = unlockDate(item);
    if (!date) continue;
    unlocked++;
    if (!last || date > last) last = date;
    const rarity = rarityOf(item);
    if (rarity && (!rarest || rarity.percent < rarest.percent)) rarest = rarity;
  }
  return {
    unlocked,
    total: items.length,
    lastUnlockedAt: last,
    rarestName: rarest?.name ?? null,
    rarestPercent: rarest?.percent ?? null,
  };
}

/**
 * The progress of one game, or null when the game has no achievements. An unlock date GOG sends
 * as null means locked (unlocked ones look like "2015-05-27T20:31:42+0000"); a date that does not
 * parse is reported as unreadable. `rarity` is the percent of players who unlocked it.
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
  return summarizeItems(body.items);
}

/** GOG sells PC games: a library copy on a PC platform is the copy the account owns. */
const PC_PLATFORMS = new Set(["pcmicrosoftwindows", "windows", "pc", "linux", "mac", "macos"]);

export function gogPlatformMatches(platforms: string[]): boolean {
  return platforms.some((p) => PC_PLATFORMS.has(squash(p)));
}

/**
 * Every owned GOG game with the same title as the library game, when its copy is on a PC platform.
 * An account can own one title twice (a remaster and the original under one name), so the caller
 * reads them all and keeps the one with the most progress.
 */
export function matchGogGames(
  game: { title: string; platforms: string[] | null; targetPlatformName?: string | null },
  products: GogProduct[]
): GogProduct[] {
  if (!gogPlatformMatches(libraryPlatforms(game))) return [];
  const wanted = new Set(titleKeys(game.title));
  return products.filter((p) => titleKeys(p.title).some((key) => wanted.has(key)));
}

/**
 * Read the progress of every product in `productIds`: one request each, at most
 * MAX_ACHIEVEMENT_REQUESTS per run. A product GOG cannot read is left out and never stops the
 * others; a refused token stops the run.
 */
export async function readGogProgress(
  accessToken: string,
  userId: string,
  productIds: string[]
): Promise<Map<string, GogAchievementSummary | null>> {
  const progress = new Map<string, GogAchievementSummary | null>();
  for (const id of productIds.slice(0, MAX_ACHIEVEMENT_REQUESTS)) {
    try {
      progress.set(id, await fetchGogAchievements(accessToken, userId, id));
    } catch (error) {
      // The token expired or was revoked: every other game would fail the same way.
      if (error instanceof GogAuthError) throw error;
    }
  }
  return progress;
}
