import { Router } from "express";
import z from "zod";
import { routesLogger as logger } from "../logger.js";
import { sensitiveEndpointLimiter } from "../middleware.js";
import { stripTrailingSlashes } from "../retrom.js";

export const REDACTED = "********";

export const urlSchema = z
  .string()
  .trim()
  .max(1024)
  .refine((value) => value === "" || /^https?:\/\//i.test(value), {
    message: "URL must start with http:// or https://",
  })
  .refine(
    (value) => {
      if (value === "") return true;
      try {
        return new URL(value).hostname !== "";
      } catch {
        return false;
      }
    },
    { message: "URL must include a host" }
  )
  .refine((value) => value === "" || !/[?#]/.test(value), {
    message: "URL must not contain a query string or fragment",
  });

/** Runs saves one at a time so the password check and the write act on the same settings. */
function createSerializer() {
  let queue: Promise<unknown> = Promise.resolve();
  return function serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };
}

export interface Credentials {
  url: string;
  username: string;
  password: string | null;
}

interface SavedSettings {
  url: string;
  username: string;
  password: string | null;
  /** True when a password is stored, even one that cannot be decrypted at the moment. */
  passwordStored?: boolean;
}

/** Thrown by a `write` that finds the save was based on settings that have since changed. */
export class SettingsConflictError extends Error {}

interface Candidate {
  url?: string | undefined;
  username?: string | undefined;
  password?: string | undefined;
}

interface Options<Saved extends SavedSettings, Cand extends Candidate> {
  /** Name shown to the user, e.g. "Gaseous". */
  name: string;
  settingsSchema: z.ZodType<Candidate & Record<string, unknown>>;
  testSchema: z.ZodType<Cand>;
  read: () => Promise<Saved>;
  /** Runs before the password check; throws a SettingsConflictError for a save made from stale settings. */
  checkFresh?: (values: Record<string, unknown>) => Promise<void>;
  /** Saves the values; what it returns is merged into the save answer (values it settled on). */
  write: (values: Record<string, unknown>) => Promise<Record<string, unknown> | void>;
  /** Tests the connection; the returned object is merged into the JSON answer. */
  test: (
    credentials: Credentials,
    candidate: Cand,
    saved: Saved
  ) => Promise<Record<string, unknown>>;
}

/**
 * Router for an integration that is configured with a URL and an account: it redacts the password,
 * only ever sends the saved password to the saved URL and username, and tests candidate values
 * without saving them. Integration-specific routes (scan, reindex) are added by the caller.
 */
export function createCredentialedSettingsRouter<
  Saved extends SavedSettings,
  Cand extends Candidate,
>(options: Options<Saved, Cand>): Router {
  const { name, read, write, checkFresh } = options;
  const router = Router();
  const serialized = createSerializer();

  router.use((req, res, next) => {
    if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
    return next();
  });

  router.get("/", async (_req, res) => {
    try {
      // passwordStored is internal: the strict save schema would reject it if the form sent it back.
      const { passwordStored, ...settings } = await read();
      res.json({ ...settings, password: settings.password || passwordStored ? REDACTED : "" });
    } catch (error) {
      logger.error({ error }, `Failed to read ${name} settings`);
      res.status(500).json({ error: `Failed to read ${name} settings` });
    }
  });

  router.post("/", async (req, res) => {
    try {
      return await serialized(async () => {
        const { password, ...rest } = options.settingsSchema.parse(req.body);
        await checkFresh?.(rest);
        const keepsPassword = password === undefined || password === REDACTED || password === "";
        const url = rest.url !== undefined ? stripTrailingSlashes(rest.url) : undefined;
        if (keepsPassword && (url !== undefined || rest.username !== undefined)) {
          const saved = await read();
          const urlChanged = url !== undefined && url !== saved.url;
          const userChanged = rest.username !== undefined && rest.username !== saved.username;
          if ((saved.password || saved.passwordStored) && (urlChanged || userChanged)) {
            return res
              .status(400)
              .json({ error: `Enter the ${name} password again for this URL or username` });
          }
        }
        const extra =
          (await write({
            ...rest,
            ...(url !== undefined ? { url } : {}),
            ...(!keepsPassword ? { password } : {}),
          })) ?? {};
        return res.json({ ...extra, success: true });
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
      }
      if (error instanceof SettingsConflictError) {
        return res.status(409).json({ error: error.message });
      }
      logger.error({ error }, `Failed to save ${name} settings`);
      return res.status(500).json({ error: `Failed to save ${name} settings` });
    }
  });

  // Candidate values are tested as typed and never saved.
  router.post("/test", sensitiveEndpointLimiter, async (req, res) => {
    try {
      const candidate = options.testSchema.parse(req.body ?? {});
      const saved = await read();
      if (candidate.url === "") return res.status(400).json({ error: "URL must not be blank" });
      const url = candidate.url !== undefined ? stripTrailingSlashes(candidate.url) : saved.url;
      const username = candidate.username ?? saved.username;
      const reuseSaved =
        candidate.password === undefined ||
        candidate.password === REDACTED ||
        candidate.password === "";
      if (reuseSaved && (url !== saved.url || username !== saved.username)) {
        return res
          .status(400)
          .json({ error: `Enter the ${name} password again for this URL or username` });
      }
      const result = await options.test(
        { url, username, password: reuseSaved ? saved.password : (candidate.password ?? null) },
        candidate,
        saved
      );
      return res.json({ success: true, ...result });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: error.issues.map((i) => i.message).join(", ") });
      }
      logger.warn({ error }, `${name} connection test failed`);
      return res.status(502).json({
        error: error instanceof Error ? error.message : `Could not reach ${name}`,
      });
    }
  });

  return router;
}
