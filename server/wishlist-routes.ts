import { Router } from "express";
import { z } from "zod";
import { authenticateToken } from "./auth.js";
import { igdbRateLimiter } from "./middleware.js";
import { routesLogger } from "./logger.js";
import { fetchGogWishlist, GogWishlistError } from "./gog-wishlist.js";
import { importWishlist, WISHLIST_STORES } from "./library-import.js";

const router = Router();

/** A pasted list is matched against IGDB one title at a time, so a request stays bounded. */
const MAX_PASTED_TITLES = 200;

const pasteSchema = z.object({
  store: z.enum(WISHLIST_STORES),
  titles: z.array(z.string().trim().min(1).max(500)).min(1).max(MAX_PASTED_TITLES),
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

// Wishlist from a public GOG profile.
router.post("/api/wishlist/gog/sync", authenticateToken, igdbRateLimiter, async (req, res) => {
  const parsed = gogSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "A GOG username is required" });
  try {
    const all = await fetchGogWishlist(parsed.data.username);
    // Every title costs an IGDB lookup, so one request stays as bounded as a pasted list.
    const titles = all.slice(0, MAX_PASTED_TITLES);
    if (titles.length === 0) {
      return res.status(404).json({
        error: "No games found. The wishlist is empty, or the profile or wishlist is not public.",
      });
    }
    const { counts, results } = await importWishlist(
      req.user!.id,
      "gog",
      titles.map((title) => ({ title }))
    );
    return res.json({
      store: "gog",
      received: titles.length,
      truncated: all.length > titles.length,
      totalOnWishlist: all.length,
      ...counts,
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
