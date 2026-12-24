import { Router, type Request, type Response } from "express";
import path from "node:path";
import z from "zod";
import fs from "fs-extra";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { sanitizeGameId, sensitiveEndpointLimiter, validateRequest } from "./middleware.js";
import { assertWithinRoots, isSensitivePath } from "./path-security.js";
import { AUDIO_MIME_TYPES, decodeTrackId, getSoundtrack } from "./soundtrack.js";
import { withTags } from "./soundtrack-tags.js";
import type { User } from "../shared/schema.js";

const router = Router();

/**
 * Parses a single "bytes=a-b" Range header. Returns null when there is none (or it is not a form
 * we serve, in which case the whole file is sent) and "unsatisfiable" when it lies past the end.
 */
export function parseByteRange(
  header: string | undefined,
  size: number
): { start: number; end: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (match[1] === "" && match[2] === "")) return null;
  let start: number;
  let end: number;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix === 0) return "unsatisfiable";
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start >= size) return "unsatisfiable";
  // An inverted range (last < first) is invalid and ignored, so the whole file is sent.
  if (start > end) return null;
  return { start, end };
}

/**
 * The game's folder, if it may be read: "none" when there is nothing on disk (or it lies outside
 * the library root), "forbidden" when it points somewhere sensitive.
 */
export async function readableGameFolder(
  game: { libraryPath?: string | null },
  userId: string
): Promise<{ folder: string } | "none" | "forbidden"> {
  if (!game.libraryPath || !(await fs.pathExists(game.libraryPath))) return "none";
  // Same authority as the game-files scan: the folder must sit inside the library root that is
  // configured now, so a game kept at an old path cannot be read after the root moves.
  const importConfig = await storage.getImportConfig(userId);
  const [libraryRoot, folder] = await Promise.all([
    importConfig?.libraryRoot
      ? fs.realpath(importConfig.libraryRoot).catch(() => null)
      : Promise.resolve(null),
    fs.realpath(game.libraryPath).catch(() => null),
  ]);
  const relative = libraryRoot && folder ? path.relative(libraryRoot, folder) : null;
  if (
    relative === null ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return "none";
  }
  if (await isSensitivePath(game.libraryPath)) return "forbidden";
  return { folder: game.libraryPath };
}

/** Returns the game's folder when the game belongs to the user and has one on disk. */
async function requireGameFolder(
  req: Request,
  res: Response,
  forStream = false
): Promise<string | null> {
  const { id } = req.params as { id: string };
  const user = req.user as User;
  const game = await storage.getGame(id);
  if (!game || game.userId !== user.id) {
    res.status(404).json({ error: "Game not found" });
    return null;
  }
  const access = await readableGameFolder(game, user.id);
  if (access === "forbidden") {
    res.status(403).json({ error: "Game folder is not accessible" });
    return null;
  }
  if (access === "none") {
    if (forStream) res.status(404).json({ error: "Track not found" });
    else res.json({ tracks: [] });
    return null;
  }
  return access.folder;
}

router.get(
  "/api/games/:id/soundtrack",
  authenticateToken,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const folder = await requireGameFolder(req, res);
      if (!folder) return;
      const { id } = req.params as { id: string };
      const tracks = await getSoundtrack(folder);
      res.json({ tracks: await withTags(id, folder, tracks, { complete: true }) });
    } catch (error) {
      routesLogger.error({ error }, "Error listing soundtrack");
      res.status(500).json({ error: "Failed to list soundtrack" });
    }
  }
);

/**
 * True when the track sits inside the game folder and no part of its path is a link, matching the
 * discovery policy that skips symlinks even when they stay inside the game folder.
 */
async function isUnlinkedTrackPath(filePath: string, root: string): Promise<boolean> {
  try {
    await assertWithinRoots(filePath, [root], "Track is outside the game folder");
    const [realFile, realRoot] = await Promise.all([fs.realpath(filePath), fs.realpath(root)]);
    return realFile === path.join(realRoot, path.relative(root, filePath));
  } catch {
    return false;
  }
}

router.get(
  "/api/games/:id/soundtrack/tracks/:trackId/stream",
  authenticateToken,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { trackId } = req.params as { trackId: string };
      const relative = decodeTrackId(trackId);
      const mime = relative ? AUDIO_MIME_TYPES[path.extname(relative).toLowerCase()] : undefined;
      if (!relative || !mime) return res.status(404).json({ error: "Track not found" });

      const folder = await requireGameFolder(req, res, true);
      if (!folder) return;

      const root = path.resolve(folder);
      const filePath = path.resolve(root, relative);
      if (!(await isUnlinkedTrackPath(filePath, root))) {
        return res.status(404).json({ error: "Track not found" });
      }
      // Open once without following a link in the last path segment, then check and stream that
      // same descriptor, so the file cannot be swapped for a link between the check and the read.
      let handle: fs.promises.FileHandle;
      try {
        handle = await fs.promises.open(
          filePath,
          fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
        );
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP" || code === "EACCES") {
          return res.status(404).json({ error: "Track not found" });
        }
        throw error;
      }
      let streaming = false;
      try {
        const stat = await handle.stat();
        // The descriptor must still be the file the checks above looked at.
        const onDisk = await fs.lstat(filePath).catch(() => null);
        if (
          !stat.isFile() ||
          !onDisk?.isFile() ||
          onDisk.ino !== stat.ino ||
          onDisk.dev !== stat.dev
        ) {
          return res.status(404).json({ error: "Track not found" });
        }

        const range = parseByteRange(req.headers.range, stat.size);
        res.type(mime);
        // Not cacheable: a cached copy would be served without the ownership check above.
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Accept-Ranges", "bytes");
        if (range === "unsatisfiable") {
          res.setHeader("Content-Range", `bytes */${stat.size}`);
          return res.status(416).end();
        }
        const start = range?.start ?? 0;
        const end = range?.end ?? stat.size - 1;
        if (range) {
          res.status(206);
          res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
        }
        res.setHeader("Content-Length", String(stat.size === 0 ? 0 : end - start + 1));
        if (stat.size === 0) return res.end();

        // The client may have left during the awaited checks; then there is nothing to stream to.
        if (res.destroyed) return;

        const stream = handle.createReadStream({ start, end, autoClose: true });
        streaming = true;
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        stream.pipe(res);
        return;
      } finally {
        if (!streaming) await handle.close().catch(() => undefined);
      }
    } catch (error) {
      routesLogger.error({ error }, "Error streaming soundtrack track");
      return res.status(500).json({ error: "Failed to stream track" });
    }
  }
);

const ENABLED_KEY = "soundtrack.enabled";
const HOVER_PREVIEW_KEY = "soundtrack.hoverPreview";

const settingsSchema = z
  .object({ enabled: z.boolean().optional(), hoverPreview: z.boolean().optional() })
  .strict();

/** Soundtrack features are on unless switched off; the hover preview is off unless switched on. */
async function readSoundtrackSettings() {
  const [enabled, hoverPreview] = await Promise.all([
    storage.getSystemConfig(ENABLED_KEY),
    storage.getSystemConfig(HOVER_PREVIEW_KEY),
  ]);
  return { enabled: enabled !== "false", hoverPreview: hoverPreview === "true" };
}

router.get("/api/settings/soundtrack", authenticateToken, async (_req, res) => {
  try {
    res.json(await readSoundtrackSettings());
  } catch (error) {
    routesLogger.error({ error }, "Error reading soundtrack settings");
    res.status(500).json({ error: "Failed to read soundtrack settings" });
  }
});

router.put(
  "/api/settings/soundtrack",
  sensitiveEndpointLimiter,
  authenticateToken,
  async (req: Request, res: Response) => {
    const body = settingsSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: "Invalid soundtrack settings" });
    try {
      const { enabled, hoverPreview } = body.data;
      if (enabled !== undefined) await storage.setSystemConfig(ENABLED_KEY, String(enabled));
      if (hoverPreview !== undefined) {
        await storage.setSystemConfig(HOVER_PREVIEW_KEY, String(hoverPreview));
      }
      return res.json(await readSoundtrackSettings());
    } catch (error) {
      routesLogger.error({ error }, "Error saving soundtrack settings");
      return res.status(500).json({ error: "Failed to save soundtrack settings" });
    }
  }
);

export const soundtrackRoutes = router;
