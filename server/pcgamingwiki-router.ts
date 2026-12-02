import { Router } from "express";
import { authenticateToken } from "./auth.js";
import { safeFetch } from "./ssrf.js";
import { routesLogger } from "./logger.js";

interface CargoQueryResult {
  cargoquery?: Array<{ title: { _pageName: string } }>;
  // MediaWiki returns errors (e.g. "permissiondenied") with HTTP 200 and no `cargoquery` key.
  error?: { code?: string; info?: string };
}

const PCGW_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours for confirmed results
const PCGW_FAILURE_TTL_MS = 5 * 60 * 1000; // 5 minutes for transient failures
// PCGamingWiki answers anonymous Cargo queries with `permissiondenied` since 2026-08. That will not
// fix itself within minutes, so back off longer than for network errors (the client falls back to
// the wiki's own redirect URL when no direct page URL is returned).
const PCGW_API_ERROR_TTL_MS = 60 * 60 * 1000;

const pcgwCache = new Map<number, { url: string | null; expires: number }>();

async function lookupPcgwUrl(steamAppId: number): Promise<string | null> {
  const cached = pcgwCache.get(steamAppId);
  if (cached && Date.now() < cached.expires) {
    return cached.url;
  }

  const where = `Infobox_game.Steam_AppID HOLDS "${steamAppId}"`;
  const apiUrl =
    `https://www.pcgamingwiki.com/w/api.php?action=cargoquery` +
    `&tables=Infobox_game&fields=Infobox_game._pageName` +
    `&where=${encodeURIComponent(where)}&format=json`;

  try {
    const response = await safeFetch(apiUrl);
    const data = (await response.json()) as CargoQueryResult;
    if (data?.error || !Array.isArray(data?.cargoquery)) {
      routesLogger.warn(
        { steamAppId, code: data?.error?.code, info: data?.error?.info },
        "PCGamingWiki Cargo query returned an error; falling back to the redirect link"
      );
      pcgwCache.set(steamAppId, { url: null, expires: Date.now() + PCGW_API_ERROR_TTL_MS });
      return null;
    }
    const pageName = data.cargoquery[0]?.title?._pageName;
    const url = pageName
      ? `https://www.pcgamingwiki.com/wiki/${encodeURIComponent(pageName).replace(/%20/g, "_")}`
      : null;
    pcgwCache.set(steamAppId, { url, expires: Date.now() + PCGW_CACHE_TTL_MS });
    return url;
  } catch (err) {
    routesLogger.warn({ err, steamAppId }, "PCGamingWiki lookup failed");
    pcgwCache.set(steamAppId, { url: null, expires: Date.now() + PCGW_FAILURE_TTL_MS });
    return null;
  }
}

const router = Router();

router.get("/api/external/pcgamingwiki", authenticateToken, async (req, res) => {
  const raw = req.query.steamAppId;
  const steamAppId = Number(raw);

  if (!raw || !Number.isInteger(steamAppId) || steamAppId <= 0) {
    return res.status(400).json({ error: "steamAppId must be a positive integer" });
  }

  const url = await lookupPcgwUrl(steamAppId);
  return res.json({ url });
});

export { pcgwCache, lookupPcgwUrl };
export const pcgamingwikiRouter = router;
