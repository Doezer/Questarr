import { z } from "zod";
import { createAccountAchievements, type AccountStatus } from "./achievement-account.js";
import {
  exchangeLoginCode,
  extractLoginCode,
  fetchGogProfile,
  fetchOwnedProducts,
  GogAuthError,
  matchGogGame,
  readGogProgress,
  refreshTokens,
} from "./gog.js";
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

  async read({ secret, accountId }, tracked, { updateSecret }) {
    const tokens = await refreshTokens(secret);
    // GOG may hand out a new refresh token: keep it, or the next run could not sign in.
    if (tokens.refreshToken !== secret) await updateSecret(tokens.refreshToken);
    const userId = accountId ?? tokens.userId;
    const products = await fetchOwnedProducts(tokens.accessToken);

    const matches: { gameId: string; product: (typeof products)[number] }[] = [];
    const dropped: string[] = [];
    for (const game of tracked) {
      const product = matchGogGame(game, products);
      if (product) matches.push({ gameId: game.id, product });
      else dropped.push(game.id);
    }

    const { progress } = await readGogProgress(tokens.accessToken, userId, matches);
    const byId = new Map(tracked.map((g) => [g.id, g]));
    const entries: { game: Game; summary: ProgressSummary }[] = [];
    for (const { gameId } of matches) {
      // Not in the map: the read failed or was left for a later run, so the stored row stays.
      if (!progress.has(gameId)) continue;
      const found = progress.get(gameId);
      const game = byId.get(gameId);
      if (!game) continue;
      if (!found) {
        dropped.push(gameId);
        continue;
      }
      entries.push({
        game,
        summary: {
          unlocked: found.unlocked,
          total: found.total,
          rarestName: null,
          rarestPercent: null,
          lastUnlockedAt: found.lastUnlockedAt,
        },
      });
    }
    return { entries, dropped };
  },
});

export const GOG_LOGIN_PREFIX = LOGIN_PREFIX;
export const gogAccount = account;
export type GogStatus = AccountStatus;
