import { Router } from "express";
import z from "zod";
import { routesLogger as logger } from "../logger.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import {
  lanCommanderClient,
  readLanCommanderSettings,
  writeLanCommanderSettings,
} from "../lancommander.js";
import { stripTrailingSlashes } from "../retrom.js";

export const lanCommanderRouter = Router();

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

const settingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    url: urlSchema.optional(),
    username: z.string().trim().max(256).optional(),
    password: z.string().max(512).optional(),
    uploadAfterImport: z.boolean().optional(),
  })
  .strict();

const testSchema = z
  .object({
    url: urlSchema.optional(),
    username: z.string().trim().max(256).optional(),
    password: z.string().max(512).optional(),
  })
  .strict();

lanCommanderRouter.use((req, res, next) => {
  if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
  return next();
});

lanCommanderRouter.get("/", async (_req, res) => {
  try {
    const settings = await readLanCommanderSettings();
    res.json({ ...settings, password: settings.password ? REDACTED : "" });
  } catch (error) {
    logger.error({ error }, "Failed to read LANCommander settings");
    res.status(500).json({ error: "Failed to read LANCommander settings" });
  }
});

lanCommanderRouter.post("/", async (req, res) => {
  try {
    const { password, ...rest } = settingsSchema.parse(req.body);
    const keepsPassword = password === undefined || password === REDACTED || password === "";
    if (keepsPassword && (rest.url !== undefined || rest.username !== undefined)) {
      // The saved password is only ever sent to the saved URL and username.
      const saved = await readLanCommanderSettings();
      const urlChanged = rest.url !== undefined && stripTrailingSlashes(rest.url) !== saved.url;
      const userChanged = rest.username !== undefined && rest.username !== saved.username;
      if (saved.password && (urlChanged || userChanged)) {
        return res
          .status(400)
          .json({ error: "Enter the LANCommander password again for this URL or username" });
      }
    }
    await writeLanCommanderSettings({
      ...rest,
      ...(password !== undefined && password !== REDACTED ? { password } : {}),
    });
    return res.json({ success: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
    }
    logger.error({ error }, "Failed to save LANCommander settings");
    return res.status(500).json({ error: "Failed to save LANCommander settings" });
  }
});

// Candidate values are tested as typed and never saved.
lanCommanderRouter.post("/test", sensitiveEndpointLimiter, async (req, res) => {
  try {
    const candidate = testSchema.parse(req.body ?? {});
    const saved = await readLanCommanderSettings();
    if (candidate.url === "") return res.status(400).json({ error: "URL must not be blank" });
    const url = candidate.url !== undefined ? stripTrailingSlashes(candidate.url) : saved.url;
    const reuseSaved =
      candidate.password === undefined ||
      candidate.password === REDACTED ||
      candidate.password === "";
    const account = candidate.username ?? saved.username;
    // The saved password is only ever sent to the saved URL and username.
    if (reuseSaved && (url !== saved.url || account !== saved.username)) {
      return res
        .status(400)
        .json({ error: "Enter the LANCommander password again for this URL or username" });
    }
    const { games } = await lanCommanderClient.testConnection({
      url,
      username: account,
      password: reuseSaved ? saved.password : (candidate.password ?? null),
    });
    return res.json({ success: true, games });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
    }
    return res.status(502).json({
      error: error instanceof Error ? error.message : "Could not reach LANCommander",
    });
  }
});
