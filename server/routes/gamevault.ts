import fs from "node:fs/promises";
import path from "node:path";
import z from "zod";
import { routesLogger as logger } from "../logger.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import { gameVaultClient, readGameVaultSettings, writeGameVaultSettings } from "../gamevault.js";
import { createCredentialedSettingsRouter, urlSchema } from "./credentialed-settings.js";

// Basic authentication splits the credentials at the first colon, so a user name cannot hold one.
const usernameSchema = z
  .string()
  .trim()
  .max(256)
  .refine((value) => !value.includes(":"), {
    message: "The GameVault username cannot contain a colon",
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
    username: usernameSchema.optional(),
    password: z.string().max(512).optional(),
    filesFolder: folderSchema.optional(),
    placement: z.enum(["hardlink", "copy"]).optional(),
    syncAfterImport: z.boolean().optional(),
  })
  .strict();

const testSchema = z
  .object({
    url: urlSchema.optional(),
    username: usernameSchema.optional(),
    password: z.string().max(512).optional(),
    filesFolder: folderSchema.optional(),
  })
  .strict();

export const gameVaultRouter = createCredentialedSettingsRouter({
  name: "GameVault",
  settingsSchema,
  testSchema,
  read: readGameVaultSettings,
  write: writeGameVaultSettings,
  test: async (credentials, candidate, saved) => {
    const username = await gameVaultClient.testConnection(credentials);
    const folder = candidate.filesFolder ?? saved.filesFolder;
    let filesFolderOk: boolean | null = null;
    if (folder) {
      filesFolderOk = await fs
        .stat(folder)
        .then((stat) => stat.isDirectory())
        .catch(() => false);
    }
    return { username, filesFolderOk };
  },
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
