import { Router } from "express";
import z from "zod";
import { routesLogger as logger } from "../logger.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import {
  MEDIA_SERVER_KINDS,
  MediaServerError,
  normalizeLibraryNames,
  normalizeMediaServerUrl,
  readMediaServerSettings,
  readMediaServerStatus,
  testMediaServer,
  writeMediaServerSettings,
  type MediaServerKind,
  type MediaServerSettings,
} from "../media-servers.js";

export const mediaServersRouter = Router();

const REDACTED = "********";

const settingsSchema = z
  .object({
    enabled: z.boolean(),
    url: z
      .string()
      .trim()
      .max(1024)
      .refine((v) => v === "" || /^https?:\/\//i.test(v), {
        message: "URL must start with http:// or https://",
      })
      .refine((v) => !/[?#]/.test(v), {
        message: "URL must not contain a query string or fragment",
      }),
    secret: z.string().max(512),
    libraries: z.array(z.string().trim().max(200)).max(50),
  })
  .strict();

mediaServersRouter.use((req, res, next) => {
  if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
  return next();
});

mediaServersRouter.param("kind", (_req, res, next, kind: string) => {
  if (!(MEDIA_SERVER_KINDS as readonly string[]).includes(kind)) {
    return res.status(404).json({ error: "Unknown media server" });
  }
  return next();
});

/** The settings as typed; the placeholder keeps the saved secret, but only for the same address. */
async function resolveCandidate(
  kind: MediaServerKind,
  body: unknown
): Promise<MediaServerSettings | string> {
  const typed = settingsSchema.parse(body);
  const url = normalizeMediaServerUrl(typed.url);
  const libraries = normalizeLibraryNames(typed.libraries);
  if (typed.secret !== REDACTED) return { ...typed, url, libraries };
  const saved = await readMediaServerSettings(kind);
  if (saved.secret && url !== saved.url) {
    return "Enter the token or API key again for this address";
  }
  return { ...typed, url, libraries, secret: saved.secret };
}

function fail(res: import("express").Response, error: unknown, message: string) {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
  }
  if (error instanceof MediaServerError) return res.status(502).json({ error: error.message });
  logger.error({ error }, message);
  return res.status(500).json({ error: message });
}

mediaServersRouter.get("/:kind", async (req, res) => {
  const kind = req.params["kind"] as MediaServerKind;
  try {
    const settings = await readMediaServerSettings(kind);
    const status = await readMediaServerStatus(kind, settings.url);
    res.json({ ...settings, secret: settings.secret ? REDACTED : "", status });
  } catch (error) {
    fail(res, error, "Failed to read media server settings");
  }
});

mediaServersRouter.post("/:kind", async (req, res) => {
  const kind = req.params["kind"] as MediaServerKind;
  try {
    const problem = await inTurn(async () => {
      const candidate = await resolveCandidate(kind, req.body);
      if (typeof candidate === "string") return candidate;
      await writeMediaServerSettings(kind, candidate);
      return null;
    });
    if (problem) return res.status(400).json({ error: problem });
    return res.json({ success: true });
  } catch (error) {
    return fail(res, error, "Failed to save media server settings");
  }
});

// One save at a time: "keep the saved secret" is resolved and written in the same turn, so an
// overlapping save cannot put back a credential that a newer save just replaced.
let saving: Promise<unknown> = Promise.resolve();
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const result = saving.then(task);
  saving = result.catch(() => undefined);
  return result;
}

// Checks the credential and the library names as typed, without saving and without scanning.
mediaServersRouter.post("/:kind/test", sensitiveEndpointLimiter, async (req, res) => {
  const kind = req.params["kind"] as MediaServerKind;
  try {
    const candidate = await resolveCandidate(kind, req.body);
    if (typeof candidate === "string") return res.status(400).json({ error: candidate });
    if (!candidate.url || !candidate.secret) {
      return res.status(400).json({ error: "Fill in the address and the credential first" });
    }
    const libraries = await testMediaServer(kind, candidate);
    return res.json({ success: true, libraries });
  } catch (error) {
    return fail(res, error, "Could not test the media server");
  }
});
