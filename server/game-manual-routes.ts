import { Router, type Request, type Response, type NextFunction } from "express";
import { body } from "express-validator";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import { storage } from "./storage.js";
import { authenticateToken } from "./auth.js";
import { routesLogger } from "./logger.js";
import { withGameMediaLock } from "./game-media-lock.js";
import { requireOwnedGame, resolveWithinDir } from "./game-route-helpers.js";
import {
  sensitiveEndpointLimiter,
  sanitizeGameId,
  sanitizeManualId,
  validateRequest,
} from "./middleware.js";
import { screenshotDirForGame } from "./game-journal-routes.js";
import {
  downloadManual,
  isValidIdentifier,
  ManualNotFoundError,
  ManualTooLargeError,
  searchManuals,
} from "./internet-archive.js";
import { updateGameManualSchema, type GameManual, type User } from "../shared/schema.js";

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

/**
 * Writes a validated PDF into the game's manuals folder and records it. Runs under the game's media
 * lock and returns null when the game was deleted in the meantime, so no orphan file is left.
 */
async function saveManualPdf(
  gameId: string,
  userId: string,
  buffer: Buffer,
  title: string
): Promise<GameManual | null> {
  return withGameMediaLock(gameId, async () => {
    const game = await storage.getGame(gameId);
    if (game?.userId !== userId) return null;
    return writeManualPdf(gameId, userId, buffer, title);
  });
}

async function writeManualPdf(
  gameId: string,
  userId: string,
  buffer: Buffer,
  title: string
): Promise<GameManual> {
  const dir = manualDirForGame(gameId);
  await fs.promises.mkdir(dir, { recursive: true });
  // Only the file name is stored, so the library keeps working when a backup is restored under a
  // different configuration directory.
  const fileName = `${randomUUID()}.pdf`;
  const filePath = resolveWithinDir(dir, path.join(dir, fileName));
  try {
    await fs.promises.writeFile(filePath, buffer);
    return await storage.addGameManual({
      gameId,
      userId,
      filePath: fileName,
      title,
      fileSize: buffer.length,
    });
  } catch (error) {
    // A failed write can leave a partial file, and a failed insert leaves an unrecorded one.
    try {
      await fs.promises.unlink(filePath);
    } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") {
        routesLogger.warn({ error: cleanupError, filePath }, "Failed to remove orphaned manual");
        // Under the game's media lock already; remembered so a later list or delete retries it.
        await rememberPendingDelete(gameId, fileName);
      }
    }
    throw error;
  }
}

/** The stored file name of a manual, resolved inside the game's manuals folder. */
function manualFilePath(gameId: string, storedName: string): string {
  const dir = manualDirForGame(gameId);
  return resolveWithinDir(dir, path.join(dir, storedName));
}

/** Names of PDFs whose removal failed after their row was deleted; retried by the sweep. */
const PENDING_DELETE_FILE = ".pending-delete";

async function readPendingDeletes(dir: string): Promise<string[]> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(path.join(dir, PENDING_DELETE_FILE), "utf8");
  } catch (error) {
    // Only a missing file means "nothing pending"; anything else must not look like an empty list.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return raw.split("\n").filter((name) => /^[\w-]+\.pdf$/i.test(name));
}

async function writePendingDeletes(dir: string, names: string[]): Promise<void> {
  const file = path.join(dir, PENDING_DELETE_FILE);
  if (names.length === 0) {
    await fs.promises.rm(file, { force: true });
    return;
  }
  // Written beside the list and renamed over it, so a failed write keeps the old list intact.
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(temp, names.join("\n") + "\n");
    await fs.promises.rename(temp, file);
  } catch (error) {
    await fs.promises.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function rememberPendingDelete(gameId: string, name: string): Promise<void> {
  try {
    const dir = manualDirForGame(gameId);
    await writePendingDeletes(dir, [...(await readPendingDeletes(dir)), name]);
  } catch (error) {
    routesLogger.error(
      { error, gameId, name },
      "Could not record a pending manual deletion; remove the PDF by hand"
    );
  }
}

/**
 * Removes the PDFs whose deletion failed earlier. Only files recorded as pending are touched, so a
 * PDF that merely has no row (for example after restoring an older database) is never deleted.
 * Runs under the game's media lock; best effort.
 */
async function sweepPendingManualDeletes(gameId: string, userId: string): Promise<void> {
  try {
    await withGameMediaLock(gameId, async () => {
      const dir = manualDirForGame(gameId);
      const pending = await readPendingDeletes(dir);
      if (pending.length === 0) return;
      const known = new Set((await storage.getGameManuals(gameId, userId)).map((m) => m.filePath));
      const stillPending: string[] = [];
      for (const name of pending) {
        if (known.has(name)) continue; // A row points at it again: keep the file.
        try {
          await fs.promises.rm(resolveWithinDir(dir, path.join(dir, name)), { force: true });
        } catch (error) {
          routesLogger.warn({ error, gameId, name }, "Manual file is still not removable");
          stillPending.push(name);
        }
      }
      await writePendingDeletes(dir, stillPending);
    });
  } catch (error) {
    routesLogger.warn({ error, gameId }, "Could not retry pending manual deletions");
  }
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
      await sweepPendingManualDeletes(gameId, user.id);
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

      const manual = await saveManualPdf(gameId, user.id, req.file.buffer, title);
      if (!manual) return res.status(404).json({ error: "Game not found" });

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
  "/api/games/:id/manuals/search",
  authenticateToken,
  sensitiveEndpointLimiter,
  sanitizeGameId,
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await requireOwnedGame(req, res);
      if (!gameId) return;
      const game = await storage.getGame(gameId);
      if (!game) return res.status(404).json({ error: "Game not found" });
      return res.json({ results: await searchManuals(game.title) });
    } catch (error) {
      routesLogger.error({ error }, "Error searching manuals");
      return res.status(502).json({ error: "Could not search the Internet Archive" });
    }
  }
);

router.post(
  "/api/games/:id/manuals/import",
  authenticateToken,
  sensitiveEndpointLimiter,
  sanitizeGameId,
  body("identifier")
    .isString()
    .custom((value: string) => isValidIdentifier(value)),
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const gameId = await requireOwnedGame(req, res);
      if (!gameId) return;
      const user = req.user as User;

      const { buffer, title } = await downloadManual(req.body.identifier, MAX_MANUAL_BYTES);
      const detected = await fileTypeFromBuffer(buffer);
      if (detected?.mime !== "application/pdf" || !looksLikePdf(buffer)) {
        return res.status(422).json({ error: "The downloaded file is not a valid PDF" });
      }

      const manual = await saveManualPdf(gameId, user.id, buffer, title);
      if (!manual) return res.status(404).json({ error: "Game not found" });
      const { filePath: _filePath, ...rest } = manual;
      return res
        .status(201)
        .json({ ...rest, url: `/api/games/${gameId}/manuals/${manual.id}/file` });
    } catch (error) {
      if (error instanceof ManualTooLargeError) {
        return res
          .status(413)
          .json({ error: `Manuals can be at most ${MAX_MANUAL_BYTES / 1_000_000} MB` });
      }
      if (error instanceof ManualNotFoundError) {
        return res.status(404).json({ error: error.message });
      }
      routesLogger.error({ error }, "Error importing manual");
      return res.status(502).json({ error: "Could not import the manual" });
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

      const filePath = manualFilePath(gameId, manual.filePath);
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
      if (!parsed.success)
        return res.status(400).json({ error: "A title of 1 to 200 characters is required" });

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
      const manuals = await storage.getGameManuals(gameId, user.id);
      const manual = manuals.find((m) => m.id === req.params.manualId);
      if (!manual) return res.status(404).json({ error: "Manual not found" });

      // The row goes first, under the game's media lock: a failed row delete then leaves both the
      // entry and its PDF intact, and a leftover file after a successful delete is only logged.
      await withGameMediaLock(gameId, async () => {
        await storage.deleteGameManual(manual.id, gameId, user.id);
        try {
          await fs.promises.unlink(manualFilePath(gameId, manual.filePath));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
          routesLogger.warn({ error, manualId: manual.id }, "Failed to delete manual file");
          // Remembered so a later list or delete retries it.
          await rememberPendingDelete(gameId, manual.filePath);
        }
      });
      // PDFs whose unlink failed earlier are retried here.
      await sweepPendingManualDeletes(gameId, user.id);
      return res.status(204).send();
    } catch (error) {
      routesLogger.error({ error }, "Error deleting manual");
      return res.status(500).json({ error: "Failed to delete manual" });
    }
  }
);

export { router as gameManualRoutes };
