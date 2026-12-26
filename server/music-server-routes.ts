import { Router, type Request, type Response } from "express";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import z from "zod";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { sanitizeGameId, sensitiveEndpointLimiter, validateRequest } from "./middleware.js";
import {
  createMusicProvider,
  isConfigured,
  matchAlbum,
  MUSIC_ID_PATTERN,
  MUSIC_PROVIDERS,
  MusicServerError,
  normalizeServerUrl,
  readChosenAlbum,
  readMusicServerSettings,
  serverId,
  writeChosenAlbum,
  writeMusicServerSettings,
  type MusicServerSettings,
  type MusicTrack,
} from "./music-server.js";
import type { Game, User } from "../shared/schema.js";

const router = Router();
const REDACTED = "********";
const CONNECT_TIMEOUT_MS = 30_000;

const settingsSchema = z
  .object({
    provider: z.enum(MUSIC_PROVIDERS),
    url: z
      .string()
      .max(1024)
      .refine((value) => value === "" || /^https?:\/\//i.test(value), {
        message: "URL must start with http:// or https://",
      }),
    username: z.string().max(256),
    secret: z.string().max(512),
  })
  .strict();

/** The settings as typed, with the saved secret filled in only for the server it was saved for. */
async function resolveCandidate(body: unknown): Promise<MusicServerSettings | string> {
  const typed = settingsSchema.parse(body);
  const url = normalizeServerUrl(typed.url);
  // Only the placeholder means "keep it": an empty field clears the saved secret.
  if (typed.secret !== REDACTED) return { ...typed, url };
  if (!url) return { ...typed, url, secret: "" };
  const saved = await readMusicServerSettings();
  if (saved.secret && (url !== saved.url || typed.provider !== saved.provider)) {
    return "Enter the password or API key again for this server";
  }
  return { ...typed, url, secret: saved.secret };
}

// One write at a time, so a slow save cannot overtake a later disconnect or server change.
let saving: Promise<unknown> = Promise.resolve();
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const result = saving.then(task);
  saving = result.catch(() => undefined);
  return result;
}

const SERVER_CHANGED = "The music server has changed. Reload and try again.";

function sendError(res: Response, error: unknown, message: string) {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
  }
  if (error instanceof MusicServerError) return res.status(502).json({ error: error.message });
  routesLogger.error({ error }, message);
  return res.status(500).json({ error: message });
}

router.get("/api/settings/music-server", authenticateToken, async (_req, res) => {
  try {
    const settings = await readMusicServerSettings();
    res.json({ ...settings, secret: settings.secret ? REDACTED : "" });
  } catch (error) {
    sendError(res, error, "Failed to read music server settings");
  }
});

router.post("/api/settings/music-server", authenticateToken, async (req, res) => {
  try {
    const problem = await inTurn(async () => {
      const candidate = await resolveCandidate(req.body);
      if (typeof candidate === "string") return candidate;
      await writeMusicServerSettings(candidate);
      return null;
    });
    if (problem) return res.status(400).json({ error: problem });
    return res.json({ success: true });
  } catch (error) {
    return sendError(res, error, "Failed to save music server settings");
  }
});

// Tests what is on screen without saving it.
router.post(
  "/api/settings/music-server/test",
  sensitiveEndpointLimiter,
  authenticateToken,
  async (req, res) => {
    try {
      const candidate = await resolveCandidate(req.body);
      if (typeof candidate === "string") return res.status(400).json({ error: candidate });
      if (!isConfigured(candidate)) {
        return res.status(400).json({ error: "Fill in the address and credentials first" });
      }
      await createMusicProvider(candidate).test();
      return res.json({ success: true });
    } catch (error) {
      return sendError(res, error, "Could not test the music server");
    }
  }
);

async function requireGame(req: Request, res: Response): Promise<Game | null> {
  const { id } = req.params as { id: string };
  const game = await storage.getGame(id);
  if (!game || game.userId !== (req.user as User).id) {
    res.status(404).json({ error: "Game not found" });
    return null;
  }
  return game;
}

const gameRoute = [authenticateToken, sanitizeGameId, validateRequest];

router.get("/api/games/:id/music", ...gameRoute, async (req: Request, res: Response) => {
  try {
    const game = await requireGame(req, res);
    if (!game) return;
    const settings = await readMusicServerSettings();
    if (!isConfigured(settings)) {
      return res.json({ configured: false, album: null, tracks: [] });
    }
    const provider = createMusicProvider(settings);
    let album = await readChosenAlbum(game.id, settings);
    let tracks: MusicTrack[] = [];
    let lookupFailed = false;
    if (album) {
      try {
        tracks = await provider.albumTracks(album.id);
      } catch (error) {
        // The remembered album may be gone from the server: match again, keeping the picker usable.
        if (!(error instanceof MusicServerError)) throw error;
        lookupFailed = true;
        album = null;
      }
    }
    if (!album) {
      album = matchAlbum(game.title, await provider.searchAlbums(game.title));
      tracks = album ? await provider.albumTracks(album.id) : [];
    }
    const playable = tracks.filter((t) => MUSIC_ID_PATTERN.test(t.id));
    return res.json({
      configured: true,
      album,
      server: serverId(settings),
      tracks: playable,
      // Until another album has tracks, a failed lookup is not proof that there is no music.
      ...(lookupFailed && playable.length === 0 ? { lookupFailed: true } : {}),
    });
  } catch (error) {
    return sendError(res, error, "Failed to load the soundtrack from the music server");
  }
});

router.get("/api/games/:id/music/albums", ...gameRoute, async (req: Request, res: Response) => {
  try {
    const game = await requireGame(req, res);
    if (!game) return;
    const settings = await readMusicServerSettings();
    if (!isConfigured(settings)) return res.json({ albums: [] });
    const typed = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    const albums = await createMusicProvider(settings).searchAlbums(typed || game.title);
    return res.json({
      server: serverId(settings),
      albums: albums.filter((a) => MUSIC_ID_PATTERN.test(a.id)),
    });
  } catch (error) {
    return sendError(res, error, "Failed to search the music server");
  }
});

const chosenAlbumSchema = z.object({
  /** The server the album was picked from, as returned by the search. */
  server: z.string().max(64),
  album: z
    .object({
      id: z.string().regex(MUSIC_ID_PATTERN),
      name: z.string().max(512),
      artist: z.string().max(512),
      trackCount: z.number().int().nonnegative().nullable(),
    })
    .nullable(),
});

router.put("/api/games/:id/music/album", ...gameRoute, async (req: Request, res: Response) => {
  try {
    const game = await requireGame(req, res);
    if (!game) return;
    const { album, server } = chosenAlbumSchema.parse(req.body);
    // In turn with settings saves, so a late choice cannot replace one made on a newer server.
    const stale = await inTurn(async () => {
      const settings = await readMusicServerSettings();
      if (server !== serverId(settings)) return true;
      await writeChosenAlbum(game.id, settings, album);
      return false;
    });
    if (stale) return res.status(409).json({ error: SERVER_CHANGED });
    return res.json({ success: true });
  } catch (error) {
    return sendError(res, error, "Failed to remember the album");
  }
});

const AUDIO_TYPE = /^(audio\/|application\/(ogg|octet-stream)\b)/i;
const PASSED_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"];

/** Copies the upstream status and headers to the response and pipes the audio body through. */
function relayUpstream(
  res: Response,
  upstream: globalThis.Response,
  controller: AbortController
): undefined {
  res.status(upstream.status);
  for (const name of PASSED_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  // The body of a 416 is not relayed, so neither is its length.
  if (upstream.status === 416) res.removeHeader("content-length");
  if (!upstream.body || upstream.status === 416) {
    controller.abort();
    res.end();
    return undefined;
  }
  const body = Readable.fromWeb(upstream.body as WebReadableStream);
  body.on("error", () => res.destroy());
  body.pipe(res);
  return undefined;
}

router.get(
  "/api/games/:id/music/tracks/:trackId/stream",
  ...gameRoute,
  async (req: Request, res: Response): Promise<unknown> => {
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    try {
      const { trackId } = req.params as { trackId: string };
      const game = await requireGame(req, res);
      if (!game) return undefined;
      const settings = await readMusicServerSettings();
      if (!isConfigured(settings) || !MUSIC_ID_PATTERN.test(trackId)) {
        return res.status(404).json({ error: "Track not found" });
      }
      // A queued track id means nothing, or another song, on a different server.
      if (req.query.server !== serverId(settings)) {
        return res.status(409).json({ error: SERVER_CHANGED });
      }
      const range = /^bytes=\d*-\d*$/.test(req.headers.range ?? "") ? req.headers.range : undefined;
      // Only the wait for the headers is timed; a long track may stream for as long as it plays.
      const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);
      let upstream: globalThis.Response;
      try {
        upstream = await createMusicProvider(settings).openStream(
          trackId,
          range,
          controller.signal
        );
      } finally {
        clearTimeout(timer);
      }
      const type = upstream.headers.get("content-type") ?? "";
      const playable =
        (upstream.status === 200 || upstream.status === 206) && AUDIO_TYPE.test(type);
      // Subsonic reports errors as a 200 with a JSON body, so the type is checked too.
      if (!playable && upstream.status !== 416) {
        controller.abort();
        return res.status(404).json({ error: "Track not found" });
      }
      return relayUpstream(res, upstream, controller);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        return sendError(res, error, "Failed to stream from the music server");
      }
      res.destroy();
    }
    return undefined;
  }
);

export const musicServerRoutes = router;
