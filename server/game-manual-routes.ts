import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import {
  sensitiveEndpointLimiter,
  sanitizeGameId,
  sanitizeManualId,
  validateRequest,
} from "./middleware.js";
import { screenshotDirForGame } from "./game-journal-routes.js";
import { updateGameManualSchema, type User } from "../shared/schema.js";

const router = Router();

/** Largest manual we accept. Scanned manuals are big, but this keeps memory use bounded. */
export const MAX_MANUAL_BYTES = 40_000_000;

/**
 * Manuals sit in a subfolder of the game's screenshot directory, so the backup (which copies the
 * whole screenshots folder) and the game-deletion cleanup already cover them.
 */
export function manualDirForGame(gameId: string): string {
  return path.join(screenshotDirForGame(gameId), "manuals");
}

/**
 * True for a real PDF: starts with the %PDF- header and has an %%EOF marker near the end.
 * The magic-byte sniff happens separately; this rejects truncated or spliced files.
 */
export function looksLikePdf(buffer: Buffer): boolean {
  if (buffer.length < 16 || buffer.subarray(0, 5).toString("latin1") !== "%PDF-") return false;
  const tail = buffer.subarray(Math.max(0, buffer.length - 2048)).toString("latin1");
  return tail.includes("%%EOF");
}

function titleFromFileName(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/")).replace(/\.pdf$/i, "");
  const cleaned = Array.from(base)
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join("")
    .trim();
  return cleaned.slice(0, 200) || "Manual";
}

const manualUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MANUAL_BYTES, files: 1, fields: 1, fieldSize: 1024 },
  fileFilter: (_req, file, cb) => {
    // First pass on the declared type only; the authoritative check is on the bytes.
    if (file.mimetype === "application/pdf") return cb(null, true);
    cb(new Error("Only PDF files are allowed"));
  },
});

function resolveWithinDir(dir: string, filePath: string): string {
  const resolvedDir = path.resolve(dir);
  const resolvedPath = path.resolve(filePath);
  if (resolvedPath !== resolvedDir && !resolvedPath.startsWith(resolvedDir + path.sep)) {
    throw new Error("Resolved path escapes the manuals directory");
  }
  return resolvedPath;
}

async function requireOwnedGame(req: Request, res: Response): Promise<string | null> {
  const { id } = req.params as { id: string };
  const user = req.user as User;
  const game = await storage.getGame(id);
  if (!game || game.userId !== user.id) {
    res.status(404).json({ error: "Game not found" });
    return null;
  }
  return id;
}

router.get(
  "/api/games/:id/manuals",
  authenticateToken,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await requireOwnedGame(req, res);
      if (!gameId) return;
      const user = req.user as User;
      const manuals = await storage.getGameManuals(gameId, user.id);
      return res.json(
        manuals.map(({ filePath: _filePath, ...m }) => ({
          ...m,
          url: `/api/games/${gameId}/manuals/${m.id}/file`,
        }))
      );
    } catch (error) {
      routesLogger.error({ error }, "Error fetching manuals");
      return res.status(500).json({ error: "Failed to fetch manuals" });
    }
  }
);

router.post(
  "/api/games/:id/manuals",
  authenticateToken,
  sensitiveEndpointLimiter,
  sanitizeGameId,
  validateRequest,
  (req: Request, res: Response, next: NextFunction) =>
    manualUpload.single("file")(req, res, (err: unknown) => {
      if (err) {
        const tooLarge = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE";
        const message = tooLarge
          ? `Manuals can be at most ${MAX_MANUAL_BYTES / 1_000_000} MB`
          : err instanceof Error
            ? err.message
            : "Invalid upload";
        return res.status(tooLarge ? 413 : 400).json({ error: message });
      }
      return next();
    }),
  async (req: Request, res: Response) => {
    try {
      const gameId = await requireOwnedGame(req, res);
      if (!gameId) return;
      const user = req.user as User;

      if (!req.file) return res.status(400).json({ error: "A PDF file is required" });

      const detected = await fileTypeFromBuffer(req.file.buffer);
      if (detected?.mime !== "application/pdf" || !looksLikePdf(req.file.buffer)) {
        return res.status(400).json({ error: "The file is not a valid PDF" });
      }

      const rawTitle = typeof req.body.title === "string" ? req.body.title.trim() : "";
      const title = rawTitle.slice(0, 200) || titleFromFileName(req.file.originalname);

      const dir = manualDirForGame(gameId);
      await fs.promises.mkdir(dir, { recursive: true });
      const filePath = resolveWithinDir(dir, path.join(dir, `${randomUUID()}.pdf`));
      await fs.promises.writeFile(filePath, req.file.buffer);

      const manual = await storage
        .addGameManual({
          gameId,
          userId: user.id,
          filePath,
          title,
          fileSize: req.file.buffer.length,
        })
        .catch(async (error: unknown) => {
          await fs.promises.unlink(filePath).catch((cleanupError: unknown) => {
            routesLogger.warn(
              { error: cleanupError, filePath },
              "Failed to remove orphaned manual"
            );
          });
          throw error;
        });

      const { filePath: _filePath, ...rest } = manual;
      return res
        .status(201)
        .json({ ...rest, url: `/api/games/${gameId}/manuals/${manual.id}/file` });
    } catch (error) {
      routesLogger.error({ error }, "Error uploading manual");
      return res.status(500).json({ error: "Failed to upload manual" });
    }
  }
);

router.get(
  "/api/games/:id/manuals/:manualId/file",
  authenticateToken,
  sanitizeGameId,
  sanitizeManualId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await requireOwnedGame(req, res);
      if (!gameId) return;
      const user = req.user as User;
      const manuals = await storage.getGameManuals(gameId, user.id);
      const manual = manuals.find((m) => m.id === req.params.manualId);
      if (!manual) return res.status(404).json({ error: "Manual not found" });

      const filePath = resolveWithinDir(manualDirForGame(gameId), manual.filePath);
      // Served as a PDF only, never sniffed into something else, and sandboxed in case the file
      // is opened directly in a tab.
      return res.sendFile(
        filePath,
        {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
          },
        },
        (error) => {
          if (error) {
            routesLogger.error({ error }, "Error sending manual file");
            if (!res.headersSent) res.status(404).json({ error: "Manual file not found" });
          }
        }
      );
    } catch (error) {
      routesLogger.error({ error }, "Error fetching manual file");
      return res.status(500).json({ error: "Failed to fetch manual" });
    }
  }
);

router.patch(
  "/api/games/:id/manuals/:manualId",
  authenticateToken,
  sanitizeGameId,
  sanitizeManualId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await requireOwnedGame(req, res);
      if (!gameId) return;
      const user = req.user as User;
      const parsed = updateGameManualSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "A title is required" });

      const updated = await storage.renameGameManual(
        req.params.manualId as string,
        gameId,
        user.id,
        parsed.data.title
      );
      if (!updated) return res.status(404).json({ error: "Manual not found" });
      const { filePath: _filePath, ...rest } = updated;
      return res.json({ ...rest, url: `/api/games/${gameId}/manuals/${updated.id}/file` });
    } catch (error) {
      routesLogger.error({ error }, "Error renaming manual");
      return res.status(500).json({ error: "Failed to rename manual" });
    }
  }
);

router.delete(
  "/api/games/:id/manuals/:manualId",
  authenticateToken,
  sanitizeGameId,
  sanitizeManualId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await requireOwnedGame(req, res);
      if (!gameId) return;
      const user = req.user as User;
      const deleted = await storage.deleteGameManual(
        req.params.manualId as string,
        gameId,
        user.id
      );
      if (!deleted) return res.status(404).json({ error: "Manual not found" });

      try {
        await fs.promises.unlink(resolveWithinDir(manualDirForGame(gameId), deleted.filePath));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          routesLogger.warn({ error, manualId: deleted.id }, "Failed to delete manual file");
        }
      }
      return res.status(204).send();
    } catch (error) {
      routesLogger.error({ error }, "Error deleting manual");
      return res.status(500).json({ error: "Failed to delete manual" });
    }
  }
);

export { router as gameManualRoutes };
