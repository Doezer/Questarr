// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from "vitest";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import {
  users,
  gameDownloads,
  type InsertGame,
  type InsertDownloader,
  type InsertGameDownload,
} from "../../shared/schema";
import { randomUUID } from "crypto";
import type { DatabaseStorage } from "../storage";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

describe("DatabaseStorage Extended Coverage", () => {
  let db: BetterSQLite3Database<Record<string, unknown>>;
  let storage: DatabaseStorage;

  beforeEach(async () => {
    process.env.SQLITE_DB_PATH = ":memory:";
    vi.resetModules();

    const dbModule = await import("../db.js");
    db = dbModule.db;

    const storageModule = await import("../storage.js");
    storage = storageModule.storage as DatabaseStorage;

    await migrate(db, { migrationsFolder: "migrations" });
  });

  async function createUser() {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      username: "testuser_" + userId,
      passwordHash: "hash",
    });
    return userId;
  }

  describe("Path mappings", () => {
    it("supports full CRUD", async () => {
      const created = await storage.addPathMapping({
        remotePath: "/downloads",
        localPath: "/mnt/downloads",
        remoteHost: null,
      });
      expect(created.id).toBeDefined();

      const fetched = await storage.getPathMapping(created.id);
      expect(fetched?.remotePath).toBe("/downloads");

      const all = await storage.getPathMappings();
      expect(all).toHaveLength(1);

      const updated = await storage.updatePathMapping(created.id, { localPath: "/mnt/new" });
      expect(updated?.localPath).toBe("/mnt/new");

      const removed = await storage.removePathMapping(created.id);
      expect(removed).toBe(true);
      expect(await storage.getPathMappings()).toHaveLength(0);
    });

    it("returns undefined for a missing mapping id", async () => {
      expect(await storage.getPathMapping(randomUUID())).toBeUndefined();
      expect(await storage.removePathMapping(randomUUID())).toBe(false);
    });
  });

  describe("Platform mappings", () => {
    it("supports full CRUD and lookup by igdb platform id", async () => {
      const created = await storage.addPlatformMapping({
        igdbPlatformId: 6,
        sourcePlatformName: "PC",
      });
      expect(created.id).toBeDefined();

      const byPlatformId = await storage.getPlatformMapping(6);
      expect(byPlatformId?.sourcePlatformName).toBe("PC");

      const updated = await storage.updatePlatformMapping(created.id, {
        sourcePlatformName: "Windows PC",
      });
      expect(updated?.sourcePlatformName).toBe("Windows PC");

      const removed = await storage.removePlatformMapping(created.id);
      expect(removed).toBe(true);
    });

    it("seeds default mappings only when the table is empty", async () => {
      const first = await storage.seedPlatformMappingsIfEmpty([
        { igdbPlatformId: 6, sourcePlatformName: "PC" },
        { igdbPlatformId: 48, sourcePlatformName: "PS4" },
      ]);
      expect(first).toEqual({ seeded: true, count: 2 });

      const second = await storage.seedPlatformMappingsIfEmpty([
        { igdbPlatformId: 130, sourcePlatformName: "Switch" },
      ]);
      expect(second).toEqual({ seeded: false, count: 2 });
    });
  });

  describe("Users", () => {
    it("creates, fetches, and lists users", async () => {
      const created = await storage.createUser({ username: "alice", passwordHash: "hash" });
      expect(created.id).toBeDefined();

      const byId = await storage.getUser(created.id);
      expect(byId?.username).toBe("alice");

      const byUsername = await storage.getUserByUsername("alice");
      expect(byUsername?.id).toBe(created.id);

      const all = await storage.getAllUsers();
      expect(all.some((u) => u.id === created.id)).toBe(true);

      const count = await storage.countUsers();
      expect(count).toBe(1);
    });

    it("updates a user's password and steam id", async () => {
      const created = await storage.createUser({ username: "bob", passwordHash: "old" });

      const withPassword = await storage.updateUserPassword(created.id, "new-hash");
      expect(withPassword?.passwordHash).toBe("new-hash");

      const withSteam = await storage.updateUserSteamId(created.id, "76561198000000000");
      expect(withSteam?.steamId64).toBe("76561198000000000");
    });

    it("registerSetupUser creates the first user and rejects subsequent calls", async () => {
      const first = await storage.registerSetupUser({ username: "admin", passwordHash: "hash" });
      expect(first.username).toBe("admin");

      await expect(
        storage.registerSetupUser({ username: "second", passwordHash: "hash" })
      ).rejects.toThrow("Setup already completed");
    });
  });

  describe("Games", () => {
    it("adds, fetches, and updates a game's status, hidden, and rating", async () => {
      const userId = await createUser();
      const gameData: InsertGame = {
        title: "Test Game",
        status: "wanted",
        userId,
        hidden: false,
        igdbId: 123,
      };
      const game = await storage.addGame(gameData);
      expect(game.id).toBeDefined();

      expect((await storage.getGame(game.id))?.title).toBe("Test Game");
      expect((await storage.getGameByIgdbId(123))?.id).toBe(game.id);

      const statusUpdated = await storage.updateGameStatus(game.id, { status: "completed" });
      expect(statusUpdated?.status).toBe("completed");
      expect(statusUpdated?.completedAt).toBeTruthy();

      // An automated update checks the status in the same UPDATE, so the
      // user's pick survives even if the caller read the game earlier.
      const skipped = await storage.updateGameStatus(
        game.id,
        { status: "owned" },
        { preserveCurated: true }
      );
      expect(skipped).toBeUndefined();
      expect((await storage.getGame(game.id))?.status).toBe("completed");

      await storage.updateGameStatus(game.id, { status: "wanted" });
      const moved = await storage.updateGameStatus(
        game.id,
        { status: "downloading" },
        { preserveCurated: true }
      );
      expect(moved?.status).toBe("downloading");

      const hiddenUpdated = await storage.updateGameHidden(game.id, true);
      expect(hiddenUpdated?.hidden).toBe(true);

      const ratingUpdated = await storage.updateGameUserRating(game.id, userId, 8.5);
      expect(ratingUpdated?.userRating).toBe(8.5);

      const versionUpdated = await storage.updateGameInstalledVersion(game.id, userId, "v1.2.3");
      expect(versionUpdated?.installedVersion).toBe("v1.2.3");
      expect(await storage.updateGameInstalledVersion(game.id, "other-user", "v9")).toBeUndefined();
      expect(versionUpdated?.installedVersionSource).toBe("manual");
      // A version typed by the user is never replaced by a detected one.
      expect(await storage.replaceGameInstalledVersion(game.id, "v1.2.3", "v1.3")).toBe(false);
      await storage.updateGameInstalledVersion(game.id, userId, null);
      expect(await storage.replaceGameInstalledVersion(game.id, "v1.0", "v1.3")).toBe(false);
      expect(await storage.replaceGameInstalledVersion(game.id, null, "v1.3", "install")).toBe(
        true
      );
      const detected = await storage.getGame(game.id);
      expect(detected?.installedVersion).toBe("v1.3");
      expect(detected?.installedVersionSource).toBe("install");

      await storage.updateGameSearchResultsAvailable(game.id, true);
      const refetched = await storage.getGame(game.id);
      expect(refetched?.searchResultsAvailable).toBe(true);

      const genericUpdate = await storage.updateGame(game.id, { title: "Renamed Game" });
      expect(genericUpdate?.title).toBe("Renamed Game");

      const removed = await storage.removeGame(game.id);
      expect(removed).toBe(true);
      expect(await storage.getGame(game.id)).toBeUndefined();
    });

    it("play sessions are scoped to their game and owner and allow one running timer", async () => {
      const userId = await createUser();
      const game = await storage.addGame({
        title: "Timed",
        status: "playing",
        userId,
        hidden: false,
      });
      const otherGame = await storage.addGame({
        title: "Other",
        status: "playing",
        userId,
        hidden: false,
      });
      const start = new Date("2026-11-05T10:00:00Z");
      const end = new Date("2026-11-05T11:30:00Z");

      const manual = await storage.addGamePlaySession({
        gameId: game.id,
        userId,
        startedAt: start,
        endedAt: end,
        source: "manual",
      });
      expect(manual.endedAt?.getTime()).toBe(end.getTime());
      expect(await storage.getRunningPlaySession(userId)).toBeUndefined();

      const timer = await storage.addGamePlaySession({
        gameId: otherGame.id,
        userId,
        startedAt: new Date("2026-11-05T12:00:00Z"),
        endedAt: null,
        source: "timer",
      });
      expect((await storage.getRunningPlaySession(userId))?.id).toBe(timer.id);
      expect(await storage.getRunningPlaySession("someone-else")).toBeUndefined();

      expect(await storage.getGamePlaySessions(game.id, userId)).toHaveLength(1);
      expect(await storage.getGamePlaySessions(game.id, "someone-else")).toHaveLength(0);
      expect((await storage.getUserPlaySessions(userId)).map((x) => x.id)).toEqual([
        timer.id,
        manual.id,
      ]);

      const stopAt = new Date("2026-11-05T13:00:00Z");
      expect(await storage.stopGamePlaySession(timer.id, "someone-else", stopAt)).toBeUndefined();
      const stopped = await storage.stopGamePlaySession(timer.id, userId, stopAt);
      expect(stopped?.endedAt?.getTime()).toBe(stopAt.getTime());
      // Already ended: a second stop changes nothing.
      expect(await storage.stopGamePlaySession(timer.id, userId, new Date())).toBeUndefined();
      expect(await storage.getRunningPlaySession(userId)).toBeUndefined();

      expect(await storage.deleteGamePlaySession(manual.id, otherGame.id, userId)).toBe(false);
      expect(await storage.deleteGamePlaySession(manual.id, game.id, "someone-else")).toBe(false);
      expect(await storage.deleteGamePlaySession(manual.id, game.id, userId)).toBe(true);
      expect(await storage.getGamePlaySessions(game.id, userId)).toHaveLength(0);
    });

    it("updates and replaces only finished manual or timer play sessions", async () => {
      const userId = await createUser();
      const game = await storage.addGame({
        title: "Edited",
        status: "playing",
        userId,
        hidden: false,
      });
      const at = (h: number) => new Date(`2026-11-05T${String(h).padStart(2, "0")}:00:00Z`);
      const add = (source: string, from: number, to: number | null) =>
        storage.addGamePlaySession({
          gameId: game.id,
          userId,
          startedAt: at(from),
          endedAt: to === null ? null : at(to),
          source,
        });
      const manual = await add("manual", 10, 11);
      const timer = await add("timer", 11, 12);
      const steam = await add("steam", 13, 14);
      const running = await add("timer", 15, null);

      const exp = (x: { id: string; startedAt: Date; endedAt: Date | null }) => ({
        id: x.id,
        startedAt: x.startedAt,
        endedAt: x.endedAt!,
      });
      const moved = await storage.updateGamePlaySession(
        manual.id,
        game.id,
        userId,
        { startedAt: at(9), endedAt: at(11) },
        exp(manual)
      );
      expect(moved?.startedAt.getTime()).toBe(at(9).getTime());
      for (const blocked of [steam, running]) {
        expect(
          await storage.updateGamePlaySession(
            blocked.id,
            game.id,
            userId,
            { startedAt: at(1), endedAt: at(2) },
            { startedAt: blocked.startedAt, endedAt: blocked.endedAt ?? at(2) }
          )
        ).toBeUndefined();
      }
      expect(
        await storage.updateGamePlaySession(
          manual.id,
          game.id,
          "someone-else",
          { startedAt: at(1), endedAt: at(2) },
          exp(moved!)
        )
      ).toBeUndefined();

      // One imported session in the list: nothing changes.
      expect(
        await storage.replaceGamePlaySessions(
          userId,
          game.id,
          [exp(moved!), exp(steam)],
          [{ startedAt: at(9), endedAt: at(14), source: "manual" }]
        )
      ).toBeUndefined();
      // A session read before it was moved is stale: nothing changes either.
      expect(
        await storage.replaceGamePlaySessions(
          userId,
          game.id,
          [exp(manual), exp(timer)],
          [{ startedAt: at(10), endedAt: at(12), source: "manual" }]
        )
      ).toBeUndefined();
      expect(await storage.getGamePlaySessions(game.id, userId)).toHaveLength(4);

      const merged = await storage.replaceGamePlaySessions(
        userId,
        game.id,
        [exp(moved!), exp(timer)],
        [{ startedAt: at(9), endedAt: at(12), source: "manual" }]
      );
      expect(merged).toHaveLength(1);
      const left = await storage.getGamePlaySessions(game.id, userId);
      expect(left.map((x) => x.id)).toContain(merged![0]!.id);
      expect(left.map((x) => x.id)).not.toContain(manual.id);
      expect(left).toHaveLength(3);
    });

    it("journal entries, milestones, and screenshots are scoped to their game and owner", async () => {
      const userId = await createUser();
      const game = await storage.addGame({
        title: "Journaled Game",
        status: "playing",
        userId,
        hidden: false,
      });
      const otherGame = await storage.addGame({
        title: "Other Game",
        status: "playing",
        userId,
        hidden: false,
      });

      const entry = await storage.addGameJournalEntry({
        gameId: game.id,
        userId,
        note: "Reached the second boss",
      });
      expect(entry.note).toBe("Reached the second boss");
      expect(await storage.getGameJournalEntries(game.id, userId)).toHaveLength(1);
      expect(await storage.deleteGameJournalEntry(entry.id, game.id, "someone-else")).toBe(false);
      expect(await storage.deleteGameJournalEntry(entry.id, otherGame.id, userId)).toBe(false);
      expect(await storage.getGameJournalEntries(game.id, userId)).toHaveLength(1);
      expect(await storage.deleteGameJournalEntry(entry.id, game.id, userId)).toBe(true);

      const milestone = await storage.addGameMilestone({
        gameId: game.id,
        userId,
        label: "100% completion",
      });
      expect(milestone.completedAt).toBeNull();
      expect(
        await storage.updateGameMilestone(milestone.id, otherGame.id, userId, true)
      ).toBeUndefined();
      const unchangedMilestones = await storage.getGameMilestones(game.id, userId);
      expect(unchangedMilestones[0]?.completedAt).toBeNull();
      const completed = await storage.updateGameMilestone(milestone.id, game.id, userId, true);
      expect(completed?.completedAt).not.toBeNull();
      expect(await storage.deleteGameMilestone(milestone.id, otherGame.id, userId)).toBe(false);
      expect(await storage.deleteGameMilestone(milestone.id, game.id, userId)).toBe(true);

      const screenshot = await storage.addGameScreenshot({
        gameId: game.id,
        userId,
        filePath: "/data/screenshots/example.png",
      });
      expect(screenshot.filePath).toBe("/data/screenshots/example.png");
      expect(
        await storage.updateGameScreenshotCaption(screenshot.id, otherGame.id, userId, "Wrong game")
      ).toBeUndefined();
      const unchangedScreenshots = await storage.getGameScreenshots(game.id, userId);
      expect(unchangedScreenshots[0]?.caption).toBeNull();
      const captioned = await storage.updateGameScreenshotCaption(
        screenshot.id,
        game.id,
        userId,
        "Final boss"
      );
      expect(captioned?.caption).toBe("Final boss");
      const deleted = await storage.deleteGameScreenshot(screenshot.id, userId);
      expect(deleted?.id).toBe(screenshot.id);
      expect(await storage.getGameScreenshots(game.id, userId)).toHaveLength(0);
    });

    it("filters getUserGames by status list and hidden state", async () => {
      const userId = await createUser();
      await storage.addGame({ title: "Wanted", status: "wanted", userId, hidden: false });
      await storage.addGame({ title: "Owned", status: "owned", userId, hidden: false });
      await storage.addGame({ title: "Hidden Owned", status: "owned", userId, hidden: true });

      const wantedOnly = await storage.getUserGames(userId, false, ["wanted"]);
      expect(wantedOnly.map((g) => g.title)).toEqual(["Wanted"]);

      const withHidden = await storage.getUserGames(userId, true);
      expect(withHidden).toHaveLength(3);

      const byStatus = await storage.getUserGamesByStatus(userId, "owned", true);
      expect(byStatus.map((g) => g.title).sort()).toEqual(["Hidden Owned", "Owned"]);
    });

    it("searchUserGames matches by title case-insensitively", async () => {
      const userId = await createUser();
      await storage.addGame({ title: "The Witcher 3", status: "wanted", userId, hidden: false });
      await storage.addGame({ title: "Portal 2", status: "wanted", userId, hidden: false });

      const results = await storage.searchUserGames(userId, "witcher");
      expect(results.map((g) => g.title)).toEqual(["The Witcher 3"]);
    });

    it("getAllGames returns games across users", async () => {
      const userA = await createUser();
      const userB = await createUser();
      await storage.addGame({ title: "Game A", status: "wanted", userId: userA, hidden: false });
      await storage.addGame({ title: "Game B", status: "wanted", userId: userB, hidden: false });

      const all = await storage.getAllGames();
      expect(all.length).toBeGreaterThanOrEqual(2);
    });

    it("updateGamesBatch applies multiple updates transactionally", async () => {
      const userId = await createUser();
      const g1 = await storage.addGame({ title: "G1", status: "wanted", userId, hidden: false });
      const g2 = await storage.addGame({ title: "G2", status: "wanted", userId, hidden: false });

      await storage.updateGamesBatch([
        { id: g1.id, data: { title: "G1 Updated" } },
        { id: g2.id, data: { title: "G2 Updated" } },
      ]);

      expect((await storage.getGame(g1.id))?.title).toBe("G1 Updated");
      expect((await storage.getGame(g2.id))?.title).toBe("G2 Updated");
    });

    it("assignOrphanGamesToUser assigns games with a null userId", async () => {
      const userId = await createUser();
      await storage.addGame({ title: "Orphan", status: "wanted", userId: null, hidden: false });

      const assignedCount = await storage.assignOrphanGamesToUser(userId);
      expect(assignedCount).toBe(1);

      const userGames = await storage.getUserGames(userId, true);
      expect(userGames.map((g) => g.title)).toContain("Orphan");
    });

    it("getWantedGamesGroupedByUser groups wanted, non-hidden games by user", async () => {
      const userA = await createUser();
      const userB = await createUser();
      await storage.addGame({ title: "Wanted A", status: "wanted", userId: userA, hidden: false });
      await storage.addGame({ title: "Wanted B", status: "wanted", userId: userB, hidden: false });
      await storage.addGame({
        title: "Hidden Wanted",
        status: "wanted",
        userId: userA,
        hidden: true,
      });
      await storage.addGame({ title: "Owned A", status: "owned", userId: userA, hidden: false });

      const grouped = await storage.getWantedGamesGroupedByUser();
      expect(grouped.get(userA)?.map((g) => g.title)).toEqual(["Wanted A"]);
      expect(grouped.get(userB)?.map((g) => g.title)).toEqual(["Wanted B"]);
    });
  });

  describe("GameDownload: unlinked reviews and relinking", () => {
    async function setup() {
      const userId = await createUser();
      const game = await storage.addGame({
        title: "Original Game",
        igdbId: 6000,
        status: "wanted",
        hidden: false,
        userId,
      } as InsertGame);
      const downloader = await storage.addDownloader({
        name: "qBit",
        type: "qbittorrent",
        url: "http://localhost:8080",
        apiKey: "",
        enabled: true,
        priority: 1,
      } as InsertDownloader);
      return { userId, game, downloader };
    }

    it("persists the IGDB content target alongside a game download", async () => {
      const { game, downloader } = await setup();

      const download = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "content-target-hash",
        downloadTitle: "Release name does not need to match IGDB",
        status: "downloading",
        downloadType: "torrent",
        category: "update",
        igdbContentId: 4242,
      } as InsertGameDownload);

      expect((await storage.getGameDownload(download!.id))?.igdbContentId).toBe(4242);
      expect((await storage.getDownloadsByGameId(game.id))[0]?.igdbContentId).toBe(4242);
    });

    it("getUnlinkedImportReviews returns only game_link_required downloads", async () => {
      const { game, downloader } = await setup();

      const unlinked = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-unlinked",
        downloadTitle: "Orphaned-GROUP",
        status: "game_link_required",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);
      await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-reviewing",
        downloadTitle: "Reviewing-GROUP",
        status: "manual_review_required",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      const results = await storage.getUnlinkedImportReviews();
      expect(results.map((d) => d.id)).toEqual([unlinked?.id]);
    });

    it("getQuarantinedDownloads returns only quarantined downloads owned by the given user", async () => {
      const { userId, game, downloader } = await setup();

      const quarantined = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-quarantined",
        downloadTitle: "Flagged-GROUP",
        status: "downloading",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);
      await storage.updateGameDownloadStatus(quarantined!.id, "quarantined", "flagged by scan");

      await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-clean",
        downloadTitle: "Clean-GROUP",
        status: "completed",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      // A second user's own quarantined download — proves the userId filter
      // is actually applied, not just that a status filter happens to work.
      const otherUserId = await createUser();
      const otherGame = await storage.addGame({
        title: "Other User's Game",
        igdbId: 6002,
        status: "wanted",
        hidden: false,
        userId: otherUserId,
      } as InsertGame);
      const otherQuarantined = await storage.addGameDownload({
        gameId: otherGame.id,
        downloaderId: downloader.id,
        downloadHash: "hash-other-quarantined",
        downloadTitle: "OtherFlagged-GROUP",
        status: "downloading",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);
      await storage.updateGameDownloadStatus(otherQuarantined!.id, "quarantined");

      const results = await storage.getQuarantinedDownloads(userId);
      expect(results.map((d) => d.id)).toEqual([quarantined?.id]);
      expect(results[0].errorMessage).toBe("flagged by scan");

      const otherResults = await storage.getQuarantinedDownloads(otherUserId);
      expect(otherResults.map((d) => d.id)).toEqual([otherQuarantined?.id]);
    });

    it("relinkGameDownload reattaches the game and returns to manual_review_required", async () => {
      const { userId, game, downloader } = await setup();
      const correctGame = await storage.addGame({
        title: "Correct Game",
        igdbId: 6001,
        status: "wanted",
        hidden: false,
        userId,
      } as InsertGame);

      const download = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-relink",
        downloadTitle: "NeedsLink-GROUP",
        status: "game_link_required",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      const updated = await storage.relinkGameDownload(download!.id, correctGame.id);
      expect(updated?.gameId).toBe(correctGame.id);
      expect(updated?.status).toBe("manual_review_required");
      expect(await storage.getUnlinkedImportReviews()).toHaveLength(0);
    });

    it("relinkGameDownload is a no-op once already relinked (race-safe)", async () => {
      const { userId, game, downloader } = await setup();
      const firstGame = await storage.addGame({
        title: "First Winner",
        igdbId: 6002,
        status: "wanted",
        hidden: false,
        userId,
      } as InsertGame);
      const secondGame = await storage.addGame({
        title: "Second Attempt",
        igdbId: 6003,
        status: "wanted",
        hidden: false,
        userId,
      } as InsertGame);

      const download = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-race",
        downloadTitle: "Race-GROUP",
        status: "game_link_required",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      await storage.relinkGameDownload(download!.id, firstGame.id);
      const second = await storage.relinkGameDownload(download!.id, secondGame.id);

      expect(second).toBeUndefined();
      const current = await storage.getGameDownload(download!.id);
      expect(current?.gameId).toBe(firstGame.id);
    });

    it("completeUnlinkedGameDownload dismisses a game_link_required download as completed", async () => {
      const { game, downloader } = await setup();

      const download = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-skip",
        downloadTitle: "Skip-GROUP",
        status: "game_link_required",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      const updated = await storage.completeUnlinkedGameDownload(download!.id);
      expect(updated?.status).toBe("completed");
      expect(updated?.completedAt).not.toBeNull();
      expect(await storage.getUnlinkedImportReviews()).toHaveLength(0);
    });

    it("completeUnlinkedGameDownload is a no-op once already relinked (race-safe)", async () => {
      const { userId, game, downloader } = await setup();
      const correctGame = await storage.addGame({
        title: "Relinked First",
        igdbId: 6004,
        status: "wanted",
        hidden: false,
        userId,
      } as InsertGame);

      const download = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-skip-race",
        downloadTitle: "SkipRace-GROUP",
        status: "game_link_required",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      // Simulates a concurrent POST /:id/link winning the race first.
      await storage.relinkGameDownload(download!.id, correctGame.id);

      const result = await storage.completeUnlinkedGameDownload(download!.id);
      expect(result).toBeUndefined();

      // The relink must survive untouched — not clobbered back to "completed".
      const current = await storage.getGameDownload(download!.id);
      expect(current?.status).toBe("manual_review_required");
      expect(current?.gameId).toBe(correctGame.id);
    });
  });

  describe("GameDownload: updateGameDownloadHash (async qBittorrent resolution)", () => {
    async function setup() {
      const userId = await createUser();
      const game = await storage.addGame({
        title: "Async Game",
        igdbId: 7000,
        status: "wanted",
        hidden: false,
        userId,
      } as InsertGame);
      const downloader = await storage.addDownloader({
        name: "qBit",
        type: "qbittorrent",
        url: "http://localhost:8080",
        apiKey: "",
        enabled: true,
        priority: 1,
      } as InsertDownloader);
      return { userId, game, downloader };
    }

    async function addRow(opts: {
      gameId: string;
      downloaderId: string;
      hash: string;
      title?: string;
      downloadType?: "torrent" | "usenet";
      category?: string;
      igdbContentId?: number;
    }) {
      return await storage.addGameDownload({
        gameId: opts.gameId,
        downloaderId: opts.downloaderId,
        downloadHash: opts.hash,
        downloadTitle: opts.title ?? "Async Game",
        status: "downloading",
        downloadType: opts.downloadType ?? "torrent",
        fileSize: null,
        category: opts.category,
        igdbContentId: opts.igdbContentId,
      } as InsertGameDownload);
    }

    // Asserts the tag row folds into the surviving real-hash row and returns
    // that row, so each merge test only has to assert its own identity.
    async function expectMergedTagRow(tagId: string, resolvedHash: string, gameId: string) {
      await expect(storage.updateGameDownloadHash(tagId, resolvedHash)).resolves.toBe("merged");
      expect(await storage.getGameDownload(tagId)).toBeUndefined();
      const rows = await storage.getDownloadsByGameId(gameId);
      expect(rows).toHaveLength(1);
      return rows[0];
    }

    it("updates the hash when the record has a correlation tag (questarr-add-*)", async () => {
      const { game, downloader } = await setup();

      const download = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "questarr-add-abc123",
        downloadTitle: "Async Game",
        status: "downloading",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      // Resolve the tag to the real hash.
      await expect(storage.updateGameDownloadHash(download!.id, "realhash456")).resolves.toBe(
        "updated"
      );

      const updated = await storage.getGameDownload(download!.id);
      expect(updated?.downloadHash).toBe("realhash456");
    });

    it("does NOT update the hash when the record already has a real hash", async () => {
      const { game, downloader } = await setup();

      const download = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "already_real_hash",
        downloadTitle: "Sync Game",
        status: "downloading",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      // Attempt to update — should be a no-op because hash doesn't start with questarr-add-.
      await expect(storage.updateGameDownloadHash(download!.id, "should_not_apply")).resolves.toBe(
        "noop"
      );

      const current = await storage.getGameDownload(download!.id);
      expect(current?.downloadHash).toBe("already_real_hash");
    });

    it("is a no-op when the download record does not exist", async () => {
      // Should not throw.
      await expect(storage.updateGameDownloadHash("nonexistent-id", "anyhash")).resolves.toBe(
        "noop"
      );
    });

    it("merges the stale tag row when the real-hash row already exists (claim race)", async () => {
      const { game, downloader } = await setup();

      // POST /api/downloads created this row with the correlation tag.
      const tagDownload = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "questarr-add-collide-xyz",
        downloadTitle: "Async Game",
        status: "downloading",
        downloadType: "torrent",
        fileSize: null,
        category: "update",
        igdbContentId: 4242,
      } as InsertGameDownload);

      // The torrent appeared under its real hash before cron resolved the tag,
      // and /api/downloads/claim tracked it — same (downloaderId, hash) pair
      // the tag row is about to resolve to. The unique index on
      // (downloaderId, downloadHash) forbids both rows converging.
      const realDownload = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "realhash-collide-xyz",
        downloadTitle: "Async Game",
        status: "downloading",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      // Must not throw a UNIQUE-constraint violation, and must report the
      // merge so cron stops processing the deleted row.
      await expect(
        storage.updateGameDownloadHash(tagDownload!.id, "realhash-collide-xyz")
      ).resolves.toBe("merged");

      // Stale tag row is gone; the real-hash row survives exactly once.
      expect(await storage.getGameDownload(tagDownload!.id)).toBeUndefined();
      const surviving = await storage.getGameDownload(realDownload!.id);
      expect(surviving?.downloadHash).toBe("realhash-collide-xyz");
      expect(surviving?.category).toBe("update");
      expect(surviving?.igdbContentId).toBe(4242);
      const keys = await storage.getTrackedDownloadKeys();
      expect(keys.has(`${downloader.id}:realhash-collide-xyz`)).toBe(true);
      expect(keys.has(`${downloader.id}:questarr-add-collide-xyz`)).toBe(false);
    });

    it("keeps a targeted tag row for manual review when the real hash belongs to another game", async () => {
      const { userId, game, downloader } = await setup();
      const otherGame = await storage.addGame({
        title: "Different Game",
        igdbId: 7001,
        status: "wanted",
        hidden: false,
        userId,
      } as InsertGame);
      const tagDownload = await addRow({
        gameId: game.id,
        downloaderId: downloader.id,
        hash: "questarr-add-conflicting-game",
        category: "update",
        igdbContentId: 4242,
      });
      const realDownload = await addRow({
        gameId: otherGame.id,
        downloaderId: downloader.id,
        hash: "realhash-conflicting-game",
      });

      await expect(
        storage.updateGameDownloadHash(tagDownload!.id, "realhash-conflicting-game")
      ).resolves.toBe("conflict");

      const retainedTarget = await storage.getGameDownload(tagDownload!.id);
      expect(retainedTarget).toMatchObject({
        gameId: game.id,
        downloadHash: "questarr-add-conflicting-game",
        category: "update",
        igdbContentId: 4242,
      });
      expect(await storage.getGameDownload(realDownload!.id)).toMatchObject({
        gameId: otherGame.id,
        igdbContentId: null,
      });
    });

    it("keeps a targeted tag row for manual review when the real hash has another IGDB target", async () => {
      const { game, downloader } = await setup();
      const tagDownload = await addRow({
        gameId: game.id,
        downloaderId: downloader.id,
        hash: "questarr-add-conflicting-content",
        category: "update",
        igdbContentId: 4242,
      });
      const realDownload = await addRow({
        gameId: game.id,
        downloaderId: downloader.id,
        hash: "realhash-conflicting-content",
        category: "update",
        igdbContentId: 4343,
      });

      await expect(
        storage.updateGameDownloadHash(tagDownload!.id, "realhash-conflicting-content")
      ).resolves.toBe("conflict");
      expect(await storage.getGameDownload(tagDownload!.id)).toMatchObject({
        igdbContentId: 4242,
        downloadHash: "questarr-add-conflicting-content",
      });
      expect(await storage.getGameDownload(realDownload!.id)).toMatchObject({
        igdbContentId: 4343,
        downloadHash: "realhash-conflicting-content",
      });
    });

    it("merges the tag row into a real-hash row stored with different casing", async () => {
      const { game, downloader } = await setup();

      // /api/downloads stored this torrent under the uppercase form of its
      // hex infohash, while cron resolves the tag to the lowercase form.
      const realDownload = await addRow({
        gameId: game.id,
        downloaderId: downloader.id,
        hash: "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
        title: "Casing Game",
      });
      const tagDownload = await addRow({
        gameId: game.id,
        downloaderId: downloader.id,
        hash: "questarr-add-casing",
        title: "Casing Game",
      });

      const surviving = await expectMergedTagRow(
        tagDownload!.id,
        "abcdef0123456789abcdef0123456789abcdef01",
        game.id
      );
      expect(surviving.downloadHash).toBe("abcdef0123456789abcdef0123456789abcdef01");
      expect(realDownload).toBeDefined();
    });

    // Same insert path, two hash shapes: a hex torrent hash is canonicalized,
    // a SABnzbd nzo_id is an opaque case-sensitive string that must survive
    // verbatim or getDownloadStatus's exact match breaks.
    it.each([
      [
        "torrent",
        "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
        "abcdef0123456789abcdef0123456789abcdef01",
      ],
      ["usenet", "SABnzbd_NZO_AbC123", "SABnzbd_NZO_AbC123"],
    ] as const)("stores a %s hash as %s on insert", async (downloadType, hash, expected) => {
      const { game, downloader } = await setup();

      const download = await addRow({
        gameId: game.id,
        downloaderId: downloader.id,
        hash,
        title: "Insert Game",
        downloadType,
      });

      expect(download?.downloadHash).toBe(expected);
    });

    it("merges into a real-hash row that predates normalization (legacy uppercase)", async () => {
      const { game, downloader } = await setup();

      // Rows written before the normalization fix can hold the uppercase form
      // of the hex infohash. addGameDownload now normalizes, so the legacy row
      // is inserted directly to reproduce the pre-fix stored state.
      const legacyRealId = randomUUID();
      await db.insert(gameDownloads).values({
        id: legacyRealId,
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "FEDCBA9876543210FEDCBA9876543210FEDCBA98",
        downloadTitle: "Legacy Game",
        status: "downloading",
        downloadType: "torrent",
        fileSize: null,
        addedAt: new Date(),
        completedAt: null,
      });

      const tagDownload = await addRow({
        gameId: game.id,
        downloaderId: downloader.id,
        hash: "questarr-add-legacy",
        title: "Legacy Game",
      });

      const surviving = await expectMergedTagRow(
        tagDownload!.id,
        "fedcba9876543210fedcba9876543210fedcba98",
        game.id
      );
      expect(surviving.id).toBe(legacyRealId);
    });
  });

  describe("GameDownload: getDownloadingGameDownloads", () => {
    it("excludes terminal failed rows so cron does not re-poll them", async () => {
      const userId = await createUser();
      const game = await storage.addGame({
        title: "Terminal Game",
        igdbId: 8000,
        status: "wanted",
        hidden: false,
        userId,
      } as InsertGame);
      const downloader = await storage.addDownloader({
        name: "qBit",
        type: "qbittorrent",
        url: "http://localhost:8080",
        apiKey: "",
        enabled: true,
        priority: 1,
      } as InsertDownloader);

      const active = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-active",
        downloadTitle: "Active-GROUP",
        status: "downloading",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);
      // An async tag row whose retries were exhausted. Terminal, so the query
      // must drop it rather than surfacing it to cron again every cycle.
      const failed = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "questarr-add-exhausted",
        downloadTitle: "Exhausted-GROUP",
        status: "failed",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      // A download cancelled through the integration API was already removed from the client.
      const cancelled = await storage.addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "hash-cancelled",
        downloadTitle: "Cancelled-GROUP",
        status: "cancelled",
        downloadType: "torrent",
        fileSize: null,
      } as InsertGameDownload);

      const ids = (await storage.getDownloadingGameDownloads()).map((d) => d.id);
      expect(ids).toContain(active!.id);
      expect(ids).not.toContain(failed!.id);
      expect(ids).not.toContain(cancelled!.id);
    });
  });

  describe("GameDownload: getRecentFailedUsenetDownloads", () => {
    it("returns only recent failed usenet rows with a real client id", async () => {
      const userId = await createUser();
      const game = await storage.addGame({
        title: "Failed Usenet Game",
        igdbId: 8100,
        status: "wanted",
        hidden: false,
        userId,
      } as InsertGame);
      const downloader = await storage.addDownloader({
        name: "NZBGet",
        type: "nzbget",
        url: "http://localhost:6789",
        apiKey: "",
        enabled: true,
        priority: 1,
      } as InsertDownloader);
      const add = (hash: string, status: string, downloadType: string, addedAt?: Date) =>
        storage.addGameDownload({
          gameId: game.id,
          downloaderId: downloader.id,
          downloadHash: hash,
          downloadTitle: hash,
          status,
          downloadType,
          fileSize: null,
          ...(addedAt ? { addedAt } : {}),
        } as InsertGameDownload);

      const wanted = await add("100", "failed", "usenet");
      await add("101", "downloading", "usenet");
      await add("102", "failed", "torrent");
      await add("questarr-add-abc", "failed", "usenet");
      await add("103", "failed", "usenet", new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));

      const rows = await storage.getRecentFailedUsenetDownloads(
        new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
      );
      expect(rows.map((r) => r.id)).toEqual([wanted!.id]);
    });
  });

  describe("Import task history", () => {
    it("creates a task, starts it, updates it, and adds items", async () => {
      const userId = await createUser();
      const task = await storage.createImportTask({
        userId,
        taskType: "manual_scan",
        triggeredBy: "manual",
      });
      expect(task.status).toBe("pending");

      await storage.startImportTask(task.id);
      const started = await storage.getImportTask(task.id);
      expect(started?.status).toBe("in_progress");
      expect(started?.startedAt).toBeTruthy();

      await storage.updateImportTask(task.id, { status: "completed" });
      const completed = await storage.getImportTask(task.id);
      expect(completed?.status).toBe("completed");

      const item = await storage.addImportTaskItem({
        taskId: task.id,
        itemName: "Game One",
        result: "imported",
        gameId: null,
        gameTitle: "Game One",
        errorMessage: null,
      });
      expect(item.id).toBeDefined();

      const items = await storage.getImportTaskItems(task.id);
      expect(items.map((i) => i.itemName)).toEqual(["Game One"]);
    });

    it("addImportTaskItemsBatch inserts multiple items and returns [] for an empty batch", async () => {
      const userId = await createUser();
      const task = await storage.createImportTask({
        userId,
        taskType: "manual_scan",
        triggeredBy: "system",
      });

      const empty = await storage.addImportTaskItemsBatch([]);
      expect(empty).toEqual([]);

      const inserted = await storage.addImportTaskItemsBatch([
        {
          taskId: task.id,
          itemName: "Item A",
          result: "imported",
          gameId: null,
          gameTitle: null,
          errorMessage: null,
        },
        {
          taskId: task.id,
          itemName: "Item B",
          result: "failed",
          gameId: null,
          gameTitle: null,
          errorMessage: "boom",
        },
      ]);
      expect(inserted).toHaveLength(2);

      const items = await storage.getImportTaskItems(task.id);
      expect(items.map((i) => i.itemName).sort()).toEqual(["Item A", "Item B"]);
    });

    it("getImportTasks lists tasks scoped to a user with limit/offset", async () => {
      const userId = await createUser();
      await storage.createImportTask({ userId, taskType: "manual_scan", triggeredBy: "manual" });
      await storage.createImportTask({ userId, taskType: "manual_scan", triggeredBy: "manual" });

      const tasks = await storage.getImportTasks(userId, 1, 0);
      expect(tasks).toHaveLength(1);
    });

    it("getImportTask returns undefined for a missing id", async () => {
      expect(await storage.getImportTask(randomUUID())).toBeUndefined();
    });

    it("deleteImportTasksOlderThan removes only completed tasks past the cutoff", async () => {
      const userId = await createUser();
      const oldTask = await storage.createImportTask({
        userId,
        taskType: "manual_scan",
        triggeredBy: "manual",
      });
      await storage.updateImportTask(oldTask.id, { status: "completed" });

      const inProgressTask = await storage.createImportTask({
        userId,
        taskType: "manual_scan",
        triggeredBy: "manual",
      });
      await storage.startImportTask(inProgressTask.id);

      const deletedCount = await storage.deleteImportTasksOlderThan(Date.now() + 1000 * 60 * 60);
      expect(deletedCount).toBe(1);

      expect(await storage.getImportTask(oldTask.id)).toBeUndefined();
      expect(await storage.getImportTask(inProgressTask.id)).toBeDefined();
    });
  });
});
