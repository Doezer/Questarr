import z from "zod";
import { routesLogger as logger } from "../logger.js";
import { markOwnedFromLibrary } from "../library-ownership.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import { gaseousClient, readGaseousSettings, writeGaseousSettings } from "../gaseous.js";
import {
  createCredentialedSettingsRouter,
  SettingsConflictError,
  urlSchema,
} from "./credentialed-settings.js";
import { stripTrailingSlashes } from "../retrom.js";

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
    syncOwned: z.boolean().optional(),
    // The server URL the form was loaded from: lets the server refuse a save made from a page
    // that another save has since moved to a different server.
    loadedUrl: z.string().max(2048).optional(),
  })
  .strict();

const testSchema = z
  .object({
    url: urlSchema.optional(),
    username: z.string().trim().max(256).optional(),
    password: z.string().max(512).optional(),
  })
  .strict();

export const gaseousRouter = createCredentialedSettingsRouter({
  name: "Gaseous",
  settingsSchema,
  testSchema,
  read: readGaseousSettings,
  checkFresh: async ({ loadedUrl }) => {
    if (typeof loadedUrl !== "string") return;
    const current = (await readGaseousSettings()).url;
    if (stripTrailingSlashes(loadedUrl.trim()) !== current) {
      throw new SettingsConflictError(
        "The Gaseous settings changed since this page was loaded. Reload them and try again."
      );
    }
  },
  write: async (input) => {
    const { loadedUrl: _loadedUrl, ...rest } = input;
    let values: Record<string, unknown> = rest;
    // A library id belongs to one server: forget it when the URL changes, unless the caller
    // sends a different id than the one saved for the old server. A blank id means "every
    // library", so moving to another server also switches the integration off until the
    // operator has confirmed the scope there.
    let moved = false;
    if (typeof values.url === "string") {
      const saved = await readGaseousSettings();
      if (values.url !== saved.url && (values.libraryId ?? saved.libraryId) === saved.libraryId) {
        values = { ...values, libraryId: "" };
      }
      moved = Boolean(saved.url) && values.url !== saved.url;
      if (moved) values = { ...values, enabled: false };
    }
    await writeGaseousSettings(values);
    // What the form should show: the values just stored.
    return {
      ...(typeof values.libraryId === "string" ? { libraryId: values.libraryId } : {}),
      ...(moved ? { enabled: false } : {}),
    };
  },
  test: async (credentials) => ({ libraries: await gaseousClient.listLibraries(credentials) }),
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

gaseousRouter.post("/sync-owned", sensitiveEndpointLimiter, async (req, res) => {
  try {
    const settings = await readGaseousSettings();
    if (!settings.enabled) {
      res.status(409).json({ error: "Gaseous integration is disabled" });
      return;
    }
    const ids = await gaseousClient.listIgdbIds(settings);
    res.json(await markOwnedFromLibrary(req.user!.id, "gaseous", ids));
  } catch (error) {
    logger.warn({ error }, "Gaseous ownership sync failed");
    res.status(502).json({
      error: error instanceof Error ? error.message : "Gaseous ownership sync failed",
    });
  }
});
