import { Router } from "express";
import z from "zod";
import { routesLogger as logger } from "../logger.js";
import { markOwnedFromLibrary } from "../library-ownership.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import {
  readRetromSettings,
  retromClient,
  stripTrailingSlashes,
  writeRetromSettings,
} from "../retrom.js";

export const retromRouter = Router();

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

const retromSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    url: urlSchema.optional(),
    scanAfterImport: z.boolean().optional(),
    syncOwned: z.boolean().optional(),
  })
  .strict();

retromRouter.use((req, res, next) => {
  if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
  return next();
});

retromRouter.get("/", async (_req, res) => {
  try {
    res.json(await readRetromSettings());
  } catch (error) {
    logger.error({ error }, "Failed to read Retrom settings");
    res.status(500).json({ error: "Failed to read Retrom settings" });
  }
});

retromRouter.post("/", async (req, res) => {
  try {
    await writeRetromSettings(retromSettingsSchema.parse(req.body));
    return res.json({ success: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
    }
    logger.error({ error }, "Failed to save Retrom settings");
    return res.status(500).json({ error: "Failed to save Retrom settings" });
  }
});

// The candidate URL is tested as typed and never saved.
retromRouter.post("/test", sensitiveEndpointLimiter, async (req, res) => {
  try {
    const candidate = z
      .object({ url: urlSchema.optional() })
      .strict()
      .parse(req.body ?? {});
    if (candidate.url === "") {
      return res.status(400).json({ error: "URL must not be blank" });
    }
    const url =
      candidate.url !== undefined
        ? stripTrailingSlashes(candidate.url)
        : (await readRetromSettings()).url;
    await retromClient.testConnection({ url });
    return res.json({ success: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
    }
    return res.status(502).json({
      error: error instanceof Error ? error.message : "Could not reach Retrom",
    });
  }
});

retromRouter.post("/scan", sensitiveEndpointLimiter, async (_req, res) => {
  try {
    const settings = await readRetromSettings();
    if (!settings.enabled) {
      res.status(409).json({ error: "Retrom integration is disabled" });
      return;
    }
    await retromClient.updateLibrary(settings);
    res.json({ success: true });
  } catch (error) {
    logger.warn({ error }, "Retrom library update failed");
    res
      .status(502)
      .json({ error: error instanceof Error ? error.message : "Retrom update failed" });
  }
});

retromRouter.post("/sync-owned", sensitiveEndpointLimiter, async (req, res) => {
  try {
    const settings = await readRetromSettings();
    if (!settings.enabled) {
      res.status(409).json({ error: "Retrom integration is disabled" });
      return;
    }
    const ids = await retromClient.listIgdbIds(settings);
    res.json(await markOwnedFromLibrary(req.user!.id, "retrom", ids));
  } catch (error) {
    logger.warn({ error }, "Retrom ownership sync failed");
    res
      .status(502)
      .json({ error: error instanceof Error ? error.message : "Retrom ownership sync failed" });
  }
});
