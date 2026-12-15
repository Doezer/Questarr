import { z } from "zod";
import { safeFetch } from "./ssrf.js";
import { storage } from "./storage.js";
import { decryptCredential, encryptCredential } from "./credential-crypto.js";
import type { ItchOwnedGame } from "../shared/itch-library.js";

/**
 * itch.io client for the library import. `GET /profile/owned-keys` lists the downloads the account
 * owns (purchases, claimed bundles and free keys). The personal API key is a secret: it is stored
 * encrypted per user, sent in a request header only, and never appears in an error message.
 */

const OWNED_KEYS_URL = "https://api.itch.io/profile/owned-keys";
// Safety bounds: 50 keys a page makes 20,000 games.
const MAX_PAGES = 400;

export class ItchAuthError extends Error {
  constructor() {
    super("itch.io refused the API key. Create a new one in your itch.io account settings.");
  }
}
export class ItchRequestError extends Error {}

const ownedKeySchema = z.object({
  game_id: z.number().int().positive().optional(),
  game: z
    .object({
      id: z.number().int().positive(),
      title: z.string().min(1).max(500),
      published_at: z.string().nullish(),
    })
    .passthrough(),
});
// The API sends an empty list as an object (`{}`) when nothing is left.
const pageSchema = z.object({
  owned_keys: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
});

interface ItchPage {
  /** Entries the page holds, rejected ones included: only an empty page ends the library. */
  entries: number;
  games: ItchOwnedGame[];
}

function parsePage(body: unknown): ItchPage | null {
  const page = pageSchema.safeParse(body);
  if (!page.success) return null;
  const raw = page.data.owned_keys ?? [];
  const items = Array.isArray(raw) ? raw : Object.values(raw);
  const games: ItchOwnedGame[] = [];
  for (const item of items) {
    const key = ownedKeySchema.safeParse(item);
    if (!key.success) continue;
    const year = key.data.game.published_at
      ? new Date(key.data.game.published_at).getUTCFullYear()
      : Number.NaN;
    games.push({
      itchGameId: key.data.game.id,
      title: key.data.game.title,
      ...(Number.isFinite(year) ? { year } : {}),
    });
  }
  return { entries: items.length, games };
}

async function fetchPage(apiKey: string, page: number): Promise<ItchPage | null> {
  let response: Response;
  try {
    response = await safeFetch(`${OWNED_KEYS_URL}?page=${page}`, {
      requireHttps: true,
      redirect: "error",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // The error text can carry the request: say only that itch.io could not be reached.
    throw new ItchRequestError("Could not reach itch.io. Try again later.");
  }
  if (response.status === 401 || response.status === 403) throw new ItchAuthError();
  if (!response.ok) throw new ItchRequestError(`itch.io request failed (${response.status}).`);
  return parsePage(await response.json().catch(() => null));
}

/**
 * Read the whole owned library. A short page is not necessarily the last one, so reading stops
 * at the first empty page.
 */
export async function getItchOwnedGames(apiKey: string): Promise<ItchOwnedGame[]> {
  const byId = new Map<number, ItchOwnedGame>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await fetchPage(apiKey, page);
    if (result === null) throw new ItchRequestError("itch.io sent an unexpected answer.");
    if (result.entries === 0) return [...byId.values()];
    for (const game of result.games)
      if (!byId.has(game.itchGameId)) byId.set(game.itchGameId, game);
  }
  // The safety bound stopped the read before an empty page: the library may be incomplete.
  throw new ItchRequestError("Your itch.io library is too large to read completely.");
}

const keyConfig = (userId: string) => `itch.apiKey.${userId}`;

/** The saved key of a user, or null when none is saved or it no longer decrypts. */
export async function getItchApiKey(userId: string): Promise<string | null> {
  const stored = await storage.getSystemConfig(keyConfig(userId));
  if (!stored) return null;
  try {
    return (await decryptCredential(stored)) || null;
  } catch {
    return null;
  }
}

/** Check the key against itch.io, then save it encrypted. An empty key removes it. */
export async function saveItchApiKey(userId: string, key: string | null): Promise<void> {
  const trimmed = key?.trim() ?? "";
  if (trimmed && (await fetchPage(trimmed, 1)) === null) {
    throw new ItchRequestError("itch.io sent an unexpected answer.");
  }
  await storage.setSystemConfig(keyConfig(userId), trimmed ? await encryptCredential(trimmed) : "");
}
