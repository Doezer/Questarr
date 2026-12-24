import z from "zod";
import { routesLogger as logger } from "../logger.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import { gaseousClient, readGaseousSettings, writeGaseousSettings } from "../gaseous.js";
import { createCredentialedSettingsRouter, urlSchema } from "./credentialed-settings.js";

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

export const gaseousRouter = createCredentialedSettingsRouter({
  name: "Gaseous",
  settingsSchema,
  testSchema,
  read: readGaseousSettings,
  write: async (values) => {
    // A library id belongs to one server: forget it when the URL changes, unless the caller
    // sends a different id than the one saved for the old server.
    if (typeof values.url === "string") {
      const saved = await readGaseousSettings();
      if (values.url !== saved.url && (values.libraryId ?? saved.libraryId) === saved.libraryId) {
        values = { ...values, libraryId: "" };
      }
    }
    await writeGaseousSettings(values);
    // The id the form should show: the one just stored.
    return typeof values.libraryId === "string" ? { libraryId: values.libraryId } : {};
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
