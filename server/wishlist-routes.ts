import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { authenticateToken } from "./auth.js";
import { igdbRateLimiter } from "./middleware.js";
import { routesLogger } from "./logger.js";
import { fetchGogWishlist, GogWishlistError } from "./gog-wishlist.js";
import {
  buildKnownLibrary,
  importWatcharr,
  importWishlist,
  WISHLIST_STORES,
} from "./library-import.js";
import { storage } from "./storage.js";
import { normalizeTitle } from "../shared/title-utils.js";

const router = Router();

/** A pasted list is matched against IGDB one title at a time, so a request stays bounded. */
const MAX_PASTED_TITLES = 200;

const pasteSchema = z.object({
  store: z.enum(WISHLIST_STORES),
  titles: z.array(z.string().trim().min(1).max(500)).min(1).max(MAX_PASTED_TITLES),
});

/** Game entries of a list export (Watcharr, Grouvee): same shape, matched and added the same way. */
const listGamesSchema = z.object({
  games: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(500),
        igdbId: z.number().int().positive().optional(),
        status: z.enum(["wanted", "playing", "completed", "shelved", "owned"]),
        rating: z
          .number()
          .min(0.5)
          .max(10)
          .refine((v) => Number.isInteger(v * 2), "Rating must be in 0.5 steps")
          .optional(),
      })
    )
    .min(1)
    .max(MAX_PASTED_TITLES),
});

const gogSchema = z.object({ username: z.string().trim().min(1).max(64) });

const GOG_ERROR_STATUS: Record<GogWishlistError["code"], number> = {
  invalid_username: 400,
  not_found: 404,
  unavailable: 502,
  unreadable: 502,
};

// Wishlist from a list the user pasted or uploaded (Epic has no public wishlist, so this is its path).
router.post("/api/wishlist/import", authenticateToken, igdbRateLimiter, async (req, res) => {
  const parsed = pasteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid wishlist", issues: parsed.error.issues });
  }
  try {
    const { store, titles } = parsed.data;
    const unique = [...new Set(titles)];
    const { counts, results } = await importWishlist(
      req.user!.id,
      store,
      unique.map((title) => ({ title }))
    );
    return res.json({ store, received: unique.length, ...counts, results });
  } catch (error) {
    routesLogger.error({ error }, "Wishlist import failed");
    return res.status(500).json({ error: "Failed to import the wishlist" });
  }
});

// Games from a list export (Watcharr, Grouvee); the browser reads the file and sends the entries in batches.
function listImportHandler(label: string) {
  return async (req: Request, res: Response) => {
    const parsed = listGamesSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: `Invalid ${label} games`, issues: parsed.error.issues });
    }
    try {
      const { counts, results, failed } = await importWatcharr(req.user!.id, parsed.data.games);
      return res.json({
        received: results.length,
        failed,
        unfinished: parsed.data.games.length - results.length - failed,
        ...counts,
        results,
      });
    } catch (error) {
      routesLogger.error({ error }, `${label} import failed`);
      return res.status(500).json({ error: `Failed to import the ${label} games` });
    }
  };
}

router.post(
  "/api/watcharr/import",
  authenticateToken,
  igdbRateLimiter,
  listImportHandler("Watcharr")
);
router.post(
  "/api/grouvee/import",
  authenticateToken,
  igdbRateLimiter,
  listImportHandler("Grouvee")
);

// Wishlist from a public GOG profile.
router.post("/api/wishlist/gog/sync", authenticateToken, igdbRateLimiter, async (req, res) => {
  const parsed = gogSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "A GOG username is required" });
  try {
    const all = await fetchGogWishlist(parsed.data.username);
    if (all.length === 0) {
      return res.status(404).json({
        error: "No games found. The wishlist is empty, or the profile or wishlist is not public.",
      });
    }
    // Every title that is new to the library costs an IGDB lookup, so one request takes at most
    // MAX_PASTED_TITLES of those. Titles the library already holds cost nothing and are skipped
    // first, which lets a repeated sync move on to the rest of a long wishlist.
    const known = buildKnownLibrary(await storage.getUserGames(req.user!.id, true));
    const fresh = all.filter((title) => !known.byTitle.has(normalizeTitle(title)));
    const batch = fresh.slice(0, MAX_PASTED_TITLES);
    const { counts, results } = await importWishlist(
      req.user!.id,
      "gog",
      batch.map((title) => ({ title }))
    );
    return res.json({
      store: "gog",
      received: all.length,
      truncated: fresh.length > batch.length,
      remaining: fresh.length - batch.length,
      ...counts,
      existing: counts.existing + (all.length - fresh.length),
      results,
    });
  } catch (error) {
    if (error instanceof GogWishlistError) {
      return res.status(GOG_ERROR_STATUS[error.code]).json({ error: error.message });
    }
    routesLogger.error({ error }, "GOG wishlist sync failed");
    return res.status(500).json({ error: "Failed to sync the GOG wishlist" });
  }
});

export const wishlistRoutes = router;
