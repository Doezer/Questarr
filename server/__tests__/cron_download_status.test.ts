// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

// --- Mocks ---
const createMockLogger = () => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
});

vi.mock("../logger.js", () => ({
  logger: { child: vi.fn().mockReturnThis() },
  igdbLogger: createMockLogger(),
  searchLogger: createMockLogger(),
  torznabLogger: createMockLogger(),
  routesLogger: createMockLogger(),
  expressLogger: createMockLogger(),
  downloadersLogger: createMockLogger(),
}));

const mockGetDownloadingGameDownloads = vi.fn();
const mockGetGameDownload = vi.fn();
const mockGetRecentFailedUsenetDownloads = vi.fn();
const mockGetDownloader = vi.fn();
const mockUpdateGameDownloadStatus = vi.fn();
const mockUpdateGameStatus = vi.fn();
// Status payloads written for a game, whatever options argument accompanied
// them, so negative assertions cannot pass on an argument-count mismatch.
const statusWritesFor = (gameId: unknown): unknown[] =>
  mockUpdateGameStatus.mock.calls.filter((call) => call[0] === gameId).map((call) => call[1]);
const mockGetGame = vi.fn();
const mockAddNotification = vi.fn();
const mockGetUserSettings = vi.fn();
const mockGetImportConfig = vi.fn();
const mockGetDownloadsByGameId = vi.fn();
const mockReplaceGameInstalledVersion = vi.fn();

vi.mock("../storage.js", () => ({
  storage: {
    getDownloadingGameDownloads: mockGetDownloadingGameDownloads,
    getGameDownload: mockGetGameDownload,
    getRecentFailedUsenetDownloads: mockGetRecentFailedUsenetDownloads,
    getDownloader: mockGetDownloader,
    updateGameDownloadStatus: mockUpdateGameDownloadStatus,
    updateGameStatus: mockUpdateGameStatus,
    getGame: mockGetGame,
    addNotification: mockAddNotification,
    getUserSettings: mockGetUserSettings,
    getImportConfig: mockGetImportConfig,
    getDownloadsByGameId: mockGetDownloadsByGameId,
    replaceGameInstalledVersion: mockReplaceGameInstalledVersion,
  },
}));

const mockGetAllDownloads = vi.fn();
const mockGetDownloadStatus = vi.fn();
const mockGetDownloadDetails = vi.fn();

vi.mock("../downloaders.js", () => ({
  DownloaderManager: {
    getAllDownloads: mockGetAllDownloads,
    getDownloadStatus: mockGetDownloadStatus,
    getDownloadDetails: mockGetDownloadDetails,
  },
}));

const mockProcessImport = vi.fn();
const mockIsImportInFlight = vi.fn().mockReturnValue(false);

vi.mock("../services/index.js", () => ({
  importManager: {
    processImport: mockProcessImport,
    isImportInFlight: mockIsImportInFlight,
  },
}));

const mockNotifyUser = vi.fn();

vi.mock("../socket.js", () => ({
  notifyUser: mockNotifyUser,
}));

vi.mock("../igdb.js", () => ({
  toAgeRatingLabels: vi.fn(() => [] as string[]),
  igdbClient: { getGamesByIds: vi.fn() },
}));

vi.mock("../search.js", () => ({
  searchAllIndexers: vi.fn(),
  filterBlacklistedReleases: vi.fn(),
  filterByReleaseNameBlacklist: vi.fn((items: unknown[]) => items),
}));

vi.mock("../xrel.js", () => ({
  xrelClient: { getLatestReleases: vi.fn() },
  DEFAULT_XREL_BASE: "http://example.com",
}));

const mockAppriseSend = vi.fn();
const mockEmitWebhookEvent = vi.fn();

vi.mock("../apprise.js", () => ({
  appriseClient: { send: mockAppriseSend },
}));

vi.mock("../webhooks.js", () => ({
  emitWebhookEvent: mockEmitWebhookEvent,
  purgeWebhookDeliveries: vi.fn(),
}));

const { checkDownloadStatus, resetDownloadStatusTracking } = await import("../cron.js");

const baseDownloader = {
  id: "dl-sabnzbd",
  name: "SABnzbd",
  type: "sabnzbd" as const,
  url: "http://localhost:8080",
  enabled: true,
  priority: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
  port: null,
  useSsl: null,
  urlPath: null,
  username: "apikey",
  password: null,
  downloadPath: null,
  category: null,
  label: null,
  addStopped: null,
  removeCompleted: null,
  postImportCategory: null,
  settings: null,
};

const baseDownload = {
  id: "dlrecord-1",
  gameId: "game-1",
  downloaderId: "dl-sabnzbd",
  downloadHash: "SABnzbd_nzo_abc123",
  downloadTitle: "Test Game",
  status: "downloading" as const,
  createdAt: new Date(),
  updatedAt: new Date(),
  downloadType: "usenet" as const,
};

describe("Cron - checkDownloadStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetGameDownload.mockImplementation(async (id: string) => ({ id }));
    resetDownloadStatusTracking();
    mockIsImportInFlight.mockReturnValue(false);
    mockGetRecentFailedUsenetDownloads.mockResolvedValue([]);
    mockGetGame.mockResolvedValue({
      id: "game-1",
      title: "Test Game",
      status: "downloading",
      userId: "user-1",
    });
    mockAddNotification.mockResolvedValue({ id: "notif-1" });
    mockGetUserSettings.mockResolvedValue({ notificationPreferences: null });
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: false });
    mockUpdateGameDownloadStatus.mockResolvedValue(undefined);
    mockUpdateGameStatus.mockResolvedValue(undefined);
    mockGetDownloadDetails.mockResolvedValue(null);
    mockProcessImport.mockResolvedValue(undefined);
    mockGetDownloadsByGameId.mockResolvedValue([baseDownload]);
  });

  it("should find a download via the bulk map when it is in the queue", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);

    // Bulk getAllDownloads returns the download (it's still in queue)
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "downloading",
        progress: 50,
        downloadType: "usenet",
      },
    ]);

    await checkDownloadStatus();

    // Should NOT fall back to individual status check
    expect(mockGetDownloadStatus).not.toHaveBeenCalled();
    // Should NOT mark as completed yet (still at 50%)
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalledWith(baseDownload.id, "completed");
    // Status unchanged (already "downloading" in DB), so no update call
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalled();
  });

  it("should fall back to getDownloadStatus when a download is absent from getAllDownloads", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });

    // Bulk getAllDownloads returns empty (download moved to SABnzbd history)
    mockGetAllDownloads.mockResolvedValue([]);

    // Individual getDownloadStatus finds it in history as completed
    mockGetDownloadStatus.mockResolvedValue({
      id: "SABnzbd_nzo_abc123",
      name: "Test Game",
      status: "completed",
      progress: 100,
      downloadType: "usenet",
    });
    mockGetDownloadDetails.mockResolvedValue({
      id: "SABnzbd_nzo_abc123",
      name: "Test Game",
      status: "completed",
      progress: 100,
      downloadType: "usenet",
      downloadDir: "/downloads/complete",
      files: [],
      trackers: [],
    });

    await checkDownloadStatus();

    expect(mockGetDownloadStatus).toHaveBeenCalledWith(baseDownloader, baseDownload.downloadHash, {
      throwOnError: true,
    });
    expect(mockGetDownloadDetails).toHaveBeenCalledWith(baseDownloader, baseDownload.downloadHash);
    expect(mockProcessImport).toHaveBeenCalledWith(
      baseDownload.id,
      "/downloads/complete/Test Game"
    );
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalledWith(baseDownload.id, "completed");
    expect(statusWritesFor(baseDownload.gameId)).not.toContainEqual({ status: "owned" });
  });

  it("leaves an owned game owned when its download disappears (automatic upgrade)", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetGame.mockResolvedValue({ id: baseDownload.gameId, title: "Test Game", status: "owned" });
    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);

    await checkDownloadStatus();
    await checkDownloadStatus();
    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "failed",
      expect.any(String)
    );
    expect(statusWritesFor(baseDownload.gameId)).toEqual([]);
  });

  it("fails a download that vanishes mid-relocation at low progress instead of treating it as finished", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetAllDownloads.mockResolvedValueOnce([
      {
        id: baseDownload.downloadHash,
        name: "Test Game",
        status: "unpacking",
        progress: 40,
        downloadType: "torrent",
      },
    ]);
    await checkDownloadStatus();

    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);
    await checkDownloadStatus();
    await checkDownloadStatus();
    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "failed",
      expect.any(String)
    );
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalledWith(baseDownload.id, "completed");
  });

  it("should mark as failed and reset the game to wanted when both bulk and individual checks return null", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);

    // Both bulk and individual checks return nothing
    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);

    // DOWNLOAD_MISS_THRESHOLD = 3: must miss 3 consecutive times before acting
    await checkDownloadStatus();
    await checkDownloadStatus();
    await checkDownloadStatus();

    expect(mockGetDownloadStatus).toHaveBeenCalledWith(baseDownloader, baseDownload.downloadHash, {
      throwOnError: true,
    });
    // Falls through to the "missing" path after threshold is reached — never assume success.
    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "failed",
      expect.any(String)
    );
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalledWith(baseDownload.id, "completed");
    expect(mockUpdateGameStatus).toHaveBeenCalledWith(
      baseDownload.gameId,
      { status: "wanted" },
      { preserveCurated: true }
    );
    expect(statusWritesFor(baseDownload.gameId)).not.toContainEqual({ status: "owned" });
    expect(mockNotifyUser).toHaveBeenCalledWith("downloadUpdate", baseDownload.gameId);
  });

  it("should skip a cycle without counting a miss when the individual status lookup throws", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);

    mockGetAllDownloads.mockResolvedValue([]);
    // Simulate a transient downloader outage on every check -- this must
    // never be treated the same as a confirmed "not found".
    mockGetDownloadStatus.mockRejectedValue(new Error("downloader unreachable"));

    // Run past the miss threshold; a real "not found" would trip it by now.
    await checkDownloadStatus();
    await checkDownloadStatus();
    await checkDownloadStatus();
    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalled();
    expect(mockUpdateGameStatus).not.toHaveBeenCalled();
  });

  it("should not reset the game to wanted when a sibling download is still actively downloading", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });
    mockGetDownloadsByGameId.mockResolvedValue([
      baseDownload,
      { ...baseDownload, id: "dlrecord-2", status: "downloading" },
    ]);

    // Both bulk and individual checks return nothing
    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);

    // DOWNLOAD_MISS_THRESHOLD = 3: must miss 3 consecutive times before acting
    await checkDownloadStatus();
    await checkDownloadStatus();
    await checkDownloadStatus();

    // Never silently marked completed/owned — files were never actually imported.
    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "failed",
      expect.any(String)
    );
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalledWith(
      baseDownload.id,
      "completed",
      null
    );
    expect(statusWritesFor(baseDownload.gameId)).not.toContainEqual({ status: "owned" });
    expect(statusWritesFor(baseDownload.gameId)).not.toContainEqual({ status: "wanted" });
    expect(mockNotifyUser).toHaveBeenCalledWith("downloadUpdate", baseDownload.gameId);
  });

  it("should not reset the game to wanted when a sibling download is still unpacking", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetDownloadsByGameId.mockResolvedValue([
      baseDownload,
      { ...baseDownload, id: "dlrecord-3", status: "unpacking" },
    ]);

    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);

    await checkDownloadStatus();
    await checkDownloadStatus();
    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "failed",
      expect.any(String)
    );
    expect(statusWritesFor(baseDownload.gameId)).not.toContainEqual({ status: "wanted" });
  });

  it("should send an apprise-only failure notification without an in-app notification", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetUserSettings.mockResolvedValue({
      notificationPreferences: JSON.stringify({
        downloadFailed: { inApp: false, apprise: true },
      }),
    });

    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);

    await checkDownloadStatus();
    await checkDownloadStatus();
    await checkDownloadStatus();

    expect(mockAddNotification).toHaveBeenCalled();
    expect(mockAppriseSend).toHaveBeenCalled();
    expect(mockNotifyUser).not.toHaveBeenCalledWith("notification", expect.anything());
  });

  it("mirrors a client pause onto the row without touching the game status", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "paused",
        progress: 40,
        downloadType: "usenet",
      },
    ]);

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(baseDownload.id, "paused", null);
    expect(mockNotifyUser).toHaveBeenCalledWith("downloadUpdate", baseDownload.gameId);
    // The game already reads "downloading": a paused download is still on its way.
    expect(statusWritesFor(baseDownload.gameId)).toEqual([]);
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it("should not call getDownloadStatus when the bulk map already contains the download", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });

    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);
    mockGetDownloadDetails.mockResolvedValue({
      id: "SABnzbd_nzo_abc123",
      name: "Test Game",
      status: "completed",
      progress: 100,
      downloadType: "usenet",
      downloadDir: "/downloads/complete",
      files: [],
      trackers: [],
    });

    await checkDownloadStatus();

    expect(mockGetDownloadStatus).not.toHaveBeenCalled();
    expect(mockProcessImport).toHaveBeenCalledWith(
      baseDownload.id,
      "/downloads/complete/Test Game"
    );
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalledWith(baseDownload.id, "completed");
  });

  it("should move completed downloads to manual review when post-processing cannot resolve a path", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);
    mockGetDownloadDetails.mockResolvedValue({
      id: "SABnzbd_nzo_abc123",
      name: "Test Game",
      status: "completed",
      progress: 100,
      downloadType: "usenet",
      files: [],
      trackers: [],
    });

    await checkDownloadStatus();

    expect(mockProcessImport).not.toHaveBeenCalled();
    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "manual_review_required"
    );
    expect(statusWritesFor(baseDownload.gameId)).not.toContainEqual({ status: "owned" });
  });

  it("should not duplicate the release name when the downloader path already points at it", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);
    mockGetDownloadDetails.mockResolvedValue({
      id: "SABnzbd_nzo_abc123",
      name: "Test Game",
      status: "completed",
      progress: 100,
      downloadType: "usenet",
      downloadDir: "/downloads/complete/Test Game",
      files: [],
      trackers: [],
    });

    await checkDownloadStatus();

    expect(mockProcessImport).toHaveBeenCalledWith(
      baseDownload.id,
      "/downloads/complete/Test Game"
    );
  });

  it("should still mark a completed download as owned when post-processing is disabled", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: false });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "completed",
      undefined,
      undefined
    );
    expect(mockUpdateGameStatus).toHaveBeenCalledWith(
      baseDownload.gameId,
      { status: "owned" },
      { preserveCurated: true }
    );
    expect(mockGetDownloadDetails).not.toHaveBeenCalled();
    expect(mockProcessImport).not.toHaveBeenCalled();
  });

  it("records the release's version when a download completes with post-processing disabled", async () => {
    const versioned = { ...baseDownload, downloadTitle: "Test.Game.v1.4.2-RUNE" };
    mockGetDownloadingGameDownloads.mockResolvedValue([versioned]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: false });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: versioned.downloadTitle,
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);

    await checkDownloadStatus();

    expect(mockReplaceGameInstalledVersion).toHaveBeenCalledWith(
      versioned.gameId,
      null,
      "v1.4.2",
      "release",
      false
    );
  });

  it("does not move the installed-version baseline for a link-only download", async () => {
    const versioned = { ...baseDownload, downloadTitle: "Test.Game.v1.4.2-RUNE" };
    mockGetDownloadingGameDownloads.mockResolvedValue([versioned]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: false });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: versioned.downloadTitle,
        status: "completed",
        progress: 100,
        downloadType: "usenet",
        linkOnly: true,
      },
    ]);

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      versioned.id,
      "completed",
      undefined,
      true
    );
    expect(mockReplaceGameInstalledVersion).not.toHaveBeenCalled();
  });

  it("leaves the version to the import when post-processing is enabled", async () => {
    const versioned = { ...baseDownload, downloadTitle: "Test.Game.v1.4.2-RUNE" };
    mockGetDownloadingGameDownloads.mockResolvedValue([versioned]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: versioned.downloadTitle,
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);

    await checkDownloadStatus();

    expect(mockReplaceGameInstalledVersion).not.toHaveBeenCalled();
  });

  it("should keep a playing game's status when its update download completes", async () => {
    mockGetGame.mockResolvedValue({
      id: "game-1",
      title: "Test Game",
      status: "playing",
      userId: "user-1",
    });
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "completed",
      undefined,
      undefined
    );
    expect(mockUpdateGameStatus).not.toHaveBeenCalled();
  });

  it("should not reset a completed game to wanted when its update download disappears", async () => {
    mockGetGame.mockResolvedValue({
      id: "game-1",
      title: "Test Game",
      status: "completed",
      userId: "user-1",
    });
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);

    await checkDownloadStatus();
    await checkDownloadStatus();
    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "failed",
      expect.any(String)
    );
    expect(mockUpdateGameStatus).not.toHaveBeenCalled();
  });

  // Reproduction test for the large-archive "extraction restarts" bug:
  // when processImport() starts extracting a large .rar it sets the DB row to
  // "unpacking" (ImportManager.ts). checkDownloadStatus() runs every 60s and
  // picks the row back up ("unpacking" is not a terminal status), sees the
  // remote download as completed, and calls processImport() AGAIN — starting a
  // second extraction into the same _extracted directory and clobbering the
  // first. That is the "file grows, then starts small again" symptom at ~60s.
  it("should not re-trigger processImport for a download already unpacking", async () => {
    const unpackingDownload = {
      ...baseDownload,
      status: "unpacking" as const,
    };
    mockGetDownloadingGameDownloads.mockResolvedValue([unpackingDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });
    mockIsImportInFlight.mockReturnValue(true);

    // Remote client still reports the download as completed/available while
    // the extraction (which can take minutes for large archives) is running.
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);
    mockGetDownloadDetails.mockResolvedValue({
      id: "SABnzbd_nzo_abc123",
      name: "Test Game",
      status: "completed",
      progress: 100,
      downloadType: "usenet",
      downloadDir: "/downloads/complete/Test Game",
      files: [],
      trackers: [],
    });

    await checkDownloadStatus();

    // A row mid-import must be left alone — processImport for it is already
    // running from the previous cron tick. Re-invoking it would extract into
    // the same directory a second time and clobber the in-flight extraction.
    expect(mockProcessImport).not.toHaveBeenCalled();
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalled();
    expect(mockUpdateGameStatus).not.toHaveBeenCalled();
  });

  // --- Release 1.5.0 review, download tracking (M1-M4) ---

  const torrentDownloader = {
    ...baseDownloader,
    id: "dl-qbit",
    name: "qBittorrent",
    type: "qbittorrent" as const,
  };
  const torrentDownload = {
    ...baseDownload,
    id: "dlrecord-torrent",
    downloaderId: "dl-qbit",
    downloadHash: "abcdef0123456789",
    downloadType: "torrent" as const,
  };
  const remoteTorrent = (overrides: Record<string, unknown> = {}) => ({
    id: "abcdef0123456789",
    name: "Test Game",
    status: "downloading",
    progress: 40,
    downloadType: "torrent",
    ...overrides,
  });

  it("asks the client to throw instead of returning an empty list when unreachable", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([torrentDownload]);
    mockGetDownloader.mockResolvedValue(torrentDownloader);
    mockGetAllDownloads.mockResolvedValue([remoteTorrent()]);

    await checkDownloadStatus();

    expect(mockGetAllDownloads).toHaveBeenCalledWith(torrentDownloader, { throwOnError: true });
  });

  it("never fails downloads while the client is unreachable, however long it lasts", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([torrentDownload]);
    mockGetDownloader.mockResolvedValue(torrentDownloader);
    mockGetAllDownloads.mockRejectedValue(new Error("connect ECONNREFUSED"));

    for (let i = 0; i < 6; i++) await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalled();
    expect(mockUpdateGameStatus).not.toHaveBeenCalled();
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it("keeps tracking a torrent through a transient client error and clears it on recovery", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([torrentDownload]);
    mockGetDownloader.mockResolvedValue(torrentDownloader);
    mockGetAllDownloads.mockResolvedValue([
      remoteTorrent({ status: "error", error: "Tracker: connection timed out" }),
    ]);

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      torrentDownload.id,
      "downloading",
      "Tracker: connection timed out"
    );
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalledWith(
      torrentDownload.id,
      "failed",
      expect.anything()
    );
    expect(statusWritesFor(torrentDownload.gameId)).not.toContainEqual({ status: "wanted" });
    expect(mockAddNotification).not.toHaveBeenCalled();

    // The tracker came back: the row (now carrying the error) is cleaned up.
    mockUpdateGameDownloadStatus.mockClear();
    mockGetDownloadingGameDownloads.mockResolvedValue([
      { ...torrentDownload, errorMessage: "Tracker: connection timed out" },
    ]);
    mockGetAllDownloads.mockResolvedValue([remoteTorrent({ progress: 60 })]);

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      torrentDownload.id,
      "downloading",
      null
    );
  });

  it("imports a torrent that finishes after a transient error", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([torrentDownload]);
    mockGetDownloader.mockResolvedValue(torrentDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });
    mockGetAllDownloads.mockResolvedValue([
      remoteTorrent({ status: "error", error: "missingFiles" }),
    ]);
    await checkDownloadStatus();

    mockGetAllDownloads.mockResolvedValue([remoteTorrent({ status: "seeding", progress: 100 })]);
    mockGetDownloadDetails.mockResolvedValue({
      ...remoteTorrent({ status: "seeding", progress: 100 }),
      downloadDir: "/downloads/Test Game",
      files: [],
      trackers: [],
    });
    await checkDownloadStatus();

    expect(mockProcessImport).toHaveBeenCalledWith(torrentDownload.id, expect.any(String));
  });

  it("fails a torrent whose error outlasts the grace period", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-11T12:00:00Z"));
      mockGetDownloadingGameDownloads.mockResolvedValue([torrentDownload]);
      mockGetDownloadsByGameId.mockResolvedValue([torrentDownload]);
      mockGetDownloader.mockResolvedValue(torrentDownloader);
      mockGetAllDownloads.mockResolvedValue([
        remoteTorrent({ status: "error", error: "Torrent error" }),
      ]);
      await checkDownloadStatus();
      expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalledWith(
        torrentDownload.id,
        "failed",
        expect.anything()
      );

      vi.setSystemTime(new Date("2026-10-11T12:31:00Z"));
      await checkDownloadStatus();

      expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
        torrentDownload.id,
        "failed",
        "Torrent error"
      );
      expect(mockUpdateGameStatus).toHaveBeenCalledWith(
        torrentDownload.gameId,
        { status: "wanted" },
        { preserveCurated: true }
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails a usenet download as soon as the client reports it failed", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "error",
        progress: 0,
        downloadType: "usenet",
        error: "Repair failed, not enough repair blocks",
      },
    ]);

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "failed",
      "Repair failed, not enough repair blocks"
    );
  });

  describe("notifying about a download the client aborted", () => {
    const notificationPushes = () =>
      mockNotifyUser.mock.calls.filter((call) => call[0] === "notification");

    const abortedByClient = async (downloadFailed: { inApp: boolean; apprise: boolean }) => {
      mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
      mockGetDownloader.mockResolvedValue(baseDownloader);
      mockGetUserSettings.mockResolvedValue({
        notificationPreferences: JSON.stringify({ downloadFailed }),
      });
      mockGetAllDownloads.mockResolvedValue([
        {
          id: "SABnzbd_nzo_abc123",
          name: "Test Game",
          status: "error",
          progress: 0,
          downloadType: "usenet",
          error: "Repair failed, not enough repair blocks",
        },
      ]);

      await checkDownloadStatus();
    };

    it("sends Apprise even when in-app notifications are off", async () => {
      await abortedByClient({ inApp: false, apprise: true });

      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Download Aborted" })
      );
      expect(mockAppriseSend).toHaveBeenCalledTimes(1);
      expect(notificationPushes()).toEqual([]);
    });

    it("pushes only the in-app notification when Apprise is off", async () => {
      await abortedByClient({ inApp: true, apprise: false });

      expect(notificationPushes()).toHaveLength(1);
      expect(mockAppriseSend).not.toHaveBeenCalled();
    });

    it("sends both when both channels are on", async () => {
      await abortedByClient({ inApp: true, apprise: true });

      expect(notificationPushes()).toHaveLength(1);
      expect(mockAppriseSend).toHaveBeenCalledTimes(1);
    });

    it("sends nothing when both channels are off", async () => {
      await abortedByClient({ inApp: false, apprise: false });

      expect(mockAddNotification).not.toHaveBeenCalled();
      expect(mockAppriseSend).not.toHaveBeenCalled();
    });
  });

  it("restores a failed usenet download once the client reports it healthy again", async () => {
    const failed = { ...baseDownload, status: "failed", errorMessage: "NZBGet unpack failed" };
    mockGetDownloadingGameDownloads.mockResolvedValue([]);
    mockGetRecentFailedUsenetDownloads.mockResolvedValue([failed]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetDownloadStatus.mockResolvedValue({
      id: failed.downloadHash,
      name: "Test Game",
      status: "unpacking",
      progress: 100,
      downloadType: "usenet",
    });
    mockGetGame.mockResolvedValue({ id: "game-1", title: "Test Game", status: "wanted" });

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(failed.id, "downloading", null);
    expect(statusWritesFor("game-1")).toEqual([{ status: "downloading" }]);
  });

  it("stops checking a downloader's failed downloads after its first lookup error", async () => {
    const failed = { ...baseDownload, status: "failed", errorMessage: "NZBGet unpack failed" };
    mockGetDownloadingGameDownloads.mockResolvedValue([]);
    mockGetRecentFailedUsenetDownloads.mockResolvedValue([
      failed,
      { ...failed, id: "download-2", downloadHash: "other-hash" },
    ]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetDownloadStatus.mockRejectedValue(new Error("connect ECONNREFUSED"));

    await checkDownloadStatus();

    expect(mockGetDownloadStatus).toHaveBeenCalledTimes(1);
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalled();
  });

  it("leaves a failed usenet download failed while the client still reports the failure", async () => {
    const failed = { ...baseDownload, status: "failed", errorMessage: "NZBGet unpack failed" };
    mockGetDownloadingGameDownloads.mockResolvedValue([]);
    mockGetRecentFailedUsenetDownloads.mockResolvedValue([failed]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetDownloadStatus.mockResolvedValue({
      id: failed.downloadHash,
      name: "Test Game",
      status: "error",
      progress: 0,
      downloadType: "usenet",
      error: "NZBGet unpack failed",
    });

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalled();
  });

  it("sends a download the client purged on completion to manual review, not back to wanted", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([torrentDownload]);
    mockGetDownloader.mockResolvedValue(torrentDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });
    mockGetDownloadsByGameId.mockResolvedValue([torrentDownload]);
    mockGetAllDownloads.mockResolvedValue([remoteTorrent({ progress: 97 })]);
    await checkDownloadStatus();

    // qBittorrent removed it at ratio 0 right after it finished.
    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);
    for (let i = 0; i < 3; i++) await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      torrentDownload.id,
      "manual_review_required",
      expect.stringContaining("removed this download once it finished")
    );
    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalledWith(
      torrentDownload.id,
      "failed",
      expect.anything()
    );
    expect(statusWritesFor(torrentDownload.gameId)).not.toContainEqual({ status: "wanted" });
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Import needs attention", type: "warning" })
    );
  });

  it("marks a purged-on-completion download completed when post-processing is off", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "unpacking",
        progress: 100,
        downloadType: "usenet",
      },
    ]);
    await checkDownloadStatus();

    // SABnzbd with history disabled drops the job once post-processing ends.
    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);
    for (let i = 0; i < 3; i++) await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "completed",
      undefined,
      false
    );
    expect(mockUpdateGameStatus).toHaveBeenCalledWith(
      baseDownload.gameId,
      { status: "owned" },
      { preserveCurated: true }
    );
    expect(statusWritesFor(baseDownload.gameId)).not.toContainEqual({ status: "wanted" });
  });

  it("does not move the installed-version baseline when a link-only job vanishes", async () => {
    const versioned = { ...baseDownload, downloadTitle: "Test.Game.v1.4.2-RUNE" };
    const linkOnlyDownloader = { ...baseDownloader, type: "torbox", settings: null };
    mockGetDownloadingGameDownloads.mockResolvedValue([versioned]);
    mockGetDownloader.mockResolvedValue(linkOnlyDownloader);
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: versioned.downloadTitle,
        status: "downloading",
        progress: 95,
        downloadType: "usenet",
      },
    ]);
    await checkDownloadStatus();

    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);
    for (let i = 0; i < 3; i++) await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      versioned.id,
      "completed",
      undefined,
      true
    );
    expect(mockReplaceGameInstalledVersion).not.toHaveBeenCalled();
  });

  it("leaves the game alone when the link was removed while the poll was running", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: false });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);
    // The user removed the automatically created link after the snapshot was taken.
    mockGetGameDownload.mockResolvedValue(undefined);

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalled();
    expect(mockUpdateGameStatus).not.toHaveBeenCalled();
  });

  it("does not fail a download or reset the game when the link was removed during an error poll", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "error",
        progress: 20,
        error: "Aborted",
        downloadType: "usenet",
      },
    ]);
    mockGetGameDownload.mockResolvedValue(undefined);

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).not.toHaveBeenCalled();
    expect(mockUpdateGameStatus).not.toHaveBeenCalled();
  });

  it("settles as before when the link-presence read itself fails", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: false });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);
    mockGetGameDownload.mockRejectedValue(new Error("db down"));

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      baseDownload.id,
      "completed",
      undefined,
      undefined
    );
  });

  it("still fails a download that vanished well before finishing", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([torrentDownload]);
    mockGetDownloader.mockResolvedValue(torrentDownloader);
    mockGetDownloadsByGameId.mockResolvedValue([torrentDownload]);
    mockGetAllDownloads.mockResolvedValue([remoteTorrent({ progress: 30 })]);
    await checkDownloadStatus();

    mockGetAllDownloads.mockResolvedValue([]);
    mockGetDownloadStatus.mockResolvedValue(null);
    for (let i = 0; i < 3; i++) await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      torrentDownload.id,
      "failed",
      expect.any(String)
    );
  });

  it.each(["unpacking", "completed_pending_import"] as const)(
    "moves a row left in %s by a restart to manual review",
    async (status) => {
      mockGetDownloadingGameDownloads.mockResolvedValue([{ ...baseDownload, status }]);
      mockGetDownloader.mockResolvedValue(baseDownloader);
      mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });
      mockGetAllDownloads.mockResolvedValue([]);
      mockIsImportInFlight.mockReturnValue(false);

      await checkDownloadStatus();

      expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
        baseDownload.id,
        "manual_review_required",
        expect.stringContaining("interrupted")
      );
      expect(mockProcessImport).not.toHaveBeenCalled();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Import needs attention" })
      );
    }
  );

  it("skips a tick while the previous status check is still running", async () => {
    let release!: (rows: unknown[]) => void;
    mockGetDownloadingGameDownloads.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      })
    );

    const first = checkDownloadStatus();
    await checkDownloadStatus();
    expect(mockGetDownloadingGameDownloads).toHaveBeenCalledTimes(1);

    release([]);
    await first;

    // Once the first run is done, the next tick runs normally.
    mockGetDownloadingGameDownloads.mockResolvedValueOnce([]);
    await checkDownloadStatus();
    expect(mockGetDownloadingGameDownloads).toHaveBeenCalledTimes(2);
  });

  it("does not hold the status check while an import runs", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetImportConfig.mockResolvedValue({ enablePostProcessing: true });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);
    mockGetDownloadDetails.mockResolvedValue({
      id: "SABnzbd_nzo_abc123",
      name: "Test Game",
      status: "completed",
      progress: 100,
      downloadType: "usenet",
      downloadDir: "/downloads/complete/Test Game",
      files: [],
      trackers: [],
    });
    // A long extraction that hasn't finished.
    mockProcessImport.mockReturnValue(new Promise(() => {}));

    await checkDownloadStatus();

    expect(mockProcessImport).toHaveBeenCalledTimes(1);
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Download Completed" })
    );
  });

  it("sends Download Completed to Apprise when in-app is off", async () => {
    mockGetDownloadingGameDownloads.mockResolvedValue([baseDownload]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetUserSettings.mockResolvedValue({
      notificationPreferences: JSON.stringify({
        downloadCompleted: { inApp: false, apprise: true },
      }),
    });
    mockGetAllDownloads.mockResolvedValue([
      {
        id: "SABnzbd_nzo_abc123",
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      },
    ]);

    await checkDownloadStatus();

    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Download Completed" })
    );
    expect(mockAppriseSend).toHaveBeenCalledTimes(1);
    expect(mockNotifyUser.mock.calls.filter(([event]) => event === "notification")).toEqual([]);
  });

  it("still checks the other downloads when completion settings lookup rejects", async () => {
    const first = { ...baseDownload, id: "dl-settings-rejected" };
    const second = {
      ...baseDownload,
      id: "dl-after-settings-rejection",
      downloadHash: "SABnzbd_nzo_def456",
    };
    mockGetDownloadingGameDownloads.mockResolvedValue([first, second]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockGetUserSettings.mockRejectedValueOnce(new Error("settings store down"));
    mockGetAllDownloads.mockResolvedValue(
      [first, second].map((download) => ({
        id: download.downloadHash,
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      }))
    );

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      first.id,
      "completed",
      undefined,
      undefined
    );
    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      second.id,
      "completed",
      undefined,
      undefined
    );
    expect(mockGetUserSettings).toHaveBeenCalledTimes(2);
    expect(mockAddNotification).toHaveBeenCalledTimes(1);
  });

  it("still checks the other downloads when the completion webhook throws", async () => {
    const first = { ...baseDownload, id: "dl-webhook-throws" };
    const second = {
      ...baseDownload,
      id: "dl-after-webhook-throws",
      downloadHash: "SABnzbd_nzo_def456",
    };
    mockGetDownloadingGameDownloads.mockResolvedValue([first, second]);
    mockGetDownloader.mockResolvedValue(baseDownloader);
    mockEmitWebhookEvent.mockImplementationOnce(() => {
      throw new Error("webhook unavailable");
    });
    mockGetAllDownloads.mockResolvedValue(
      [first, second].map((download) => ({
        id: download.downloadHash,
        name: "Test Game",
        status: "completed",
        progress: 100,
        downloadType: "usenet",
      }))
    );

    await checkDownloadStatus();

    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      first.id,
      "completed",
      undefined,
      undefined
    );
    expect(mockUpdateGameDownloadStatus).toHaveBeenCalledWith(
      second.id,
      "completed",
      undefined,
      undefined
    );
    expect(mockGetUserSettings).toHaveBeenCalledTimes(1);
    expect(mockAddNotification).toHaveBeenCalledTimes(1);
  });
});
