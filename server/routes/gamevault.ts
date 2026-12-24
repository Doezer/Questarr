import fs from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import z from "zod";
import { routesLogger as logger } from "../logger.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import { gameVaultClient, readGameVaultSettings, writeGameVaultSettings } from "../gamevault.js";
import { stripTrailingSlashes } from "../retrom.js";

export const gameVaultRouter = Router();

const REDACTED = "********";

const urlSchema = z
  .string()
  .trim()
  .max(1024)
  .refine((value) => value === "" || /^https?:\/\//i.test(value), {
    message: "URL must start with http:// or https://",
  })
  .refine((value) => value === "" || !/[?#]/.test(value), {
    message: "URL must not contain a query string or fragment",
  });

const folderSchema = z
  .string()
  .trim()
  .max(1024)
  .refine((value) => value === "" || (path.isAbsolute(value) && !value.includes("\0")), {
    message: "The files folder must be an absolute path",
  });

const settingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    url: urlSchema.optional(),
    username: z.string().trim().max(256).optional(),
    password: z.string().max(512).optional(),
    filesFolder: folderSchema.optional(),
    placement: z.enum(["hardlink", "copy"]).optional(),
    syncAfterImport: z.boolean().optional(),
  })
  .strict();

const testSchema = z
  .object({
    url: urlSchema.optional(),
    username: z.string().trim().max(256).optional(),
    password: z.string().max(512).optional(),
    filesFolder: folderSchema.optional(),
  })
  .strict();

gameVaultRouter.use((req, res, next) => {
  if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
  return next();
});

gameVaultRouter.get("/", async (_req, res) => {
  try {
    const settings = await readGameVaultSettings();
    res.json({ ...settings, password: settings.password ? REDACTED : "" });
  } catch (error) {
    logger.error({ error }, "Failed to read GameVault settings");
    res.status(500).json({ error: "Failed to read GameVault settings" });
  }
});

gameVaultRouter.post("/", async (req, res) => {
  try {
    const { password, ...rest } = settingsSchema.parse(req.body);
    const keepsPassword = password === undefined || password === REDACTED || password === "";
    if (keepsPassword && (rest.url !== undefined || rest.username !== undefined)) {
      // The saved password is only ever sent to the saved URL and username.
      const saved = await readGameVaultSettings();
      const urlChanged = rest.url !== undefined && stripTrailingSlashes(rest.url) !== saved.url;
      const userChanged = rest.username !== undefined && rest.username !== saved.username;
      if (saved.password && (urlChanged || userChanged)) {
        return res
          .status(400)
          .json({ error: "Enter the GameVault password again for this URL or username" });
      }
    }
    await writeGameVaultSettings({
      ...rest,
      ...(password !== undefined && password !== REDACTED ? { password } : {}),
    });
    return res.json({ success: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
    }
    logger.error({ error }, "Failed to save GameVault settings");
    return res.status(500).json({ error: "Failed to save GameVault settings" });
  }
});

// Candidate values are tested as typed and never saved.
gameVaultRouter.post("/test", sensitiveEndpointLimiter, async (req, res) => {
  try {
    const candidate = testSchema.parse(req.body ?? {});
    const saved = await readGameVaultSettings();
    if (candidate.url === "") return res.status(400).json({ error: "URL must not be blank" });
    const url = candidate.url !== undefined ? stripTrailingSlashes(candidate.url) : saved.url;
    const reuseSaved =
      candidate.password === undefined ||
      candidate.password === REDACTED ||
      candidate.password === "";
    // The saved password is only ever sent to the saved URL.
    const account = candidate.username ?? saved.username;
    if (reuseSaved && (url !== saved.url || account !== saved.username)) {
      return res
        .status(400)
        .json({ error: "Enter the GameVault password again for this URL or username" });
    }
    const username = await gameVaultClient.testConnection({
      url,
      username: account,
      password: reuseSaved ? saved.password : (candidate.password ?? null),
    });
    const folder = candidate.filesFolder ?? saved.filesFolder;
    let filesFolderOk: boolean | null = null;
    if (folder) {
      filesFolderOk = await fs
        .stat(folder)
        .then((stat) => stat.isDirectory())
        .catch(() => false);
    }
    return res.json({ success: true, username, filesFolderOk });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
    }
    return res.status(502).json({
      error: error instanceof Error ? error.message : "Could not reach GameVault",
    });
  }
});

gameVaultRouter.post("/reindex", sensitiveEndpointLimiter, async (_req, res) => {
  try {
    const settings = await readGameVaultSettings();
    if (!settings.enabled) {
      res.status(409).json({ error: "GameVault integration is disabled" });
      return;
    }
    await gameVaultClient.reindex(settings);
    res.json({ success: true });
  } catch (error) {
    logger.warn({ error }, "GameVault reindex failed");
    res
      .status(502)
      .json({ error: error instanceof Error ? error.message : "GameVault reindex failed" });
  }
});
