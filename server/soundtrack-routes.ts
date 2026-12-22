import { Router, type Request, type Response } from "express";
import path from "node:path";
import fs from "fs-extra";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { sanitizeGameId, validateRequest } from "./middleware.js";
import { assertWithinRoots, isSensitivePath } from "./path-security.js";
import { AUDIO_MIME_TYPES, decodeTrackId, getSoundtrack } from "./soundtrack.js";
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
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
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
  if (!game.libraryPath || !(await fs.pathExists(game.libraryPath))) {
    if (forStream) res.status(404).json({ error: "Track not found" });
    else res.json({ tracks: [] });
    return null;
  }
  if (await isSensitivePath(game.libraryPath)) {
    res.status(403).json({ error: "Game folder is not accessible" });
    return null;
  }
  return game.libraryPath;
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
      res.json({ tracks: await getSoundtrack(folder) });
    } catch (error) {
      routesLogger.error({ error }, "Error listing soundtrack");
      res.status(500).json({ error: "Failed to list soundtrack" });
    }
  }
);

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
      try {
        await assertWithinRoots(filePath, [root], "Track is outside the game folder");
      } catch {
        return res.status(404).json({ error: "Track not found" });
      }
      // Open once without following a link in the last path segment, then check and stream that
      // same descriptor, so the file cannot be swapped for a link between the check and the read.
      let handle: fs.promises.FileHandle;
      try {
        handle = await fs.promises.open(
          filePath,
          fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
        );
      } catch {
        return res.status(404).json({ error: "Track not found" });
      }
      let streaming = false;
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) return res.status(404).json({ error: "Track not found" });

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

        streaming = true;
        const stream = handle.createReadStream({ start, end, autoClose: true });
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

export const soundtrackRoutes = router;
