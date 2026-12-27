import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { activeTestDialects, setupTestDb, type TestDb } from "./helpers/db-harness.js";

/**
 * DatabaseStorage against real databases (better-sqlite3 and PGlite), no mocks.
 *
 * Covers the storage areas that only had mock-based coverage: notifications, tags, planned
 * sessions and their reminder bookkeeping, RSS feeds and items, release blocklist, xREL
 * markers, AI auto-download holds and game files. Each expectation is dialect-independent, so
 * a difference between backends shows up as a failure of one run.
 */
describe.each(activeTestDialects())("DatabaseStorage on real %s", (dialect) => {
  let ctx: TestDb;
  const storage = () => ctx.storage;
  let userId: string;
  let otherUserId: string;
  let seq = 0;

  beforeAll(async () => {
    ctx = await setupTestDb(dialect);
  }, 60_000);

  // Fresh users per test: every user-scoped list assertion starts from empty, whatever the
  // execution order.
  beforeEach(async () => {
    seq += 1;
    userId = (await storage().createUser({ username: `alice-${seq}`, passwordHash: "h" })).id;
    otherUserId = (await storage().createUser({ username: `bob-${seq}`, passwordHash: "h" })).id;
  });

  afterAll(async () => {
    await ctx?.teardown();
  });

  async function newGame(owner = userId) {
    seq += 1;
    return storage().addGame({
      userId: owner,
      title: `Game ${seq}`,
      status: "wanted",
    } as Parameters<ReturnType<typeof storage>["addGame"]>[0]);
  }

  describe("notifications", () => {
    it("counts, lists, marks read and deletes per user", async () => {
      const [a, b] = await storage().addNotificationsBatch([
        { userId, type: "info", title: "A", message: "a" },
        { userId, type: "info", title: "B", message: "b" },
      ]);
      await storage().addNotification({
        userId: otherUserId,
        type: "info",
        title: "X",
        message: "x",
      });
      expect(await storage().addNotificationsBatch([])).toEqual([]);

      expect(await storage().getUnreadNotificationsCount(userId)).toBe(2);
      expect(typeof (await storage().getUnreadNotificationsCount(userId))).toBe("number");
      expect(await storage().getNotifications(userId, 1)).toHaveLength(1);

      const read = await storage().markNotificationAsRead(a!.id, userId);
      expect(read?.read).toBe(true);
      // Another user cannot mark it.
      expect(await storage().markNotificationAsRead(b!.id, otherUserId)).toBeUndefined();
      expect(await storage().getUnreadNotificationsCount(userId)).toBe(1);

      await storage().markAllNotificationsAsRead(userId);
      expect(await storage().getUnreadNotificationsCount(userId)).toBe(0);
      expect(await storage().getUnreadNotificationsCount(otherUserId)).toBe(1);

      await storage().deleteReadNotifications(userId);
      expect(await storage().getNotifications(userId)).toEqual([]);
      expect(await storage().getNotifications(otherUserId)).toHaveLength(1);
    });
  });

  describe("tags", () => {
    it("creates, updates, attaches to games and cascades on delete", async () => {
      const game = await newGame();
      const t1 = await storage().createTag({ userId, name: "Zeta", color: "#fff" });
      const t2 = await storage().createTag({ userId, name: "Alpha", color: null });
      expect((await storage().getTags(userId)).map((t) => t.name)).toEqual(["Alpha", "Zeta"]);
      expect(await storage().getTag(t1.id, otherUserId)).toBeUndefined();

      const renamed = await storage().updateTag(t1.id, userId, { name: "Omega" });
      expect(renamed?.name).toBe("Omega");
      expect(await storage().updateTag(t1.id, otherUserId, { name: "Nope" })).toBeUndefined();

      await storage().addTagToGame({ gameId: game.id, tagId: t1.id });
      await storage().addTagToGame({ gameId: game.id, tagId: t2.id });
      expect(await storage().getGameTags(game.id)).toHaveLength(2);
      expect(await storage().getGamesByTag(t1.id, userId)).toEqual([game.id]);
      expect(await storage().getGamesByTag(t1.id, otherUserId)).toEqual([]);
      expect((await storage().getTagsByIds([t1.id, t2.id])).length).toBe(2);
      expect((await storage().getGamesByIds([game.id])).map((g) => g.id)).toEqual([game.id]);

      expect(await storage().removeTagFromGame(game.id, t2.id)).toBe(true);
      expect(await storage().removeTagFromGame(game.id, t2.id)).toBe(false);

      // Deleting by a non-owner leaves the tag and its links alone.
      expect(await storage().deleteTag(t1.id, otherUserId)).toBe(false);
      expect(await storage().getGameTags(game.id)).toHaveLength(1);
      expect(await storage().deleteTag(t1.id, userId)).toBe(true);
      expect(await storage().getGameTags(game.id)).toEqual([]);
    });
  });

  describe("planned sessions", () => {
    const at = (offsetMin: number) => new Date(Date.UTC(2030, 0, 1, 12, 0) + offsetMin * 60_000);

    it("refuses a game owned by someone else and filters by range", async () => {
      const mine = await newGame();
      const theirs = await newGame(otherUserId);
      expect(
        await storage().createPlannedSession({
          userId,
          gameId: theirs.id,
          startsAt: at(0),
          durationMinutes: 60,
          invitees: [],
        })
      ).toBeUndefined();

      const s1 = await storage().createPlannedSession({
        userId,
        gameId: mine.id,
        startsAt: at(0),
        durationMinutes: 60,
        invitees: ["x@example.com"],
      });
      const s2 = await storage().createPlannedSession({
        userId,
        gameId: mine.id,
        startsAt: at(24 * 60),
        durationMinutes: 60,
        invitees: [],
      });
      expect(s1?.invitees).toEqual(["x@example.com"]);
      const all = await storage().getPlannedSessions(userId, { from: at(-60), to: at(48 * 60) });
      expect(all.map((s) => s.id)).toEqual([s1!.id, s2!.id]);
      const onlyFirst = await storage().getPlannedSessions(userId, { to: at(60) });
      expect(onlyFirst.map((s) => s.id)).toEqual([s1!.id]);
      expect(await storage().getPlannedSession(s1!.id, otherUserId)).toBeUndefined();

      expect(await storage().deletePlannedSession(s2!.id, otherUserId)).toBe(false);
      expect(await storage().deletePlannedSession(s2!.id, userId)).toBe(true);
    });

    it("re-arms the reminder only when the time or lead time changes", async () => {
      const game = await newGame();
      const created = await storage().createPlannedSession({
        userId,
        gameId: game.id,
        startsAt: at(0),
        durationMinutes: 60,
        invitees: [],
        reminderMinutes: 30,
      });
      const id = created!.id;
      const now = at(-20); // 20 minutes before start, inside the 30 minute window
      expect((await storage().getDueSessionReminders(now)).map((s) => s.id)).toContain(id);
      // Outside the window, and after the start, nothing is due.
      expect((await storage().getDueSessionReminders(at(-60))).map((s) => s.id)).not.toContain(id);
      expect((await storage().getDueSessionReminders(at(5))).map((s) => s.id)).not.toContain(id);

      const sentAt = at(-19);
      const expected = { startsAt: created!.startsAt, reminderMinutes: 30 };
      expect(await storage().markSessionReminderSent(id, sentAt, expected)).toBe(true);
      // A second mark does not overwrite the first.
      expect(await storage().markSessionReminderSent(id, at(-18), expected)).toBe(false);
      expect((await storage().getDueSessionReminders(now)).map((s) => s.id)).not.toContain(id);

      // Editing notes must not re-arm it.
      const edited = await storage().updatePlannedSession(id, userId, { notes: "bring snacks" });
      expect(edited?.notes).toBe("bring snacks");
      expect(edited?.reminderSentAt?.getTime()).toBe(sentAt.getTime());

      // Changing the lead time does.
      const rearmed = await storage().updatePlannedSession(id, userId, { reminderMinutes: 45 });
      expect(rearmed?.reminderSentAt).toBeNull();

      // Moving the start time re-arms it too.
      const sentAgain = { startsAt: rearmed!.startsAt, reminderMinutes: 45 };
      expect(await storage().markSessionReminderSent(id, at(-17), sentAgain)).toBe(true);
      const moved = await storage().updatePlannedSession(id, userId, { startsAt: at(60) });
      expect(moved?.reminderSentAt).toBeNull();
      expect(moved?.startsAt.getTime()).toBe(at(60).getTime());

      // A stale snapshot cannot mark the reminder sent.
      expect(await storage().markSessionReminderSent(id, sentAt, expected)).toBe(false);
      const fresh = { startsAt: moved!.startsAt, reminderMinutes: 45 };
      expect(await storage().markSessionReminderSent(id, sentAt, fresh)).toBe(true);
      await storage().releaseSessionReminder(id, sentAt);
      expect((await storage().getPlannedSession(id, userId))?.reminderSentAt).toBeNull();

      expect(await storage().updatePlannedSession(id, otherUserId, { notes: "x" })).toBeUndefined();
    });
  });

  describe("RSS feeds and items", () => {
    it("round-trips feeds and items and removes items with their feed", async () => {
      const feed = await storage().addRssFeed({
        name: "Feed",
        url: "https://real-db.example/feed",
        type: "custom",
        enabled: true,
      });
      expect((await storage().getAllRssFeeds()).map((f) => f.id)).toContain(feed.id);
      expect((await storage().getRssFeed(feed.id))?.name).toBe("Feed");
      const updated = await storage().updateRssFeed(feed.id, { name: "Renamed", enabled: false });
      expect(updated).toMatchObject({ name: "Renamed", enabled: false });
      expect(await storage().updateRssFeed("missing", { name: "x" })).toBeUndefined();

      await storage().addRssFeedItem({
        feedId: feed.id,
        guid: "real-db-1",
        title: "One",
        link: "https://real-db.example/1",
      });
      await storage().addRssFeedItem({
        feedId: feed.id,
        guid: "real-db-2",
        title: "Two",
        link: "https://real-db.example/2",
      });
      expect(await storage().getRssFeedItems(feed.id)).toHaveLength(2);
      expect((await storage().getRssFeedItemByGuid("real-db-2"))?.title).toBe("Two");
      expect(await storage().getRssFeedItemByGuid("nope")).toBeUndefined();
      expect((await storage().getAllRssFeedItems(1)).length).toBe(1);

      expect(await storage().removeRssFeed(feed.id)).toBe(true);
      expect(await storage().removeRssFeed(feed.id)).toBe(false);
      expect(await storage().getRssFeedItems(feed.id)).toEqual([]);
    });
  });

  describe("release blocklist", () => {
    it("is idempotent per game and title, scoped to the owner, and logs an event", async () => {
      const game = await newGame();
      const other = await newGame(otherUserId);
      const first = await storage().addReleaseBlacklist({
        gameId: game.id,
        releaseTitle: "Bad.Release-GRP",
        indexerName: "idx",
      });
      const again = await storage().addReleaseBlacklist({
        gameId: game.id,
        releaseTitle: "Bad.Release-GRP",
      });
      expect(again.id).toBe(first.id);
      await storage().addReleaseBlacklist({ gameId: other.id, releaseTitle: "Theirs" });

      const events = await storage().getDownloadEvents(userId, { eventType: "blocklisted" });
      // One event for the first add; the idempotent repeat records none.
      expect(events.events.map((e) => e.releaseTitle)).toEqual(["Bad.Release-GRP"]);
      expect(events.events[0]?.gameId).toBe(game.id);

      expect(await storage().getReleaseBlacklist(game.id)).toHaveLength(1);
      expect([...(await storage().getReleaseBlacklistSet(game.id))]).toEqual(["Bad.Release-GRP"]);
      const all = await storage().getAllReleaseBlacklists(userId);
      expect(all.map((e) => e.releaseTitle)).toEqual(["Bad.Release-GRP"]);
      expect(all[0]?.gameTitle).toBe(game.title);

      expect(await storage().removeReleaseBlacklist(first.id, other.id)).toBe(false);
      expect(await storage().removeReleaseBlacklist(first.id, game.id)).toBe(true);
      await storage().addReleaseBlacklist({ gameId: game.id, releaseTitle: "Second" });
      expect(await storage().removeAllReleaseBlacklists(userId)).toBe(1);
      expect(await storage().getAllReleaseBlacklists(otherUserId)).toHaveLength(1);
    });
  });

  describe("xREL markers", () => {
    it("remembers notified releases per game", async () => {
      const game = await newGame();
      expect(await storage().hasXrelNotifiedRelease(game.id, "r1")).toBe(false);
      await storage().addXrelNotifiedRelease({ gameId: game.id, xrelReleaseId: "r1" });
      await storage().addXrelNotifiedRelease({ gameId: game.id, xrelReleaseId: "r2" });
      expect(await storage().hasXrelNotifiedRelease(game.id, "r1")).toBe(true);
      expect(await storage().hasXrelNotifiedRelease(game.id, "r3")).toBe(false);
      const ids = await storage().getGameIdsWithXrelReleases();
      // Distinct: two markers for the same game yield one id.
      expect(ids.filter((id) => id === game.id)).toHaveLength(1);
    });
  });

  describe("AI auto-download holds", () => {
    it("holds once, lets a second record be a no-op, and clears", async () => {
      const game = await newGame();
      expect(await storage().hasAiAutoDownloadHold(game.id, "Rel")).toBe(false);
      expect(
        await storage().recordAiAutoDownloadHold({
          gameId: game.id,
          releaseTitle: "Rel",
          reason: "uncertain",
        })
      ).toBe(true);
      expect(
        await storage().recordAiAutoDownloadHold({
          gameId: game.id,
          releaseTitle: "Rel",
          reason: "again",
        })
      ).toBe(false);
      expect(await storage().hasAiAutoDownloadHold(game.id, "Rel")).toBe(true);
      await storage().clearAiAutoDownloadHold(game.id, "Rel");
      expect(await storage().hasAiAutoDownloadHold(game.id, "Rel")).toBe(false);
    });
  });

  describe("game files", () => {
    it("adds, recategorises, moves and removes files", async () => {
      const game = await newGame();
      const one = await storage().addGameFile({
        gameId: game.id,
        originalName: "a.bin",
        storedName: "a.bin",
        category: "main",
        filePath: "/lib/a.bin",
        fileSize: 5_000_000_000, // above 32-bit: must survive both drivers
      });
      expect(one.fileSize).toBe(5_000_000_000);
      expect(await storage().addGameFilesBatch([])).toEqual([]);
      const batch = await storage().addGameFilesBatch([
        {
          gameId: game.id,
          originalName: "b.bin",
          storedName: "b.bin",
          category: "dlc",
          filePath: "/lib/b.bin",
        },
      ]);
      expect(await storage().getGameFiles(game.id)).toHaveLength(2);
      expect((await storage().getGameFile(one.id))?.filePath).toBe("/lib/a.bin");
      expect((await storage().getAllGameFiles()).length).toBeGreaterThanOrEqual(2);
      expect(await storage().getGameFilesByDownload("00000000-none")).toEqual([]);

      const recat = await storage().updateGameFileCategory(batch[0]!.id, "extra");
      expect(recat).toMatchObject({ category: "extra", categoryOverridden: true });
      const moved = await storage().updateGameFilePath(one.id, "/lib/moved/a.bin");
      expect(moved?.filePath).toBe("/lib/moved/a.bin");
      expect(await storage().updateGameFilePath("missing", "/x")).toBeUndefined();

      expect(await storage().removeGameFile(one.id)).toBe(true);
      expect(await storage().removeGameFile(one.id)).toBe(false);
      expect(await storage().removeGameFilesByGameId(game.id)).toBe(1);
    });
  });

  describe("release scoring", () => {
    it("upserts the release profile and keeps custom formats ordered per user", async () => {
      expect(await storage().getReleaseProfile(userId)).toBeUndefined();
      const input = {
        minScore: 5,
        protocolPreference: "torrent" as const,
        requiredTerms: ["goty"],
        ignoredTerms: [],
        minSeeders: 2,
        maxSizeBytes: 8_000_000_000, // above 32-bit
        builtInOverrides: {},
        formatScores: { a: 10 },
      };
      const saved = await storage().saveReleaseProfile(userId, input);
      expect(saved).toMatchObject({
        minScore: 5,
        requiredTerms: ["goty"],
        maxSizeBytes: 8_000_000_000,
      });
      const resaved = await storage().saveReleaseProfile(userId, { ...input, minScore: 9 });
      expect(resaved.id).toBe(saved.id);
      expect((await storage().getReleaseProfile(userId))?.minScore).toBe(9);

      const spec = { field: "title" as const, mode: "contains" as const, value: "repack" };
      const f1 = await storage().createCustomFormat(userId, {
        name: "First",
        specs: [spec],
        score: -5,
        hardReject: false,
        enabled: true,
      });
      const f2 = await storage().createCustomFormat(userId, {
        name: "Second",
        specs: [spec],
        score: 3,
        hardReject: true,
        enabled: true,
      });
      expect([f1.sortOrder, f2.sortOrder]).toEqual([0, 1]);
      expect(f1.specs).toEqual([spec]);
      expect((await storage().getCustomFormats(userId)).map((f) => f.name)).toEqual([
        "First",
        "Second",
      ]);
      expect(await storage().getCustomFormats(otherUserId)).toEqual([]);

      const upd = await storage().updateCustomFormat(userId, f1.id, { score: 7, name: undefined });
      expect(upd).toMatchObject({ score: 7, name: "First" });
      expect(await storage().updateCustomFormat(otherUserId, f1.id, { score: 1 })).toBeUndefined();
      expect(await storage().deleteCustomFormat(otherUserId, f1.id)).toBe(false);
      expect(await storage().deleteCustomFormat(userId, f1.id)).toBe(true);
    });
  });

  describe("cascading deletes", () => {
    async function newDownloader() {
      seq += 1;
      return storage().addDownloader({
        name: `dl-${seq}`,
        type: "qbittorrent",
        url: "http://localhost:8080",
        username: "u",
        password: "p",
        enabled: true,
        priority: 1,
      } as Parameters<ReturnType<typeof storage>["addDownloader"]>[0]);
    }

    it("removeGame deletes every row that hangs off the game, and nothing else", async () => {
      const game = await newGame();
      const keep = await newGame();
      const downloader = await newDownloader();
      const dl = await storage().addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "AAAA1111",
        downloadTitle: "Game.Release",
      } as Parameters<ReturnType<typeof storage>["addGameDownload"]>[0]);
      await storage().addGameFile({
        gameId: game.id,
        downloadId: dl!.id,
        originalName: "f",
        storedName: "f",
        category: "main",
        filePath: "/f",
      });
      await storage().addGameFile({
        gameId: keep.id,
        originalName: "k",
        storedName: "k",
        category: "main",
        filePath: "/k",
      });
      const tag = await storage().createTag({ userId, name: `t${seq}`, color: null });
      await storage().addTagToGame({ gameId: game.id, tagId: tag.id });
      await storage().addReleaseBlacklist({ gameId: game.id, releaseTitle: "bad" });
      await storage().addXrelNotifiedRelease({ gameId: game.id, xrelReleaseId: "x1" });
      await storage().recordAiAutoDownloadHold({
        gameId: game.id,
        releaseTitle: "held",
        reason: "r",
      });
      await storage().addGameJournalEntry({
        gameId: game.id,
        userId,
        note: "note",
      } as Parameters<ReturnType<typeof storage>["addGameJournalEntry"]>[0]);
      await storage().addGamePlaySession({
        gameId: game.id,
        userId,
        startedAt: new Date(),
        source: "manual",
      });
      const collection = await storage().createCollection({
        userId,
        name: `c${seq}`,
        type: "manual",
      } as Parameters<ReturnType<typeof storage>["createCollection"]>[0]);
      await storage().addGameToCollection(collection.id, game.id);
      await storage().createPlannedSession({
        userId,
        gameId: game.id,
        startsAt: new Date(Date.UTC(2031, 0, 1)),
        durationMinutes: 30,
        invitees: [],
      });

      await storage().removeGame(game.id);

      expect(await storage().getGame(game.id)).toBeUndefined();
      expect(await storage().getGameFiles(game.id)).toEqual([]);
      expect(await storage().getGameDownload(dl!.id)).toBeUndefined();
      expect(await storage().getGameTags(game.id)).toEqual([]);
      expect(await storage().getReleaseBlacklist(game.id)).toEqual([]);
      expect(await storage().hasXrelNotifiedRelease(game.id, "x1")).toBe(false);
      expect(await storage().hasAiAutoDownloadHold(game.id, "held")).toBe(false);
      expect(
        await storage().getPlannedSessions(userId, { from: new Date(Date.UTC(2031, 0, 1)) })
      ).toEqual([]);
      expect((await storage().getCollectionLinks(userId)).some((l) => l.gameId === game.id)).toBe(
        false
      );
      // The tag, the collection and the other game are untouched.
      expect(await storage().getTag(tag.id, userId)).toBeDefined();
      expect(await storage().getCollection(collection.id, userId)).toBeDefined();
      expect(await storage().getGameFiles(keep.id)).toHaveLength(1);
    });

    it("removeDownloader deletes its downloads but keeps the game and its files", async () => {
      const game = await newGame();
      const downloader = await newDownloader();
      const dl = await storage().addGameDownload({
        gameId: game.id,
        downloaderId: downloader.id,
        downloadHash: "BBBB2222",
        downloadTitle: "Other.Release",
      } as Parameters<ReturnType<typeof storage>["addGameDownload"]>[0]);
      const file = await storage().addGameFile({
        gameId: game.id,
        downloadId: dl!.id,
        originalName: "f",
        storedName: "f",
        category: "main",
        filePath: "/f2",
      });

      await storage().removeDownloader(downloader.id);

      expect(await storage().getDownloader(downloader.id)).toBeUndefined();
      expect(await storage().getGameDownload(dl!.id)).toBeUndefined();
      expect(await storage().getGame(game.id)).toBeDefined();
      // game_files.download_id is ON DELETE SET NULL, not CASCADE.
      expect((await storage().getGameFile(file.id))?.downloadId).toBeNull();
    });

    it("deleteCollection removes its links but not the games", async () => {
      const game = await newGame();
      const collection = await storage().createCollection({
        userId,
        name: `del${seq}`,
        type: "manual",
      } as Parameters<ReturnType<typeof storage>["createCollection"]>[0]);
      expect(await storage().addGameToCollection(collection.id, game.id)).toBe(true);
      expect(await storage().addGameToCollection(collection.id, game.id)).toBe(false);
      expect(await storage().deleteCollection(collection.id, otherUserId)).toBe(false);
      expect(await storage().deleteCollection(collection.id, userId)).toBe(true);
      expect(
        (await storage().getCollectionLinks(userId)).some((l) => l.collectionId === collection.id)
      ).toBe(false);
      expect(await storage().getGame(game.id)).toBeDefined();
    });
  });

  describe("transactions and conflicts", () => {
    it("updateGamesBatch applies every update, and none when one fails", async () => {
      const a = await newGame();
      const b = await newGame();
      await storage().updateGamesBatch([
        { id: a.id, data: { title: "A renamed" } },
        { id: b.id, data: { title: "B renamed" } },
      ]);
      expect((await storage().getGame(a.id))?.title).toBe("A renamed");
      expect((await storage().getGame(b.id))?.title).toBe("B renamed");

      // A null title violates NOT NULL on the second statement: the first must roll back.
      await expect(
        storage().updateGamesBatch([
          { id: a.id, data: { title: "should roll back" } },
          { id: b.id, data: { title: null as unknown as string } },
        ])
      ).rejects.toThrow();
      expect((await storage().getGame(a.id))?.title).toBe("A renamed");
      expect((await storage().getGame(b.id))?.title).toBe("B renamed");
    });

    it("setSystemConfigBatch upserts several keys at once", async () => {
      await storage().setSystemConfigBatch([
        { key: "real_db.a", value: "1" },
        { key: "real_db.b", value: "2" },
      ]);
      await storage().setSystemConfigBatch([
        { key: "real_db.a", value: "3" },
        { key: "real_db.c", value: "4" },
      ]);
      expect(
        await storage().getSystemConfigs(["real_db.a", "real_db.b", "real_db.c", "real_db.z"])
      ).toEqual(["3", "2", "4", undefined]);
    });

    it("addGameDownload treats the same downloader and hash as a duplicate, ignoring hash case", async () => {
      const game = await newGame();
      const downloader = await storage().addDownloader({
        name: "dup-dl",
        type: "qbittorrent",
        url: "http://localhost:9",
        username: "u",
        password: "p",
        enabled: true,
        priority: 1,
      } as Parameters<ReturnType<typeof storage>["addDownloader"]>[0]);
      const base = {
        gameId: game.id,
        downloaderId: downloader.id,
        downloadTitle: "Dup",
      };
      const first = await storage().addGameDownload({
        ...base,
        downloadHash: "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
      } as Parameters<ReturnType<typeof storage>["addGameDownload"]>[0]);
      expect(first).toBeDefined();
      const second = await storage().addGameDownload({
        ...base,
        downloadHash: "abcdef0123456789abcdef0123456789abcdef01",
      } as Parameters<ReturnType<typeof storage>["addGameDownload"]>[0]);
      expect(second).toBeUndefined();
    });

    it("returns decrypted downloader credentials on read and after update", async () => {
      const created = await storage().addDownloader({
        name: "secret-dl",
        type: "qbittorrent",
        url: "http://localhost:10",
        username: "alice",
        password: "s3cret",
        enabled: true,
        priority: 2,
      } as Parameters<ReturnType<typeof storage>["addDownloader"]>[0]);
      expect(created).toMatchObject({ username: "alice", password: "s3cret" });
      const updated = await storage().updateDownloader(created.id, { password: "n3w" });
      expect(updated?.password).toBe("n3w");
      expect((await storage().getAllDownloaders()).find((d) => d.id === created.id)?.password).toBe(
        "n3w"
      );
    });
  });
});
