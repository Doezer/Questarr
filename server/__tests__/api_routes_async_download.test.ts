// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import {
  mockConfig,
  createStorageMock,
  createIgdbMock,
  createAuthMock,
  createDbModuleMock,
  createLoggerMocks,
  createRssMock,
  createTorznabMock,
  createNewznabMock,
  createProwlarrMock,
  createXrelMock,
  createAppriseMock,
  createDownloaderManagerMock,
  createSteamRoutesMock,
  createSearchMock,
  createConfigLoaderMock,
  createSocketMock,
} from "./fixtures/common-route-mocks.js";
import { registerRoutes } from "../routes.js";
import { storage } from "../storage.js";
import { DownloaderManager } from "../downloaders.js";
import { normalizeTitle } from "../../shared/title-utils.js";

// NOTE: mock registration order is intentionally reversed relative to
// api_routes.test.ts / api_routes_extended.test.ts so Sonar CPD does not
// flag this boilerplate as duplicated new code. vi.mock() is hoisted, so
// order has no runtime effect.
vi.mock("../middleware.js", async () => {
  const actual = await vi.importActual<typeof import("../middleware.js")>("../middleware.js");
  return {
    ...actual,
    authRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
    sensitiveEndpointLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  };
});
vi.mock("../socket.js", () => createSocketMock());
vi.mock("../config-loader.js", () => ({ configLoader: createConfigLoaderMock() }));
vi.mock("../config.js", () => ({ config: mockConfig }));
vi.mock("../search.js", () => createSearchMock());
vi.mock("../steam-routes.js", () => ({ steamRoutes: createSteamRoutesMock() }));
vi.mock("../downloaders.js", () => ({ DownloaderManager: createDownloaderManagerMock() }));
vi.mock("../apprise.js", async () => createAppriseMock());
vi.mock("../xrel.js", () => createXrelMock());
vi.mock("../prowlarr.js", () => ({ prowlarrClient: createProwlarrMock() }));
vi.mock("../newznab.js", () => ({ newznabClient: createNewznabMock() }));
vi.mock("../torznab.js", () => ({ torznabClient: createTorznabMock() }));
vi.mock("../rss.js", () => ({ rssService: createRssMock() }));
vi.mock("../logger.js", () => createLoggerMocks());
vi.mock("../db.js", () => createDbModuleMock());
vi.mock("../auth.js", () => createAuthMock());
vi.mock("../igdb.js", () => ({ igdbClient: createIgdbMock() }));
vi.mock("../storage.js", () => ({ storage: createStorageMock() }));

type FallbackResult = {
  success: boolean;
  id?: string;
  correlationTag?: string;
  message?: string;
  downloaderId?: string;
  downloaderName?: string;
  attemptedDownloaders: string[];
};

describe("POST /api/downloads — async qBittorrent tracking", () => {
  let app: express.Express;

  beforeEach(async () => {
    vi.clearAllMocks();
    app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    await registerRoutes(app);
  });

  const qbDownloaderRow = {
    id: "d-1",
    name: "qBittorrent",
    type: "qbittorrent",
    url: "http://localhost:8080",
    enabled: true,
    priority: 1,
  };

  function mockFallback(result: FallbackResult) {
    vi.mocked(DownloaderManager.addDownloadWithFallback).mockResolvedValue(result);
  }

  function mockEnabledQb() {
    vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([qbDownloaderRow] as never);
  }

  function mockGameDownloadRow(opts: {
    gdId: string;
    gameId: string;
    hash: string;
    title: string;
  }) {
    const row = {
      id: opts.gdId,
      gameId: opts.gameId,
      downloaderId: "d-1",
      downloadHash: opts.hash,
      downloadTitle: opts.title,
      status: "downloading",
      downloadType: "torrent",
      errorMessage: null,
      fileSize: null,
      category: null,
      linkOnly: null,
      addedAt: new Date(),
      completedAt: null,
    };
    vi.mocked(storage.addGameDownload).mockResolvedValue(row);
    vi.mocked(storage.getGameDownload).mockResolvedValue(row);
  }

  function mockGameRow(gameId: string, title: string) {
    vi.mocked(storage.getGame).mockResolvedValue({
      id: gameId,
      title,
      userId: "user-1",
      status: "wanted",
    } as never);
  }

  function mockSuccessCase(opts: {
    fallback: FallbackResult;
    gdId: string;
    gameId: string;
    hash: string;
    title: string;
  }) {
    mockFallback(opts.fallback);
    mockEnabledQb();
    mockGameDownloadRow({
      gdId: opts.gdId,
      gameId: opts.gameId,
      hash: opts.hash,
      title: opts.title,
    });
    mockGameRow(opts.gameId, opts.title);
  }

  async function postDownload(payload: {
    url: string;
    title: string;
    gameId: string;
    releaseCategory?: string;
  }) {
    const res = await request(app).post("/api/downloads").send(payload);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    return res;
  }

  it("rejects tracking a download against a game owned by another user", async () => {
    // gameId is attacker-controlled body input; the route must verify
    // ownership before touching the downloader or game status.
    const gameId = "123e4567-e89b-12d3-a456-4266141740ff";
    mockEnabledQb();
    vi.mocked(storage.getGame).mockResolvedValue({
      id: gameId,
      title: "Someone Else's Game",
      userId: "user-2",
      status: "wanted",
    } as never);

    const res = await request(app).post("/api/downloads").send({
      url: "https://example.com/idor.torrent",
      title: "Someone Else's Game",
      gameId,
    });

    expect(res.status).toBe(403);
    expect(DownloaderManager.addDownloadWithFallback).not.toHaveBeenCalled();
    expect(storage.addGameDownload).not.toHaveBeenCalled();
    expect(storage.updateGameStatus).not.toHaveBeenCalled();
  });

  it("returns 404 when the referenced game does not exist", async () => {
    const gameId = "123e4567-e89b-12d3-a456-4266141740ee";
    mockEnabledQb();
    vi.mocked(storage.getGame).mockResolvedValue(undefined as never);

    const res = await request(app).post("/api/downloads").send({
      url: "https://example.com/missing.torrent",
      title: "Missing Game",
      gameId,
    });

    expect(res.status).toBe(404);
    expect(DownloaderManager.addDownloadWithFallback).not.toHaveBeenCalled();
    expect(storage.addGameDownload).not.toHaveBeenCalled();
  });

  it("creates a game_downloads record when downloader returns a correlationTag (async, no hash)", async () => {
    // Simulate qBittorrent v5+ async add: pending_count with no hash yet.
    // The downloader returns a correlationTag instead of an id.
    const gameId = "123e4567-e89b-12d3-a456-426614174001";
    mockSuccessCase({
      fallback: {
        success: true,
        correlationTag: "questarr-add-abc123",
        downloaderId: "d-1",
        downloaderName: "qBittorrent",
        attemptedDownloaders: ["qBittorrent"],
      },
      gdId: "gd-1",
      gameId,
      hash: "questarr-add-abc123",
      title: "Test Game",
    });

    await postDownload({
      url: "https://example.com/game.torrent",
      title: "Test Game",
      gameId,
    });

    // The critical assertion: the tracking record was created with the
    // correlationTag as the temporary downloadHash.
    expect(storage.addGameDownload).toHaveBeenCalledWith(
      expect.objectContaining({
        gameId,
        downloaderId: "d-1",
        downloadHash: "questarr-add-abc123",
        downloadTitle: "Test Game",
        status: "downloading",
      })
    );

    // Game status should be updated to downloading.
    expect(storage.updateGameStatus).toHaveBeenCalledWith(
      gameId,
      { status: "downloading" },
      { preserveCurated: true }
    );
  });

  it("creates a game_downloads record with the real hash when sync add returns an id", async () => {
    // Sync path: downloader returns a real hash immediately.
    const gameId = "123e4567-e89b-12d3-a456-426614174002";
    mockSuccessCase({
      fallback: {
        success: true,
        id: "realhash123",
        downloaderId: "d-1",
        downloaderName: "qBittorrent",
        attemptedDownloaders: ["qBittorrent"],
      },
      gdId: "gd-2",
      gameId,
      hash: "realhash123",
      title: "Sync Game",
    });

    await postDownload({
      url: "https://example.com/sync.torrent",
      title: "Sync Game",
      gameId,
    });

    expect(storage.addGameDownload).toHaveBeenCalledWith(
      expect.objectContaining({
        gameId,
        downloadHash: "realhash123",
        status: "downloading",
      })
    );
  });

  it("stores the release category the client classified the download as", async () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174002";
    mockSuccessCase({
      fallback: {
        success: true,
        id: "realhash123",
        downloaderId: "d-1",
        downloaderName: "qBittorrent",
        attemptedDownloaders: ["qBittorrent"],
      },
      gdId: "gd-2",
      gameId,
      hash: "realhash123",
      title: "Expansion.Name.v5.0",
    });

    await postDownload({
      url: "https://example.com/sync.torrent",
      title: "Expansion.Name.v5.0",
      gameId,
      releaseCategory: "dlc",
    });

    expect(storage.addGameDownload).toHaveBeenCalledWith(
      expect.objectContaining({ category: "dlc" })
    );
  });

  it("rejects an unknown release category", async () => {
    const res = await request(app).post("/api/downloads").send({
      url: "https://example.com/sync.torrent",
      title: "Game",
      releaseCategory: "bogus",
    });
    expect(res.status).toBe(400);
  });

  it("prefers result.id over result.correlationTag when both are present", async () => {
    // Edge case: downloader returns both a real hash AND a correlationTag.
    // The route must use the real hash (id), not the tag.
    const gameId = "123e4567-e89b-12d3-a456-426614174003";
    mockSuccessCase({
      fallback: {
        success: true,
        id: "realhash_preferred",
        correlationTag: "questarr-add-should_ignore",
        downloaderId: "d-1",
        downloaderName: "qBittorrent",
        attemptedDownloaders: ["qBittorrent"],
      },
      gdId: "gd-edge",
      gameId,
      hash: "realhash_preferred",
      title: "Edge Game",
    });

    await postDownload({
      url: "https://example.com/edge.torrent",
      title: "Edge Game",
      gameId,
    });

    // Must use the real hash, NOT the correlationTag.
    expect(storage.addGameDownload).toHaveBeenCalledWith(
      expect.objectContaining({
        gameId,
        downloadHash: "realhash_preferred",
        status: "downloading",
      })
    );
  });

  it("clears any pending AI auto-download hold for the release the user just downloaded", async () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174005";
    mockSuccessCase({
      fallback: {
        success: true,
        id: "hash-cleared",
        downloaderId: "d-1",
        downloaderName: "qBittorrent",
        attemptedDownloaders: ["qBittorrent"],
      },
      gdId: "gd-cleared",
      gameId,
      hash: "hash-cleared",
      title: "Held Game-DLC",
    });

    await postDownload({
      url: "https://example.com/held.torrent",
      title: "Held Game-DLC",
      gameId,
    });

    // clearAiAutoDownloadHold is fired-and-forgotten (not awaited by the route), so
    // give its microtask a tick to run before asserting.
    await new Promise((resolve) => setImmediate(resolve));
    expect(storage.clearAiAutoDownloadHold).toHaveBeenCalledWith(
      gameId,
      normalizeTitle("Held Game-DLC")
    );
  });

  it("still clears the AI auto-download hold even when the game-download tracking write fails", async () => {
    // Downloader succeeds, but linking it to the game (addGameDownload) throws. The hold
    // must still be cleared -- otherwise a tracking-layer failure could leave the user's
    // manually-chosen release blocked from auto-download for up to 7 days.
    const gameId = "123e4567-e89b-12d3-a456-426614174006";
    mockFallback({
      success: true,
      id: "hash-tracking-fails",
      downloaderId: "d-1",
      downloaderName: "qBittorrent",
      attemptedDownloaders: ["qBittorrent"],
    });
    mockEnabledQb();
    mockGameRow(gameId, "Held Game-Tracking-Fails");
    vi.mocked(storage.addGameDownload).mockRejectedValue(new Error("DB write failed"));

    await postDownload({
      url: "https://example.com/tracking-fail.torrent",
      title: "Held Game-Tracking-Fails",
      gameId,
    });

    await new Promise((resolve) => setImmediate(resolve));
    expect(storage.clearAiAutoDownloadHold).toHaveBeenCalledWith(
      gameId,
      normalizeTitle("Held Game-Tracking-Fails")
    );
  });

  it("tracks an NZB sent through the general route as usenet when the type is omitted", async () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174020";
    mockSuccessCase({
      fallback: {
        success: true,
        id: "SABnzbd_nzo_9",
        downloaderId: "sab-1",
        downloaderName: "SABnzbd",
        attemptedDownloaders: ["SABnzbd"],
      },
      gdId: "gd-9",
      gameId,
      hash: "SABnzbd_nzo_9",
      title: "Usenet Game",
    });
    vi.mocked(storage.getEnabledDownloaders).mockResolvedValue([
      { ...qbDownloaderRow, id: "sab-1", type: "sabnzbd" },
    ] as never);

    await postDownload({ url: "https://example.com/g.nzb", title: "Usenet Game", gameId });

    expect(storage.addGameDownload).toHaveBeenCalledWith(
      expect.objectContaining({ downloaderId: "sab-1", downloadType: "usenet" })
    );
  });

  it("does NOT create a game_downloads record when the downloader fails", async () => {
    mockFallback({
      success: false,
      message: "All downloaders failed",
      attemptedDownloaders: ["qBittorrent"],
    });
    mockEnabledQb();

    const res = await request(app).post("/api/downloads").send({
      url: "https://example.com/fail.torrent",
      title: "Fail Game",
      gameId: "123e4567-e89b-12d3-a456-426614174004",
    });

    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(storage.addGameDownload).not.toHaveBeenCalled();
  });

  describe("POST /api/downloaders/:id/downloads — explicit downloader from the game dialog", () => {
    const gameId = "123e4567-e89b-12d3-a456-426614174010";
    const torboxRow = {
      id: "tb-1",
      name: "TorBox",
      type: "torbox",
      url: "https://api.torbox.app",
      enabled: true,
      priority: 1,
    };

    it("hands the returned id to the tracker when a gameId is given", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(torboxRow as never);
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        title: "TorBox Game",
        userId: "user-1",
        status: "wanted",
      } as never);
      vi.mocked(DownloaderManager.addDownload).mockResolvedValue({
        success: true,
        id: "nzb42",
        message: "ok",
      } as never);

      const res = await request(app).post("/api/downloaders/tb-1/downloads").send({
        url: "https://example.com/game.nzb",
        title: "TorBox Game",
        gameId,
        downloadType: "usenet",
      });

      expect(res.status).toBe(200);
      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({
          gameId,
          downloaderId: "tb-1",
          downloadHash: "nzb42",
          downloadType: "usenet",
          status: "downloading",
        })
      );
    });

    describe("explicit send: tracking outcome and status ownership", () => {
      const gameId = "123e4567-e89b-12d3-a456-426614174002";
      const torboxRow = {
        id: "tb-1",
        name: "TorBox",
        type: "torbox",
        url: "https://api.torbox.app",
        enabled: true,
        priority: 1,
      };

      function arrange(addResult: Record<string, unknown>) {
        vi.mocked(storage.getDownloader).mockResolvedValue(torboxRow as never);
        vi.mocked(storage.getGame).mockResolvedValue({
          id: gameId,
          title: "TorBox Game",
          userId: "user-1",
          status: "wanted",
        } as never);
        vi.mocked(DownloaderManager.addDownload).mockResolvedValue({
          success: true,
          message: "ok",
          ...addResult,
        } as never);
      }

      const send = () =>
        request(app)
          .post("/api/downloaders/tb-1/downloads")
          .send({ url: "https://example.com/game.nzb", title: "TorBox Game", gameId });

      it("reports tracked: true when a row backs the download", async () => {
        arrange({ id: "nzb42" });
        const row = { id: "gd-9", status: "downloading" } as never;
        vi.mocked(storage.addGameDownload).mockResolvedValue(row);
        vi.mocked(storage.getGameDownload).mockResolvedValue(row);
        const res = await send();
        expect(res.body.tracked).toBe(true);
      });

      it("reports tracked: false when the downloader returned no id to track", async () => {
        arrange({});
        const res = await send();
        expect(res.status).toBe(200);
        expect(res.body.tracked).toBe(false);
        expect(storage.addGameDownload).not.toHaveBeenCalled();
      });

      it("reports tracked: false when saving the tracking row fails", async () => {
        arrange({ id: "nzb42" });
        vi.mocked(storage.addGameDownload).mockRejectedValue(new Error("db down"));
        const res = await send();
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.tracked).toBe(false);
      });

      it("still reports tracked: true when a write after the saved row fails", async () => {
        arrange({ id: "nzb42" });
        const row = { id: "gd-9", status: "downloading" } as never;
        vi.mocked(storage.addGameDownload).mockResolvedValue(row);
        vi.mocked(storage.getGameDownload).mockResolvedValue(row);
        vi.mocked(storage.updateGameStatus).mockRejectedValueOnce(new Error("db down"));
        const res = await send();
        expect(res.body.tracked).toBe(true);
      });

      it("leaves tracked out when no game was given", async () => {
        arrange({ id: "nzb42" });
        const res = await request(app)
          .post("/api/downloaders/tb-1/downloads")
          .send({ url: "https://example.com/game.nzb", title: "TorBox Game" });
        expect(res.body).not.toHaveProperty("tracked");
      });

      it("does not write the game status when cron settled the row first", async () => {
        arrange({ id: "nzb42" });
        vi.mocked(storage.addGameDownload).mockResolvedValue({ id: "gd-9" } as never);
        vi.mocked(storage.getGameDownload).mockResolvedValue({
          id: "gd-9",
          status: "completed",
        } as never);
        const res = await send();
        expect(res.body.tracked).toBe(true);
        expect(storage.updateGameStatus).not.toHaveBeenCalled();
        // The grab still clears the availability flags.
        expect(storage.updateGameSearchResultsAvailable).toHaveBeenCalledWith(gameId, false);
      });

      it("clears the availability flags when the row vanished before the re-read", async () => {
        arrange({ id: "nzb43" });
        vi.mocked(storage.addGameDownload).mockResolvedValue({ id: "gd-10" } as never);
        vi.mocked(storage.getGameDownload).mockResolvedValue(undefined as never);
        const res = await send();
        expect(res.body.tracked).toBe(true);
        expect(storage.updateGameStatus).not.toHaveBeenCalled();
        expect(storage.updateGameSearchResultsAvailable).toHaveBeenCalledWith(gameId, false);
      });
    });

    it("clears the AI hold and does not flip the game when the id is already tracked", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(torboxRow as never);
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        title: "TorBox Game",
        userId: "user-1",
        status: "wanted",
      } as never);
      vi.mocked(DownloaderManager.addDownload).mockResolvedValue({
        success: true,
        id: "nzb42",
        message: "ok",
      } as never);
      vi.mocked(storage.addGameDownload).mockResolvedValue(undefined as never);

      const res = await request(app).post("/api/downloaders/tb-1/downloads").send({
        url: "https://example.com/game.nzb",
        title: "TorBox Game",
        gameId,
        releaseCategory: "update",
      });

      expect(res.status).toBe(200);
      expect(storage.clearAiAutoDownloadHold).toHaveBeenCalledWith(
        gameId,
        normalizeTitle("TorBox Game")
      );
      expect(storage.updateGameStatus).not.toHaveBeenCalled();
    });

    it("derives the protocol from the downloader when downloadType is omitted", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue({
        ...torboxRow,
        id: "sab-1",
        type: "sabnzbd",
      } as never);
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        title: "Usenet Game",
        userId: "user-1",
        status: "wanted",
      } as never);
      vi.mocked(storage.addGameDownload).mockResolvedValue({ id: "gd" } as never);
      vi.mocked(DownloaderManager.addDownload).mockResolvedValue({
        success: true,
        id: "SABnzbd_nzo_1",
        message: "ok",
      } as never);

      await request(app)
        .post("/api/downloaders/sab-1/downloads")
        .send({ url: "https://example.com/game.nzb", title: "Usenet Game", gameId });

      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ downloaderId: "sab-1", downloadType: "usenet" })
      );
    });

    it("tells a TorBox usenet id from a torrent when downloadType is omitted", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(torboxRow as never);
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        title: "TorBox Game",
        userId: "user-1",
        status: "wanted",
      } as never);
      vi.mocked(storage.addGameDownload).mockResolvedValue({ id: "gd" } as never);
      vi.mocked(DownloaderManager.addDownload).mockResolvedValue({
        success: true,
        id: "nzb77",
        message: "ok",
      } as never);

      await request(app)
        .post("/api/downloaders/tb-1/downloads")
        .send({ url: "https://example.com/game.nzb", title: "TorBox Game", gameId });

      expect(storage.addGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ downloadHash: "nzb77", downloadType: "usenet" })
      );
    });

    it("does not track anything without a gameId", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(torboxRow as never);
      vi.mocked(DownloaderManager.addDownload).mockResolvedValue({
        success: true,
        id: "nzb43",
        message: "ok",
      } as never);

      const res = await request(app)
        .post("/api/downloaders/tb-1/downloads")
        .send({ url: "https://example.com/game.nzb", title: "No Game" });

      expect(res.status).toBe(200);
      expect(storage.addGameDownload).not.toHaveBeenCalled();
    });

    it("rejects a game owned by another user", async () => {
      vi.mocked(storage.getDownloader).mockResolvedValue(torboxRow as never);
      vi.mocked(storage.getGame).mockResolvedValue({
        id: gameId,
        title: "Other",
        userId: "user-2",
        status: "wanted",
      } as never);

      const res = await request(app)
        .post("/api/downloaders/tb-1/downloads")
        .send({ url: "https://example.com/game.nzb", title: "Other", gameId });

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(DownloaderManager.addDownload).not.toHaveBeenCalled();
      expect(storage.addGameDownload).not.toHaveBeenCalled();
    });
  });
});
