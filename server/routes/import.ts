import { Router } from "express";
import { storage } from "../storage.js";
import { importManager, platformMappingService } from "../services/index.js";
import {
  ARCHIVE_PASSWORD_REQUIRED_PREFIX,
  IncompleteScanError,
  ImportInProgressError,
} from "../services/ImportManager.js";
import { importOperations } from "../services/ImportOperations.js";
import { ArchivePasswordRequiredError } from "../services/ArchiveService.js";
import { routesLogger as logger } from "../logger.js";
import { rescanAllEnabledRootFolders } from "../library-scanner.js";

import z from "zod";
import {
  insertPathMappingSchema,
  insertPlatformMappingSchema,
  updatePathMappingSchema,
  importTransferModeSchema,
  upgradeReplaceModeSchema,
  IMPORT_TRANSFER_MODES,
  GAME_LINK_REQUIRED_STATUS,
} from "../../shared/schema.js";
import path from "node:path";
import fs from "fs-extra";
import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { extractHostnameFromUrl } from "../url-utils.js";
import { MAX_PATTERN_LENGTH, validatePattern } from "../../shared/naming.js";

export const importRouter = Router();

function zodErrorMessage(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join(", ");
}

importRouter.use((req, res, next) => {
  if (!req.user?.id) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  res.locals.userId = req.user.id;
  return next();
});

const importConfigPatchSchema = z
  .object({
    enablePostProcessing: z.boolean().optional(),
    autoUnpack: z.boolean().optional(),
    renamePattern: z
      .string()
      .min(1)
      .max(MAX_PATTERN_LENGTH)
      .superRefine((value, ctx) => {
        for (const message of validatePattern(value).errors) {
          ctx.addIssue({ code: "custom", message });
        }
      })
      .optional(),
    overwriteExisting: z.boolean().optional(),
    transferMode: importTransferModeSchema.optional(),
    importPlatformIds: z.array(z.number().int().min(1)).optional(),
    ignoredExtensions: z.array(z.string().min(1)).optional(),
    minFileSize: z.number().int().min(0).optional(),
    libraryRoot: z.string().min(1).max(1024).optional(),
    autoDeleteAfterImport: z.boolean().optional(),
    sortExtras: z.boolean().optional(),
    upgradeReplaceMode: upgradeReplaceModeSchema.optional(),
    folderForSingleFiles: z.boolean().optional(),
    addonSubfolders: z.boolean().optional(),
    hardlinkOnly: z.boolean().optional(),
  })
  .strict();

const platformMappingPatchSchema = z
  .object({ sourcePlatformName: z.string().min(1).max(100) })
  .strict();

function isPathInside(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  return resolvedCandidate.startsWith(resolvedRoot + path.sep);
}

function resolveProposedPathWithinRoot(libraryRoot: string, rawPath: string): string {
  if (rawPath.startsWith("\\\\") || /^[a-zA-Z]:[\\/]/.test(rawPath)) {
    throw new Error("Invalid proposed path");
  }

  const resolvedRoot = path.resolve(libraryRoot);
  const resolvedTarget = path.isAbsolute(rawPath)
    ? path.resolve(rawPath)
    : path.resolve(resolvedRoot, path.normalize(rawPath).replace(/^[/\\]+/, ""));

  if (!isPathInside(resolvedRoot, resolvedTarget)) {
    throw new Error("Invalid proposed path");
  }

  return resolvedTarget;
}

function parseHostFromUrl(url?: string | null): string | null {
  return extractHostnameFromUrl(url);
}

function translatePathWithMappings(
  remotePath: string,
  mappings: Array<{ remotePath: string; localPath: string; remoteHost?: string | null }>,
  remoteHost?: string | null
): string {
  let bestMatch: { remotePath: string; localPath: string; remoteHost?: string | null } | null =
    null;

  const candidates = mappings.filter((mapping) => {
    if (!mapping.remoteHost) return true;
    return !!remoteHost && mapping.remoteHost === remoteHost;
  });

  for (const mapping of candidates) {
    const prefix = mapping.remotePath.endsWith("/") ? mapping.remotePath : mapping.remotePath + "/";
    if (remotePath === mapping.remotePath || remotePath.startsWith(prefix)) {
      if (!bestMatch || mapping.remotePath.length > bestMatch.remotePath.length) {
        bestMatch = mapping;
      }
    }
  }

  if (!bestMatch) return remotePath;

  const relative = remotePath.substring(bestMatch.remotePath.length).replace(/^[/\\]+/, "");
  return path.join(path.resolve(bestMatch.localPath), relative);
}

async function checkHardlinkPair(
  sourcePath: string,
  targetPath: string
): Promise<{
  sourcePath: string;
  targetPath: string;
  supported: boolean;
  sameDevice: boolean;
  reason?: string;
}> {
  const resolvedSource = path.resolve(sourcePath);
  const resolvedTarget = path.resolve(targetPath);

  let sourceStats: Stats;
  let targetStats: Stats;

  try {
    sourceStats = await fs.stat(resolvedSource);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
    return {
      sourcePath: resolvedSource,
      targetPath: resolvedTarget,
      supported: false,
      sameDevice: false,
      reason: `Source path is not accessible (${code})`,
    };
  }

  try {
    targetStats = await fs.stat(resolvedTarget);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
    return {
      sourcePath: resolvedSource,
      targetPath: resolvedTarget,
      supported: false,
      sameDevice: false,
      reason: `Target path is not accessible (${code})`,
    };
  }

  const sourceDir = sourceStats.isDirectory() ? resolvedSource : path.dirname(resolvedSource);
  const targetDir = targetStats.isDirectory() ? resolvedTarget : path.dirname(resolvedTarget);

  const sameDevice = sourceStats.dev === targetStats.dev;
  if (!sameDevice) {
    return {
      sourcePath: sourceDir,
      targetPath: targetDir,
      supported: false,
      sameDevice,
      reason: "Source and target are on different filesystems/devices",
    };
  }

  const probeSource = path.join(targetDir, `.questarr-hardlink-check-src-${randomUUID()}`);
  const probeLink = path.join(targetDir, `.questarr-hardlink-check-link-${randomUUID()}`);

  try {
    await fs.writeFile(probeSource, "questarr-hardlink-check");
    await fs.link(probeSource, probeLink);
    return {
      sourcePath: sourceDir,
      targetPath: targetDir,
      supported: true,
      sameDevice,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
    return {
      sourcePath: sourceDir,
      targetPath: targetDir,
      supported: false,
      sameDevice,
      reason: `Hardlink probe failed (${code})`,
    };
  } finally {
    await fs.remove(probeLink).catch(() => undefined);
    await fs.remove(probeSource).catch(() => undefined);
  }
}

// --- Mappings Management ---

// Platform Mappings
importRouter.get("/mappings/platforms", async (_req, res) => {
  try {
    const mappings = await storage.getPlatformMappings();
    res.json(mappings);
  } catch (error) {
    logger.error({ error }, "Error fetching platform mappings");
    res.status(500).json({ error: "Failed to fetch platform mappings" });
  }
});

importRouter.post("/mappings/platforms", async (req, res) => {
  try {
    const mapping = insertPlatformMappingSchema.parse(req.body);
    const created = await storage.addPlatformMapping(mapping);
    return res.json(created);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: zodErrorMessage(error) });
    return res.status(500).json({ error: "Failed to create platform mapping" });
  }
});

importRouter.patch("/mappings/platforms/:id", async (req, res) => {
  try {
    const updates = platformMappingPatchSchema.parse(req.body);
    const updated = await platformMappingService.updateMapping(req.params.id, updates);
    if (updated) {
      return res.json(updated);
    } else {
      return res.status(404).json({ error: "Mapping not found" });
    }
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: zodErrorMessage(error) });
    return res.status(500).json({ error: "Failed to update platform mapping" });
  }
});

importRouter.delete("/mappings/platforms/:id", async (req, res) => {
  try {
    const success = await storage.removePlatformMapping(req.params.id);
    if (success) res.json({ success: true });
    else res.status(404).json({ error: "Mapping not found" });
  } catch (error) {
    logger.error({ error }, "Error deleting platform mapping");
    res.status(500).json({ error: "Failed to delete platform mapping" });
  }
});

importRouter.post("/mappings/platforms/init", async (_req, res) => {
  try {
    await platformMappingService.initializeDefaults();
    const mappings = await storage.getPlatformMappings();
    res.json({ success: true, count: mappings.length, mappings });
  } catch (error) {
    logger.error({ error }, "Error initializing platform mapping defaults");
    res.status(500).json({ error: "Failed to initialize defaults" });
  }
});

// Path Mappings
importRouter.get("/mappings/paths", async (_req, res) => {
  try {
    const mappings = await storage.getPathMappings();
    res.json(mappings);
  } catch (error) {
    logger.error({ error }, "Error fetching path mappings");
    res.status(500).json({ error: "Failed to fetch path mappings" });
  }
});

importRouter.post("/mappings/paths", async (req, res) => {
  try {
    const mapping = insertPathMappingSchema.parse(req.body);
    const created = await storage.addPathMapping(mapping);
    return res.json(created);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: zodErrorMessage(error) });
    return res.status(500).json({ error: "Failed to create path mapping" });
  }
});

importRouter.patch("/mappings/paths/:id", async (req, res) => {
  try {
    const updates = updatePathMappingSchema.parse(req.body);
    const updated = await storage.updatePathMapping(req.params.id, updates);
    if (updated) {
      return res.json(updated);
    } else {
      return res.status(404).json({ error: "Mapping not found" });
    }
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: zodErrorMessage(error) });
    logger.error({ error }, "Error updating path mapping");
    return res.status(500).json({ error: "Failed to update path mapping" });
  }
});

importRouter.delete("/mappings/paths/:id", async (req, res) => {
  try {
    const success = await storage.removePathMapping(req.params.id);
    if (success) res.json({ success: true });
    else res.status(404).json({ error: "Mapping not found" });
  } catch (error) {
    logger.error({ error }, "Error deleting path mapping");
    res.status(500).json({ error: "Failed to delete path mapping" });
  }
});

// --- Configuration Management ---

importRouter.get("/config", async (_req, res) => {
  try {
    const userId = res.locals.userId as string;
    const config = await storage.getImportConfig(userId);
    res.json(config);
  } catch (error) {
    logger.error({ error }, "Error fetching import config");
    res.status(500).json({ error: "Failed to fetch import config" });
  }
});

const namingPreviewSchema = z
  .object({ pattern: z.string().min(1).max(MAX_PATTERN_LENGTH) })
  .strict();

importRouter.post("/naming/preview", async (req, res) => {
  try {
    const userId = res.locals.userId as string;
    const { pattern } = namingPreviewSchema.parse(req.body);
    const validation = validatePattern(pattern);
    if (!validation.ok) {
      return res
        .status(400)
        .json({ error: validation.errors.join(", "), errors: validation.errors });
    }
    const samples = await importManager.previewNaming(pattern, userId);
    return res.json({ samples });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: zodErrorMessage(error) });
    }
    logger.error({ error }, "Error previewing naming pattern");
    return res.status(500).json({ error: "Failed to preview naming pattern" });
  }
});

importRouter.patch("/config", async (req, res) => {
  try {
    const userId = res.locals.userId as string;

    const updates = importConfigPatchSchema.parse(req.body);
    const current = await storage.getImportConfig(userId);
    const newConfig = { ...current, ...updates };

    const settingsPatch = {
      enablePostProcessing: newConfig.enablePostProcessing,
      autoUnpack: newConfig.autoUnpack,
      autoDeleteAfterImport: newConfig.autoDeleteAfterImport,
      renamePattern: newConfig.renamePattern,
      overwriteExisting: newConfig.overwriteExisting,
      transferMode: newConfig.transferMode,
      importPlatformIds: newConfig.importPlatformIds,
      ignoredExtensions: newConfig.ignoredExtensions,
      minFileSize: newConfig.minFileSize,
      libraryRoot: newConfig.libraryRoot,
      sortExtras: newConfig.sortExtras,
      upgradeReplaceMode: newConfig.upgradeReplaceMode,
      folderForSingleFiles: newConfig.folderForSingleFiles,
      addonSubfolders: newConfig.addonSubfolders,
      hardlinkOnly: newConfig.hardlinkOnly,
    };

    const existing = await storage.getUserSettings(userId);
    if (existing) {
      // Only what the request changes is written: a field it does not carry must not be
      // overwritten with the value read above, which another request may have changed since.
      await storage.updateUserSettings(userId, updates);
    } else {
      await storage.createUserSettings({ userId, ...settingsPatch });
    }

    // Turning post-processing on is when people start relying on the library,
    // so pick up games already sitting in the root folders right away.
    // Fire-and-forget; progress is available via GET /api/library/scan/status.
    if (newConfig.enablePostProcessing && !current.enablePostProcessing) {
      rescanAllEnabledRootFolders(userId).catch((err) =>
        logger.error({ err }, "rescanAllEnabledRootFolders crashed")
      );
    }
    return res.json(newConfig);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: zodErrorMessage(error) });
    return res.status(500).json({ error: "Failed to update import config" });
  }
});

importRouter.get("/hardlink/check", async (_req, res) => {
  try {
    const userId = res.locals.userId as string;

    const [config, downloaders, mappings] = await Promise.all([
      storage.getImportConfig(userId),
      storage.getEnabledDownloaders(),
      storage.getPathMappings(),
    ]);

    const sourceRoots = Array.from(
      new Set(
        downloaders
          .map((downloader) => {
            if (!downloader.downloadPath) return null;
            const remoteHost = parseHostFromUrl(downloader.url);
            return translatePathWithMappings(downloader.downloadPath, mappings, remoteHost);
          })
          .filter((value): value is string => !!value)
          .map((value) => path.resolve(value))
      )
    );

    if (sourceRoots.length === 0) {
      return res.json({
        generic: {
          targetRoot: config.libraryRoot,
          supportedForAll: null,
          checkedSources: [],
          reason: "No downloader download paths are configured.",
        },
      });
    }

    const genericChecks = await Promise.all(
      sourceRoots.map((sourcePath) => checkHardlinkPair(sourcePath, config.libraryRoot))
    );

    const summarize = (
      checks: Array<{
        sourcePath: string;
        targetPath: string;
        supported: boolean;
        sameDevice: boolean;
        reason?: string;
      }>
    ) => {
      const unsupported = checks.filter((check) => !check.supported);
      return {
        supportedForAll: unsupported.length === 0,
        checkedSources: checks,
        reason:
          unsupported.length === 0
            ? undefined
            : unsupported.map((check) => `${check.sourcePath}: ${check.reason}`).join("; "),
      };
    };

    return res.json({
      generic: {
        targetRoot: config.libraryRoot,
        ...summarize(genericChecks),
      },
    });
  } catch (error) {
    logger.error({ error }, "Error checking hardlink capability");
    return res.status(500).json({ error: "Failed to check hardlink capability" });
  }
});

// --- Operations ---
importRouter.get("/pending", async (_req, res) => {
  try {
    const userId = res.locals.userId as string;
    const [pathReviews, gameLinkReviews, quarantinedReviews] = await Promise.all([
      storage.getPendingImportReviews(userId),
      // Not scoped by userId — a download whose game record is missing has no
      // game row left to determine ownership from. Fine for Questarr's
      // single-user model.
      storage.getUnlinkedImportReviews(),
      storage.getQuarantinedDownloads(userId),
    ]);

    const pathResults = await Promise.all(
      pathReviews.map(async (d) => {
        const game = await storage.getGame(d.gameId);
        const passwordRequired = !!d.errorMessage?.startsWith(ARCHIVE_PASSWORD_REQUIRED_PREFIX);
        return {
          id: d.id,
          gameTitle: game?.title || d.downloadTitle,
          downloadTitle: d.downloadTitle,
          status: d.status,
          downloaderId: d.downloaderId,
          createdAt: d.addedAt,
          errorMessage: passwordRequired
            ? d.errorMessage?.slice(ARCHIVE_PASSWORD_REQUIRED_PREFIX.length)
            : d.errorMessage,
          passwordRequired,
        };
      })
    );

    const gameLinkResults = gameLinkReviews.map((d) => ({
      id: d.id,
      gameTitle: d.downloadTitle,
      downloadTitle: d.downloadTitle,
      status: d.status,
      downloaderId: d.downloaderId,
      createdAt: d.addedAt,
      errorMessage: d.errorMessage,
    }));

    const quarantinedResults = await Promise.all(
      quarantinedReviews.map(async (d) => {
        const game = await storage.getGame(d.gameId);
        return {
          id: d.id,
          gameTitle: game?.title || d.downloadTitle,
          downloadTitle: d.downloadTitle,
          status: d.status,
          downloaderId: d.downloaderId,
          createdAt: d.addedAt,
          errorMessage: d.errorMessage,
        };
      })
    );

    res.json([...gameLinkResults, ...quarantinedResults, ...pathResults]);
  } catch (error) {
    logger.error({ error }, "Error fetching pending imports");
    res.status(500).json({ error: "Internal server error" });
  }
});

importRouter.delete("/:id", async (req, res) => {
  const { id } = req.params;
  try {
    const userId = res.locals.userId as string;
    const download = await storage.getGameDownload(id, userId);
    if (download) {
      await storage.updateGameDownloadStatus(id, "completed");
      return res.json({ success: true });
    }

    // getGameDownload(id, userId) scopes ownership by joining through the
    // download's game — but a game_link_required download has no game row
    // to join against (that's the whole point of the status), so it can
    // never be found that way. Fall back to an unscoped lookup, but only
    // accept it if the record is actually game_link_required, so this can't
    // be used to bypass ownership scoping for any other download.
    const unscoped = await storage.getGameDownload(id);
    if (unscoped?.status !== GAME_LINK_REQUIRED_STATUS) {
      return res.status(404).json({ error: "Download not found" });
    }

    // Transition atomically (conditional on still being game_link_required)
    // rather than check-then-set: a concurrent POST /:id/link could relink
    // this same download in the gap between the check above and a plain
    // update, and an unconditional "completed" write here would silently
    // clobber that relink instead of just dismissing an unlinked download.
    const skipped = await storage.completeUnlinkedGameDownload(id);
    if (!skipped) {
      return res
        .status(409)
        .json({ error: "Download was linked to a game before it could be skipped" });
    }
    return res.json({ success: true });
  } catch (error) {
    logger.error({ error }, "Error skipping import");
    return res.status(500).json({ error: "Internal server error" });
  }
});

// Links a "game_link_required" download to the given game, then drops it back
// into the normal manual_review_required path-review flow (GET /:id/plan,
// POST /:id/confirm) so the rest of the import pipeline is reused unchanged.
importRouter.post("/:id/link", async (req, res) => {
  const { id } = req.params;
  try {
    const schema = z.object({ gameId: z.string().min(1) });
    const { gameId } = schema.parse(req.body);

    const download = await storage.getGameDownload(id);
    if (!download) {
      return res.status(404).json({ error: "Download not found" });
    }
    if (download.status !== GAME_LINK_REQUIRED_STATUS) {
      return res.status(400).json({ error: "This download does not need to be linked to a game" });
    }

    const game = await storage.getGame(gameId);
    if (!game) {
      return res.status(404).json({ error: "Game not found" });
    }

    const updated = await storage.relinkGameDownload(id, gameId);
    if (!updated) {
      // Passed the game_link_required check above but the conditional update
      // still matched nothing — another request already relinked (or otherwise
      // moved on) this download between the check and the write.
      return res
        .status(409)
        .json({ error: "This download was already linked to a game by another request" });
    }
    return res.json({ success: true, download: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: zodErrorMessage(error) });
    }
    logger.error({ error }, "Error linking download to game");
    return res.status(500).json({ error: "Internal server error" });
  }
});

importRouter.get("/:id/plan", async (req, res) => {
  const { id } = req.params;
  try {
    const userId = res.locals.userId as string;
    const overrideSource =
      typeof req.query.sourcePath === "string" ? req.query.sourcePath : undefined;
    const plan = await importManager.planConfirmImport(id, overrideSource, userId);
    return res.json(plan);
  } catch (error) {
    if (error instanceof Error && error.message.includes("not found"))
      return res.status(404).json({ error: error.message });
    logger.error({ error }, "Error planning import");
    return res.status(500).json({ error: "Internal server error" });
  }
});

// Status of a tracked manual import. Scoped to the caller: another user's id answers 404.
importRouter.get("/operations/:operationId", (req, res) => {
  const op = importOperations.get(req.params.operationId, res.locals.userId as string);
  if (!op) return res.status(404).json({ error: "Operation not found" });
  return res.json(op);
});

// Latest tracked import for a download, so the dialog can restore progress after a reload.
importRouter.get("/:id/operation", (req, res) => {
  const op = importOperations.latestForDownload(req.params.id, res.locals.userId as string);
  if (!op) return res.status(404).json({ error: "No import operation for this download" });
  return res.json(op);
});

// Only messages written for the user are forwarded; anything else (fs errors with
// server paths, driver output) stays in the log and the operation gets a generic text.
function operationFailureMessage(error: unknown): string {
  const userFacing =
    error instanceof ArchivePasswordRequiredError ||
    error instanceof IncompleteScanError ||
    error instanceof ImportInProgressError ||
    (error instanceof Error &&
      /^(Source path could not be resolved|This download was flagged)/.test(error.message));
  return userFacing && error instanceof Error
    ? error.message
    : "Import failed. See the pending import or the server logs for details.";
}

function confirmErrorResponse(error: unknown): { status: number; body: object } | null {
  if (error instanceof z.ZodError) return { status: 400, body: { error: error.issues } };
  if (error instanceof ArchivePasswordRequiredError) {
    return { status: 400, body: { error: error.message, passwordRequired: true } };
  }
  if (error instanceof IncompleteScanError || error instanceof ImportInProgressError) {
    return { status: 409, body: { error: error.message } };
  }
  if (!(error instanceof Error)) return null;
  if (
    error.message === "Invalid proposed path" ||
    error.message === "Confirmation requires a plan" ||
    error.message.startsWith("Source path could not be resolved")
  ) {
    return { status: 400, body: { error: error.message } };
  }
  if (error.message.includes("not found")) return { status: 404, body: { error: error.message } };
  return null;
}

importRouter.post("/:id/confirm", async (req, res) => {
  const { id } = req.params;
  try {
    const userId = res.locals.userId as string;

    const schema = z.object({
      strategy: z.enum(["pc"] as const),
      proposedPath: z.string(),
      originalPath: z.string().optional(),
      transferMode: z.enum(IMPORT_TRANSFER_MODES).optional(),
      unpack: z.boolean().optional(),
      // Only meaningful when unpack is true and the archive is encrypted. Never persisted —
      // consumed once by confirmImport() to try extraction, then dropped. A NUL byte would
      // reach execFile's args array unchanged and throw ERR_INVALID_ARG_VALUE deep inside
      // ArchiveService rather than failing here with a clean validation error.
      password: z
        .string()
        .max(1024)
        .refine((value) => !value.includes("\0"), "Password must not contain null characters")
        .optional(),
    });

    const body = schema.parse(req.body);
    const config = await storage.getImportConfig(userId);
    const targetRoot = config.libraryRoot;
    const safeProposedPath = resolveProposedPathWithinRoot(targetRoot, body.proposedPath);

    // Validate the download up front so an unknown/foreign id still answers 404 at once;
    // everything else (hash, scan, extraction, transfer) runs as a tracked background
    // operation the client polls, since it can take minutes on large or slow storage.
    const download = await storage.getGameDownload(id, userId);
    if (!download) {
      return res.status(404).json({ error: `Download ${id} not found` });
    }
    const running = importOperations.latestForDownload(id, userId);
    if (running?.status === "running") {
      return res
        .status(409)
        .json({ error: "An import of this download is already running", operationId: running.id });
    }

    const operation = importOperations.create(id, userId ?? null);
    const progress = importOperations.progressFor(operation.id);
    void importManager
      .confirmImport(
        id,
        {
          strategy: body.strategy,
          originalPath: body.originalPath ?? "",
          proposedPath: safeProposedPath,
          needsReview: false,
          reviewReason: "Manual Confirmation",
          transferMode: body.transferMode,
          unpack: body.unpack,
          password: body.password,
        },
        userId,
        progress
      )
      .then(() => importOperations.complete(operation.id))
      .catch((error: unknown) => {
        const message = operationFailureMessage(error);
        importOperations.fail(operation.id, message, {
          passwordRequired: error instanceof ArchivePasswordRequiredError,
          incompleteScan: error instanceof IncompleteScanError,
        });
        logger.warn({ error, operationId: operation.id }, "Manual import operation failed");
      });

    return res.status(202).json({ success: true, operationId: operation.id });
  } catch (error) {
    const mapped = confirmErrorResponse(error);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    logger.error({ error }, "Error confirming import");
    return res.status(500).json({ error: "Internal server error" });
  }
});
