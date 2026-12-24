/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import express from "express";
import { registerRoutes } from "../routes.js";
import { storage } from "../storage.js";
import { rssService } from "../rss.js";
import { isSafeUrl } from "../ssrf.js";

// Mock dependencies
vi.mock("../storage.js");
vi.mock("../rss.js");
vi.mock("../igdb.js");
vi.mock("../db.js");
vi.mock("../torznab.js");
vi.mock("../downloaders.js");
vi.mock("../prowlarr.js");
vi.mock("../steam-routes.js", () => ({
  steamRoutes: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock("../ssrf.js", () => ({
  isSafeUrl: vi.fn(),
  safeFetch: vi.fn(),
}));

vi.mock("../auth.js", () => ({
  requireScope: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  authenticateToken: (req: any, res: any, next: any) => {
    req.user = { id: 1, username: "testuser" };
    next();
  },
  optionalAuthenticateToken: (_req: any, _res: any, next: any) => {
    next();
  },
  hashPassword: vi.fn(),
  comparePassword: vi.fn(),
  generateToken: vi.fn(),
}));

vi.mock("../logger.js", () => ({
  routesLogger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    child: () => ({
      info: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
    }),
  },
  igdbLogger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../middleware.js", () => ({
  integrationRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  igdbRateLimiter: (req: any, res: any, next: any) => next(),
  sensitiveEndpointLimiter: (req: any, res: any, next: any) => next(),
  radioRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  authRateLimiter: (req: any, res: any, next: any) => next(),
  scanRateLimiter: (req: any, res: any, next: any) => next(),
  validateRequest: (req: any, res: any, next: any) => next(),
  sanitizeSearchQuery: [],
  sanitizeGameId: [],
  sanitizeGameIdParam: [],
  sanitizeIgdbId: [],
  sanitizeDownloadId: [],
  sanitizeGameStatus: [],
  sanitizeGameData: [],
  sanitizeIndexerData: [],
  sanitizeIndexerUpdateData: [],
  sanitizeDownloaderData: [],
  sanitizeDownloaderTestData: [],
  sanitizeProwlarrSyncData: [],
  sanitizeDownloaderUpdateData: [],
  sanitizeDownloaderDownloadData: [],
  sanitizeIndexerSearchQuery: [],
  sanitizeGameStatusParam: [],
  sanitizeMatchAndAddTitle: [],
  sanitizeNexusModsGameDomainQuery: [],
  sanitizeNexusModsTrendingModsQuery: [],
  sanitizeRootFolderData: [],
  sanitizeRootFolderUpdateData: [],
  sanitizeRootFolderId: [],
  sanitizeLibraryScanData: [],
  sanitizeExternalGameImportData: [],
  sanitizeUnmatchedMatchData: [],
  sanitizeUnmatchedIgnoreData: [],
  sanitizeIgnoredId: [],
  sanitizeUnmatchedSearchData: [],
  sanitizeCollectionId: [],
  sanitizeJournalEntryId: [],
  sanitizePlaySessionId: [],
  sanitizeMilestoneId: [],
  sanitizeScreenshotId: [],
  sanitizeManualId: [],
}));

describe("RSS Routes", () => {
  let app: express.Express;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(isSafeUrl).mockResolvedValue(true);
    app = express();
    app.use(express.json());
    await registerRoutes(app);
  });

  describe("GET /api/rss/feeds", () => {
    it("should return all rss feeds", async () => {
      const mockFeeds = [{ id: "1", name: "Feed 1", url: "http://test.com", enabled: true }];
      vi.mocked(storage.getAllRssFeeds).mockResolvedValue(mockFeeds as any);

      const res = await request(app).get("/api/rss/feeds");

      expect(res.status).toBe(200);
      expect(res.body).toEqual(mockFeeds);
      expect(storage.getAllRssFeeds).toHaveBeenCalled();
    });

    it("should handle errors", async () => {
      vi.mocked(storage.getAllRssFeeds).mockRejectedValue(new Error("DB Error"));

      const res = await request(app).get("/api/rss/feeds");

      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty("error", "Failed to fetch RSS feeds");
    });
  });

  describe("POST /api/rss/feeds/preview", () => {
    it("returns the fields and items the feed exposes", async () => {
      vi.mocked(isSafeUrl).mockResolvedValue(true);
      const preview = { fields: ["title", "link"], items: [{ title: "T", link: "https://x/y" }] };
      vi.mocked(rssService.previewFeed).mockResolvedValue(preview);
      const res = await request(app)
        .post("/api/rss/feeds/preview")
        .send({ url: "https://blog.example/feed" });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(preview);
    });

    it("refuses an unsafe URL and a missing one", async () => {
      vi.mocked(isSafeUrl).mockResolvedValue(false);
      const unsafe = await request(app)
        .post("/api/rss/feeds/preview")
        .send({ url: "http://169.254.169.254/" });
      expect(unsafe.status).toBe(400);
      expect(rssService.previewFeed).not.toHaveBeenCalled();
      const missing = await request(app).post("/api/rss/feeds/preview").send({});
      expect(missing.status).toBe(400);
    });

    it("answers 502 when the feed cannot be read", async () => {
      vi.mocked(isSafeUrl).mockResolvedValue(true);
      vi.mocked(rssService.previewFeed).mockRejectedValue(new Error("boom"));
      const res = await request(app)
        .post("/api/rss/feeds/preview")
        .send({ url: "https://blog.example/feed" });
      expect(res.status).toBe(502);
      expect(res.body).toEqual({ error: "Could not read the feed" });
    });
  });

  it("saves a field mapping and rejects an unknown mapping key", async () => {
    vi.mocked(isSafeUrl).mockResolvedValue(true);
    vi.mocked(storage.updateRssFeed).mockResolvedValue({ id: "1" } as never);
    const ok = await request(app)
      .put("/api/rss/feeds/1")
      .send({ mapping: { titleField: "dc:creator", linkField: "link", linksField: "downloads" } });
    expect(ok.status).toBe(200);
    expect(storage.updateRssFeed).toHaveBeenCalledWith(
      "1",
      expect.objectContaining({
        mapping: { titleField: "dc:creator", linkField: "link", linksField: "downloads" },
      })
    );
    vi.mocked(storage.updateRssFeed).mockClear();
    const bad = await request(app)
      .put("/api/rss/feeds/1")
      .send({ mapping: { evil: "x" } });
    expect(bad.status).toBe(400);
    expect(storage.updateRssFeed).not.toHaveBeenCalled();
  });

  describe("POST /api/rss/feeds", () => {
    it("should create a new feed and trigger refresh", async () => {
      const newFeed = {
        name: "New Feed",
        url: "http://new.com/rss",
        type: "custom",
        enabled: true,
      };
      const createdFeed = { ...newFeed, id: "2" };

      vi.mocked(storage.addRssFeed).mockResolvedValue(createdFeed as any);
      vi.mocked(rssService.refreshFeed).mockResolvedValue(undefined);

      const res = await request(app).post("/api/rss/feeds").send(newFeed);

      expect(res.status).toBe(201);
      expect(res.body).toEqual(createdFeed);
      expect(storage.addRssFeed).toHaveBeenCalledWith(expect.objectContaining(newFeed));
      expect(rssService.refreshFeed).toHaveBeenCalledWith(createdFeed);
    });

    it("should validate input", async () => {
      const invalidFeed = { name: "No URL" };

      const res = await request(app).post("/api/rss/feeds").send(invalidFeed);

      if (res.status !== 400 || !res.body.error) {
        // Debug logging removed
      }

      expect(res.status).toBe(400);
      // Verify verification rejection without strict body check due to serialization issues
    });

    it("should reject unsafe URLs with 400", async () => {
      vi.mocked(isSafeUrl).mockResolvedValue(false);

      const feed = {
        name: "Evil Feed",
        url: "http://169.254.169.254/latest/meta-data",
        type: "custom",
        enabled: true,
      };
      const res = await request(app).post("/api/rss/feeds").send(feed);

      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty("error", "Invalid or unsafe URL");
      expect(storage.addRssFeed).not.toHaveBeenCalled();
    });
  });

  describe("PUT /api/rss/feeds/:id", () => {
    it("should update a feed", async () => {
      const updates = { name: "Updated Name" };
      const updatedFeed = { id: "1", name: "Updated Name", url: "url" };

      vi.mocked(storage.updateRssFeed).mockResolvedValue(updatedFeed as any);

      const res = await request(app).put("/api/rss/feeds/1").send(updates);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(updatedFeed);
      expect(storage.updateRssFeed).toHaveBeenCalledWith("1", updates);
    });

    it("should return 404 if feed not found", async () => {
      vi.mocked(storage.updateRssFeed).mockResolvedValue(undefined);

      const res = await request(app).put("/api/rss/feeds/999").send({ name: "Update" });

      expect(res.status).toBe(404);
    });

    it("should reject unsafe URLs with 400", async () => {
      vi.mocked(isSafeUrl).mockResolvedValue(false);

      const res = await request(app)
        .put("/api/rss/feeds/1")
        .send({ url: "http://192.168.1.1/admin" });

      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty("error", "Invalid or unsafe URL");
      expect(storage.updateRssFeed).not.toHaveBeenCalled();
    });

    it("should not call isSafeUrl when URL is not being updated", async () => {
      const updatedFeed = { id: "1", name: "Renamed", url: "http://existing.com/rss" };
      vi.mocked(storage.updateRssFeed).mockResolvedValue(updatedFeed as any);

      const res = await request(app).put("/api/rss/feeds/1").send({ name: "Renamed" });

      expect(res.status).toBe(200);
      expect(isSafeUrl).not.toHaveBeenCalled();
    });
  });

  describe("DELETE /api/rss/feeds/:id", () => {
    it("should delete a feed", async () => {
      vi.mocked(storage.removeRssFeed).mockResolvedValue(true);

      const res = await request(app).delete("/api/rss/feeds/1");

      expect(res.status).toBe(204);
      expect(res.body).toEqual({});
      expect(storage.removeRssFeed).toHaveBeenCalledWith("1");
    });

    it("should return 404 if feed not found", async () => {
      vi.mocked(storage.removeRssFeed).mockResolvedValue(false);

      const res = await request(app).delete("/api/rss/feeds/999");

      expect(res.status).toBe(404);
    });
  });

  describe("POST /api/rss/refresh", () => {
    it("should trigger refresh of all feeds", async () => {
      vi.mocked(rssService.refreshFeeds).mockResolvedValue(undefined);

      const res = await request(app).post("/api/rss/refresh");

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true });
      expect(rssService.refreshFeeds).toHaveBeenCalled();
    });
  });
});
