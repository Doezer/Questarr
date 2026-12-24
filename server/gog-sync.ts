import { z } from "zod";
import { createAccountAchievements, type AccountStatus } from "./achievement-account.js";
import {
  exchangeLoginCode,
  extractLoginCode,
  fetchGogProfile,
  fetchOwnedProducts,
  GogAuthError,
  GogRequestError,
  matchGogGames,
  readGogProgress,
  refreshTokens,
} from "./gog.js";
import { storage } from "./storage.js";
import type { GogAchievementSummary } from "./gog.js";
import type { ProgressSummary } from "./achievement-sync.js";
import type { Game } from "../shared/schema.js";

/**
 * GOG provider of the achievement sync (see `achievement-sync.ts`). The user signs in to GOG once
 * (Settings) and pastes the address the browser ends on; only the refresh token is kept, and it
 * is replaced every time GOG hands out a new one. A library game is matched to an owned GOG game
 * by title, and its achievements are read one game at a time.
 */

export const GOG_PROVIDER_ID = "gog";

/** Marks a secret that is a pasted login, not yet a refresh token. */
const LOGIN_PREFIX = "login:";

export const gogCredentialsSchema = z
  .object({
    /** The address the browser ends on after signing in to GOG, or just its `code`. */
    login: z.string().trim().min(1).max(2048).optional(),
  })
  .strict()
  .refine((value) => value.login === undefined || extractLoginCode(value.login) !== null);

/** The edition with the most progress wins; then the larger one. */
function isFuller(a: GogAchievementSummary, b: GogAchievementSummary | null): boolean {
  if (!b) return true;
  return a.unlocked !== b.unlocked ? a.unlocked > b.unlocked : a.total > b.total;
}

const account = createAccountAchievements({
  id: GOG_PROVIDER_ID,
  label: "GOG",
  failureMessage: "Could not read your GOG achievements. Sign in to GOG again.",
  credentialsKey: (userId) => `gog.credentials.${userId}`,
  stateKey: (userId) => `gog.achievements.${userId}`,
  isAuthError: (error) => error instanceof GogAuthError,

  async verify({ secret }) {
    let tokens;
    if (secret.startsWith(LOGIN_PREFIX)) {
      const code = extractLoginCode(secret.slice(LOGIN_PREFIX.length));
      if (!code) throw new GogAuthError("Paste the address GOG ended on after you signed in.");
      tokens = await exchangeLoginCode(code);
    } else {
      tokens = await refreshTokens(secret);
    }
    const profile = await fetchGogProfile(tokens.accessToken);
    // The GOG user id is what stays when the name changes; the refresh token is what is stored.
    return { username: profile.username, accountId: profile.userId, secret: tokens.refreshToken };
  },

  async read({ secret, accountId }, tracked, { userId: ownerId, updateSecret }) {
    const tokens = await refreshTokens(secret);
    // GOG may hand out a new refresh token: keep it, or the next run could not sign in.
    if (tokens.refreshToken !== secret) await updateSecret(tokens.refreshToken);
    const userId = accountId ?? tokens.userId;
    const products = await fetchOwnedProducts(tokens.accessToken);

    const candidates = new Map<string, string[]>();
    const dropped: string[] = [];
    for (const game of tracked) {
      const found = matchGogGames(game, products).map((p) => p.id);
      if (found.length > 0) candidates.set(game.id, found);
      else dropped.push(game.id);
    }

    const productIds = await readingOrder(ownerId, tracked, candidates);
    const progress = await readGogProgress(tokens.accessToken, userId, productIds);
    // Nothing could be read although games were asked for: report it instead of a quiet success.
    if (productIds.length > 0 && progress.size === 0) {
      throw new GogRequestError("GOG could not be read for any of your games.");
    }

    const entries: { game: Game; summary: ProgressSummary }[] = [];
    for (const game of tracked) {
      const ids = candidates.get(game.id);
      if (!ids) continue;
      // A product that could not be read or was left for a later run is not in the map: when
      // none of the game's products was read, the stored row stays.
      const read = ids.filter((id) => progress.has(id));
      if (read.length === 0) continue;
      const best = fullestEdition(read.map((id) => progress.get(id) ?? null));
      if (best) entries.push({ game, summary: toSummary(best) });
      else dropped.push(game.id);
    }
    return { entries, dropped };
  },
});

/**
 * The GOG products to read, games never read first and then the ones read longest ago: with more
 * games than one run reads, every game is reached over several runs.
 */
async function readingOrder(
  ownerId: string,
  tracked: Game[],
  candidates: Map<string, string[]>
): Promise<string[]> {
  const stored = await storage.getUserAchievementProgress(ownerId);
  const syncedAt = new Map(
    stored
      .filter((row) => row.provider === GOG_PROVIDER_ID)
      .map((row) => [row.gameId, row.syncedAt?.getTime() ?? 0])
  );
  const ordered = tracked
    .filter((game) => candidates.has(game.id))
    .sort((a, b) => (syncedAt.get(a.id) ?? -1) - (syncedAt.get(b.id) ?? -1));
  return [...new Set(ordered.flatMap((game) => candidates.get(game.id) ?? []))];
}

/** Of the editions of one title, the one with the most progress; null when none has achievements. */
function fullestEdition(editions: (GogAchievementSummary | null)[]): GogAchievementSummary | null {
  let best: GogAchievementSummary | null = null;
  for (const found of editions) {
    if (found && isFuller(found, best)) best = found;
  }
  return best;
}

function toSummary(found: GogAchievementSummary): ProgressSummary {
  return {
    unlocked: found.unlocked,
    total: found.total,
    rarestName: found.rarestName,
    rarestPercent: found.rarestPercent,
    lastUnlockedAt: found.lastUnlockedAt,
  };
}

export const GOG_LOGIN_PREFIX = LOGIN_PREFIX;
export const gogAccount = account;
export type GogStatus = AccountStatus;
