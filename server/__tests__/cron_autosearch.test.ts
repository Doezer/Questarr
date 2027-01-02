import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Game, UserSettings } from "@shared/schema";
import { normalizeTitle } from "@shared/title-utils";

// --- Mocks ---
const createMockLogger = () => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
});

// Mock logger to avoid noise and missing exports
vi.mock("../logger.js", () => ({
  logger: { child: vi.fn().mockReturnThis(), warn: vi.fn() },
  igdbLogger: createMockLogger(),
  searchLogger: createMockLogger(),
  torznabLogger: createMockLogger(),
  routesLogger: createMockLogger(),
  expressLogger: createMockLogger(),
  downloadersLogger: createMockLogger(),
}));

// Mock storage
const mockGetWantedGamesGroupedByUser = vi.fn();
const mockGetAllUsers = vi.fn();
const mockGetUserGames = vi.fn();
const mockGetUserSettings = vi.fn();
// Mirrors the games the test seeds through getUserGames, as the cron re-reads a game before publishing.
const mockGetGame = vi.fn(async (id: string) => {
  const games = (await mockGetUserGames()) as Array<{ id: string }> | undefined;
  return games?.find((g) => g.id === id);
});
const mockUpdateUserSettings = vi.fn();
const mockAddNotification = vi.fn();
const mockUpdateGameSearchResultsAvailable = vi.fn();
const mockUpdateGameSearchResultsByCategory = vi.fn();
const mockUpdateGameStatus = vi.fn();
const mockUpdateGame = vi.fn();
const mockAddGameDownload = vi.fn();
const mockAddDownloadEvent = vi.fn();
const mockGetEnabledDownloaders = vi.fn().mockResolvedValue([]);
const mockGetReleaseBlacklistSet = vi.fn();
const mockGetEnabledIndexers = vi.fn().mockResolvedValue([]);
const mockHasAiAutoDownloadHold = vi.fn().mockResolvedValue(false);
const mockRecordAiAutoDownloadHold = vi.fn().mockResolvedValue(true);
const mockClearAiAutoDownloadHold = vi.fn().mockResolvedValue(undefined);
const mockGetDownloadsByGameId = vi.fn().mockResolvedValue([]);

vi.mock("../storage.js", () => ({
  storage: {
    getWantedGamesGroupedByUser: mockGetWantedGamesGroupedByUser,
    getAllUsers: mockGetAllUsers,
    getUserGames: mockGetUserGames,
    getGame: mockGetGame,
    getUserSettings: mockGetUserSettings,
    updateUserSettings: mockUpdateUserSettings,
    addNotification: mockAddNotification,
    updateGameSearchResultsAvailable: mockUpdateGameSearchResultsAvailable,
    updateGameSearchResultsByCategory: mockUpdateGameSearchResultsByCategory,
    updateGameStatus: mockUpdateGameStatus,
    updateGame: mockUpdateGame,
    addGameDownload: mockAddGameDownload,
    addDownloadEvent: mockAddDownloadEvent,
    getEnabledDownloaders: mockGetEnabledDownloaders,
    getReleaseBlacklistSet: mockGetReleaseBlacklistSet,
    getEnabledIndexers: mockGetEnabledIndexers,
    hasAiAutoDownloadHold: mockHasAiAutoDownloadHold,
    recordAiAutoDownloadHold: mockRecordAiAutoDownloadHold,
    getDownloadsByGameId: mockGetDownloadsByGameId,
    getSystemConfig: vi.fn().mockResolvedValue(null),
    getDownloadsByGameId: mockGetDownloadsByGameId,
  },
}));

// Mock typesafe client directly so tests can control the AI auto-download gate
// without going through the real HTTP call / storage lazy-load path.
const mockAnalyzeRelease = vi.fn().mockResolvedValue(null);
const mockIsConfigured = vi.fn().mockResolvedValue(false);
vi.mock("../typesafe.js", () => ({
  typesafeClient: {
    isConfigured: mockIsConfigured,
    analyzeRelease: mockAnalyzeRelease,
  },
}));

const mockAppriseSend = vi.fn();
vi.mock("../apprise.js", () => ({
  appriseClient: {
    send: mockAppriseSend,
  },
}));

// Mock search
const mockSearchAllIndexers = vi.fn();
vi.mock("../search.js", () => ({
  searchAllIndexers: mockSearchAllIndexers,
  filterBlacklistedReleases: (items: { title: string }[], blacklisted: Set<string>) =>
    blacklisted.size > 0 ? items.filter((item) => !blacklisted.has(item.title)) : items,
  filterByReleaseNameBlacklist: (items: { title: string }[], terms: string[]) => {
    const lowerTerms = terms.map((t) => t.toLowerCase()).filter((t) => t.length > 0);
    if (lowerTerms.length === 0) return items;
    return items.filter(
      (item) => !lowerTerms.some((term) => item.title.toLowerCase().includes(term))
    );
  },
}));

// Mock socket
const mockNotifyUser = vi.fn();
vi.mock("../socket.js", () => ({
  notifyUser: mockNotifyUser,
}));

// Mock downloaders
const mockAddDownloadWithFallback = vi.fn();
const mockRemoveDownload = vi.fn().mockResolvedValue({ success: true, message: "" });
vi.mock("../downloaders.js", () => ({
  DownloaderManager: {
    addDownloadWithFallback: mockAddDownloadWithFallback,
    removeDownload: mockRemoveDownload,
  },
}));

// Mock igdb
vi.mock("../igdb.js", () => ({
  toAgeRatingLabels: vi.fn(() => [] as string[]),
  igdbClient: {
    getGamesByIds: vi.fn(),
    hasRemake: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockXrelSearchReleases = vi.hoisted(() => vi.fn());

// Mock xrel
vi.mock("../xrel.js", () => ({
  xrelClient: {
    getLatestReleases: vi.fn(),
    searchReleases: mockXrelSearchReleases,
    searchReleasesWithMeta: async (...args: unknown[]) => ({
      releases: await mockXrelSearchReleases(...args),
      truncated: false,
    }),
  },
  DEFAULT_XREL_BASE: "http://example.com",
}));

// The classification pipeline only runs for the local and hybrid modes
// The scoring profile is read from storage, which these tests mock without it: by default the
// load fails and the job uses its legacy filters, as before. Tests that need scoring resolve it.
const mockLoadScoringConfig = vi.hoisted(() => vi.fn());
vi.mock("../release-scoring-service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../release-scoring-service.js")>()),
  loadScoringConfig: mockLoadScoringConfig,
}));
const mockClassify = vi.hoisted(() => vi.fn());
vi.mock("../classification/index.js", () => ({ releasePipeline: { classify: mockClassify } }));

// Import the function under test
// We need to use dynamic import or require because of the hoisting of vi.mock
const {
  checkAutoSearch,
  categorizeSearchItems,
  scoreReleasesForGame,
  searchAndCategorizeItemsForGame,
  AUTO_SEARCH_DEFERRED,
  deduplicateByTitle,
  narrowToPreferredGroupFormat,
  getAiAutoDownloadHoldReason,
  resetExhaustedPicks,
} = await import("../cron.js");
const { config: appConfig } = await import("../config.js");
// These tests cover the legacy Jev-only check; the default mode is `hybrid`, which the pipeline
// describe below sets for itself
(appConfig.classification as { mode: string }).mode = "cloud";
const { igdbLogger } = await import("../logger.js");

describe("Cron - checkAutoSearch", () => {
  const userId = "user-123";
  const FIXED_NOW = new Date("2026-01-01T12:00:00.000Z");
  const FIXED_PUB_DATE = "2026-01-01T10:00:00.000Z";

  const baseGame: Game = {
    id: "game-1",
    userId: userId,
    igdbId: 1001,
    title: "Test Game",
    status: "wanted",
    releaseStatus: "released",
    hidden: false,
    addedAt: new Date(FIXED_NOW),
    completedAt: null,
    // Optional fields
    summary: null,
    coverUrl: null,
    releaseDate: null,
    rating: null,
    platforms: [],
    genres: [],
    publishers: [],
    developers: [],
    screenshots: [],
    originalReleaseDate: null,
    searchResultsAvailable: false,
    updateSearchResultsAvailable: false,
    packsSearchResultsAvailable: false,
  };

  const baseSettings: UserSettings = {
    id: "settings-1",
    userId: userId,
    autoSearchEnabled: true,
    autoDownloadEnabled: false,
    notifyMultipleDownloads: false,
    notifyUpdates: false,
    searchIntervalHours: 6, // Default interval
    igdbRateLimitPerSecond: 3,
    downloadRules: null,
    lastAutoSearch: null, // Never searched before, so should run immediately
    xrelSceneReleases: true,
    xrelP2pReleases: false,
    autoSearchUnreleased: false, // Default: false
    preferredReleaseGroups: null,
    filterByPreferredGroups: false,
    preferredPlatform: null,
    steamSyncFailures: 0,
    updatedAt: new Date(FIXED_NOW),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    mockLoadScoringConfig.mockRejectedValue(new Error("no scoring profile in this test"));

    // Default mock setup:
    // - 1 user with 1 wanted game (released)
    // - User has auto search enabled
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [baseGame]]]));
    mockGetAllUsers.mockResolvedValue([]);
    mockGetUserGames.mockResolvedValue([]);
    mockGetUserSettings.mockResolvedValue(baseSettings);
    mockSearchAllIndexers.mockResolvedValue({ items: [], errors: [], total: 0 });
    mockGetEnabledDownloaders.mockResolvedValue([]);
    mockAddNotification.mockResolvedValue({ id: "notif-1" });
    mockGetReleaseBlacklistSet.mockResolvedValue(new Set());
    mockGetEnabledIndexers.mockResolvedValue([]);
    mockIsConfigured.mockResolvedValue(false);
    mockAnalyzeRelease.mockResolvedValue(null);
    mockHasAiAutoDownloadHold.mockResolvedValue(false);
    mockRecordAiAutoDownloadHold.mockResolvedValue(true);
    mockClearAiAutoDownloadHold.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const UPDATE_ITEM = {
    title: "Test Game Update v1.1",
    link: "https://example.com/update",
    pubDate: FIXED_PUB_DATE,
    seeders: 100,
    size: 1024,
  };

  it("should search for released games when autoSearchUnreleased is false (default)", async () => {
    // Setup: Game is released. Settings default (autoSearchUnreleased = false).
    const game = { ...baseGame, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));

    await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenCalledWith(
      expect.objectContaining({
        query: game.title,
      })
    );
  });

  it("should NOT search for unreleased games when autoSearchUnreleased is false", async () => {
    // Setup: Game is unreleased (upcoming). Settings default (autoSearchUnreleased = false).
    const game = { ...baseGame, releaseStatus: "upcoming" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));

    await checkAutoSearch();

    expect(mockSearchAllIndexers).not.toHaveBeenCalled();
  });

  it("skips Windows-only games when the Linux policy is native", async () => {
    const game = {
      ...baseGame,
      releaseStatus: "released" as const,
      platforms: ["PC (Microsoft Windows)"],
    };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue({ ...baseSettings, linuxAutoSearchPolicy: "native" });

    await checkAutoSearch();

    expect(mockSearchAllIndexers).not.toHaveBeenCalled();
  });

  it("still searches Proton-playable games under the native-or-proton policy", async () => {
    const game = {
      ...baseGame,
      releaseStatus: "released" as const,
      platforms: ["PC (Microsoft Windows)"],
      protonTier: "gold",
    };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue({
      ...baseSettings,
      linuxAutoSearchPolicy: "native-or-proton",
    });

    await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenCalled();
  });

  it("should search for released games when autoSearchUnreleased is true", async () => {
    // Setup: Game is released. Settings enabled (autoSearchUnreleased = true).
    const game = { ...baseGame, releaseStatus: "released" as const };
    const settings = { ...baseSettings, autoSearchUnreleased: true };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue(settings);

    await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenCalledWith(
      expect.objectContaining({
        query: game.title,
      })
    );
  });

  it("should search for unreleased games when autoSearchUnreleased is true", async () => {
    // Setup: Game is unreleased (upcoming). Settings enabled (autoSearchUnreleased = true).
    const game = { ...baseGame, releaseStatus: "upcoming" as const };
    const settings = { ...baseSettings, autoSearchUnreleased: true };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue(settings);

    await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenCalledWith(
      expect.objectContaining({
        query: game.title,
      })
    );
  });

  it("should search for delayed games when autoSearchUnreleased is true", async () => {
    // Setup: Game is delayed. Settings enabled (autoSearchUnreleased = true).
    const game = { ...baseGame, releaseStatus: "delayed" as const };
    const settings = { ...baseSettings, autoSearchUnreleased: true };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue(settings);

    await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenCalledWith(
      expect.objectContaining({
        query: game.title,
      })
    );
  });

  it("should NOT search for delayed games when autoSearchUnreleased is false", async () => {
    // Setup: Game is delayed. Settings disabled (autoSearchUnreleased = false).
    const game = { ...baseGame, releaseStatus: "delayed" as const };
    const settings = { ...baseSettings, autoSearchUnreleased: false };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue(settings);

    await checkAutoSearch();

    expect(mockSearchAllIndexers).not.toHaveBeenCalled();
  });

  it("should respect search interval", async () => {
    // Setup: Last search was very recent.
    const settings = {
      ...baseSettings,
      lastAutoSearch: new Date(), // Just now
      searchIntervalHours: 6,
    };
    mockGetUserSettings.mockResolvedValue(settings);

    const outcome = await checkAutoSearch();

    expect(mockSearchAllIndexers).not.toHaveBeenCalled();
    // the task must report a skip with the reason, not a plain success
    expect(outcome).toEqual({
      skipped: true,
      message: expect.stringContaining("Search interval"),
    });
  });

  it("should search if interval has passed", async () => {
    // Setup: Last search was long ago.
    const lastSearch = new Date();
    lastSearch.setHours(lastSearch.getHours() - 7); // 7 hours ago

    const settings = {
      ...baseSettings,
      lastAutoSearch: lastSearch,
      searchIntervalHours: 6,
    };
    mockGetUserSettings.mockResolvedValue(settings);

    const outcome = await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenCalled();
    expect(outcome).toBeUndefined();
  });

  it("should not notify updates for wanted games", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    const settings = { ...baseSettings, notifyUpdates: true };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue(settings);
    mockSearchAllIndexers.mockResolvedValue({ items: [UPDATE_ITEM], errors: [], total: 1 });

    await checkAutoSearch();

    expect(mockAddNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Game Updates Available" })
    );
  });

  it("should notify updates for owned games", async () => {
    const game = { ...baseGame, status: "owned" as const, releaseStatus: "released" as const };
    const settings = { ...baseSettings, notifyUpdates: true };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
    mockGetUserGames.mockResolvedValue([game]);
    mockGetUserSettings.mockResolvedValue(settings);
    mockSearchAllIndexers.mockResolvedValue({ items: [UPDATE_ITEM], errors: [], total: 1 });

    await checkAutoSearch();

    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId,
        title: "Game Updates Available",
        message: expect.stringContaining(game.title),
      })
    );
  });

  it.each([
    ["the game policy is off", { upgradePolicy: "off" }, {}],
    ["the account default is off", {}, { upgradePolicy: "off" }],
  ])(
    "skips the update search for owned games when %s",
    async (_label, gameExtra, settingsExtra) => {
      const game = {
        ...baseGame,
        status: "owned" as const,
        releaseStatus: "released" as const,
        updateSearchResultsAvailable: true,
        ...gameExtra,
      };
      const settings = { ...baseSettings, notifyUpdates: true, ...settingsExtra };

      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
      mockGetUserGames.mockResolvedValue([game]);
      mockGetUserSettings.mockResolvedValue(settings);
      mockSearchAllIndexers.mockResolvedValue({ items: [UPDATE_ITEM], errors: [], total: 1 });

      await checkAutoSearch();

      expect(mockSearchAllIndexers).not.toHaveBeenCalled();
      expect(mockAddNotification).not.toHaveBeenCalled();
      // A badge left from before the policy changed is cleared.
      expect(mockUpdateGameSearchResultsByCategory).toHaveBeenCalledWith(game.id, {
        updates: false,
        packs: false,
      });
    }
  );

  it("clears the badge of an unreleased owned game whose policy is off", async () => {
    const game = {
      ...baseGame,
      status: "owned" as const,
      releaseStatus: "upcoming" as const,
      updateSearchResultsAvailable: true,
      upgradePolicy: "off",
    };
    const settings = { ...baseSettings, autoSearchUnreleased: false };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
    mockGetUserGames.mockResolvedValue([game]);
    mockGetUserSettings.mockResolvedValue(settings);

    await checkAutoSearch();

    expect(mockUpdateGameSearchResultsByCategory).toHaveBeenCalledWith(game.id, {
      updates: false,
      packs: false,
    });
  });

  it("lets a game policy of notify override an account default of off", async () => {
    const game = {
      ...baseGame,
      status: "owned" as const,
      releaseStatus: "released" as const,
      upgradePolicy: "notify",
    };
    const settings = { ...baseSettings, notifyUpdates: true, upgradePolicy: "off" };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
    mockGetUserGames.mockResolvedValue([game]);
    mockGetUserSettings.mockResolvedValue(settings);
    mockSearchAllIndexers.mockResolvedValue({ items: [UPDATE_ITEM], errors: [], total: 1 });

    await checkAutoSearch();

    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Game Updates Available" })
    );
  });

  it.each([
    ["shelved", { includeShelved: false }, false],
    ["completed", { includeCompleted: false }, false],
    ["shelved", { includeCompleted: false }, true],
    ["completed", { includeShelved: false }, true],
    ["owned", { includeShelved: false, includeCompleted: false }, true],
    ["playing", { includeShelved: false, includeCompleted: false }, true],
    ["shelved", {}, true],
    ["completed", {}, true],
    ["shelved", { includeShelved: true }, true],
    ["completed", { includeCompleted: true }, true],
  ] as const)(
    "respects update and pack notification status preferences for %s with %j",
    async (status, statusPrefs, shouldNotify) => {
      const game = { ...baseGame, status };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
      mockGetUserGames.mockResolvedValue([game]);
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        notificationPreferences: JSON.stringify({
          gameUpdates: { inApp: true, apprise: true, ...statusPrefs },
        }),
      });
      mockSearchAllIndexers.mockResolvedValue({
        items: [UPDATE_ITEM, { ...UPDATE_ITEM, title: "Test Game Content Pack" }],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      // Muting notifications must not stop searching or updating availability badges.
      expect(mockSearchAllIndexers).toHaveBeenCalled();
      expect(mockUpdateGameSearchResultsByCategory).toHaveBeenCalledWith(game.id, {
        updates: true,
        packs: true,
      });
      if (shouldNotify) {
        expect(mockAddNotification).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Game Updates Available", userId })
        );
        expect(mockAddNotification).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Game Packs Available", userId })
        );
        expect(mockNotifyUser).toHaveBeenCalledTimes(2);
        expect(mockAppriseSend).toHaveBeenCalledTimes(2);
      } else {
        expect(mockAddNotification).not.toHaveBeenCalled();
        expect(mockNotifyUser).not.toHaveBeenCalled();
        expect(mockAppriseSend).not.toHaveBeenCalled();
      }
    }
  );

  it("checks owned games of a user who has no wanted games", async () => {
    const game = { ...baseGame, status: "owned" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map());
    mockGetAllUsers.mockResolvedValue([{ id: userId }]);
    mockGetUserGames.mockResolvedValue([game]);
    mockSearchAllIndexers.mockResolvedValue({ items: [UPDATE_ITEM], errors: [], total: 1 });

    await checkAutoSearch();

    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId, title: "Game Updates Available" })
    );
    expect(mockUpdateUserSettings).toHaveBeenCalledWith(userId, {
      lastAutoSearch: expect.any(Date),
    });
  });

  it("still searches for other users when the lookup of one user's owned games fails", async () => {
    const game = { ...baseGame, status: "owned" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map());
    mockGetAllUsers.mockResolvedValue([{ id: "failing-user" }, { id: userId }]);
    mockGetUserGames.mockImplementation(async (id: string) => {
      if (id === "failing-user") throw new Error("query failed");
      return [game];
    });
    mockSearchAllIndexers.mockResolvedValue({ items: [UPDATE_ITEM], errors: [], total: 1 });

    await checkAutoSearch();

    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId, title: "Game Updates Available" })
    );
    expect(mockUpdateUserSettings).toHaveBeenCalledTimes(1);
    expect(mockUpdateUserSettings).toHaveBeenCalledWith(userId, {
      lastAutoSearch: expect.any(Date),
    });
  });

  it("does not start the search interval of a user without wanted or owned games", async () => {
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map());
    mockGetAllUsers.mockResolvedValue([{ id: userId }]);

    await checkAutoSearch();

    expect(mockSearchAllIndexers).not.toHaveBeenCalled();
    expect(mockUpdateUserSettings).not.toHaveBeenCalled();
  });

  it.each([
    ["gameAvailable", "Game Available", "wanted", ["Test Game"]],
    ["multipleResults", "Multiple Results Found", "wanted", ["Test Game-A", "Test Game-B"]],
    ["gameUpdates", "Game Updates Available", "owned", ["Test Game Update v1.1"]],
    ["gameUpdates", "Game Packs Available", "owned", ["Test Game Content Pack"]],
  ] as const)(
    "sends %s (%s) to Apprise when in-app is off",
    async (key, title, status, releases) => {
      const game = { ...baseGame, status };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(
        new Map([[userId, status === "wanted" ? [game] : []]])
      );
      mockGetUserGames.mockResolvedValue(status === "owned" ? [game] : []);
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: false,
        notificationPreferences: JSON.stringify({ [key]: { inApp: false, apprise: true } }),
      });
      mockSearchAllIndexers.mockResolvedValue({
        items: releases.map((name) => ({ ...UPDATE_ITEM, title: name, link: `${name}.torrent` })),
        errors: [],
        total: releases.length,
      });

      await checkAutoSearch();

      expect(mockAddNotification).toHaveBeenCalledWith(expect.objectContaining({ title }));
      expect(mockAppriseSend).toHaveBeenCalledTimes(1);
      expect(mockNotifyUser).not.toHaveBeenCalled();
    }
  );

  it("should not notify updates that are not newer than the installed version", async () => {
    const game = {
      ...baseGame,
      status: "owned" as const,
      releaseStatus: "released" as const,
      installedVersion: "v1.2",
    };
    const settings = { ...baseSettings, notifyUpdates: true };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
    mockGetUserGames.mockResolvedValue([game]);
    mockGetUserSettings.mockResolvedValue(settings);
    mockSearchAllIndexers.mockResolvedValue({ items: [UPDATE_ITEM], errors: [], total: 1 });

    await checkAutoSearch();

    expect(mockAddNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Game Updates Available" })
    );
    expect(mockUpdateGameSearchResultsByCategory).toHaveBeenCalledWith(
      game.id,
      expect.objectContaining({ updates: false })
    );
  });

  it("should notify updates newer than the installed version", async () => {
    const game = {
      ...baseGame,
      status: "owned" as const,
      releaseStatus: "released" as const,
      installedVersion: "1.0",
    };
    const settings = { ...baseSettings, notifyUpdates: true };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
    mockGetUserGames.mockResolvedValue([game]);
    mockGetUserSettings.mockResolvedValue(settings);
    mockSearchAllIndexers.mockResolvedValue({ items: [UPDATE_ITEM], errors: [], total: 1 });

    await checkAutoSearch();

    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Game Updates Available" })
    );
  });

  it("should still notify game availability for wanted games when main results exist", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    const settings = { ...baseSettings, notifyUpdates: true, autoDownloadEnabled: false };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue(settings);
    mockSearchAllIndexers.mockResolvedValue({
      items: [
        {
          title: "Test Game MULTi",
          link: "https://example.com/main",
          pubDate: FIXED_PUB_DATE,
          seeders: 120,
          size: 10_000,
        },
        {
          title: "Test Game Update v1.1",
          link: "https://example.com/update",
          pubDate: FIXED_PUB_DATE,
          seeders: 100,
          size: 2_000,
        },
      ],
      errors: [],
      total: 2,
    });

    await checkAutoSearch();

    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId,
        title: "Game Available",
        message: expect.stringContaining(game.title),
      })
    );
    expect(mockAddNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Game Updates Available" })
    );
  });

  it("should mark search results available when single main result found and auto-download disabled", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    const settings = { ...baseSettings, autoDownloadEnabled: false };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue(settings);
    mockSearchAllIndexers.mockResolvedValue({
      items: [
        {
          title: "Test Game",
          link: "https://example.com/download",
          pubDate: FIXED_PUB_DATE,
          seeders: 50,
          size: 10_000,
        },
      ],
      errors: [],
      total: 1,
    });

    await checkAutoSearch();

    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, true);
  });

  it("should mark search results available when multiple main results found with notifyMultipleDownloads", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    const settings = {
      ...baseSettings,
      autoDownloadEnabled: false,
      notifyMultipleDownloads: true,
    };

    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue(settings);
    mockSearchAllIndexers.mockResolvedValue({
      items: [
        {
          title: "Test Game",
          link: "https://example.com/1",
          pubDate: FIXED_PUB_DATE,
          seeders: 50,
          size: 10_000,
        },
        {
          title: "Test Game v2",
          link: "https://example.com/2",
          pubDate: FIXED_PUB_DATE,
          seeders: 30,
          size: 8_000,
        },
      ],
      errors: [],
      total: 2,
    });

    await checkAutoSearch();

    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, true);
  });

  describe("automatic upgrades of owned games (upgradePolicy auto)", () => {
    const release = (title: string, seeders = 100) => ({
      title,
      link: `https://indexer-a.example.com/${encodeURIComponent(title)}`,
      pubDate: FIXED_PUB_DATE,
      seeders,
      size: 10_000_000_000,
      indexerId: "indexer-a",
      indexerName: "Indexer A",
      category: ["4050"],
      downloadType: "torrent" as const,
      group: "CODEX",
    });
    const NEWER_FULL = release("Test.Game.v1.2-CODEX");
    const SAME_FULL = release("Test.Game.v1.0-CODEX");
    const NO_VERSION = release("Test.Game-CODEX");
    const ownedGame = {
      ...baseGame,
      status: "owned" as const,
      releaseStatus: "released" as const,
      installedVersion: "v1.0",
    };
    // No xREL check here: with it on, an unavailable xREL defers every automatic grab.
    const autoSettings = {
      ...baseSettings,
      upgradePolicy: "auto",
      xrelSceneReleases: false,
      xrelP2pReleases: false,
    };
    const searchReturns = (...items: ReturnType<typeof release>[]) =>
      mockSearchAllIndexers.mockResolvedValue({ items, errors: [], total: items.length });

    beforeEach(() => {
      mockLoadScoringConfig.mockResolvedValue({
        profile: {
          minScore: 0,
          protocolPreference: "either",
          requiredTerms: [],
          ignoredTerms: [],
          minSeeders: 0,
          maxSizeBytes: null,
          builtInOverrides: {},
          formatScores: {},
        },
        formats: [],
      });
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
      mockGetUserGames.mockResolvedValue([ownedGame]);
      mockGetUserSettings.mockResolvedValue(autoSettings);
      mockGetEnabledDownloaders.mockResolvedValue([
        { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true },
      ]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-abc",
        downloaderId: "dl-1",
      });
      mockGetEnabledIndexers.mockResolvedValue([{ id: "indexer-a", priority: 1 }]);
      searchReturns(NEWER_FULL, SAME_FULL);
    });

    afterEach(() => {
      mockGetDownloadsByGameId.mockResolvedValue([]);
    });

    it("sends the upgrade grab to Apprise when in-app is off", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...autoSettings,
        notificationPreferences: JSON.stringify({ autoDownload: { inApp: false, apprise: true } }),
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
      expect(mockAppriseSend).toHaveBeenCalledTimes(1);
      expect(mockNotifyUser.mock.calls.filter(([event]) => event === "notification")).toEqual([]);
    });

    it("downloads a provably newer version, records why and notifies", async () => {
      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
      expect(mockAddDownloadWithFallback).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ url: NEWER_FULL.link })
      );
      expect(mockAddGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: ownedGame.id, category: "main" })
      );
      expect(mockAddDownloadEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "upgrade",
          releaseTitle: NEWER_FULL.title,
          downloaderName: "qBittorrent",
          message: expect.stringContaining("v1.0 to v1.2"),
        })
      );
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Upgrade Started" })
      );
      // The game is still owned while the newer version downloads.
      expect(mockUpdateGameStatus).not.toHaveBeenCalled();
    });

    it("does not download with the notify policy", async () => {
      mockGetUserSettings.mockResolvedValue({ ...autoSettings, upgradePolicy: "notify" });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
    });

    it("follows the game's own policy over the account default", async () => {
      mockGetUserSettings.mockResolvedValue({ ...autoSettings, upgradePolicy: "notify" });
      mockGetUserGames.mockResolvedValue([{ ...ownedGame, upgradePolicy: "auto" }]);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });

    it("takes nothing when no release proves a newer version", async () => {
      searchReturns(SAME_FULL, NO_VERSION);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      expect(mockAddDownloadEvent).not.toHaveBeenCalled();
    });

    it("takes nothing when the installed version is unknown", async () => {
      mockGetUserGames.mockResolvedValue([{ ...ownedGame, installedVersion: null }]);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
    });

    it("needs a scoring profile", async () => {
      mockLoadScoringConfig.mockRejectedValue(new Error("no scoring profile"));

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
    });

    it("waits while a download of the game is in progress", async () => {
      mockGetDownloadsByGameId.mockResolvedValue([
        { status: "downloading", downloadTitle: "Test.Game.v1.1-CODEX" },
      ]);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
    });

    it.each(["unpacking", "completed_pending_import", "manual_review_required"])(
      "waits while a download of the game is %s",
      async (status) => {
        mockGetDownloadsByGameId.mockResolvedValue([
          { status, downloadTitle: "Test.Game.v1.1-CODEX" },
        ]);

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      }
    );

    it("does not take a release again once it was downloaded", async () => {
      // The download finished but the installed version did not move (import off, say).
      mockGetDownloadsByGameId.mockResolvedValue([
        { status: "completed", downloadTitle: NEWER_FULL.title },
      ]);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
    });

    it("downloads an update patch that starts from the installed version", async () => {
      const PATCH = release("Test.Game.Update.v1.0.to.v1.2-CODEX");
      searchReturns(PATCH);
      // The legacy check reads the patch as an update: expected here, so it is not held.
      mockIsConfigured.mockResolvedValueOnce(true);
      mockAnalyzeRelease.mockResolvedValueOnce({
        releaseType: "update",
        releaseTypeConfidence: 0.95,
        legitimacyScore: null,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ url: PATCH.link })
      );
      expect(mockAddGameDownload).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: ownedGame.id, category: "update" })
      );
    });

    it("skips a release already held for review, without a new check", async () => {
      mockHasAiAutoDownloadHold.mockResolvedValueOnce(true);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      expect(mockAnalyzeRelease).not.toHaveBeenCalled();
    });

    it("stores the hold when the check holds the release back", async () => {
      mockIsConfigured.mockResolvedValueOnce(true);
      mockAnalyzeRelease.mockResolvedValueOnce({
        releaseType: "dlc",
        releaseTypeConfidence: 0.95,
        legitimacyScore: null,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      expect(mockRecordAiAutoDownloadHold).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: ownedGame.id, reason: expect.stringContaining("dlc") })
      );
    });

    it("cancels the download when it cannot be tracked", async () => {
      mockAddGameDownload.mockRejectedValueOnce(new Error("db locked"));

      await checkAutoSearch();

      expect(mockRemoveDownload).toHaveBeenCalledWith(
        expect.objectContaining({ id: "dl-1" }),
        "hash-abc",
        true
      );
      expect(mockAddDownloadEvent).not.toHaveBeenCalled();
    });

    it("keeps the upgrade when its notification cannot be saved", async () => {
      mockAddNotification.mockRejectedValueOnce(new Error("db locked"));

      await checkAutoSearch();

      expect(mockAddGameDownload).toHaveBeenCalledTimes(1);
      expect(mockAddNotification).toHaveBeenCalledTimes(1);
    });

    it("does not retry a release that already failed for the game", async () => {
      mockGetDownloadsByGameId.mockResolvedValue([
        { status: "failed", downloadTitle: NEWER_FULL.title },
      ]);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
    });

    describe("same-version swaps (upgrade cutoff)", () => {
      // With the default profile the CODEX release scores 155 and the FitGirl repack 143.
      const INSTALLED = release("Test.Game.v1.0-FitGirl");
      const BETTER = release("Test.Game.v1.0-CODEX");
      const withRules = (rules: Record<string, unknown>) =>
        mockGetUserSettings.mockResolvedValue({
          ...autoSettings,
          downloadRules: JSON.stringify(rules),
        });
      const installedDownload = (title = INSTALLED.title) =>
        mockGetDownloadsByGameId.mockResolvedValue([
          { status: "completed", downloadTitle: title, category: null, addedAt: new Date(1) },
        ]);

      beforeEach(() => {
        searchReturns(BETTER, INSTALLED);
        installedDownload();
      });

      it("replaces the installed release with a better-scored one below the cutoff", async () => {
        withRules({ upgradeCutoffScore: 150 });

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
        expect(mockAddDownloadWithFallback).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ url: BETTER.link })
        );
        expect(mockAddDownloadEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            eventType: "upgrade",
            releaseTitle: BETTER.title,
            message: expect.stringContaining("better release of v1.0 (score 155, installed"),
          })
        );
      });

      it("is off by default", async () => {
        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      });

      it("keeps the installed release once it reaches the cutoff", async () => {
        withRules({ upgradeCutoffScore: 140 });

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      });

      it("needs the minimum score gain", async () => {
        withRules({ upgradeCutoffScore: 150, upgradeMinScoreGain: 20 });

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      });

      it("takes the newest import as the installed release", async () => {
        // An earlier swap: the CODEX release replaced the repack and both are imported, which
        // clears completedAt. The repack must not count as installed again.
        withRules({ upgradeCutoffScore: 150 });
        const OTHER = release("Test.Game.v1.0-RUNE");
        searchReturns(OTHER, BETTER, INSTALLED);
        mockGetDownloadsByGameId.mockResolvedValue([
          {
            status: "imported",
            downloadTitle: BETTER.title,
            category: null,
            addedAt: new Date(2),
            completedAt: null,
          },
          {
            status: "imported",
            downloadTitle: INSTALLED.title,
            category: null,
            addedAt: new Date(1),
            completedAt: null,
          },
        ]);

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      });

      it("swaps nothing when the installed release is no longer listed", async () => {
        withRules({ upgradeCutoffScore: 150 });
        searchReturns(BETTER);

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      });

      it("swaps nothing when the last download is not the installed version", async () => {
        withRules({ upgradeCutoffScore: 150 });
        const OLDER = release("Test.Game.v0.9-FitGirl");
        searchReturns(BETTER, OLDER);
        installedDownload(OLDER.title);

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      });

      it("still prefers a newer version over a same-version swap", async () => {
        withRules({ upgradeCutoffScore: 150 });
        searchReturns(BETTER, INSTALLED, NEWER_FULL);

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ url: NEWER_FULL.link })
        );
      });
    });
  });

  describe("Preferred Release Groups Filtering", () => {
    const SKIDROW_ITEM = {
      title: "Test Game SKIDROW",
      link: "https://example.com/skidrow",
      pubDate: FIXED_PUB_DATE,
      seeders: 50,
      size: 10_000,
      group: "SKIDROW",
    };
    const CODEX_ITEM = {
      title: "Test Game CODEX",
      link: "https://example.com/codex",
      pubDate: FIXED_PUB_DATE,
      seeders: 80,
      size: 10_000,
      group: "CODEX",
    };
    const TWO_MAIN_ITEMS = { items: [CODEX_ITEM, SKIDROW_ITEM], errors: [], total: 2 };

    let wantedGame: Game;
    beforeEach(() => {
      wantedGame = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [wantedGame]]]));
    });

    it("should filter to preferred group when matching items exist (multiple→single triggers availability)", async () => {
      const settings = {
        ...baseSettings,
        preferredReleaseGroups: '["SKIDROW"]',
        autoDownloadEnabled: false,
        notifyMultipleDownloads: false,
      };

      mockGetUserSettings.mockResolvedValue(settings);
      // Two main items (no update keywords), only SKIDROW matches preferred group
      mockSearchAllIndexers.mockResolvedValue(TWO_MAIN_ITEMS);

      await checkAutoSearch();

      // After filtering to 1 SKIDROW item, single-result path fires
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(wantedGame.id, true);
    });

    it("should fall back to all items when no items match preferred groups", async () => {
      const settings = {
        ...baseSettings,
        preferredReleaseGroups: '["PLAZA"]',
        autoDownloadEnabled: false,
        notifyMultipleDownloads: true,
      };

      mockGetUserSettings.mockResolvedValue(settings);
      // Two items, neither matches PLAZA → fallback to both
      mockSearchAllIndexers.mockResolvedValue(TWO_MAIN_ITEMS);

      await checkAutoSearch();

      // Fallback: 2 items used, notifyMultipleDownloads → "Multiple Results Found"
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Multiple Results Found" })
      );
    });

    it("should not filter when preferredReleaseGroups is an empty array", async () => {
      const settings = {
        ...baseSettings,
        preferredReleaseGroups: "[]",
        autoDownloadEnabled: false,
        notifyMultipleDownloads: true,
      };

      mockGetUserSettings.mockResolvedValue(settings);
      mockSearchAllIndexers.mockResolvedValue(TWO_MAIN_ITEMS);

      await checkAutoSearch();

      // Empty array → no filter → 2 items → "Multiple Results Found"
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Multiple Results Found" })
      );
    });

    it("should handle malformed JSON in preferredReleaseGroups gracefully", async () => {
      const settings = {
        ...baseSettings,
        preferredReleaseGroups: "not-valid-json",
        autoDownloadEnabled: false,
      };

      mockGetUserSettings.mockResolvedValue(settings);
      mockSearchAllIndexers.mockResolvedValue({ items: [SKIDROW_ITEM], errors: [], total: 1 });

      // Should not throw; should still process the game normally
      await expect(checkAutoSearch()).resolves.not.toThrow();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });

    it("should treat non-array JSON as no filter (use all items)", async () => {
      const settings = {
        ...baseSettings,
        preferredReleaseGroups: '"SKIDROW"', // valid JSON but a string, not array
        autoDownloadEnabled: false,
        notifyMultipleDownloads: true,
      };

      mockGetUserSettings.mockResolvedValue(settings);
      mockSearchAllIndexers.mockResolvedValue(TWO_MAIN_ITEMS);

      await checkAutoSearch();

      // Non-array → preferredGroups stays [] → no filter → 2 items
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Multiple Results Found" })
      );
    });

    it("should include group name in Download Started notification", async () => {
      const settings = { ...baseSettings, autoDownloadEnabled: true };
      const mockDownloader = { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true };

      mockGetUserSettings.mockResolvedValue(settings);
      mockGetEnabledDownloaders.mockResolvedValue([mockDownloader]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-abc",
        downloaderId: "dl-1",
      });
      mockSearchAllIndexers.mockResolvedValue({
        items: [{ ...SKIDROW_ITEM, downloadType: "torrent" }],
        errors: [],
        total: 1,
      });

      await checkAutoSearch();

      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Download Started",
          message: expect.stringContaining("[SKIDROW]"),
        })
      );
    });

    it("guards the downloading status write so a status curated mid-search survives", async () => {
      const settings = { ...baseSettings, autoDownloadEnabled: true };
      const mockDownloader = { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true };

      mockGetUserSettings.mockResolvedValue(settings);
      mockGetEnabledDownloaders.mockResolvedValue([mockDownloader]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-abc",
        downloaderId: "dl-1",
      });
      mockSearchAllIndexers.mockResolvedValue({
        items: [{ ...SKIDROW_ITEM, downloadType: "torrent" }],
        errors: [],
        total: 1,
      });

      await checkAutoSearch();

      const downloadingWrites = mockUpdateGameStatus.mock.calls.filter(
        (call) => (call[1] as { status?: string } | undefined)?.status === "downloading"
      );
      expect(downloadingWrites.length).toBeGreaterThan(0);
      for (const call of downloadingWrites) {
        expect(call[2]).toEqual({ preserveCurated: true });
      }
    });

    it("should not include group suffix in Download Started notification when item has no group", async () => {
      const settings = { ...baseSettings, autoDownloadEnabled: true };
      const mockDownloader = { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true };

      mockGetUserSettings.mockResolvedValue(settings);
      mockGetEnabledDownloaders.mockResolvedValue([mockDownloader]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-abc",
        downloaderId: "dl-1",
      });
      mockSearchAllIndexers.mockResolvedValue({
        items: [
          {
            title: "Test Game",
            link: "https://example.com/dl",
            pubDate: FIXED_PUB_DATE,
            seeders: 50,
            size: 10_000,
            downloadType: "torrent",
            // no group field
          },
        ],
        errors: [],
        total: 1,
      });

      await checkAutoSearch();

      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Download Started",
          message: expect.not.stringContaining("["),
        })
      );
    });

    it("should filter owned-game update items by preferred groups", async () => {
      const ownedGame = {
        ...baseGame,
        status: "owned" as const,
        releaseStatus: "released" as const,
      };
      const settings = {
        ...baseSettings,
        preferredReleaseGroups: '["SKIDROW"]',
        notifyUpdates: true,
        autoDownloadEnabled: false,
      };

      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
      mockGetUserGames.mockResolvedValue([ownedGame]);
      mockGetUserSettings.mockResolvedValue(settings);
      // Return update items (title contains "Update") — only SKIDROW matches
      mockSearchAllIndexers.mockResolvedValue({
        items: [
          {
            title: "Test Game Update v1.1 CODEX",
            link: "https://example.com/update-codex",
            pubDate: FIXED_PUB_DATE,
            seeders: 80,
            size: 2_000,
            group: "CODEX",
          },
          {
            title: "Test Game Update v1.1 SKIDROW",
            link: "https://example.com/update-skidrow",
            pubDate: FIXED_PUB_DATE,
            seeders: 50,
            size: 2_000,
            group: "SKIDROW",
          },
        ],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Game Updates Available",
          // Filtered to 1 SKIDROW update
          message: expect.stringContaining("1 update"),
        })
      );
    });
  });

  describe("Preferred Platform Filtering", () => {
    // Fixtures — titles must include "Test Game" to pass releaseMatchesGame()
    const PC_ITEM = {
      title: "Test Game PC-SKIDROW",
      link: "https://example.com/pc",
      pubDate: FIXED_PUB_DATE,
      seeders: 50,
      size: 10_000,
      group: "SKIDROW",
    };
    const NO_PLATFORM_ITEM = {
      title: "Test Game-CODEX",
      link: "https://example.com/noplatform",
      pubDate: FIXED_PUB_DATE,
      seeders: 80,
      size: 10_000,
      group: "CODEX",
    };
    const PS5_ITEM = {
      title: "Test Game PS5-GROUP",
      link: "https://example.com/ps5",
      pubDate: FIXED_PUB_DATE,
      seeders: 60,
      size: 10_000,
      group: "GROUP",
    };

    beforeEach(() => {
      const wantedGame = {
        ...baseGame,
        status: "wanted" as const,
        releaseStatus: "released" as const,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [wantedGame]]]));
    });

    /** Set up mocks and run checkAutoSearch in one call. */
    async function runPlatformSearch(
      platform: string | null,
      items: (typeof PC_ITEM)[],
      overrides: Partial<UserSettings> = {}
    ): Promise<void> {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        ...overrides,
        preferredPlatform: platform,
      });
      mockSearchAllIndexers.mockResolvedValue({ items, errors: [], total: items.length });
      await checkAutoSearch();
    }

    it("should include explicit PC releases when PC is the preferred platform", async () => {
      // Only PC_ITEM passes the platform filter → single result → availability notification
      await runPlatformSearch("PC", [PC_ITEM, PS5_ITEM], { notifyMultipleDownloads: true });
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });

    it("should include no-platform releases when PC is the preferred platform", async () => {
      // NO_PLATFORM_ITEM has no detected platform → treated as PC → single result
      await runPlatformSearch("PC", [NO_PLATFORM_ITEM, PS5_ITEM], {
        notifyMultipleDownloads: true,
      });
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });

    it("should exclude no-platform releases when a non-PC platform is preferred", async () => {
      // NO_PLATFORM_ITEM excluded (not PS5), only PS5_ITEM passes → single result
      await runPlatformSearch("PS5", [NO_PLATFORM_ITEM, PS5_ITEM], {
        notifyMultipleDownloads: true,
      });
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });

    it("should apply platform filter before preferred groups (platform is strict)", async () => {
      // PS5_ITEM removed by platform; PC_ITEM + NO_PLATFORM_ITEM pass; SKIDROW group narrows to PC_ITEM
      await runPlatformSearch("PC", [PC_ITEM, NO_PLATFORM_ITEM, PS5_ITEM], {
        preferredReleaseGroups: '["SKIDROW"]',
        notifyMultipleDownloads: true,
      });
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });

    it("should fall back to platform-filtered set when no group matches after platform filter", async () => {
      // Platform keeps PC_ITEM + NO_PLATFORM_ITEM (2 items); PLAZA absent → fallback to 2 → multiple
      await runPlatformSearch("PC", [PC_ITEM, NO_PLATFORM_ITEM, PS5_ITEM], {
        preferredReleaseGroups: '["PLAZA"]',
        notifyMultipleDownloads: true,
      });
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Multiple Results Found" })
      );
    });

    it("should not apply platform filter when preferredPlatform is null", async () => {
      // No filter → all 3 items → multiple notification
      await runPlatformSearch(null, [PC_ITEM, PS5_ITEM, NO_PLATFORM_ITEM], {
        notifyMultipleDownloads: true,
      });
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Multiple Results Found" })
      );
    });

    it("uses an explicit per-game target instead of a conflicting account preference", async () => {
      const wantedGame = {
        ...baseGame,
        targetPlatformId: 8,
        targetPlatformName: "PlayStation 2",
        status: "wanted" as const,
        releaseStatus: "released" as const,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [wantedGame]]]));
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        preferredPlatform: "PS5",
        autoDownloadEnabled: true,
      });
      mockGetEnabledDownloaders.mockResolvedValue([
        { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true },
      ]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-ps2",
        downloaderId: "dl-1",
      });
      mockSearchAllIndexers.mockResolvedValue({
        items: [
          PS5_ITEM,
          { ...PS5_ITEM, title: "Test Game PS2-GROUP", link: "https://example.com/ps2" },
        ],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ url: "https://example.com/ps2" })
      );
    });

    it("fails closed and clears availability for a malformed saved target pair", async () => {
      const malformedGame = {
        ...baseGame,
        targetPlatformId: 8,
        targetPlatformName: null,
        status: "wanted" as const,
        releaseStatus: "released" as const,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [malformedGame]]]));
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, preferredPlatform: "PS5" });
      mockSearchAllIndexers.mockResolvedValue({
        items: [PS5_ITEM],
        errors: [],
        total: 1,
      });

      await checkAutoSearch();

      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(malformedGame.id, false);
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });

    it("filters owned-game updates using the explicit per-game target", async () => {
      const ownedGame = {
        ...baseGame,
        targetPlatformId: 8,
        targetPlatformName: "PlayStation 2",
        status: "owned" as const,
        releaseStatus: "released" as const,
        searchResultsAvailable: false,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
      mockGetUserGames.mockResolvedValue([ownedGame]);
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        preferredPlatform: "PS5",
        notifyUpdates: true,
      });
      mockSearchAllIndexers.mockResolvedValue({
        items: [
          { ...PS5_ITEM, title: "Test Game Update v1.1 PS5-GROUP" },
          {
            ...PS5_ITEM,
            title: "Test Game Update v1.1 PS2-GROUP",
            link: "https://example.com/ps2-update",
          },
        ],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      expect(mockUpdateGameSearchResultsByCategory).toHaveBeenCalledWith(ownedGame.id, {
        updates: true,
        packs: false,
      });
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Game Updates Available",
          message: "1 update(s) found for Test Game",
        })
      );
    });
  });

  it("should not notify when all matched items are blacklisted", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockSearchAllIndexers.mockResolvedValue({
      items: [
        {
          title: "Test Game-SKIDROW",
          link: "https://example.com/download",
          pubDate: FIXED_PUB_DATE,
          seeders: 50,
          size: 10_000,
        },
      ],
      errors: [],
      total: 1,
    });
    mockGetReleaseBlacklistSet.mockResolvedValue(new Set(["Test Game-SKIDROW"]));

    await checkAutoSearch();

    expect(mockAddNotification).not.toHaveBeenCalled();
    // CR-3: when all items are blacklisted, the "has results" flag must be cleared
    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, false);
  });

  it("should not notify when the only matched item contains a globally blacklisted term", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue({
      ...baseSettings,
      releaseNameBlacklist: '["HYPERVISOR"]',
    });
    mockSearchAllIndexers.mockResolvedValue({
      items: [
        {
          title: "Test Game-HYPERVISOR",
          link: "https://example.com/download",
          pubDate: FIXED_PUB_DATE,
          seeders: 50,
          size: 10_000,
        },
      ],
      errors: [],
      total: 1,
    });

    await checkAutoSearch();

    expect(mockAddNotification).not.toHaveBeenCalled();
    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, false);
  });

  it("should notify for non-blacklisted items alongside a globally blacklisted release", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue({
      ...baseSettings,
      releaseNameBlacklist: '["hypervisor"]',
    });
    mockSearchAllIndexers.mockResolvedValue({
      items: [
        {
          title: "Test Game-HYPERVISOR",
          link: "https://example.com/download",
          pubDate: FIXED_PUB_DATE,
          seeders: 50,
          size: 10_000,
        },
        {
          title: "Test Game-CODEX",
          link: "https://example.com/download2",
          pubDate: FIXED_PUB_DATE,
          seeders: 40,
          size: 10_000,
        },
      ],
      errors: [],
      total: 2,
    });

    await checkAutoSearch();

    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, true);
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId, title: "Game Available" })
    );
  });

  it("should page past a result page entirely hidden by the global blacklist", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue({
      ...baseSettings,
      releaseNameBlacklist: '["HYPERVISOR"]',
    });
    const makeItem = (title: string, index: number) => ({
      title,
      link: `https://example.com/download${index}`,
      pubDate: FIXED_PUB_DATE,
      seeders: 50,
      size: 10_000,
    });
    const blacklistedPage = Array.from({ length: 10 }, (_, i) =>
      makeItem(`Test Game-HYPERVISOR-${i}`, i)
    );
    mockSearchAllIndexers
      .mockResolvedValueOnce({ items: blacklistedPage, errors: [], total: 11 })
      .mockResolvedValueOnce({
        items: [makeItem("Test Game-CODEX", 10)],
        errors: [],
        total: 11,
      });

    await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ limit: 10, offset: 10 })
    );
    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, true);
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId, title: "Game Available" })
    );
  });

  it("should keep paging past a later page with no title match", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue({
      ...baseSettings,
      releaseNameBlacklist: '["HYPERVISOR"]',
    });
    const makePage = (prefix: string, start: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        title: `${prefix}-${start + i}`,
        link: `https://example.com/download${start + i}`,
        pubDate: FIXED_PUB_DATE,
        seeders: 50,
        size: 10_000,
      }));
    mockSearchAllIndexers
      .mockResolvedValueOnce({ items: makePage("Test Game-HYPERVISOR", 0), errors: [], total: 21 })
      .mockResolvedValueOnce({ items: makePage("Unrelated Title", 10), errors: [], total: 21 })
      .mockResolvedValueOnce({
        items: [
          {
            title: "Test Game-CODEX",
            link: "https://example.com/download20",
            pubDate: FIXED_PUB_DATE,
            seeders: 50,
            size: 10_000,
          },
        ],
        errors: [],
        total: 21,
      });

    await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ limit: 10, offset: 20 })
    );
    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, true);
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId, title: "Game Available" })
    );
  });

  it("should stop paging after the page limit when every page is globally blacklisted", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue({
      ...baseSettings,
      releaseNameBlacklist: '["HYPERVISOR"]',
    });
    const blacklistedPage = Array.from({ length: 10 }, (_, i) => ({
      title: `Test Game-HYPERVISOR-${i}`,
      link: `https://example.com/download${i}`,
      pubDate: FIXED_PUB_DATE,
      seeders: 50,
      size: 10_000,
    }));
    mockSearchAllIndexers.mockResolvedValue({ items: blacklistedPage, errors: [], total: 100 });

    await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenCalledTimes(5);
    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, false);
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it("should stop paging when a later page comes back empty", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockGetUserSettings.mockResolvedValue({
      ...baseSettings,
      releaseNameBlacklist: '["HYPERVISOR"]',
    });
    const blacklistedPage = Array.from({ length: 10 }, (_, i) => ({
      title: `Test Game-HYPERVISOR-${i}`,
      link: `https://example.com/download${i}`,
      pubDate: FIXED_PUB_DATE,
      seeders: 50,
      size: 10_000,
    }));
    mockSearchAllIndexers
      .mockResolvedValueOnce({ items: blacklistedPage, errors: [], total: 10 })
      .mockResolvedValueOnce({ items: [], errors: [], total: 10 });

    await checkAutoSearch();

    expect(mockSearchAllIndexers).toHaveBeenCalledTimes(2);
    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, false);
  });

  describe("Paging past update releases to the main release", () => {
    const makeUpdatePage = (count: number, platformTag = "PS5") =>
      Array.from({ length: count }, (_, i) => ({
        title: `Test Game Update v1.${count - i} ${platformTag}-GROUP`,
        link: `https://example.com/update${i}`,
        pubDate: FIXED_PUB_DATE,
        seeders: 50,
        size: 1_000,
      }));
    const PLATFORM_MAIN = {
      title: "Test Game PS5-GROUP",
      link: "https://example.com/main",
      pubDate: FIXED_PUB_DATE,
      seeders: 90,
      size: 10_000,
    };

    beforeEach(() => {
      const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    });

    it("pages past a first page of update releases to find a wanted game's main release", async () => {
      mockSearchAllIndexers
        .mockResolvedValueOnce({ items: makeUpdatePage(10), errors: [], total: 11 })
        .mockResolvedValueOnce({ items: [PLATFORM_MAIN], errors: [], total: 11 });

      await checkAutoSearch();

      expect(mockSearchAllIndexers).toHaveBeenCalledTimes(2);
      expect(mockSearchAllIndexers).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ limit: 10, offset: 10 })
      );
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(baseGame.id, true);
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ userId, title: "Game Available" })
      );
    });

    it("keeps paging when the first page's only main release is for another platform", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, preferredPlatform: "PS5" });
      const pcMain = {
        title: "Test Game-CODEX",
        link: "https://example.com/pc",
        pubDate: FIXED_PUB_DATE,
        seeders: 80,
        size: 10_000,
      };
      mockSearchAllIndexers
        .mockResolvedValueOnce({ items: [pcMain, ...makeUpdatePage(9)], errors: [], total: 11 })
        .mockResolvedValueOnce({ items: [PLATFORM_MAIN], errors: [], total: 11 });

      await checkAutoSearch();

      expect(mockSearchAllIndexers).toHaveBeenCalledTimes(2);
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(baseGame.id, true);
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ userId, title: "Game Available" })
      );
    });

    it("keeps paging when the first page's main release has too few seeders", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        downloadRules: JSON.stringify({
          minSeeders: 10,
          sortBy: "seeders",
          visibleCategories: ["main", "update"],
        }),
      });
      const deadMain = { ...PLATFORM_MAIN, link: "https://example.com/dead", seeders: 0 };
      mockSearchAllIndexers
        .mockResolvedValueOnce({ items: [deadMain, ...makeUpdatePage(9)], errors: [], total: 11 })
        .mockResolvedValueOnce({
          items: [{ ...PLATFORM_MAIN, title: "Test Game PS5-OTHER" }],
          errors: [],
          total: 11,
        });

      await checkAutoSearch();

      expect(mockSearchAllIndexers).toHaveBeenCalledTimes(2);
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(baseGame.id, true);
    });

    it("keeps paging when strict preferred groups reject the first page's main release", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        preferredReleaseGroups: '["PREFERRED"]',
        filterByPreferredGroups: true,
      });
      mockSearchAllIndexers
        .mockResolvedValueOnce({
          items: [{ ...PLATFORM_MAIN, group: "GROUP" }, ...makeUpdatePage(9)],
          errors: [],
          total: 11,
        })
        .mockResolvedValueOnce({
          items: [
            {
              ...PLATFORM_MAIN,
              title: "Test Game PS5-PREFERRED",
              link: "https://example.com/preferred",
              group: "PREFERRED",
            },
          ],
          errors: [],
          total: 11,
        });

      await checkAutoSearch();

      expect(mockSearchAllIndexers).toHaveBeenCalledTimes(2);
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(baseGame.id, true);
    });

    it("stops after the first page when it already has a main release", async () => {
      mockSearchAllIndexers.mockResolvedValue({
        items: [PLATFORM_MAIN, ...makeUpdatePage(9)],
        errors: [],
        total: 100,
      });

      await checkAutoSearch();

      expect(mockSearchAllIndexers).toHaveBeenCalledTimes(1);
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(baseGame.id, true);
    });

    it("does not page for main releases when searching owned games for updates", async () => {
      const ownedGame = {
        ...baseGame,
        status: "owned" as const,
        releaseStatus: "released" as const,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
      mockGetUserGames.mockResolvedValue([ownedGame]);
      mockSearchAllIndexers.mockResolvedValue({
        items: makeUpdatePage(10),
        errors: [],
        total: 100,
      });

      await checkAutoSearch();

      expect(mockSearchAllIndexers).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ["network", ["fetch failed"], "Search failed due to network connectivity issues"],
    ["other", ["Indexer returned 500"], "Errors during search"],
  ])("should log %s indexer errors and still process results", async (_label, errors, message) => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockSearchAllIndexers.mockResolvedValue({ items: [], errors, total: 0 });

    await checkAutoSearch();

    expect(igdbLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ gameTitle: game.title }),
      expect.stringContaining(message)
    );
    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, false);
  });

  it("should clear search results badge when no item passes strict title matching", async () => {
    const game = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockSearchAllIndexers.mockResolvedValue({
      items: [
        {
          title: "Completely Different Title-CODEX",
          link: "https://example.com/download",
          pubDate: FIXED_PUB_DATE,
          seeders: 50,
          size: 10_000,
        },
      ],
      errors: [],
      total: 1,
    });

    await checkAutoSearch();

    expect(igdbLogger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ gameTitle: game.title, originalCount: 1 }),
      "No items passed strict title matching"
    );
    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, false);
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it("should clear search results badge when indexer returns zero items", async () => {
    const game = { ...baseGame, releaseStatus: "released" as const };
    mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
    mockSearchAllIndexers.mockResolvedValue({ items: [], errors: [], total: 0 });

    await checkAutoSearch();

    expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, false);
  });

  describe("Strict preferred-group filtering (filterByPreferredGroups=true)", () => {
    const SKIDROW_ITEM = {
      title: "Test Game SKIDROW",
      link: "https://example.com/skidrow",
      pubDate: FIXED_PUB_DATE,
      seeders: 50,
      size: 10_000,
      group: "SKIDROW",
    };
    const CODEX_ITEM_1 = {
      title: "Test Game CODEX",
      link: "https://example.com/codex-1",
      pubDate: FIXED_PUB_DATE,
      seeders: 80,
      size: 10_000,
      group: "CODEX",
    };
    const CODEX_ITEM_2 = {
      title: "Test Game CODEX v2",
      link: "https://example.com/codex-2",
      pubDate: FIXED_PUB_DATE,
      seeders: 60,
      size: 10_000,
      group: "CODEX",
    };

    beforeEach(() => {
      const wantedGame = {
        ...baseGame,
        status: "wanted" as const,
        releaseStatus: "released" as const,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [wantedGame]]]));
    });

    it("should trigger auto-download when strict filter narrows 3 results to 1 preferred-group match", async () => {
      // Without strict filtering: 1 SKIDROW + 2 CODEX = 3 main items → no auto-download.
      // With strict filtering: only SKIDROW survives → 1 item → auto-download fires.
      const settings = {
        ...baseSettings,
        preferredReleaseGroups: '["SKIDROW"]',
        filterByPreferredGroups: true,
        autoDownloadEnabled: true,
      };
      const mockDownloader = { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true };

      mockGetUserSettings.mockResolvedValue(settings);
      mockGetEnabledDownloaders.mockResolvedValue([mockDownloader]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-abc",
        downloaderId: "dl-1",
      });
      mockSearchAllIndexers.mockResolvedValue({
        items: [SKIDROW_ITEM, CODEX_ITEM_1, CODEX_ITEM_2],
        errors: [],
        total: 3,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ url: SKIDROW_ITEM.link })
      );
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Download Started" })
      );
    });

    it("should clear availability flag and not auto-download when strict filter matches nothing", async () => {
      // PLAZA is configured but only CODEX releases exist → strict filter returns [] → no download.
      const settings = {
        ...baseSettings,
        preferredReleaseGroups: '["PLAZA"]',
        filterByPreferredGroups: true,
        autoDownloadEnabled: true,
      };

      mockGetUserSettings.mockResolvedValue(settings);
      mockSearchAllIndexers.mockResolvedValue({
        items: [SKIDROW_ITEM, CODEX_ITEM_1],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(baseGame.id, false);
    });

    it("should fall back to all items when filterByPreferredGroups is false and no group matches", async () => {
      // Soft preference (filterByPreferredGroups=false): PLAZA absent → fall back to 2 items → multiple notification.
      const settings = {
        ...baseSettings,
        preferredReleaseGroups: '["PLAZA"]',
        filterByPreferredGroups: false,
        notifyMultipleDownloads: true,
      };

      mockGetUserSettings.mockResolvedValue(settings);
      mockSearchAllIndexers.mockResolvedValue({
        items: [SKIDROW_ITEM, CODEX_ITEM_1],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Multiple Results Found" })
      );
    });
  });

  describe("De-duplication of releases across indexers", () => {
    const ITEM_INDEXER_A = {
      title: "Test Game SKIDROW",
      link: "https://indexer-a.example.com/skidrow",
      pubDate: FIXED_PUB_DATE,
      seeders: 50,
      size: 10_000,
      indexerId: "indexer-a",
      group: "SKIDROW",
    };
    const ITEM_INDEXER_B = {
      title: "Test Game SKIDROW", // same release, different indexer
      link: "https://indexer-b.example.com/skidrow",
      pubDate: FIXED_PUB_DATE,
      seeders: 50,
      size: 10_000,
      indexerId: "indexer-b",
      group: "SKIDROW",
    };
    const DIFFERENT_ITEM = {
      title: "Test Game CODEX",
      link: "https://indexer-a.example.com/codex",
      pubDate: FIXED_PUB_DATE,
      seeders: 80,
      size: 10_000,
      indexerId: "indexer-a",
      group: "CODEX",
    };

    beforeEach(() => {
      const wantedGame = {
        ...baseGame,
        status: "wanted" as const,
        releaseStatus: "released" as const,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [wantedGame]]]));
    });

    it("should de-duplicate identical releases from multiple indexers and trigger auto-download", async () => {
      // Two indexers carry the same "Test Game SKIDROW" torrent → without de-dup, mainItems.length=2
      // (no auto-download). After de-dup, mainItems.length=1 → auto-download fires.
      const settings = { ...baseSettings, autoDownloadEnabled: true };
      const mockDownloader = { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true };

      mockGetUserSettings.mockResolvedValue(settings);
      mockGetEnabledDownloaders.mockResolvedValue([mockDownloader]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-abc",
        downloaderId: "dl-1",
      });
      mockGetEnabledIndexers.mockResolvedValue([
        { id: "indexer-a", priority: 1 },
        { id: "indexer-b", priority: 2 },
      ]);
      mockSearchAllIndexers.mockResolvedValue({
        items: [ITEM_INDEXER_A, ITEM_INDEXER_B],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Download Started" })
      );
    });

    it("should prefer the item from the higher-priority indexer when de-duplicating", async () => {
      // indexer-b has higher priority (lower number) — its link should be used.
      const settings = { ...baseSettings, autoDownloadEnabled: true };
      const mockDownloader = { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true };

      mockGetUserSettings.mockResolvedValue(settings);
      mockGetEnabledDownloaders.mockResolvedValue([mockDownloader]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-abc",
        downloaderId: "dl-1",
      });
      mockGetEnabledIndexers.mockResolvedValue([
        { id: "indexer-a", priority: 2 }, // lower priority
        { id: "indexer-b", priority: 1 }, // higher priority
      ]);
      mockSearchAllIndexers.mockResolvedValue({
        items: [ITEM_INDEXER_A, ITEM_INDEXER_B],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ url: ITEM_INDEXER_B.link })
      );
    });

    it("should not de-duplicate releases with different titles", async () => {
      // SKIDROW and CODEX are genuinely different releases → 2 items → multiple notification.
      const settings = {
        ...baseSettings,
        autoDownloadEnabled: false,
        notifyMultipleDownloads: true,
      };

      mockGetUserSettings.mockResolvedValue(settings);
      mockGetEnabledIndexers.mockResolvedValue([{ id: "indexer-a", priority: 1 }]);
      mockSearchAllIndexers.mockResolvedValue({
        items: [ITEM_INDEXER_A, DIFFERENT_ITEM],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Multiple Results Found" })
      );
    });

    describe("auto-download of the best-scored release (autoPickBest)", () => {
      // Scene-style names with a known group, so the scorer reads both as the game itself.
      const scene = (group: string, seeders: number) => ({
        title: `Test.Game-${group}`,
        link: `https://indexer-a.example.com/${group.toLowerCase()}`,
        pubDate: FIXED_PUB_DATE,
        seeders,
        size: 10_000_000_000,
        indexerId: "indexer-a",
        indexerName: "Indexer A",
        category: ["4050"],
        downloadType: "torrent" as const,
        group,
      });
      const ITEM_INDEXER_A = scene("SKIDROW", 50);
      const HEALTHIER_ITEM = scene("CODEX", 800);
      // No xREL check here: with it on, an unavailable xREL defers every automatic grab.
      const scoredSettings = {
        ...baseSettings,
        autoDownloadEnabled: true,
        xrelSceneReleases: false,
        xrelP2pReleases: false,
      };
      const pickBestSettings = {
        ...scoredSettings,
        downloadRules: JSON.stringify({ autoPickBest: true }),
      };

      beforeEach(() => {
        mockLoadScoringConfig.mockResolvedValue({
          profile: {
            minScore: 0,
            protocolPreference: "either",
            requiredTerms: [],
            ignoredTerms: [],
            minSeeders: 0,
            maxSizeBytes: null,
            builtInOverrides: {},
            formatScores: {},
          },
          formats: [],
        });
        mockGetEnabledDownloaders.mockResolvedValue([
          { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true },
        ]);
        mockAddDownloadWithFallback.mockResolvedValue({
          success: true,
          id: "hash-abc",
          downloaderId: "dl-1",
        });
        mockGetEnabledIndexers.mockResolvedValue([{ id: "indexer-a", priority: 1 }]);
        mockSearchAllIndexers.mockResolvedValue({
          items: [ITEM_INDEXER_A, HEALTHIER_ITEM],
          errors: [],
          total: 2,
        });
      });

      afterEach(() => {
        // Failed downloads set by a test here must not leak into the following tests.
        mockGetDownloadsByGameId.mockResolvedValue([]);
        resetExhaustedPicks();
      });

      // A game whose results were already flagged in an earlier cycle.
      const gameAlreadyHadResults = () =>
        mockGetWantedGamesGroupedByUser.mockResolvedValue(
          new Map([
            [
              userId,
              [
                {
                  ...baseGame,
                  status: "wanted" as const,
                  releaseStatus: "released" as const,
                  searchResultsAvailable: true,
                },
              ],
            ],
          ])
        );

      it("still asks the user to choose among several releases by default", async () => {
        mockGetUserSettings.mockResolvedValue(scoredSettings);

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
        expect(mockAddNotification).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Multiple Results Found" })
        );
      });

      it("downloads the release ranked first when the rule is on", async () => {
        mockGetUserSettings.mockResolvedValue(pickBestSettings);

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
        expect(mockAddDownloadWithFallback).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ url: HEALTHIER_ITEM.link })
        );
        expect(mockAddNotification).not.toHaveBeenCalledWith(
          expect.objectContaining({ title: "Multiple Results Found" })
        );
      });

      it("moves on to the next release when the best one already failed for the game", async () => {
        mockGetUserSettings.mockResolvedValue(pickBestSettings);
        mockGetDownloadsByGameId.mockResolvedValue([
          { status: "failed", downloadTitle: HEALTHIER_ITEM.title },
        ]);

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ url: ITEM_INDEXER_A.link })
        );
      });

      it("asks the user to choose when every release already failed for the game", async () => {
        mockGetUserSettings.mockResolvedValue(pickBestSettings);
        mockGetDownloadsByGameId.mockResolvedValue([
          { status: "failed", downloadTitle: HEALTHIER_ITEM.title },
          { status: "failed", downloadTitle: ITEM_INDEXER_A.title },
        ]);

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
        expect(mockAddNotification).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Multiple Results Found" })
        );
      });

      it("asks once when every release failed for a game that already had results", async () => {
        mockGetUserSettings.mockResolvedValue(pickBestSettings);
        gameAlreadyHadResults();
        mockGetDownloadsByGameId.mockResolvedValue([
          { status: "failed", downloadTitle: HEALTHIER_ITEM.title },
          { status: "failed", downloadTitle: ITEM_INDEXER_A.title },
        ]);
        const asked = () =>
          mockAddNotification.mock.calls.filter(
            ([notification]) => notification.title === "Multiple Results Found"
          ).length;

        await checkAutoSearch();
        expect(asked()).toBe(1);

        await checkAutoSearch();
        expect(asked()).toBe(1);
        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      });

      it("asks again next cycle when saving the notification failed", async () => {
        mockGetUserSettings.mockResolvedValue(pickBestSettings);
        gameAlreadyHadResults();
        mockGetDownloadsByGameId.mockResolvedValue([
          { status: "failed", downloadTitle: HEALTHIER_ITEM.title },
          { status: "failed", downloadTitle: ITEM_INDEXER_A.title },
        ]);
        mockAddNotification.mockRejectedValueOnce(new Error("database is locked"));

        await checkAutoSearch();
        await checkAutoSearch();

        expect(mockAddNotification).toHaveBeenCalledTimes(2);
        expect(mockAddNotification).toHaveBeenLastCalledWith(
          expect.objectContaining({ title: "Multiple Results Found" })
        );
      });

      it("does not download when auto-download itself is off", async () => {
        mockGetUserSettings.mockResolvedValue({ ...pickBestSettings, autoDownloadEnabled: false });

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
        expect(mockAddNotification).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Multiple Results Found" })
        );
      });
    });

    it("should treat titles as duplicates despite punctuation or casing differences", async () => {
      // "Test Game SKIDROW" and "Test.Game.SKIDROW" normalise to the same key → de-duplicated to 1.
      const settings = { ...baseSettings, autoDownloadEnabled: true };
      const mockDownloader = { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true };

      mockGetUserSettings.mockResolvedValue(settings);
      mockGetEnabledDownloaders.mockResolvedValue([mockDownloader]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-abc",
        downloaderId: "dl-1",
      });
      mockGetEnabledIndexers.mockResolvedValue([
        { id: "indexer-a", priority: 1 },
        { id: "indexer-b", priority: 2 },
      ]);
      mockSearchAllIndexers.mockResolvedValue({
        items: [
          ITEM_INDEXER_A, // "Test Game SKIDROW"
          {
            ...ITEM_INDEXER_B,
            title: "Test.Game.SKIDROW", // same release, dots instead of spaces
          },
        ],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      // After normalisation both titles match → de-duplicated to 1 → auto-download fires.
      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });
  });

  describe("Download Rules", () => {
    const ITEM_LOW_SEEDERS = {
      title: "Test Game-SKIDROW",
      link: "https://example.com/low",
      pubDate: FIXED_PUB_DATE,
      seeders: 5,
      size: 10_000,
    };
    const ITEM_HIGH_SEEDERS = {
      title: "Test Game-CODEX",
      link: "https://example.com/high",
      pubDate: FIXED_PUB_DATE,
      seeders: 100,
      size: 10_000,
    };

    it("should apply minSeeders from valid downloadRules to filter results", async () => {
      const game = { ...baseGame, releaseStatus: "released" as const };
      const settings = {
        ...baseSettings,
        downloadRules: JSON.stringify({
          minSeeders: 50,
          sortBy: "seeders",
          visibleCategories: ["main"],
        }),
        autoDownloadEnabled: false,
      };

      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
      mockGetUserSettings.mockResolvedValue(settings);
      mockSearchAllIndexers.mockResolvedValue({
        items: [ITEM_LOW_SEEDERS, ITEM_HIGH_SEEDERS],
        errors: [],
        total: 2,
      });

      await checkAutoSearch();

      // Only ITEM_HIGH_SEEDERS (100 seeders) passes the minSeeders:50 filter
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, true);
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });

    it("should fall back to default rules when downloadRules JSON is malformed", async () => {
      const game = { ...baseGame, releaseStatus: "released" as const };
      const settings = {
        ...baseSettings,
        downloadRules: "{not valid json}",
        autoDownloadEnabled: false,
      };

      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
      mockGetUserSettings.mockResolvedValue(settings);
      mockSearchAllIndexers.mockResolvedValue({
        items: [ITEM_LOW_SEEDERS],
        errors: [],
        total: 1,
      });

      // Should not throw; defaults have minSeeders=0, so the item passes
      await expect(checkAutoSearch()).resolves.not.toThrow();
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, true);
    });

    it("should sort by indexer priority (lower number = higher priority sorts first)", () => {
      const itemFromLowPriorityIndexer = {
        ...ITEM_LOW_SEEDERS,
        title: "Test Game-LOWPRIO",
        indexerId: "indexer-low",
      };
      const itemFromHighPriorityIndexer = {
        ...ITEM_HIGH_SEEDERS,
        title: "Test Game-HIGHPRIO",
        indexerId: "indexer-high",
      };
      const indexerPriorityMap = new Map([
        ["indexer-low", 5],
        ["indexer-high", 1],
      ]);

      const result = categorizeSearchItems(
        [itemFromLowPriorityIndexer, itemFromHighPriorityIndexer],
        { minSeeders: 0, sortBy: "priority", visibleCategoriesSet: new Set(["main"]) },
        indexerPriorityMap
      );

      expect(result.mainItems.map((item) => item.title)).toEqual([
        "Test Game-HIGHPRIO",
        "Test Game-LOWPRIO",
      ]);
    });

    it("should treat unknown indexers as lowest priority when sorting by priority", () => {
      const itemFromKnownIndexer = {
        ...ITEM_LOW_SEEDERS,
        title: "Test Game-KNOWN",
        indexerId: "indexer-known",
      };
      const itemFromUnknownIndexer = {
        ...ITEM_HIGH_SEEDERS,
        title: "Test Game-UNKNOWN",
        indexerId: "indexer-unknown",
      };
      const indexerPriorityMap = new Map([["indexer-known", 3]]);

      const result = categorizeSearchItems(
        [itemFromUnknownIndexer, itemFromKnownIndexer],
        { minSeeders: 0, sortBy: "priority", visibleCategoriesSet: new Set(["main"]) },
        indexerPriorityMap
      );

      expect(result.mainItems.map((item) => item.title)).toEqual([
        "Test Game-KNOWN",
        "Test Game-UNKNOWN",
      ]);
    });

    it("should keep Usenet releases when minSeeders is set, since they have no seeders", () => {
      const nzb = {
        title: "Test Game-NZB",
        link: "https://example.com/nzb",
        pubDate: FIXED_PUB_DATE,
        size: 10_000,
        grabs: 12,
        downloadType: "usenet" as const,
        indexerId: "indexer-1",
      };
      const torrent = {
        ...ITEM_LOW_SEEDERS,
        downloadType: "torrent" as const,
        indexerId: "indexer-1",
      };

      const result = categorizeSearchItems([torrent, nzb] as never, {
        minSeeders: 10,
        sortBy: "seeders",
        visibleCategoriesSet: new Set(["main"]),
      });

      expect(result.mainItems.map((item) => item.title)).toEqual(["Test Game-NZB"]);
    });

    it("should rank Usenet releases by grabs when sorting by seeders", () => {
      const popularNzb = {
        title: "Test Game-POPULAR",
        link: "https://example.com/popular",
        pubDate: FIXED_PUB_DATE,
        size: 10_000,
        grabs: 500,
        downloadType: "usenet" as const,
        indexerId: "indexer-1",
      };
      const torrent = {
        ...ITEM_HIGH_SEEDERS,
        downloadType: "torrent" as const,
        indexerId: "indexer-1",
      };

      const result = categorizeSearchItems([torrent, popularNzb] as never, {
        minSeeders: 0,
        sortBy: "seeders",
        visibleCategoriesSet: new Set(["main"]),
      });

      expect(result.mainItems.map((item) => item.title)).toEqual([
        "Test Game-POPULAR",
        "Test Game-CODEX",
      ]);
    });
  });

  describe("Notification dedup (transition gating)", () => {
    const SINGLE_ITEM_RESULT = {
      items: [
        {
          title: "Test Game",
          link: "https://example.com/1",
          pubDate: FIXED_PUB_DATE,
          seeders: 50,
          size: 10_000,
        },
      ],
      errors: [],
      total: 1,
    };
    const TWO_ITEM_RESULT = {
      items: [
        {
          title: "Test Game",
          link: "https://example.com/1",
          pubDate: FIXED_PUB_DATE,
          seeders: 50,
          size: 10_000,
        },
        {
          title: "Test Game v2",
          link: "https://example.com/2",
          pubDate: FIXED_PUB_DATE,
          seeders: 30,
          size: 8_000,
        },
      ],
      errors: [],
      total: 2,
    };

    beforeEach(() => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: false });
    });

    it("does not re-notify 'Game Available' while still available on the next cycle", async () => {
      const game = {
        ...baseGame,
        status: "wanted" as const,
        releaseStatus: "released" as const,
        searchResultsAvailable: false,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
      mockSearchAllIndexers.mockResolvedValue(SINGLE_ITEM_RESULT);

      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
      mockAddNotification.mockClear();

      // Next cycle: same single result, but the game is already marked available from last cycle
      const stillAvailable = { ...game, searchResultsAvailable: true };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [stillAvailable]]]));

      await checkAutoSearch();
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });

    it("does not re-notify 'Multiple Results Found' while still available on the next cycle", async () => {
      const game = {
        ...baseGame,
        status: "wanted" as const,
        releaseStatus: "released" as const,
        searchResultsAvailable: false,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
      mockSearchAllIndexers.mockResolvedValue(TWO_ITEM_RESULT);

      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Multiple Results Found" })
      );
      mockAddNotification.mockClear();

      const stillAvailable = { ...game, searchResultsAvailable: true };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [stillAvailable]]]));

      await checkAutoSearch();
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Multiple Results Found" })
      );
    });

    it("does not re-notify 'Game Updates Available' while still available on the next cycle", async () => {
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
      mockSearchAllIndexers.mockResolvedValue({
        items: [
          {
            title: "Test Game Update v1.1",
            link: "https://example.com/update",
            pubDate: FIXED_PUB_DATE,
            seeders: 100,
            size: 1024,
          },
        ],
        errors: [],
        total: 1,
      });

      const ownedGame = {
        ...baseGame,
        status: "owned" as const,
        releaseStatus: "released" as const,
        searchResultsAvailable: false,
      };
      mockGetUserGames.mockResolvedValue([ownedGame]);

      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Updates Available" })
      );
      mockAddNotification.mockClear();

      const stillAvailable = {
        ...ownedGame,
        searchResultsAvailable: true,
        updateSearchResultsAvailable: true,
      };
      mockGetUserGames.mockResolvedValue([stillAvailable]);

      await checkAutoSearch();
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Updates Available" })
      );
    });

    it("notifies independently when an update is followed by a pack", async () => {
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
      const updateResult = { items: [UPDATE_ITEM], errors: [], total: 1 };
      const packResult = {
        items: [{ ...UPDATE_ITEM, title: "Test Game Content Pack" }],
        errors: [],
        total: 1,
      };
      let game = {
        ...baseGame,
        status: "owned" as const,
        releaseStatus: "released" as const,
        searchResultsAvailable: false,
        updateSearchResultsAvailable: false,
        packsSearchResultsAvailable: false,
      };
      mockGetUserGames.mockResolvedValue([game]);

      mockSearchAllIndexers.mockResolvedValue(updateResult);
      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Updates Available" })
      );
      mockAddNotification.mockClear();

      game = { ...game, searchResultsAvailable: true, updateSearchResultsAvailable: true };
      mockGetUserGames.mockResolvedValue([game]);
      mockSearchAllIndexers.mockResolvedValue(packResult);
      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Packs Available" })
      );
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Updates Available" })
      );

      mockAddNotification.mockClear();
      game = { ...game, searchResultsAvailable: true, packsSearchResultsAvailable: true };
      mockGetUserGames.mockResolvedValue([game]);
      await checkAutoSearch();
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Packs Available" })
      );
    });
    it("notifies independently when a pack is followed by an update", async () => {
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, []]]));
      const packResult = {
        items: [{ ...UPDATE_ITEM, title: "Test Game Content Pack" }],
        errors: [],
        total: 1,
      };
      const updateResult = { items: [UPDATE_ITEM], errors: [], total: 1 };
      let game = {
        ...baseGame,
        status: "owned" as const,
        releaseStatus: "released" as const,
        searchResultsAvailable: false,
        updateSearchResultsAvailable: false,
        packsSearchResultsAvailable: false,
      };
      mockGetUserGames.mockResolvedValue([game]);

      mockSearchAllIndexers.mockResolvedValue(packResult);
      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Packs Available" })
      );
      mockAddNotification.mockClear();

      game = { ...game, searchResultsAvailable: true, packsSearchResultsAvailable: true };
      mockGetUserGames.mockResolvedValue([game]);
      mockSearchAllIndexers.mockResolvedValue(updateResult);
      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Updates Available" })
      );
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Packs Available" })
      );
    });
    it("re-notifies 'Game Available' after a false→true→false→true flap", async () => {
      let game = {
        ...baseGame,
        status: "wanted" as const,
        releaseStatus: "released" as const,
        searchResultsAvailable: false,
      };

      // Cycle 1: becomes available → notifies
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
      mockSearchAllIndexers.mockResolvedValue(SINGLE_ITEM_RESULT);
      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
      mockAddNotification.mockClear();

      // Cycle 2: still available → no re-notify
      game = { ...game, searchResultsAvailable: true };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
      await checkAutoSearch();
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );

      // Cycle 3: no results → flag clears, no notification either way
      mockSearchAllIndexers.mockResolvedValue({ items: [], errors: [], total: 0 });
      await checkAutoSearch();
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, false);
      mockAddNotification.mockClear();

      // Cycle 4: becomes available again → notifies again
      game = { ...game, searchResultsAvailable: false };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
      mockSearchAllIndexers.mockResolvedValue(SINGLE_ITEM_RESULT);
      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });

    it("only notifies when a preferred-group release appears (filterByPreferredGroups enabled), and dedups afterward", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: false,
        filterByPreferredGroups: true,
        preferredReleaseGroups: '["SKIDROW"]',
      });

      const CODEX_ONLY = {
        items: [
          {
            title: "Test Game CODEX",
            link: "https://example.com/codex",
            pubDate: FIXED_PUB_DATE,
            seeders: 80,
            size: 10_000,
            group: "CODEX",
          },
        ],
        errors: [],
        total: 1,
      };
      const SKIDROW_ONLY = {
        items: [
          {
            title: "Test Game SKIDROW",
            link: "https://example.com/skidrow",
            pubDate: FIXED_PUB_DATE,
            seeders: 50,
            size: 10_000,
            group: "SKIDROW",
          },
        ],
        errors: [],
        total: 1,
      };

      let game = {
        ...baseGame,
        status: "wanted" as const,
        releaseStatus: "released" as const,
        searchResultsAvailable: false,
      };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));

      // Cycle 1: only a non-preferred group release exists → strict filter drops it → no notification
      mockSearchAllIndexers.mockResolvedValue(CODEX_ONLY);
      await checkAutoSearch();
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
      expect(mockUpdateGameSearchResultsAvailable).toHaveBeenCalledWith(game.id, false);

      // Cycle 2: preferred group release appears → notifies
      mockSearchAllIndexers.mockResolvedValue(SKIDROW_ONLY);
      await checkAutoSearch();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
      mockAddNotification.mockClear();

      // Cycle 3: same preferred release still there → no re-notify
      game = { ...game, searchResultsAvailable: true };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [game]]]));
      await checkAutoSearch();
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Game Available" })
      );
    });
  });

  describe("AI auto-download gate (TypeSafe)", () => {
    const SINGLE_MAIN_ITEM = {
      title: "Test Game-GROUP",
      link: "https://example.com/main",
      pubDate: FIXED_PUB_DATE,
      seeders: 50,
      size: 10_000,
      downloadType: "torrent" as const,
    };

    let wantedGame: Game;
    beforeEach(() => {
      wantedGame = { ...baseGame, status: "wanted" as const, releaseStatus: "released" as const };
      mockGetWantedGamesGroupedByUser.mockResolvedValue(new Map([[userId, [wantedGame]]]));
      mockGetEnabledDownloaders.mockResolvedValue([
        { id: "dl-1", name: "qBittorrent", type: "torrent", enabled: true },
      ]);
      mockAddDownloadWithFallback.mockResolvedValue({
        success: true,
        id: "hash-abc",
        downloaderId: "dl-1",
      });
      mockSearchAllIndexers.mockResolvedValue({
        items: [SINGLE_MAIN_ITEM],
        errors: [],
        total: 1,
      });
    });

    it("sends Download Started to Apprise when in-app is off", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: true,
        notificationPreferences: JSON.stringify({ autoDownload: { inApp: false, apprise: true } }),
      });

      await checkAutoSearch();

      expect(mockAppriseSend).toHaveBeenCalledTimes(1);
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Download Started" })
      );
      expect(mockNotifyUser).not.toHaveBeenCalled();
    });

    describe("include updates automatically", () => {
      const MAIN_V10 = { ...SINGLE_MAIN_ITEM, title: "Test.Game.v1.0-GROUP" };
      const PATCH_V11 = {
        ...SINGLE_MAIN_ITEM,
        title: "Test.Game.Update.v1.0.to.v1.1-GROUP",
        link: "https://example.com/patch-v11",
      };
      const PATCH_OTHER_BASE = {
        ...SINGLE_MAIN_ITEM,
        title: "Test.Game.Update.v0.9.to.v1.2-GROUP",
        link: "https://example.com/patch-other",
      };
      const withUpdates = (on: boolean) =>
        mockGetUserSettings.mockResolvedValue({
          ...baseSettings,
          autoDownloadEnabled: true,
          downloadRules: JSON.stringify({ autoIncludeUpdates: on }),
        });

      it("takes the patch that starts from the grabbed version", async () => {
        withUpdates(true);
        mockSearchAllIndexers.mockResolvedValue({
          items: [MAIN_V10, PATCH_V11, PATCH_OTHER_BASE],
          errors: [],
          total: 3,
        });

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(2);
        expect(mockAddDownloadWithFallback).toHaveBeenNthCalledWith(
          2,
          expect.anything(),
          expect.objectContaining({ url: PATCH_V11.link })
        );
        expect(mockAddGameDownload).toHaveBeenLastCalledWith(
          expect.objectContaining({ downloadTitle: PATCH_V11.title, category: "update" })
        );
      });

      it("is off by default", async () => {
        withUpdates(false);
        mockSearchAllIndexers.mockResolvedValue({
          items: [MAIN_V10, PATCH_V11],
          errors: [],
          total: 2,
        });

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
      });

      it("still takes the patch when the notification about the main download fails", async () => {
        withUpdates(true);
        mockSearchAllIndexers.mockResolvedValue({
          items: [MAIN_V10, PATCH_V11],
          errors: [],
          total: 2,
        });
        mockAddNotification.mockRejectedValueOnce(new Error("notification store down"));

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(2);
      });

      it("takes nothing when no patch proves it starts from the grabbed version", async () => {
        withUpdates(true);
        mockSearchAllIndexers.mockResolvedValue({
          items: [MAIN_V10, PATCH_OTHER_BASE],
          errors: [],
          total: 2,
        });

        await checkAutoSearch();

        expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
      });
    });

    it("does not auto-download a release that already failed for this game", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      // Same release, different casing/punctuation: a client that purges finished jobs or a
      // dead torrent would otherwise be grabbed again on every cycle.
      mockGetDownloadsByGameId.mockResolvedValueOnce([
        { id: "old", gameId: wantedGame.id, downloadTitle: "test game group", status: "failed" },
      ]);

      await checkAutoSearch();

      expect(mockGetDownloadsByGameId).toHaveBeenCalledWith(wantedGame.id);
      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      expect(mockAnalyzeRelease).not.toHaveBeenCalled();
    });

    it("still auto-downloads when only a different release failed for this game", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockGetDownloadsByGameId.mockResolvedValueOnce([
        { id: "old", gameId: wantedGame.id, downloadTitle: "Test Game-OTHER", status: "failed" },
      ]);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });

    it("auto-downloads as before when TypeSafe is not configured", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockIsConfigured.mockResolvedValue(false);

      await checkAutoSearch();

      expect(mockAnalyzeRelease).not.toHaveBeenCalled();
      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Download Started" })
      );
    });

    it("auto-downloads when TypeSafe is configured but the release looks fine", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "full_game",
        releaseTypeConfidence: 0.95,
        legitimacyScore: 0.9,
      });

      await checkAutoSearch();

      expect(mockAnalyzeRelease).toHaveBeenCalledWith(
        expect.objectContaining({ releaseName: SINGLE_MAIN_ITEM.title, sizeBytes: 10_000 })
      );
      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });

    it("auto-downloads when TypeSafe analysis fails (fail-open)", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue(null);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });

    it("auto-downloads when isConfigured() rejects (fail-open on unexpected errors)", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockIsConfigured.mockRejectedValue(new Error("storage unavailable"));

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });

    it("auto-downloads when analyzeRelease() rejects (fail-open on unexpected errors)", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockRejectedValue(new Error("network error"));

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });

    it("holds back the download and notifies for review when AI confidently classifies it as DLC", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: true,
        notifyMultipleDownloads: true,
      });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "dlc",
        releaseTypeConfidence: 0.85,
        legitimacyScore: null,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Release Flagged for Review",
          message: expect.stringContaining("dlc"),
        })
      );
    });

    it("does not hold back when the AI's release-type confidence is too low", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "dlc",
        releaseTypeConfidence: 0.3, // below the 0.6 hold threshold
        legitimacyScore: null,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });

    it("does not hold back a release the AI classifies as unknown", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "unknown",
        releaseTypeConfidence: 0.95,
        legitimacyScore: null,
      });

      await checkAutoSearch();

      expect(mockRecordAiAutoDownloadHold).not.toHaveBeenCalled();
      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });

    it("holds back the download when the AI flags the file size as implausible", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: true,
        notifyMultipleDownloads: true,
      });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "full_game",
        releaseTypeConfidence: 0.9,
        legitimacyScore: 0.1,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Release Flagged for Review" })
      );
    });

    it("does not hold back on a low legitimacy score when the item has no known size", async () => {
      // Without a size, the AI never actually judged file-size plausibility (analyzeRelease
      // omits it from the prompt) -- a low score here shouldn't gate anything.
      const { size: _size, ...itemWithoutSize } = SINGLE_MAIN_ITEM;
      mockSearchAllIndexers.mockResolvedValue({
        items: [itemWithoutSize],
        errors: [],
        total: 1,
      });
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "full_game",
        releaseTypeConfidence: 0.9,
        legitimacyScore: 0.05,
      });

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).toHaveBeenCalledTimes(1);
    });

    it("persists the hold to storage, keyed by game and release title, when first flagged", async () => {
      mockGetUserSettings.mockResolvedValue({ ...baseSettings, autoDownloadEnabled: true });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "dlc",
        releaseTypeConfidence: 0.85,
        legitimacyScore: null,
      });

      await checkAutoSearch();

      expect(mockRecordAiAutoDownloadHold).toHaveBeenCalledWith({
        gameId: wantedGame.id,
        releaseTitle: normalizeTitle(SINGLE_MAIN_ITEM.title),
        reason: expect.stringContaining("dlc"),
      });
    });

    it("skips the AI call entirely and does not re-download when the release is already held", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: true,
        notifyMultipleDownloads: true,
      });
      mockIsConfigured.mockResolvedValue(true);
      mockHasAiAutoDownloadHold.mockResolvedValue(true);

      await checkAutoSearch();

      expect(mockAnalyzeRelease).not.toHaveBeenCalled();
      expect(mockRecordAiAutoDownloadHold).not.toHaveBeenCalled();
      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Release Flagged for Review" })
      );
    });

    it("does not re-notify when the hold already existed (recordAiAutoDownloadHold returns false)", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: true,
        notifyMultipleDownloads: true,
      });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "dlc",
        releaseTypeConfidence: 0.85,
        legitimacyScore: null,
      });
      mockRecordAiAutoDownloadHold.mockResolvedValue(false);

      await checkAutoSearch();

      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
      expect(mockAddNotification).not.toHaveBeenCalledWith(
        expect.objectContaining({ title: "Release Flagged for Review" })
      );
    });

    it("notifies on a hold even when the game already had search results available (no longer gated on the availability transition)", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: true,
        notifyMultipleDownloads: true,
      });
      // Game already marked available from an earlier, unrelated cycle.
      mockGetWantedGamesGroupedByUser.mockResolvedValue(
        new Map([[userId, [{ ...wantedGame, searchResultsAvailable: true }]]])
      );
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "dlc",
        releaseTypeConfidence: 0.85,
        legitimacyScore: null,
      });

      await checkAutoSearch();

      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Release Flagged for Review" })
      );
    });

    it("does not abort the game's cycle when sending the hold notification fails", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: true,
        notifyMultipleDownloads: true,
      });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "dlc",
        releaseTypeConfidence: 0.85,
        legitimacyScore: null,
      });
      mockAddNotification.mockRejectedValueOnce(new Error("DB unavailable"));

      // The hold itself was already recorded before the notification send failed, so
      // the failure must not propagate and prevent the rest of this cycle from running.
      await expect(checkAutoSearch()).resolves.not.toThrow();
      expect(mockRecordAiAutoDownloadHold).toHaveBeenCalled();
      expect(mockAddDownloadWithFallback).not.toHaveBeenCalled();
    });

    it("sends the hold notification via Apprise when only the Apprise channel is enabled", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: true,
        notificationPreferences: JSON.stringify({
          multipleResults: { inApp: false, apprise: true },
        }),
      });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "dlc",
        releaseTypeConfidence: 0.85,
        legitimacyScore: null,
      });

      await checkAutoSearch();

      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Release Flagged for Review" })
      );
      expect(mockNotifyUser).not.toHaveBeenCalled();
      expect(mockAppriseSend).toHaveBeenCalledWith({ id: "notif-1" });
    });

    it("sends only the in-app push when only the in-app channel is enabled", async () => {
      mockGetUserSettings.mockResolvedValue({
        ...baseSettings,
        autoDownloadEnabled: true,
        notificationPreferences: JSON.stringify({
          multipleResults: { inApp: true, apprise: false },
        }),
      });
      mockIsConfigured.mockResolvedValue(true);
      mockAnalyzeRelease.mockResolvedValue({
        releaseType: "dlc",
        releaseTypeConfidence: 0.85,
        legitimacyScore: null,
      });

      await checkAutoSearch();

      expect(mockNotifyUser).toHaveBeenCalledWith("notification", { id: "notif-1" }, undefined);
      expect(mockAppriseSend).not.toHaveBeenCalled();
    });
  });
});

describe("release scoring in auto-search", () => {
  const item = (title: string, extra: Record<string, unknown> = {}) => ({
    title,
    link: `http://x/${title}`,
    pubDate: "2026-01-01T00:00:00Z",
    indexerId: "i1",
    indexerName: "idx",
    category: ["4050"],
    guid: title,
    downloadType: "torrent" as const,
    seeders: 20,
    ...extra,
  });
  const game = { title: "Dishonored", targetPlatformId: null, targetPlatformName: null };
  const scoring = {
    config: {
      profile: {
        minScore: 0,
        protocolPreference: "either" as const,
        requiredTerms: [],
        ignoredTerms: [],
        minSeeders: 0,
        maxSizeBytes: null,
        builtInOverrides: {},
        formatScores: {},
      },
      formats: [],
    },
    preferredPlatform: null,
  };

  it("keeps the game and its updates but drops a sequel and a spinoff", () => {
    const kept = scoreReleasesForGame(
      [
        item("Dishonored-CODEX"),
        item("Dishonored.Update.v1.4-CODEX"),
        item("Dishonored.2-CODEX"),
        item("Dishonored.Death.of.the.Outsider-CODEX"),
      ],
      game,
      scoring
    ).map((i) => i.title);
    expect(kept).toContain("Dishonored-CODEX");
    expect(kept).toContain("Dishonored.Update.v1.4-CODEX");
    expect(kept).not.toContain("Dishonored.2-CODEX");
    expect(kept).not.toContain("Dishonored.Death.of.the.Outsider-CODEX");
  });

  it("attaches the evaluation and ranks by score before the user's sort order", () => {
    const scored = scoreReleasesForGame(
      [item("Dishonored-CODEX", { seeders: 1 }), item("Dishonored-CODEX.Repack", { seeders: 900 })],
      game,
      {
        ...scoring,
        config: {
          ...scoring.config,
          formats: [
            {
              id: "f1",
              name: "Codex",
              specs: [{ field: "title" as const, mode: "contains" as const, value: "-CODEX" }],
              score: 500,
              hardReject: false,
              enabled: true,
            },
          ],
        },
      }
    );
    expect(scored.every((i) => i.evaluation?.accepted)).toBe(true);
    const rules = {
      minSeeders: 0,
      sortBy: "seeders" as const,
      visibleCategoriesSet: new Set(["main", "update", "dlc", "extra", "packs"]),
    };
    const lowSeedHighScore = {
      ...scored[0]!,
      evaluation: { ...scored[0]!.evaluation!, score: 900 },
    };
    const result = categorizeSearchItems([scored[1]!, lowSeedHighScore], rules);
    expect(result.mainItems[0]?.seeders).toBe(1);
  });
  it("breaks score ties on the preferred protocol before the user's sort order", () => {
    const [torrent, usenet] = scoreReleasesForGame(
      [
        item("Dishonored-CODEX", { seeders: 500 }),
        item("Dishonored-GOG", { downloadType: "usenet" as const, seeders: undefined, grabs: 3 }),
      ],
      game,
      scoring
    );
    const tied = [
      {
        ...torrent!,
        evaluation: { ...torrent!.evaluation!, score: 100, preferredProtocol: false },
      },
      { ...usenet!, evaluation: { ...usenet!.evaluation!, score: 100, preferredProtocol: true } },
    ];
    const rules = {
      minSeeders: 0,
      sortBy: "seeders" as const,
      visibleCategoriesSet: new Set(["main", "update", "dlc", "extra", "packs"]),
    };
    const result = categorizeSearchItems(tied, rules);
    expect(result.mainItems[0]?.downloadType).toBe("usenet");
  });
  it("keeps a release from a preferred group that is not a known group", () => {
    const withFormat = {
      ...scoring,
      config: {
        ...scoring.config,
        formats: [
          {
            id: "pg",
            name: "Preferred release group",
            specs: [{ field: "group" as const, mode: "regex" as const, value: "^(?:NEWGROUP)$" }],
            score: 50,
            hardReject: false,
            enabled: true,
          },
        ],
      },
    };
    const title = "Dishonored-NEWGROUP";
    expect(scoreReleasesForGame([item(title)], game, withFormat).map((i) => i.title)).toEqual([
      title,
    ]);
    // without the preferred format the same unknown suffix stays a manual-search release
    expect(scoreReleasesForGame([item(title)], game, scoring)).toHaveLength(0);
  });

  it("keeps an unknown-group release for the badge only when ambiguous matches are included", () => {
    const title = "Dishonored-NEWGROUP";
    expect(scoreReleasesForGame([item(title)], game, scoring)).toHaveLength(0);
    expect(
      scoreReleasesForGame([item(title)], game, { ...scoring, includeAmbiguous: true }).map(
        (i) => i.title
      )
    ).toEqual([title]);
  });

  it("keeps a single preferred-group release as the only candidate (auto-download)", () => {
    const withFormat = {
      ...scoring,
      config: {
        ...scoring.config,
        formats: [
          {
            id: "pg",
            name: "Preferred release group",
            specs: [{ field: "group" as const, mode: "regex" as const, value: "^(?:CODEX)$" }],
            score: 50,
            hardReject: false,
            enabled: true,
          },
        ],
      },
    };
    const scored = scoreReleasesForGame(
      [item("Dishonored-CODEX"), item("Dishonored-GOG"), item("Dishonored-SKIDROW")],
      game,
      withFormat
    );
    expect(narrowToPreferredGroupFormat(scored, withFormat).map((i) => i.title)).toEqual([
      "Dishonored-CODEX",
    ]);
    // no preferred match: every item stays; no format: untouched
    const none = scoreReleasesForGame([item("Dishonored-GOG")], game, withFormat);
    expect(narrowToPreferredGroupFormat(none, withFormat)).toHaveLength(1);
    expect(narrowToPreferredGroupFormat(scored, scoring)).toHaveLength(3);
    // a score the user lowered to zero no longer prefers the group
    const lowered = {
      ...withFormat,
      config: {
        ...withFormat.config,
        profile: {
          ...withFormat.config.profile,
          formatScores: Object.fromEntries(withFormat.config.formats.map((f) => [f.id, 0])),
        },
      },
    };
    expect(narrowToPreferredGroupFormat(scored, lowered)).toHaveLength(3);
    // a format that only reuses the name, but was edited away from the migrated shape
    const edited = {
      ...withFormat,
      config: {
        ...withFormat.config,
        formats: withFormat.config.formats.map((f) => ({
          ...f,
          specs: [{ field: "group" as const, mode: "exact" as const, value: "CODEX" }],
        })),
      },
    };
    expect(narrowToPreferredGroupFormat(scored, edited)).toHaveLength(3);
  });
  it("drops a nuked release and ranks the xREL-verified one first", () => {
    const kept = scoreReleasesForGame(
      [item("Dishonored-FLT"), item("Dishonored-CODEX"), item("Dishonored-SKIDROW")],
      game,
      scoring,
      [{ dirname: "Dishonored-CODEX" }, { dirname: "Dishonored-SKIDROW", nukeReason: "bad dump" }]
    );
    expect(kept.map((i) => i.title)).not.toContain("Dishonored-SKIDROW");
    const ranked = [...kept].sort((a, b) => b.evaluation!.score - a.evaluation!.score);
    expect(ranked[0]?.title).toBe("Dishonored-CODEX");
    expect(ranked[0]?.evaluation?.xrel).toBe("verified");
  });

  it("keeps paging when every title match on the first page is rejected by scoring", async () => {
    const rejecting = {
      ...scoring,
      config: {
        ...scoring.config,
        profile: { ...scoring.config.profile, ignoredTerms: ["FitGirl"] },
      },
    };
    const page = (prefix: string, group: string) => ({
      items: Array.from({ length: 10 }, (_, n) => item(`Dishonored.${prefix}${n}-${group}`)),
      errors: [],
    });
    mockGetReleaseBlacklistSet.mockResolvedValue(new Set());
    mockSearchAllIndexers
      .mockResolvedValueOnce(page("a", "FitGirl"))
      .mockResolvedValueOnce({ items: [item("Dishonored-CODEX")], errors: [] });
    const result = await searchAndCategorizeItemsForGame(
      { id: "g1", ...game },
      null,
      undefined,
      [],
      rejecting
    );
    expect(mockSearchAllIndexers).toHaveBeenCalledTimes(2);
    expect(result?.mainItems.map((i) => i.title)).toContain("Dishonored-CODEX");
  });

  it("pages past a first page of scored update releases to a wanted game's main release", async () => {
    mockGetReleaseBlacklistSet.mockResolvedValue(new Set());
    mockSearchAllIndexers
      .mockResolvedValueOnce({
        items: Array.from({ length: 10 }, (_, n) => item(`Dishonored.Update.v1.${n}-CODEX`)),
        errors: [],
      })
      .mockResolvedValueOnce({ items: [item("Dishonored-CODEX")], errors: [] });
    const result = await searchAndCategorizeItemsForGame(
      { id: "g1", ...game },
      null,
      undefined,
      [],
      scoring,
      (categorized) => categorized.mainItems.length > 0
    );
    expect(mockSearchAllIndexers).toHaveBeenCalledTimes(2);
    expect(result?.mainItems.map((i) => i.title)).toEqual(["Dishonored-CODEX"]);
  });

  it("keeps the better-scored copy of a duplicate, and the higher-priority indexer on a tie", () => {
    const scored = (indexerId: string, score: number) =>
      item("Dishonored-CODEX", {
        indexerId,
        evaluation: { score, accepted: true, matchedFormats: [] },
      });
    const priority = new Map([
      ["a", 1],
      ["b", 2],
    ]);
    const better = deduplicateByTitle([scored("a", 10), scored("b", 50)] as never, priority);
    expect(better.map((i) => i.indexerId)).toEqual(["b"]);
    const tie = deduplicateByTitle([scored("b", 10), scored("a", 10)] as never, priority);
    expect(tie.map((i) => i.indexerId)).toEqual(["a"]);
  });

  it("matches releases found through a fallback query against the strict title", async () => {
    mockGetReleaseBlacklistSet.mockResolvedValue(new Set());
    mockSearchAllIndexers.mockResolvedValueOnce({
      items: [item("Hellraiser.Revival-CODEX"), item("Hellraiser.Inferno-CODEX")],
      errors: [],
      queryUsed: "Hellraiser",
    });
    const result = await searchAndCategorizeItemsForGame(
      {
        id: "g3",
        title: "Clive Barker's Hellraiser: Revival",
        targetPlatformId: null,
        targetPlatformName: null,
      },
      null,
      undefined,
      [],
      scoring
    );
    expect(mockSearchAllIndexers).toHaveBeenCalledWith(
      expect.objectContaining({ query: "Clive Barker's Hellraiser: Revival", fallback: true })
    );
    expect(result?.mainItems.map((i) => i.title)).toEqual(["Hellraiser.Revival-CODEX"]);
  });

  it("does not treat a non-Latin title as an unrelated search", async () => {
    mockGetReleaseBlacklistSet.mockResolvedValue(new Set());
    mockSearchAllIndexers.mockResolvedValueOnce({
      items: [item("英雄伝説-GOG")],
      errors: [],
    });
    const result = await searchAndCategorizeItemsForGame(
      { id: "g2", title: "英雄伝説", targetPlatformId: null, targetPlatformName: null },
      null,
      undefined,
      [],
      scoring
    );
    expect(result?.mainItems.map((i) => i.title)).toEqual(["英雄伝説-GOG"]);
  });

  it("keeps deferring the automatic grab while xREL is unavailable", async () => {
    vi.useFakeTimers();
    try {
      mockXrelSearchReleases.mockReturnValue(new Promise(() => {}));
      mockGetReleaseBlacklistSet.mockResolvedValue(new Set());
      mockSearchAllIndexers.mockResolvedValue({ items: [item("Slowgame-CODEX")], errors: [] });
      const withXrel = {
        ...scoring,
        xrelTypes: { scene: true, p2p: false },
        deferOnXrelUnavailable: true,
      };
      const run = async () => {
        const pending = searchAndCategorizeItemsForGame(
          { id: "slow-1", title: "Slowgame", targetPlatformId: null, targetPlatformName: null },
          null,
          undefined,
          [],
          withXrel
        );
        await vi.advanceTimersByTimeAsync(3500);
        return pending;
      };
      expect(await run()).toBe(AUTO_SEARCH_DEFERRED);
      expect(await run()).toBe(AUTO_SEARCH_DEFERRED);
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers the automatic grab when xREL answers with a malformed body, without caching it", async () => {
    mockXrelSearchReleases.mockRejectedValue(
      new Error("xREL API returned an unexpected response (no release lists)")
    );
    mockGetReleaseBlacklistSet.mockResolvedValue(new Set());
    mockSearchAllIndexers.mockResolvedValue({ items: [item("Brokengame-CODEX")], errors: [] });
    const withXrel = {
      ...scoring,
      xrelTypes: { scene: true, p2p: false },
      deferOnXrelUnavailable: true,
    };
    const run = () =>
      searchAndCategorizeItemsForGame(
        { id: "broken-1", title: "Brokengame", targetPlatformId: null, targetPlatformName: null },
        null,
        undefined,
        [],
        withXrel
      );
    expect(await run()).toBe(AUTO_SEARCH_DEFERRED);
    expect(await run()).toBe(AUTO_SEARCH_DEFERRED);
    // the failure was not cached as an empty result: xREL was asked again
    expect(mockXrelSearchReleases).toHaveBeenCalledTimes(2);
  });

  it("still scores the game while xREL is unavailable when no automatic grab can follow", async () => {
    vi.useFakeTimers();
    try {
      mockXrelSearchReleases.mockReturnValue(new Promise(() => {}));
      mockGetReleaseBlacklistSet.mockResolvedValue(new Set());
      mockSearchAllIndexers.mockResolvedValue({ items: [item("Quietgame-CODEX")], errors: [] });
      const pending = searchAndCategorizeItemsForGame(
        { id: "quiet-1", title: "Quietgame", targetPlatformId: null, targetPlatformName: null },
        null,
        undefined,
        [],
        { ...scoring, xrelTypes: { scene: true, p2p: false } }
      );
      await vi.advanceTimersByTimeAsync(3500);
      const result = await pending;
      expect(result).not.toBeNull();
      expect(result).not.toBe(AUTO_SEARCH_DEFERRED);
      if (result === null || result === AUTO_SEARCH_DEFERRED) throw new Error("unexpected");
      expect(result.mainItems.map((i) => i.title)).toEqual(["Quietgame-CODEX"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("auto-download hold with the classification pipeline", () => {
  const classification = appConfig.classification as {
    mode: string;
    holdUnknown: boolean;
  };
  const original = { ...classification };
  const item = { title: "Test Game Update v1.2-GROUP", size: 1_000_000 };

  beforeEach(() => {
    mockClassify.mockReset();
    mockAnalyzeRelease.mockReset().mockResolvedValue(null);
    mockIsConfigured.mockReset().mockResolvedValue(false);
    classification.mode = "hybrid";
    classification.holdUnknown = false;
  });
  afterEach(() => Object.assign(classification, original));

  it("lets an expected patch through, and still holds the rest", async () => {
    mockClassify.mockResolvedValue({ confidence: 0.9, path: ["rules"], class: "patch" });
    expect(
      await getAiAutoDownloadHoldReason(item, null, "Test Game", { allowPatch: true })
    ).toBeNull();
    mockClassify.mockResolvedValue({ confidence: 0.9, path: ["rules"], class: "dlc" });
    expect(
      await getAiAutoDownloadHoldReason(item, null, "Test Game", { allowPatch: true })
    ).toMatch(/as "dlc"/);
  });

  it("keeps the Jev-only check, and skips the pipeline, in cloud mode", async () => {
    classification.mode = "cloud";
    expect(await getAiAutoDownloadHoldReason(item, null, "Test Game")).toBeNull();
    expect(mockClassify).not.toHaveBeenCalled();
  });

  it.each([
    [{ class: "patch", source: "local" }, /\(local\) as "patch"/],
    [{ class: "dlc", source: "cloud" }, /\(cloud\) as "dlc"/],
    [{ class: "unknown", source: "rules", flags: ["crack_only"] }, /as "crack_only"/],
  ])("holds a release classified as not the full game: %j", async (result, reason) => {
    mockClassify.mockResolvedValue({ confidence: 0.9, path: ["rules"], ...result });
    expect(await getAiAutoDownloadHoldReason(item, "PC", "Test Game")).toMatch(reason);
    expect(mockClassify).toHaveBeenCalledWith(
      expect.objectContaining({ title: item.title, gameTitle: "Test Game", platform: "PC" })
    );
  });

  it("lets a full game through, and an unclassified release unless hold-unknown is on", async () => {
    mockClassify.mockResolvedValue({
      class: "full_game",
      source: "local",
      confidence: 0.9,
      path: [],
    });
    expect(await getAiAutoDownloadHoldReason(item, null, "Test Game")).toBeNull();

    mockClassify.mockResolvedValue({
      class: "unknown",
      source: "local",
      confidence: 0.2,
      path: [],
    });
    expect(await getAiAutoDownloadHoldReason(item, null, "Test Game")).toBeNull();
    classification.holdUnknown = true;
    expect(await getAiAutoDownloadHoldReason(item, null, "Test Game")).toMatch(/hold-unknown/);
  });

  it("does not hold a release just because a layer failed, even with hold-unknown", async () => {
    classification.holdUnknown = true;
    mockClassify.mockResolvedValue({
      class: "unknown",
      source: "cloud",
      confidence: null,
      degraded: true,
      path: [],
    });
    expect(await getAiAutoDownloadHoldReason(item, null, "Test Game")).toBeNull();
  });

  it("holds on an implausible size reported by the cloud layer", async () => {
    mockClassify.mockResolvedValue({
      class: "full_game",
      source: "cloud",
      confidence: 0.9,
      legitimacyScore: 0.1,
      path: [],
    });
    expect(await getAiAutoDownloadHoldReason(item, null, "Test Game")).toMatch(/file size/);
  });

  it("fails open when the pipeline throws", async () => {
    mockClassify.mockRejectedValue(new Error("boom"));
    expect(await getAiAutoDownloadHoldReason(item, null, "Test Game")).toBeNull();
  });
});
