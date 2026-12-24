import { fetchOwnedProducts, refreshTokens } from "./gog.js";
import { gogAccount } from "./gog-sync.js";
import type { GogOwnedGame } from "../shared/gog-library.js";

/**
 * Library import side of the saved GOG account (the one of the achievements sync): the owned
 * games, without the soundtracks, art books and other extras that GOG lists next to them.
 */

const EXTRA_TITLE = /\b(soundtrack|original score|ost|art ?book|dlc|wallpapers?)\b/i;

/** True for titles that name an extra, never a game. */
export const isGogExtra = (title: string) => EXTRA_TITLE.test(title);

/**
 * The games the saved GOG account owns, or null when no account is saved. Signing in uses the
 * stored refresh token, and a rotated one is kept, exactly like the achievements sync does.
 */
export async function getGogOwnedGames(userId: string): Promise<GogOwnedGame[] | null> {
  const credentials = await gogAccount.getCredentials(userId);
  if (!credentials) return null;
  const tokens = await refreshTokens(credentials.secret);
  if (tokens.refreshToken !== credentials.secret) {
    await gogAccount.replaceSecret(userId, credentials, tokens.refreshToken);
  }
  const byId = new Map<number, GogOwnedGame>();
  for (const product of await fetchOwnedProducts(tokens.accessToken)) {
    const gogProductId = Number(product.id);
    if (!Number.isSafeInteger(gogProductId) || gogProductId <= 0) continue;
    if (isGogExtra(product.title) || byId.has(gogProductId)) continue;
    byId.set(gogProductId, { gogProductId, title: product.title });
  }
  return [...byId.values()];
}
