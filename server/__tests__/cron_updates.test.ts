import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { checkGameUpdates } from "../cron.js";
import { storage } from "../storage.js";
import { igdbClient, toAgeRatingLabels } from "../igdb.js";
import { notifyUser } from "../socket.js";
import type { Game } from "../../shared/schema.js";
import type { TimeToBeat } from "../igdb.js";

// Mock dependencies
vi.mock("../storage.js", () => ({
  storage: {
    getAllGames: vi.fn(),
    getUserSettings: vi.fn(),
    updateGame: vi.fn(),
    updateGamesBatch: vi.fn(),
    addNotificationsBatch: vi.fn(),
  },
}));

vi.mock("../igdb.js", () => ({
  toAgeRatingLabels: vi.fn(() => [] as string[]),
  igdbClient: {
    getGamesByIds: vi.fn(),
    getTimeToBeats: vi.fn().mockResolvedValue(new Map<number, TimeToBeat>()),
  },
  IGDB_EARLY_ACCESS_STATUS: 4,
}));

vi.mock("../logger.js", () => {
  const mockChildLogger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };

  return {
    logger: {
      child: vi.fn(() => mockChildLogger),
    },
    igdbLogger: mockChildLogger,
    routesLogger: mockChildLogger,
    expressLogger: mockChildLogger,
    downloadersLogger: mockChildLogger,
    torznabLogger: mockChildLogger,
    searchLogger: mockChildLogger,
  };
});

vi.mock("../socket.js", () => ({
  notifyUser: vi.fn(),
}));

describe("checkGameUpdates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2023-06-01T12:00:00Z"));
    vi.mocked(storage.getUserSettings).mockResolvedValue(null as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("should batch updates and notifications for multiple games", async () => {
    const mockGames: Partial<Game>[] = [
      {
        id: "game-1",
        title: "Game 1",
        igdbId: 1001,
        releaseDate: "2023-01-01",
        releaseStatus: "upcoming",
        originalReleaseDate: "2023-01-01",
      },
      {
        id: "game-2",
        title: "Game 2",
        igdbId: 1002,
        releaseDate: "2099-01-01",
        releaseStatus: "released",
        originalReleaseDate: "2099-01-01",
      },
      {
        id: "game-3",
        title: "Game 3",
        igdbId: 1003,
        releaseDate: "2023-06-15", // Delayed 14 days (threshold 7)
        releaseStatus: "upcoming",
        originalReleaseDate: "2023-06-01", // original was today
      },
    ];

    vi.mocked(storage.getAllGames).mockResolvedValue(mockGames as Game[]);

    const mockIgdbGames = [
      {
        id: 1001,
        first_release_date: Math.floor(new Date("2023-01-01").getTime() / 1000),
      },
      {
        id: 1002,
        first_release_date: Math.floor(new Date("2099-01-01").getTime() / 1000),
      },
      {
        id: 1003,
        first_release_date: Math.floor(new Date("2023-06-15").getTime() / 1000), // Delayed
      },
    ];
    vi.mocked(igdbClient.getGamesByIds).mockResolvedValue(mockIgdbGames as never);

    vi.mocked(storage.addNotificationsBatch).mockResolvedValue([
      { id: "notif-1" },
      { id: "notif-2" },
    ] as never);

    await checkGameUpdates();

    const batchCalls = vi.mocked(storage.updateGamesBatch).mock.calls;
    const notificationCalls = vi.mocked(storage.addNotificationsBatch).mock.calls;

    expect(batchCalls.length).toBe(1);

    const updates = batchCalls[0][0];
    expect(updates).toHaveLength(3);

    const game1Update = updates.find((u) => u.id === "game-1");
    const game2Update = updates.find((u) => u.id === "game-2");
    const game3Update = updates.find((u) => u.id === "game-3");

    expect(game1Update?.data.releaseStatus).toBe("released");
    expect(game2Update?.data.releaseStatus).toBe("upcoming");
    expect(game3Update?.data.releaseStatus).toBe("delayed");

    expect(notificationCalls.length).toBe(1);
    expect(notificationCalls[0][0]).toHaveLength(2); // 1 for release, 1 for delayed
  });

  it("should merge time-to-beat fields when IGDB returns new data", async () => {
    const mockGames: Partial<Game>[] = [
      {
        id: "game-1",
        title: "Game 1",
        igdbId: 1001,
        releaseDate: null as never,
        originalReleaseDate: null as never,
        timeToBeatHastily: null,
        timeToBeatNormally: null,
        timeToBeatCompletely: null,
      },
      {
        id: "game-2",
        title: "Game 2",
        igdbId: 1002,
        releaseDate: null as never,
        originalReleaseDate: null as never,
        earlyAccess: false,
        // Already up to date -- should not trigger a time-to-beat update.
        timeToBeatHastily: 5,
        timeToBeatNormally: 10,
        timeToBeatCompletely: 20,
      },
    ];
    vi.mocked(storage.getAllGames).mockResolvedValue(mockGames as Game[]);
    vi.mocked(igdbClient.getGamesByIds).mockResolvedValue([
      { id: 1001, first_release_date: undefined },
      { id: 1002, first_release_date: undefined },
    ] as never);
    vi.mocked(igdbClient.getTimeToBeats).mockResolvedValue(
      new Map([
        [1001, { hastily: 5, normally: 10, completely: 20 }],
        [1002, { hastily: 5, normally: 10, completely: 20 }],
      ]) as never
    );

    await checkGameUpdates();

    const batchCalls = vi.mocked(storage.updateGamesBatch).mock.calls;
    expect(batchCalls.length).toBe(1);

    const updates = batchCalls[0][0];
    const game1Update = updates.find((u) => u.id === "game-1");
    const game2Update = updates.find((u) => u.id === "game-2");

    expect(game1Update?.data).toMatchObject({
      timeToBeatHastily: 5,
      timeToBeatNormally: 10,
      timeToBeatCompletely: 20,
    });
    // game-2 already matched the fetched values, so it shouldn't be queued at all.
    expect(game2Update).toBeUndefined();
  });

  it("releases manual games whose date has passed and notifies, leaving the rest alone", async () => {
    const base = { releaseStatus: "upcoming", userId: "user-1", hidden: false };
    const mockGames: Partial<Game>[] = [
      { ...base, id: "past-manual", title: "Past", igdbId: null, releaseDate: "2000-01-01" },
      { ...base, id: "future-manual", title: "Future", igdbId: null, releaseDate: "2999-01-01" },
      { ...base, id: "past-igdb", title: "Igdb", igdbId: 5, releaseDate: "2000-01-01" },
      {
        ...base,
        id: "done-manual",
        title: "Done",
        igdbId: null,
        releaseDate: "2000-01-01",
        releaseStatus: "released",
      },
    ];
    vi.mocked(storage.getAllGames).mockResolvedValue(mockGames as Game[]);
    vi.mocked(storage.updateGame).mockResolvedValue({} as Game);
    vi.mocked(storage.addNotificationsBatch).mockResolvedValue([
      { id: "n1", userId: "user-1", title: "Game Released" },
    ] as never);
    vi.mocked(igdbClient.getGamesByIds).mockResolvedValue([] as never);

    await checkGameUpdates();

    expect(storage.updateGame).toHaveBeenCalledTimes(1);
    expect(storage.updateGame).toHaveBeenCalledWith("past-manual", { releaseStatus: "released" });
    const sent = vi.mocked(storage.addNotificationsBatch).mock.calls[0]![0];
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: "Game Released", link: "/games/past-manual" });
  });

  it("keeps a manual game retryable when reading preferences fails", async () => {
    const base = { releaseStatus: "upcoming", userId: "user-1", hidden: false };
    const games = [
      { ...base, id: "m1", title: "M1", igdbId: null, releaseDate: "2000-01-01" },
      { ...base, id: "m2", title: "M2", userId: "user-2", igdbId: null, releaseDate: "2000-01-01" },
      { ...base, id: "hid", title: "Hid", igdbId: null, hidden: true, releaseDate: "2000-01-01" },
    ] as Game[];
    vi.mocked(storage.getAllGames).mockResolvedValue(games);
    vi.mocked(storage.updateGame).mockClear();
    vi.mocked(storage.updateGame).mockResolvedValue({} as Game);
    vi.mocked(storage.addNotificationsBatch).mockResolvedValue([] as never);
    vi.mocked(igdbClient.getGamesByIds).mockResolvedValue([] as never);
    vi.mocked(storage.getUserSettings).mockRejectedValueOnce(new Error("db down"));

    await expect(checkGameUpdates()).resolves.not.toThrow();

    // m1's preference read failed so it was not released; m2 still was; hidden is never touched.
    expect(storage.updateGame).toHaveBeenCalledTimes(1);
    expect(storage.updateGame).toHaveBeenCalledWith("m2", { releaseStatus: "released" });

    vi.mocked(storage.updateGame).mockClear();
    await checkGameUpdates();
    expect(storage.updateGame).toHaveBeenCalledWith("m1", { releaseStatus: "released" });
    expect(storage.updateGame).not.toHaveBeenCalledWith("hid", expect.anything());
  });

  it("should initialize originalReleaseDate if missing", async () => {
    const mockGames: Partial<Game>[] = [
      {
        id: "game-1",
        title: "Game 1",
        igdbId: 1001,
        releaseDate: "2023-05-01",
        originalReleaseDate: null as never,
      },
      {
        id: "game-2",
        title: "Game 2",
        igdbId: 1002,
        releaseDate: null as never,
        originalReleaseDate: null as never,
      },
    ];
    vi.mocked(storage.getAllGames).mockResolvedValue(mockGames as Game[]);

    const mockIgdbGames = [
      { id: 1001, first_release_date: Math.floor(new Date("2023-05-01").getTime() / 1000) },
      { id: 1002, first_release_date: Math.floor(new Date("2023-08-01").getTime() / 1000) },
    ];
    vi.mocked(igdbClient.getGamesByIds).mockResolvedValue(mockIgdbGames as never);

    await checkGameUpdates();

    const batchCalls = vi.mocked(storage.updateGamesBatch).mock.calls;
    expect(batchCalls.length).toBe(1);

    const updates = batchCalls[0][0];
    const game1Update = updates.find((u) => u.id === "game-1");
    const game2Update = updates.find((u) => u.id === "game-2");

    expect(game1Update?.data.originalReleaseDate).toBe("2023-05-01");
    expect(game2Update?.data.originalReleaseDate).toBe("2023-08-01");
    expect(game2Update?.data.releaseDate).toBe("2023-08-01");
  });

  it("should update earlyAccess flag for games without a release date", async () => {
    const mockGames: Partial<Game>[] = [
      {
        id: "game-ea",
        title: "Early Access Game",
        igdbId: 2001,
        earlyAccess: false,
        releaseDate: null as never,
        originalReleaseDate: null as never,
      },
    ];
    vi.mocked(storage.getAllGames).mockResolvedValue(mockGames as Game[]);
    // No first_release_date — game is in early access with no known release date
    vi.mocked(igdbClient.getGamesByIds).mockResolvedValue([{ id: 2001, status: 4 }] as never);

    await checkGameUpdates();

    const batchCalls = vi.mocked(storage.updateGamesBatch).mock.calls;
    expect(batchCalls.length).toBe(1);
    const update = batchCalls[0][0].find((u) => u.id === "game-ea");
    expect(update?.data.earlyAccess).toBe(true);
  });

  it("should refresh age rating labels and keep stored ones when IGDB has none", async () => {
    const mockGames: Partial<Game>[] = [
      { id: "game-ar", title: "Rated", igdbId: 3001, userId: "user-1", ageRatings: null },
      { id: "game-ar2", title: "Rated too", igdbId: 3003, userId: "user-1", ageRatings: null },
      { id: "game-orphan", title: "No owner", igdbId: 3004, userId: null, ageRatings: null },
      { id: "game-keep", title: "Unrated now", igdbId: 3002, ageRatings: ["PEGI 12"] },
    ];
    vi.mocked(storage.getAllGames).mockResolvedValue(mockGames as Game[]);
    vi.mocked(igdbClient.getGamesByIds).mockResolvedValue([
      { id: 3001, age_ratings: [{ category: 2, rating: 4 }] },
      { id: 3002 },
      { id: 3003, age_ratings: [{ category: 2, rating: 4 }] },
      { id: 3004, age_ratings: [{ category: 2, rating: 4 }] },
    ] as never);
    vi.mocked(toAgeRatingLabels).mockImplementation((ratings) =>
      ratings && ratings.length > 0 ? ["PEGI 16"] : []
    );

    await checkGameUpdates();

    const updates = vi.mocked(storage.updateGamesBatch).mock.calls[0]![0];
    expect(updates.find((u) => u.id === "game-ar")?.data.ageRatings).toEqual(["PEGI 16"]);
    // One event for the owner of the two changed games, none for the game without an owner.
    const gameUpdated = vi.mocked(notifyUser).mock.calls.filter(([type]) => type === "gameUpdated");
    expect(gameUpdated).toEqual([["gameUpdated", "age-ratings", "user-1"]]);
    expect(updates.find((u) => u.id === "game-keep")?.data.ageRatings).toBeUndefined();
  });

  it("should handle network errors from IGDB gracefully", async () => {
    const mockGames: Partial<Game>[] = [{ id: "game-1", igdbId: 1001 }];
    vi.mocked(storage.getAllGames).mockResolvedValue(mockGames as Game[]);

    const error = new Error("fetch failed") as Error & { code?: string };
    error.code = "ENOTFOUND";
    vi.mocked(igdbClient.getGamesByIds).mockRejectedValue(error);

    await expect(checkGameUpdates()).resolves.not.toThrow();

    expect(vi.mocked(storage.updateGamesBatch)).not.toHaveBeenCalled();
  });

  it("should handle notification batch failure gracefully", async () => {
    const mockGames: Partial<Game>[] = [
      {
        id: "game-1",
        igdbId: 1001,
        releaseDate: "2023-01-01",
        releaseStatus: "upcoming",
        originalReleaseDate: "2023-01-01",
      },
    ];
    vi.mocked(storage.getAllGames).mockResolvedValue(mockGames as Game[]);
    vi.mocked(igdbClient.getGamesByIds).mockResolvedValue([
      {
        id: 1001,
        first_release_date: Math.floor(new Date("2023-01-01").getTime() / 1000),
      },
    ] as never);

    vi.mocked(storage.addNotificationsBatch).mockRejectedValue(new Error("DB Error"));

    await expect(checkGameUpdates()).resolves.not.toThrow();

    expect(vi.mocked(storage.updateGamesBatch)).toHaveBeenCalled();
    expect(vi.mocked(storage.addNotificationsBatch)).toHaveBeenCalled();
  });
});
