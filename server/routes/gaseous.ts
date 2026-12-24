import { Router } from "express";
import z from "zod";
import { routesLogger as logger } from "../logger.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import { gaseousClient, readGaseousSettings, writeGaseousSettings } from "../gaseous.js";
import { stripTrailingSlashes } from "../retrom.js";

export const gaseousRouter = Router();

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
    libraryId: z
      .string()
      .regex(/^\d{0,9}$/, { message: "Library id must be a number" })
      .optional(),
    scanAfterImport: z.boolean().optional(),
  })
  .strict();

const testSchema = z
  .object({
    url: urlSchema.optional(),
    username: z.string().trim().max(256).optional(),
    password: z.string().max(512).optional(),
  })
  .strict();

gaseousRouter.use((req, res, next) => {
  if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
  return next();
});

gaseousRouter.get("/", async (_req, res) => {
  try {
    const settings = await readGaseousSettings();
    res.json({ ...settings, password: settings.password ? REDACTED : "" });
  } catch (error) {
    logger.error({ error }, "Failed to read Gaseous settings");
    res.status(500).json({ error: "Failed to read Gaseous settings" });
  }
});

gaseousRouter.post("/", async (req, res) => {
  try {
    const { password, ...rest } = settingsSchema.parse(req.body);
    const keepsPassword = password === undefined || password === REDACTED || password === "";
    if (keepsPassword && (rest.url !== undefined || rest.username !== undefined)) {
      // The saved password is only ever sent to the saved URL and username.
      const saved = await readGaseousSettings();
      const urlChanged = rest.url !== undefined && stripTrailingSlashes(rest.url) !== saved.url;
      const userChanged = rest.username !== undefined && rest.username !== saved.username;
      if (saved.password && (urlChanged || userChanged)) {
        return res
          .status(400)
          .json({ error: "Enter the Gaseous password again for this URL or username" });
      }
    }
    await writeGaseousSettings({
      ...rest,
      ...(password !== undefined && password !== REDACTED ? { password } : {}),
    });
    return res.json({ success: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
    }
    logger.error({ error }, "Failed to save Gaseous settings");
    return res.status(500).json({ error: "Failed to save Gaseous settings" });
  }
});

// Candidate values are tested as typed and never saved.
gaseousRouter.post("/test", sensitiveEndpointLimiter, async (req, res) => {
  try {
    const candidate = testSchema.parse(req.body ?? {});
    const saved = await readGaseousSettings();
    if (candidate.url === "") return res.status(400).json({ error: "URL must not be blank" });
    const url = candidate.url !== undefined ? stripTrailingSlashes(candidate.url) : saved.url;
    const reuseSaved =
      candidate.password === undefined ||
      candidate.password === REDACTED ||
      candidate.password === "";
    // The saved password is only ever sent to the saved URL.
    const username = candidate.username ?? saved.username;
    if (reuseSaved && (url !== saved.url || username !== saved.username)) {
      return res
        .status(400)
        .json({ error: "Enter the Gaseous password again for this URL or username" });
    }
    const libraries = await gaseousClient.listLibraries({
      url,
      username,
      password: reuseSaved ? saved.password : (candidate.password ?? null),
    });
    return res.json({ success: true, libraries });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
    }
    return res.status(502).json({
      error: error instanceof Error ? error.message : "Could not reach Gaseous",
    });
  }
});

gaseousRouter.post("/scan", sensitiveEndpointLimiter, async (_req, res) => {
  try {
    const settings = await readGaseousSettings();
    if (!settings.enabled) {
      res.status(409).json({ error: "Gaseous integration is disabled" });
      return;
    }
    const libraries = await gaseousClient.scan(settings, settings.libraryId);
    res.json({ success: true, libraries });
  } catch (error) {
    logger.warn({ error }, "Gaseous scan failed");
    res.status(502).json({ error: error instanceof Error ? error.message : "Gaseous scan failed" });
  }
});
