import { storage } from "./storage.js";
import { igdbClient } from "./igdb.js";
// Relative path, not the "@shared" alias: that alias only resolves for Vite's
// client build and for type-only imports here (which tsc elides entirely).
// insertGameSchema is a runtime value, so an alias import would compile
// cleanly but crash Node at startup — there is no "@shared" package to
// resolve once this ships as plain ESM in dist/.
import { insertGameSchema, type Game } from "../shared/schema.js";
import { getContentFilterFlags, isContentFiltered } from "./content-filter.js";
import { normalizeInitialReleaseStatus } from "./game-status.js";

/**
 * Result of a title-based quick add. A discriminated union rather than
 * throwing/returning null, so callers (the browser "quick add" flow and the
 * integration API's "request a game" endpoint) can each map the same three
 * outcomes onto their own response shape.
 */
export type QuickAddResult =
  | { outcome: "added"; game: Game }
  | { outcome: "not_found" }
  | { outcome: "duplicate"; game: Game };

/**
 * Searches IGDB for a free-text title and adds the best match to the user's
 * library. Shared by `POST /api/games/match-and-add` (browser quick-add) and
 * `POST /api/integration/games/request` (Playnite and other machine clients)
 * so the two surfaces can never drift on matching, content-filtering, or
 * dedupe behavior.
 *
 * A content-filtered match is reported as `not_found`, deliberately
 * indistinguishable from no match at all: a filtered title must not be
 * discoverable through either endpoint.
 */
export async function quickAddGameByTitle(
  userId: string,
  title: string,
  options: {
    status?: "wanted" | "owned" | "playing" | "shelved" | "completed";
    /** Let an IGDB outage throw instead of reading as "no match" (for imports that retry). */
    strict?: boolean;
    /** Personal rating on the 0.5-10 scale, set when the game is created. */
    userRating?: number;
    source?: Game["source"];
    /** Exact IGDB id (e.g. from a request app); skips the free-text title match. */
    igdbId?: number;
    /** Platform the release search should target instead of the account default. */
    targetPlatform?: { id: number; name: string };
    /**
     * Rejects an IGDB match whose title is not the one asked for (reported as `not_found`).
     * A bulk import uses it so a wrong best guess is left out instead of added to the library.
     */
    acceptMatch?: (matchedTitle: string) => boolean;
  } = {}
): Promise<QuickAddResult> {
  const strictOption = options.strict ? { strict: true } : undefined;
  let igdbResult;
  if (options.igdbId) {
    igdbResult = strictOption
      ? await igdbClient.getGameById(options.igdbId, strictOption)
      : await igdbClient.getGameById(options.igdbId);
  } else {
    igdbResult = (await igdbClient.searchGames(title, 1, strictOption))[0];
  }
  if (!igdbResult) {
    return { outcome: "not_found" };
  }

  const match = igdbClient.formatGameData(igdbResult);
  if (options.acceptMatch && !options.acceptMatch(String(match.title ?? ""))) {
    return { outcome: "not_found" };
  }
  const filterFlags = await getContentFilterFlags(userId);
  if (
    isContentFiltered(match as { isAdultContent?: boolean; isAgeRestricted?: boolean }, filterFlags)
  ) {
    return { outcome: "not_found" };
  }

  const gameData = insertGameSchema.parse({
    userId,
    title: match.title,
    igdbId: match.igdbId,
    status: options.status ?? "wanted",
    ...(options.userRating !== undefined ? { userRating: options.userRating } : {}),
    platform: "PC", // Default platform, user can change later
    platforms: match.platforms,
    genres: match.genres,
    themes: match.themes,
    gameModes: match.gameModes,
    ageRatings: match.ageRatings,
    isAdultContent: match.isAdultContent,
    isAgeRestricted: match.isAgeRestricted,
    coverUrl: match.coverUrl,
    releaseDate: match.releaseDate,
    summary: match.summary,
    publishers: match.publishers,
    developers: match.developers,
    screenshots: match.screenshots,
    videos: match.videos,
    rating: match.rating,
    ...(options.source ? { source: options.source } : {}),
    ...(options.targetPlatform
      ? {
          targetPlatformId: options.targetPlatform.id,
          targetPlatformName: options.targetPlatform.name,
        }
      : {}),
  });

  const userGames = await storage.getUserGames(userId, true);
  const existingGame = userGames.find((g) =>
    gameData.igdbId != null
      ? g.igdbId === gameData.igdbId
      : g.title.toLowerCase() === gameData.title.toLowerCase()
  );
  if (existingGame) {
    return { outcome: "duplicate", game: existingGame };
  }

  const game = await storage.addGame(normalizeInitialReleaseStatus(gameData));
  return { outcome: "added", game };
}
