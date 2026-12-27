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
  MAX_ACHIEVEMENT_REQUESTS,
  readGogProgress,
  refreshTokens,
} from "./gog.js";
import { storage } from "./storage.js";
import { withLibraryWriteLock } from "./library-write-lock.js";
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
  failureMessage:
    "Could not read your GOG achievements. Sign in to GOG again if this keeps happening.",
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
    // Bookkeeping only: a failed write must not discard the progress that was just read.
    await markAttempted(ownerId, candidates, productIds.slice(0, MAX_ACHIEVEMENT_REQUESTS)).catch(
      () => undefined
    );
    const storedUnlocked = await storedUnlockedByGame(ownerId);

    const entries: { game: Game; summary: ProgressSummary }[] = [];
    for (const game of tracked) {
      const ids = candidates.get(game.id);
      if (!ids) continue;
      const outcome = chooseGameProgress(ids, progress, storedUnlocked.get(game.id));
      if (outcome === "keep") continue;
      if (outcome === null) dropped.push(game.id);
      else entries.push({ game, summary: toSummary(outcome) });
    }
    return { entries, dropped };
  },
});

/**
 * What to do with one game after a run: its best edition, null when none has achievements (the
 * stored row goes), or "keep" to leave the stored row alone. A product that could not be read or
 * was left for a later run is not in the map. With an edition missing, the read must not lower
 * the stored progress (the missing edition may be the fuller one); an edition that never reads
 * cannot freeze the game otherwise.
 */
function chooseGameProgress(
  ids: string[],
  progress: Map<string, GogAchievementSummary | null>,
  storedUnlocked: number | undefined
): GogAchievementSummary | null | "keep" {
  const read = ids.filter((id) => progress.has(id));
  if (read.length === 0) return "keep";
  const best = fullestEdition(read.map((id) => progress.get(id) ?? null));
  const incomplete = read.length < ids.length;
  if (
    incomplete &&
    storedUnlocked !== undefined &&
    (best === null || best.unlocked < storedUnlocked)
  ) {
    return "keep";
  }
  return best;
}

const attemptsKey = (userId: string) => `gog.achievements.reads.${userId}`;

/** When each GOG product was last asked for, kept apart from the progress rows: products without
 * achievements and failed reads leave no row but still count as attempted. Per product, not per
 * game, so a cap that cuts between two editions of one game leaves the other edition first in
 * line for the next run. */
async function readAttempts(userId: string): Promise<Map<string, number>> {
  try {
    const raw = await storage.getSystemConfig(attemptsKey(userId));
    const parsed = z.record(z.string(), z.number()).safeParse(raw ? JSON.parse(raw) : {});
    return new Map(Object.entries(parsed.success ? parsed.data : {}));
  } catch {
    return new Map();
  }
}

/** Record the products that were requested in this run. */
async function markAttempted(
  userId: string,
  candidates: Map<string, string[]>,
  requested: string[]
): Promise<void> {
  const matched = new Set([...candidates.values()].flat());
  // Two runs of one user must not overwrite each other's timestamps.
  await withLibraryWriteLock(`gog-attempts:${userId}`, async () => {
    const attempts = await readAttempts(userId);
    const now = Date.now();
    for (const id of requested) attempts.set(id, now);
    // Only products still matched are kept, so the record cannot outgrow the library.
    for (const id of attempts.keys()) if (!matched.has(id)) attempts.delete(id);
    await storage.setSystemConfig(
      attemptsKey(userId),
      JSON.stringify(Object.fromEntries(attempts))
    );
  });
}

/** Unlock counts of the stored GOG rows, by game. */
async function storedUnlockedByGame(userId: string): Promise<Map<string, number>> {
  const stored = await storage.getUserAchievementProgress(userId);
  return new Map(
    stored.filter((row) => row.provider === GOG_PROVIDER_ID).map((r) => [r.gameId, r.unlocked])
  );
}

/**
 * The GOG products to read, products never asked for first and then the ones asked for longest
 * ago: with more products than one run reads, every product is reached over several runs, whether
 * or not it has achievements. A product without an attempt falls back to its game's last sync.
 */
async function readingOrder(
  ownerId: string,
  tracked: Game[],
  candidates: Map<string, string[]>
): Promise<string[]> {
  const attempts = await readAttempts(ownerId);
  const stored = await storage.getUserAchievementProgress(ownerId);
  const syncedAt = new Map(
    stored
      .filter((row) => row.provider === GOG_PROVIDER_ID)
      .map((row) => [row.gameId, row.syncedAt?.getTime() ?? 0])
  );
  const entries = tracked
    .filter((game) => candidates.has(game.id))
    .flatMap((game) =>
      (candidates.get(game.id) ?? []).map((id) => ({
        id,
        last: attempts.get(id) ?? syncedAt.get(game.id) ?? -1,
      }))
    )
    // Stable: products tied on time keep the library order.
    .sort((a, b) => a.last - b.last);
  return [...new Set(entries.map((entry) => entry.id))];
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
