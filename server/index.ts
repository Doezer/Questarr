// Force restart trigger
import "dotenv/config";
// Applies a staged SQLite restore; must run before anything opens the database.
import "./backup/boot.js";
import https from "https";
import type { RequestListener } from "node:http";
import fs from "fs";

import { createApp } from "./app.js";
import { registerRoutes } from "./routes.js";
import { setupVite, serveStatic, log } from "./vite.js";
import { errorHandler } from "./middleware.js";
import { config } from "./config.js";
import { startCronJobs } from "./cron.js";
import { recoverMovedAsideMedia } from "./game-media-recovery.js";
import { resumeSteamLibraryImports } from "./steam-library-jobs.js";
import { resumeItchLibraryImports } from "./itch-library-jobs.js";
import { resumeGogLibraryImports } from "./gog-library-jobs.js";
import { resumeRommLibraryImports } from "./romm-library-jobs.js";
import { closeSocketIO, setupSocketIO } from "./socket.js";
import { createShutdownHandler } from "./shutdown.js";
import { stopTaskScheduler, waitForRunningTasks } from "./task-registry.js";
import { closeDatabase } from "./db.js";
import { createHttpsRedirect } from "./https-redirect.js";
import { ensureDatabase } from "./migrate.js";
import { applyPendingPostgresRestore } from "./backup/restore.js";
import { loadClassificationSettingsWithRetry } from "./classification/settings.js";
import { rssService } from "./rss.js";
import { nexusmodsClient } from "./nexusmods.js";
import { loadSteamApiKey } from "./steam-api-key.js";
import { appriseClient, readAppriseSettings } from "./apprise.js";
import { storage } from "./storage.js";
import { platformMappingService } from "./services/index.js";
import { reportServerError } from "./error-telemetry.js";
import { logger } from "./logger.js";
import {
  DOWNLOADER_DEBUG_LOGGING_CONFIG_KEY,
  setCachedDownloaderDebugLogging,
} from "./downloaders/debug-logging.js";

const app = createApp();

// Best-effort error telemetry for crashes that never reach Express (startup code,
// timers, unawaited promises, etc). Both handlers keep Node's default fatal
// behavior for these events — a bounded window to report the error, then
// process.exit(1) — rather than letting the process linger in a decayed state.
function handleFatalError(source: "uncaughtException" | "unhandledRejection", err: unknown): void {
  const message =
    source === "uncaughtException"
      ? "Uncaught exception — process will exit"
      : "Unhandled promise rejection — process will exit";
  logger.fatal({ err }, message);
  Promise.race([
    reportServerError(err, { source }),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ])
    .catch(() => {
      // reportServerError already swallows its own errors; this is defensive only.
    })
    .finally(() => {
      process.exit(1);
    });
}

process.on("uncaughtException", (err) => handleFatalError("uncaughtException", err));
process.on("unhandledRejection", (reason) => handleFatalError("unhandledRejection", reason));

async function loadPersistedSettings(): Promise<void> {
  // Seed default platform mappings (must run after migrations create the table)
  try {
    await platformMappingService.initializeDefaults();
  } catch (err) {
    log("Failed to initialize platform mappings: " + String(err));
  }

  // Initialize RSS service (seeding default feeds)
  await rssService.initialize();

  // Settle media folders left aside by an interrupted game deletion.
  await recoverMovedAsideMedia().catch((err: unknown) =>
    log("Failed to recover moved-aside game media: " + String(err))
  );

  // Apply the classification settings saved in the DB (environment variables still win).
  // A failure here must not let auto-search run on the defaults, which could release a
  // download the saved settings would hold, so it is retried and then stops the startup.
  await loadClassificationSettingsWithRetry();

  // Load the downloader debug-logging setting from the DB into memory
  try {
    const debugLoggingSetting = await storage.getSystemConfig(DOWNLOADER_DEBUG_LOGGING_CONFIG_KEY);
    setCachedDownloaderDebugLogging(debugLoggingSetting === "true");
  } catch (err) {
    log("Failed to load downloader debug logging setting; defaulting to disabled: " + String(err));
  }

  // Initialize NexusMods client from DB (env var already applied at module load)
  const dbNexusKey = await storage.getSystemConfig("nexusmods.apiKey");
  if (dbNexusKey && dbNexusKey.length > 0) {
    nexusmodsClient.configure(dbNexusKey);
    log("NexusMods API key loaded from database");
  }

  // Steam Web API key saved in Settings (the environment variable is the fallback)
  try {
    await loadSteamApiKey();
  } catch (err) {
    log("Failed to load the saved Steam API key: " + String(err));
  }

  // Initialize Apprise client from DB config
  const appriseSettings = await readAppriseSettings(storage);
  appriseClient.configure(appriseSettings);
  if (appriseClient.isConfigured()) {
    log(`Apprise client configured from database (${appriseSettings.mode} mode)`);
  }
}

let httpsServerRef: https.Server | undefined;

async function startHttpsServer(
  handler: RequestListener,
  host: string,
  onRedirectReady: (port: number) => void
): Promise<void> {
  const { ssl } = config;
  if (!(ssl.enabled && ssl.certPath && ssl.keyPath)) return;
  try {
    // Validate certs before attempting to start
    const { validateCertFiles } = await import("./ssl.js");
    const { valid, error } = await validateCertFiles(ssl.certPath, ssl.keyPath);

    if (!valid) {
      log(`⚠️ SSL Configuration Invalid: ${error}. Starting in HTTP-only mode.`);
      return;
    }
    const httpsOptions = {
      key: await fs.promises.readFile(ssl.keyPath),
      cert: await fs.promises.readFile(ssl.certPath),
    };

    const httpsServer = https.createServer(httpsOptions, handler);
    httpsServerRef = httpsServer;

    // Setup Socket.IO for HTTPS server as well
    setupSocketIO(httpsServer);

    // A port clash surfaces as an async "error" event, not a throw, so
    // the catch below never sees it. Log it and leave HTTP serving.
    httpsServer.on("error", (error) => {
      log("Failed to start HTTPS server: " + String(error));
    });

    httpsServer.listen(ssl.port, host, () => {
      log(`HTTPS server serving on ${host}:${ssl.port}`);
      // Only redirect once HTTPS is actually listening, so a listener
      // that fails to bind never locks users out of the HTTP one.
      if (ssl.redirectHttp) {
        onRedirectReady(ssl.port);
      }
    });
  } catch (error) {
    log("Failed to start HTTPS server: " + String(error));
    // Fallback or just log error, HTTP server is already running
  }
}

function logSafeConfig(): void {
  // Log non-sensitive config
  log("Server initialized with configuration:");
  const safeConfig = { ...config };
  // Redact sensitive info
  if (safeConfig.auth) {
    safeConfig.auth = { ...safeConfig.auth, jwtSecret: "***REDACTED***" };
  }
  if (safeConfig.igdb) {
    safeConfig.igdb = {
      ...safeConfig.igdb,
      clientId: safeConfig.igdb.clientId ? "***REDACTED***" : undefined,
      clientSecret: safeConfig.igdb.clientSecret ? "***REDACTED***" : undefined,
    };
  }
  log(JSON.stringify(safeConfig, null, 2));
}

void (async () => {
  try {
    // Ensure database is ready before starting server
    await ensureDatabase();
    await applyPendingPostgresRestore();

    await loadPersistedSettings();

    // Installed before every route so it can run at all; it stays a no-op until
    // the HTTPS server below is up and ssl.redirectHttp is set.
    let httpsRedirectPort: number | null = null;
    app.use(createHttpsRedirect(() => httpsRedirectPort));

    const server = await registerRoutes(app);
    // Grab the Express handler before Socket.IO wraps the server's request
    // listeners. With QUESTARR_BASE_PATH set it is a root app that mounts `app`
    // under the base path, and the HTTPS server below has to serve that tree.
    const [rootRequestHandler] = server.listeners("request") as RequestListener[];

    setupSocketIO(server);

    // Error handler must handle various error shapes
    // 🛡️ Sentinel: Use standardized error handler to prevent info leaks
    app.use(errorHandler);

    // importantly only setup vite in development and after
    // setting up all the other routes so the catch-all route
    // doesn't interfere with the other routes
    if (app.get("env") === "development") {
      await setupVite(app, server);
    } else {
      serveStatic(app);
    }

    const { port, host } = config.server;
    const { ssl } = config;

    // Recover persisted imports before accepting new requests for the same account.
    await resumeSteamLibraryImports().catch(() => log("Could not resume Steam library imports"));
    await resumeGogLibraryImports().catch(() => log("Could not resume GOG library imports"));
    await resumeRommLibraryImports().catch(() => log("Could not resume RomM library imports"));
    await resumeItchLibraryImports().catch(() => log("Could not resume itch.io library imports"));

    // Start HTTP server
    server.listen(port, host, () => {
      log(`HTTP server serving on ${host}:${port}`);
    });

    await startHttpsServer(rootRequestHandler ?? app, host, (port) => {
      httpsRedirectPort = port;
    });

    logSafeConfig();

    if (ssl.enabled && ssl.redirectHttp) {
      log("⚠️ WARNING: HTTP to HTTPS redirection is ENABLED.");
      log(
        "⚠️ If you lose access, you can disable SSL by setting 'enabled: false' in your config.yaml or data/config.yaml file."
      );
    }

    startCronJobs();

    const shutdown = createShutdownHandler({
      servers: httpsServerRef ? [server, httpsServerRef] : [server],
      stopScheduler: stopTaskScheduler,
      drainTasks: waitForRunningTasks,
      closeSocketIO,
      closeDatabase,
      exit: (code) => process.exit(code),
      log,
    });
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("SIGINT", () => void shutdown("SIGINT"));
  } catch (error) {
    log("Fatal error during startup:");
    console.error(error);
    process.exit(1);
  }
})();
