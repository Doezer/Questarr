import { randomUUID } from "node:crypto";
import express from "express";
import cors from "cors";
import { generalApiLimiter } from "./middleware.js";
import { config } from "./config.js";
import { expressLogger } from "./logger.js";
import { truncateLogData } from "./log-response.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");

  // Registered first, before CORS, body-parsing, and the rate limiter, so
  // these headers/routes still apply on every response those can produce on
  // their own -- a CORS rejection, a body-parser error, or a 429 from
  // generalApiLimiter (express-rate-limit responds directly and never calls
  // next() once its limit is hit, skipping anything registered after it).
  app.use((_req, res, next) => {
    // Short correlation id: logged with the request and its errors so the
    // lines of one failing request can be tied together in a support log.
    res.locals.requestId = randomUUID().slice(0, 8);
    res.setHeader("X-Request-Id", res.locals.requestId as string);
    res.setHeader("Origin-Agent-Cluster", "?1");
    // Questarr instances are personal/self-hosted and should never be indexed
    // by search engines, even if exposed to the public internet.
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  });

  // Note: the /robots.txt route itself is registered later, in routes.ts,
  // after helmet() -- registering it here would let it bypass helmet's
  // security headers (CSP, X-Frame-Options, X-Content-Type-Options, etc.)
  // entirely, since Express stops at the first route that sends a response.

  // Opt-in via TRUST_PROXY: trusting X-Forwarded-For without a proxy in
  // front would let any client pick its own req.ip and dodge the rate
  // limiters (login included).
  if (config.server.trustProxy !== false) {
    app.set("trust proxy", config.server.trustProxy);
  }

  app.use(
    cors({
      origin: config.server.allowedOrigins,
      credentials: true,
    })
  );
  app.use(express.json({ limit: "5mb" }));
  app.use(express.urlencoded({ extended: false }));

  app.use("/api", generalApiLimiter);

  app.use((req, res, next) => {
    const start = Date.now();
    const path = req.path;
    let capturedJsonResponse: unknown;

    const originalResJson = res.json;
    res.json = function (bodyJson, ...args) {
      capturedJsonResponse = bodyJson;
      return originalResJson.apply(res, [bodyJson, ...args]);
    };

    res.on("finish", () => {
      const duration = Date.now() - start;
      if (path.startsWith("/api")) {
        const isNoisyEndpoint =
          ((path === "/api/downloads" ||
            path === "/api/games" ||
            path === "/api/notifications" ||
            path === "/api/search" ||
            path === "/api/rss/items") &&
            req.method === "GET") ||
          path.startsWith("/api/igdb/genre/") ||
          path === "/api/igdb/popular" ||
          path === "/api/igdb/upcoming" ||
          path.match(/^\/api\/indexers\/[^/]+\/categories$/);

        // Hardware profiles and booklet notes are private to their owner, but the shared log is
        // readable by every signed-in user, so their response bodies are never written to it.
        const isPrivateBody =
          /^\/api\/hardware-profiles/i.test(path) || /^\/api\/games\/[^/]+\/booklet/i.test(path);

        expressLogger.info(
          {
            requestId: res.locals.requestId,
            method: req.method,
            path,
            statusCode: res.statusCode,
            duration,
            response:
              isNoisyEndpoint || isPrivateBody ? undefined : truncateLogData(capturedJsonResponse),
          },
          `${req.method} ${path} ${res.statusCode} in ${duration}ms`
        );

        if (isNoisyEndpoint) {
          expressLogger.debug(
            {
              requestId: res.locals.requestId,
              method: req.method,
              path,
              response: capturedJsonResponse,
            },
            `${req.method} ${path} response body`
          );
        }
      }
    });

    next();
  });

  return app;
}
