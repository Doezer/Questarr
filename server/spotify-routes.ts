import { Router, type Request, type Response } from "express";
import z from "zod";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { sanitizeGameId, sensitiveEndpointLimiter, validateRequest } from "./middleware.js";
import { matchAlbum } from "./music-server.js";
import * as spotify from "./spotify.js";
import type { Game, User } from "../shared/schema.js";

const router = Router();
const userId = (req: Request) => (req.user as User).id;

function sendError(res: Response, error: unknown, message: string) {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
  }
  if (error instanceof spotify.SpotifyError) {
    return res.status(error.status).json({ error: error.message });
  }
  routesLogger.error({ error }, message);
  return res.status(500).json({ error: message });
}

const loginSchema = z.object({
  clientId: z.string().regex(/^[A-Za-z0-9]{16,64}$/, "This does not look like a Spotify client ID"),
  redirectUri: z
    .string()
    .max(1024)
    .refine(spotify.isAllowedRedirectUri, "Spotify needs HTTPS, or an address on 127.0.0.1"),
});

router.get("/api/spotify", authenticateToken, async (req, res) => {
  try {
    const clientId = await spotify.connectedClientId(userId(req));
    res.json({ connected: clientId !== null, clientId: clientId ?? "" });
  } catch (error) {
    sendError(res, error, "Failed to read the Spotify connection");
  }
});

router.post("/api/spotify/login", sensitiveEndpointLimiter, authenticateToken, (req, res) => {
  try {
    const { clientId, redirectUri } = loginSchema.parse(req.body);
    res.json({ url: spotify.beginLogin(userId(req), clientId, redirectUri) });
  } catch (error) {
    sendError(res, error, "Failed to start the Spotify sign-in");
  }
});

const callbackSchema = z.object({ state: z.string().max(128), code: z.string().max(2048) });

router.post(
  "/api/spotify/callback",
  sensitiveEndpointLimiter,
  authenticateToken,
  async (req, res) => {
    try {
      const { state, code } = callbackSchema.parse(req.body);
      await spotify.completeLogin(userId(req), state, code);
      res.json({ success: true });
    } catch (error) {
      sendError(res, error, "Failed to connect Spotify");
    }
  }
);

router.delete("/api/spotify", authenticateToken, async (req, res) => {
  try {
    await spotify.disconnect(userId(req));
    res.json({ success: true });
  } catch (error) {
    sendError(res, error, "Failed to disconnect Spotify");
  }
});

// For the Web Playback SDK, which plays from the browser.
router.get("/api/spotify/token", authenticateToken, async (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json({ accessToken: await spotify.accessToken(userId(req)) });
  } catch (error) {
    sendError(res, error, "Failed to get a Spotify token");
  }
});

async function requireGame(req: Request, res: Response): Promise<Game | null> {
  const { id } = req.params as { id: string };
  const game = await storage.getGame(id);
  if (!game || game.userId !== userId(req)) {
    res.status(404).json({ error: "Game not found" });
    return null;
  }
  return game;
}

const gameRoute = [authenticateToken, sanitizeGameId, validateRequest];

router.get("/api/games/:id/spotify", ...gameRoute, async (req: Request, res: Response) => {
  try {
    const game = await requireGame(req, res);
    if (!game) return;
    const user = userId(req);
    if ((await spotify.connectedClientId(user)) === null) {
      return res.json({ connected: false, album: null, tracks: [] });
    }
    // One sign-in for the whole lookup: a later one is not sent this game's title by it.
    const owner = spotify.currentConnection(user);
    let album = await spotify.readChosenAlbum(game.id);
    let tracks: spotify.SpotifyTrack[] = [];
    if (album) {
      try {
        tracks = await spotify.albumTracks(user, album.id, owner);
      } catch (error) {
        // Withdrawn from Spotify: match again.
        if (!(error instanceof spotify.SpotifyError && error.status === 404)) throw error;
        album = null;
      }
    }
    if (!album) {
      const found = await spotify.searchAlbums(user, `${game.title} soundtrack`, owner);
      const match = matchAlbum(game.title, found);
      album = found.find((a) => a.id === match?.id) ?? null;
      tracks = album ? await spotify.albumTracks(user, album.id, owner) : [];
    }
    return res.json({ connected: true, album, tracks });
  } catch (error) {
    return sendError(res, error, "Failed to load the soundtrack from Spotify");
  }
});

router.get("/api/games/:id/spotify/albums", ...gameRoute, async (req: Request, res: Response) => {
  try {
    const game = await requireGame(req, res);
    if (!game) return;
    const typed = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    const query = typed || `${game.title} soundtrack`;
    return res.json({ albums: await spotify.searchAlbums(userId(req), query) });
  } catch (error) {
    return sendError(res, error, "Failed to search Spotify");
  }
});

const albumSchema = z.object({
  album: z.object({
    id: z.string().regex(spotify.SPOTIFY_ID_PATTERN),
    name: z.string().max(512),
    artist: z.string().max(1024),
    trackCount: z.number().int().nonnegative().nullable(),
    image: z.string().max(1024).startsWith("https://i.scdn.co/").nullable(),
  }),
});

router.put("/api/games/:id/spotify/album", ...gameRoute, async (req: Request, res: Response) => {
  try {
    const game = await requireGame(req, res);
    if (!game) return;
    await spotify.writeChosenAlbum(game.id, albumSchema.parse(req.body).album);
    return res.json({ success: true });
  } catch (error) {
    return sendError(res, error, "Failed to remember the album");
  }
});

export const spotifyRoutes = router;
