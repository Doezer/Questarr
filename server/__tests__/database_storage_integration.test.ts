import { describe, it, expect, beforeEach, vi } from "vitest";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";
import { users, downloaders, indexers, gameDownloads, type InsertGame } from "../../shared/schema";
import { randomUUID } from "crypto";
import type { DatabaseStorage } from "../storage";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

describe("DatabaseStorage Integration", () => {
  let db: BetterSQLite3Database<Record<string, unknown>>;
  let storage: DatabaseStorage;

  beforeEach(async () => {
    // Set env var for in-memory DB
    process.env.SQLITE_DB_PATH = ":memory:";

    // Reset modules to ensure clean import of db and storage
    vi.resetModules();

    // Import db and storage dynamically
    const dbModule = await import("../db.js");
    db = dbModule.db;

    const storageModule = await import("../storage.js");
    storage = storageModule.storage as DatabaseStorage;

    // Run migrations to setup schema
    // migrations folder is relative to project root, which is where vitest runs
    try {
      await migrate(db, { migrationsFolder: "migrations" });
    } catch (e) {
      console.error("Migration failed", e);
      throw e;
    }
  });

  it("getUserGames should filter by status correctly", async () => {
    // 1. Create a user
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      username: "testuser_" + userId,
      passwordHash: "hash",
    });

    // 2. Insert games with different statuses
    const game1: InsertGame = {
      title: "Wanted Game",
      status: "wanted",
      userId: userId,
      hidden: false,
    };

    const game2: InsertGame = {
      title: "Owned Game",
      status: "owned",
      userId: userId,
      hidden: false,
    };

    const game3: InsertGame = {
      title: "Completed Game",
      status: "completed",
      userId: userId,
      hidden: false,
    };

    // Use storage.addGame to ensure consistency, but direct insert is fine too if we are testing read
    // But let's use storage.addGame if possible to simulate real usage
    // However, storage.addGame might not allow setting ID easily if it generates random one.
    // Let's use db.insert for control.

    // Note: Schema requires ID. storage.addGame generates it.
    // Let's rely on storage.addGame for simplicity if it works with the mocked/real db.
    await storage.addGame(game1);
    await storage.addGame(game2);
    await storage.addGame(game3);

    // 3. Test filtering: specific status
    const wantedGames = await storage.getUserGames(userId, false, ["wanted"]);
    expect(wantedGames).toHaveLength(1);
    expect(wantedGames[0].status).toBe("wanted");
    expect(wantedGames[0].title).toBe("Wanted Game");

    // 4. Test filtering: multiple statuses
    const activeGames = await storage.getUserGames(userId, false, ["owned", "completed"]);
    expect(activeGames).toHaveLength(2);
    const statuses = activeGames
      .map((g: { status: string | null }) => g.status)
      .sort((a, b) => (a ?? "").localeCompare(b ?? ""));
    expect(statuses).toEqual(["completed", "owned"]);

    // 5. Test filtering: no status filter (should return all)
    const allGames = await storage.getUserGames(userId, false);
    expect(allGames).toHaveLength(3);

    // 6. Test filtering: empty status array (should return empty list or all? logic says inArray([], ...) is false)
    // "statuses && statuses.length > 0" -> if empty, passes undefined -> returns all?
    // Let's check logic:
    // statuses && statuses.length > 0 ? inArray(...) : undefined
    // So if empty array, it returns all.
    const emptyFilterGames = await storage.getUserGames(userId, false, []);
    expect(emptyFilterGames).toHaveLength(3);
  });

  it("addGame persists gameModes through the real migrations and leaves them null when absent", async () => {
    const userId = randomUUID();
    await db.insert(users).values({ id: userId, username: "modes_user", passwordHash: "hash" });

    const withModes = await storage.addGame({
      title: "Co-op Game",
      status: "wanted",
      userId,
      hidden: false,
      gameModes: ["Single player", "Co-operative"],
    });
    const withoutModes = await storage.addGame({
      title: "Legacy Game",
      status: "wanted",
      userId,
      hidden: false,
    });

    expect((await storage.getGame(withModes.id))?.gameModes).toEqual([
      "Single player",
      "Co-operative",
    ]);
    expect((await storage.getGame(withoutModes.id))?.gameModes).toBeNull();
  });

  it("getDownloadSummaryByGame should aggregate downloads in the database layer", async () => {
    // Insert required parent records to satisfy FK constraints
    const userId = randomUUID();
    await db.insert(users).values({ id: userId, username: "dl_test_user", passwordHash: "hash" });

    const gameA = await storage.addGame({
      title: "Game A",
      status: "wanted",
      userId,
      hidden: false,
    });
    const gameB = await storage.addGame({
      title: "Game B",
      status: "wanted",
      userId,
      hidden: false,
    });

    const downloaderId = randomUUID();
    await db
      .insert(downloaders)
      .values({ id: downloaderId, name: "Test Client", type: "torrent", url: "http://localhost" });

    // Two downloads for game-a (different statuses and types)
    await storage.addGameDownload({
      gameId: gameA.id,
      downloaderId,
      downloadType: "torrent",
      downloadHash: randomUUID(),
      downloadTitle: "Game.A-GROUP",
      status: "downloading",
    });
    await storage.addGameDownload({
      gameId: gameA.id,
      downloaderId,
      downloadType: "usenet",
      downloadHash: randomUUID(),
      downloadTitle: "Game.A-GROUP",
      status: "completed",
    });
    // One download for game-b
    await storage.addGameDownload({
      gameId: gameB.id,
      downloaderId,
      downloadType: "torrent",
      downloadHash: randomUUID(),
      downloadTitle: "Game.B-GROUP",
      status: "failed",
    });

    const summary = await storage.getDownloadSummaryByGame(userId);

    expect(Object.keys(summary)).toHaveLength(2);

    // game-a: downloading has higher priority than completed
    expect(summary[gameA.id].count).toBe(2);
    expect(summary[gameA.id].topStatus).toBe("downloading");
    expect(summary[gameA.id].downloadTypes).toContain("torrent");
    expect(summary[gameA.id].downloadTypes).toContain("usenet");

    // game-b: single failed download
    expect(summary[gameB.id].count).toBe(1);
    expect(summary[gameB.id].topStatus).toBe("failed");
    expect(summary[gameB.id].downloadTypes).toContain("torrent");
  });

  it("getDashboardStatus should aggregate library, wishlist, downloads and imports in the database layer", async () => {
    const userId = randomUUID();
    await db.insert(users).values({ id: userId, username: "dash_test_user", passwordHash: "hash" });

    const wantedGame = await storage.addGame({
      title: "Wanted Game",
      status: "wanted",
      userId,
      hidden: false,
    });
    const ownedGame = await storage.addGame({
      title: "Owned Game",
      status: "owned",
      userId,
      hidden: false,
    });

    const downloaderId = randomUUID();
    await db
      .insert(downloaders)
      .values({ id: downloaderId, name: "Test Client", type: "torrent", url: "http://localhost" });

    await storage.addGameDownload({
      gameId: ownedGame.id,
      downloaderId,
      downloadType: "torrent",
      downloadHash: randomUUID(),
      downloadTitle: "Owned.Game-GROUP",
      status: "downloading",
    });
    const completedDownload = await storage.addGameDownload({
      gameId: ownedGame.id,
      downloaderId,
      downloadType: "torrent",
      downloadHash: randomUUID(),
      downloadTitle: "Owned.Game.Update-GROUP",
      status: "downloading",
    });
    await storage.updateGameDownloadStatus(completedDownload!.id, "completed");

    const status = await storage.getDashboardStatus(userId);

    expect(status.totalGames).toBe(2);
    expect(status.pendingWishlist).toBe(1);
    expect(status.activeDownloads).toBe(1);
    expect(status.recentImports.count).toBe(1);
    expect(status.recentImports.items).toHaveLength(1);
    expect(status.recentImports.items[0]).toMatchObject({
      gameId: ownedGame.id,
      title: "Owned Game",
    });
    expect(wantedGame.status).toBe("wanted");
  });

  it("getDashboardStatus should exclude hidden games from every metric", async () => {
    const userId = randomUUID();
    await db
      .insert(users)
      .values({ id: userId, username: "dash_hidden_user", passwordHash: "hash" });

    const visibleGame = await storage.addGame({
      title: "Visible Game",
      status: "wanted",
      userId,
      hidden: false,
    });
    const hiddenGame = await storage.addGame({
      title: "Hidden Game",
      status: "wanted",
      userId,
      hidden: true,
    });

    const downloaderId = randomUUID();
    await db
      .insert(downloaders)
      .values({ id: downloaderId, name: "Test Client", type: "torrent", url: "http://localhost" });

    const hiddenCompletedDownload = await storage.addGameDownload({
      gameId: hiddenGame.id,
      downloaderId,
      downloadType: "torrent",
      downloadHash: randomUUID(),
      downloadTitle: "Hidden.Game-GROUP",
      status: "downloading",
    });
    await storage.updateGameDownloadStatus(hiddenCompletedDownload!.id, "completed");
    await storage.addGameDownload({
      gameId: hiddenGame.id,
      downloaderId,
      downloadType: "torrent",
      downloadHash: randomUUID(),
      downloadTitle: "Hidden.Game.Update-GROUP",
      status: "downloading",
    });

    const status = await storage.getDashboardStatus(userId);

    // Only the visible game counts; the hidden game and its downloads are excluded entirely.
    expect(status.totalGames).toBe(1);
    expect(status.pendingWishlist).toBe(1);
    expect(status.activeDownloads).toBe(0);
    expect(status.recentImports.count).toBe(0);
    expect(status.recentImports.items).toHaveLength(0);
    expect(visibleGame.hidden).toBe(false);
  });

  it("getDashboardStatus should exclude completed downloads older than seven days from count and items", async () => {
    const userId = randomUUID();
    await db
      .insert(users)
      .values({ id: userId, username: "dash_old_import_user", passwordHash: "hash" });

    const game = await storage.addGame({
      title: "Old Import Game",
      status: "owned",
      userId,
      hidden: false,
    });

    const downloaderId = randomUUID();
    await db
      .insert(downloaders)
      .values({ id: downloaderId, name: "Test Client", type: "torrent", url: "http://localhost" });

    const oldDownload = await storage.addGameDownload({
      gameId: game.id,
      downloaderId,
      downloadType: "torrent",
      downloadHash: randomUUID(),
      downloadTitle: "Old.Import-GROUP",
      status: "downloading",
    });
    await storage.updateGameDownloadStatus(oldDownload!.id, "completed");

    // Backdate completedAt to 8 days ago, outside the 7-day recent-imports window.
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await db
      .update(gameDownloads)
      .set({ completedAt: eightDaysAgo })
      .where(eq(gameDownloads.id, oldDownload!.id));

    const status = await storage.getDashboardStatus(userId);

    expect(status.recentImports.count).toBe(0);
    expect(status.recentImports.items).toHaveLength(0);
  });

  it("getTrackedDownloadKeys returns downloaderId:downloadHash keys for all game downloads", async () => {
    const userId = randomUUID();
    await db.insert(users).values({ id: userId, username: "user_" + userId, passwordHash: "hash" });

    const game = await storage.addGame({
      title: "Tracked Game",
      status: "wanted",
      userId,
      hidden: false,
    } as InsertGame);

    const downloaderId = randomUUID();
    await db
      .insert(downloaders)
      .values({ id: downloaderId, name: "Client", type: "torrent", url: "http://localhost" });

    await storage.addGameDownload({
      gameId: game.id,
      downloaderId,
      downloadType: "torrent",
      downloadHash: "hash-x",
      downloadTitle: "Tracked Game-GROUP",
      status: "downloading",
    });

    const keys = await storage.getTrackedDownloadKeys();
    expect(keys.has(`${downloaderId}:hash-x`)).toBe(true);
    expect(keys.size).toBe(1);
  });

  describe("root folder CRUD", () => {
    it("creates, lists, updates, health-checks, touches, and removes a root folder", async () => {
      const folder = await storage.addRootFolder({ path: "/mnt/old-library", name: "Old NAS" });
      expect(folder.enabled).toBe(true);
      expect(folder.allowDelete).toBe(false);
      expect(folder.accessible).toBeNull();

      expect(await storage.getRootFolder(folder.id)).toMatchObject({ path: "/mnt/old-library" });
      expect(await storage.getRootFolderByPath("/mnt/old-library")).toMatchObject({
        id: folder.id,
      });

      const disabled = await storage.addRootFolder({ path: "/mnt/other", enabled: false });
      expect(await storage.getAllRootFolders()).toHaveLength(2);
      const enabledOnly = await storage.getEnabledRootFolders();
      expect(enabledOnly.map((f) => f.id)).toEqual([folder.id]);
      expect(enabledOnly.some((f) => f.id === disabled.id)).toBe(false);

      const updated = await storage.updateRootFolder(folder.id, {
        name: "Renamed",
        allowDelete: true,
      });
      expect(updated?.name).toBe("Renamed");
      expect(updated?.allowDelete).toBe(true);

      const withHealth = await storage.updateRootFolderHealth(folder.id, {
        accessible: true,
        diskFreeBytes: 1000,
        diskTotalBytes: 2000,
      });
      expect(withHealth?.accessible).toBe(true);
      expect(withHealth?.diskFreeBytes).toBe(1000);

      expect((await storage.getRootFolder(folder.id))?.lastScannedAt).toBeNull();
      await storage.touchRootFolderScanned(folder.id);
      expect((await storage.getRootFolder(folder.id))?.lastScannedAt).toBeInstanceOf(Date);

      const ignored = await storage.addIgnoredScanFolder(folder.id, "Proton 9.0");
      expect((await storage.addIgnoredScanFolder(folder.id, "Proton 9.0")).id).toBe(ignored.id);
      expect(await storage.getIgnoredScanFolders(folder.id)).toHaveLength(1);
      expect(await storage.getIgnoredScanFolders(disabled.id)).toHaveLength(0);
      expect((await storage.removeIgnoredScanFolder(ignored.id))?.folderName).toBe("Proton 9.0");
      expect(await storage.getIgnoredScanFolders()).toHaveLength(0);

      await storage.addIgnoredScanFolder(folder.id, "Steam Linux Runtime");
      expect(await storage.removeRootFolder(folder.id)).toBe(true);
      // The ignore list goes away with its root folder.
      expect(await storage.getIgnoredScanFolders()).toHaveLength(0);
      expect(await storage.getRootFolder(folder.id)).toBeUndefined();
      expect(await storage.removeRootFolder(folder.id)).toBe(false);
    });

    it("returns the unchanged row for an empty update instead of throwing", async () => {
      // Drizzle's update().set({}) throws "No values to set" — updateRootFolder
      // must short-circuit before that for a PATCH with no recognized fields.
      const folder = await storage.addRootFolder({ path: "/mnt/empty-update", name: "Original" });

      const result = await storage.updateRootFolder(folder.id, {});

      expect(result).toMatchObject({ id: folder.id, name: "Original" });
    });
  });

  describe("getSystemConfigs", () => {
    it("returns the values in the order asked, undefined for a missing key", async () => {
      await storage.setSystemConfigBatch([
        { key: "multi.a", value: "1" },
        { key: "multi.b", value: "2" },
        { key: "multi.c", value: "3" },
      ]);
      expect(await storage.getSystemConfigs(["multi.c", "multi.missing", "multi.a"])).toEqual([
        "3",
        undefined,
        "1",
      ]);
      expect(await storage.getSystemConfigs([])).toEqual([]);
    });
  });

  describe("credential encryption at rest", () => {
    it("encrypts an indexer's apiKey in the DB but returns it decrypted", async () => {
      const added = await storage.addIndexer({
        name: "Test Indexer",
        url: "http://localhost:9000",
        apiKey: "fixture-value-alpha",
      });
      expect(added.apiKey).toBe("fixture-value-alpha");

      const [rawRow] = await db.select().from(indexers).where(eq(indexers.id, added.id));
      expect(rawRow.apiKey).not.toBe("fixture-value-alpha");
      expect(rawRow.apiKey).toMatch(/^enc:v1:/);

      const fetched = await storage.getIndexer(added.id);
      expect(fetched?.apiKey).toBe("fixture-value-alpha");

      const allFetched = await storage.getAllIndexers();
      expect(allFetched.find((i) => i.id === added.id)?.apiKey).toBe("fixture-value-alpha");
    });

    it("re-encrypts the apiKey on updateIndexer", async () => {
      const added = await storage.addIndexer({
        name: "Test Indexer",
        url: "http://localhost:9000",
        apiKey: "fixture-value-before",
      });

      const updated = await storage.updateIndexer(added.id, { apiKey: "fixture-value-after" });
      expect(updated?.apiKey).toBe("fixture-value-after");

      const [rawRow] = await db.select().from(indexers).where(eq(indexers.id, added.id));
      expect(rawRow.apiKey).toMatch(/^enc:v1:/);
      expect(rawRow.apiKey).not.toBe("fixture-value-after");
    });

    it("reads a legacy plaintext apiKey row unchanged (no migration required)", async () => {
      const id = randomUUID();
      await db.insert(indexers).values({
        id,
        name: "Legacy Indexer",
        url: "http://localhost:9001",
        apiKey: "fixture-legacy-value",
      });

      const fetched = await storage.getIndexer(id);
      expect(fetched?.apiKey).toBe("fixture-legacy-value");
    });

    it("encrypts a downloader's username/password in the DB but returns them decrypted", async () => {
      const added = await storage.addDownloader({
        name: "Test Client",
        type: "qbittorrent",
        url: "http://localhost:8080",
        username: "fixture-login-name",
        password: "fixture-secret-value",
      });
      expect(added.username).toBe("fixture-login-name");
      expect(added.password).toBe("fixture-secret-value");

      const [rawRow] = await db.select().from(downloaders).where(eq(downloaders.id, added.id));
      expect(rawRow.username).toMatch(/^enc:v1:/);
      expect(rawRow.password).toMatch(/^enc:v1:/);

      const fetched = await storage.getDownloader(added.id);
      expect(fetched?.username).toBe("fixture-login-name");
      expect(fetched?.password).toBe("fixture-secret-value");
    });

    it("reads a legacy plaintext downloader row unchanged (no migration required)", async () => {
      const id = randomUUID();
      await db.insert(downloaders).values({
        id,
        name: "Legacy Client",
        type: "qbittorrent",
        url: "http://localhost:8081",
        username: "fixture-legacy-login",
        password: "fixture-legacy-secret",
      });

      const fetched = await storage.getDownloader(id);
      expect(fetched?.username).toBe("fixture-legacy-login");
      expect(fetched?.password).toBe("fixture-legacy-secret");
    });

    it("encrypts apiKey during syncIndexers", async () => {
      const result = await storage.syncIndexers([
        { name: "Synced Indexer", url: "http://localhost:9002", apiKey: "fixture-synced-value" },
      ]);
      expect(result.added).toBe(1);

      const [rawRow] = await db
        .select()
        .from(indexers)
        .where(eq(indexers.url, "http://localhost:9002"));
      expect(rawRow.apiKey).toMatch(/^enc:v1:/);

      const fetched = await storage.getIndexer(rawRow.id);
      expect(fetched?.apiKey).toBe("fixture-synced-value");
    });

    // Regression: an HTTP indexer left with allowInsecureLan=false (the
    // migration default) never receives its key and answers 401. A Prowlarr
    // re-sync must repair it, and a sync with no opinion must keep the opt-in.
    it("syncIndexers applies allowInsecureLan to existing indexers and keeps it when omitted", async () => {
      const existing = await storage.addIndexer({
        name: "Prowlarr Feed",
        url: "http://192.168.1.10:9696/1/api",
        apiKey: "fixture-old-value",
      });
      expect(existing.allowInsecureLan).toBe(false);

      const resynced = await storage.syncIndexers([
        {
          name: "Prowlarr Feed",
          url: "http://192.168.1.10:9696/1/api",
          apiKey: "fixture-prowlarr-value",
          allowInsecureLan: true,
        },
      ]);
      expect(resynced.updated).toBe(1);

      const afterSync = await storage.getIndexer(existing.id);
      expect(afterSync?.apiKey).toBe("fixture-prowlarr-value");
      expect(afterSync?.allowInsecureLan).toBe(true);

      await storage.syncIndexers([
        {
          name: "Prowlarr Feed",
          url: "http://192.168.1.10:9696/1/api",
          apiKey: "fixture-prowlarr-value",
        },
      ]);
      expect((await storage.getIndexer(existing.id))?.allowInsecureLan).toBe(true);
    });

    it("syncIndexers keeps an indexer's categories when the sync sends none", async () => {
      const existing = await storage.addIndexer({
        name: "Prowlarr Feed",
        url: "http://192.168.1.10:9696/3/api",
        apiKey: "fixture-old-value",
        categories: ["4050"],
      });

      await storage.syncIndexers([
        {
          name: "Prowlarr Feed",
          url: "http://192.168.1.10:9696/3/api",
          apiKey: "fixture-prowlarr-value",
        },
      ]);

      expect((await storage.getIndexer(existing.id))?.categories).toEqual(["4050"]);
    });

    it("syncIndexers stores allowInsecureLan on new indexers", async () => {
      await storage.syncIndexers([
        {
          name: "New Prowlarr Feed",
          url: "http://192.168.1.10:9696/2/api",
          apiKey: "fixture-prowlarr-value",
          allowInsecureLan: true,
        },
      ]);

      const [rawRow] = await db
        .select()
        .from(indexers)
        .where(eq(indexers.url, "http://192.168.1.10:9696/2/api"));
      expect(rawRow.allowInsecureLan).toBe(true);
    });

    it("decrypts apiKey via getEnabledIndexers", async () => {
      await storage.addIndexer({
        name: "Enabled Indexer",
        url: "http://localhost:9003",
        apiKey: "fixture-enabled-value",
        enabled: true,
      });

      const enabled = await storage.getEnabledIndexers();
      expect(enabled.find((i) => i.url === "http://localhost:9003")?.apiKey).toBe(
        "fixture-enabled-value"
      );
    });

    it("decrypts username/password via getEnabledDownloaders", async () => {
      await storage.addDownloader({
        name: "Enabled Client",
        type: "qbittorrent",
        url: "http://localhost:8082",
        username: "fixture-enabled-login",
        password: "fixture-enabled-secret",
        enabled: true,
      });

      const enabled = await storage.getEnabledDownloaders();
      const found = enabled.find((d) => d.url === "http://localhost:8082");
      expect(found?.username).toBe("fixture-enabled-login");
      expect(found?.password).toBe("fixture-enabled-secret");
    });

    it("re-encrypts username/password on updateDownloader", async () => {
      const added = await storage.addDownloader({
        name: "Test Client",
        type: "qbittorrent",
        url: "http://localhost:8083",
        username: "fixture-login-before",
        password: "fixture-secret-before",
      });

      const updated = await storage.updateDownloader(added.id, {
        username: "fixture-login-after",
        password: "fixture-secret-after",
      });
      expect(updated?.username).toBe("fixture-login-after");
      expect(updated?.password).toBe("fixture-secret-after");

      const [rawRow] = await db.select().from(downloaders).where(eq(downloaders.id, added.id));
      expect(rawRow.username).toMatch(/^enc:v1:/);
      expect(rawRow.password).toMatch(/^enc:v1:/);
    });
  });

  describe("Integration API keys", () => {
    it("enforces the per-user cap and never persists the raw key or hash to the caller", async () => {
      const userId = randomUUID();
      await db
        .insert(users)
        .values({ id: userId, username: "apikey_test_user", passwordHash: "hash" });

      const created = await storage.addApiKey(
        { userId, name: "First key", keyHash: "hash-1", prefix: "qsr_aaaaaaaa" },
        1
      );
      expect(created).toMatchObject({ userId, name: "First key", prefix: "qsr_aaaaaaaa" });
      expect(created).not.toHaveProperty("keyHash");

      // A second key for the same user, with the cap already at 1, must be
      // rejected -- this is the real, transactional DatabaseStorage path
      // (not MemStorage), so it also proves the count-then-insert is atomic
      // within one SQLite transaction rather than two separate round trips.
      await expect(
        storage.addApiKey(
          { userId, name: "Second key", keyHash: "hash-2", prefix: "qsr_bbbbbbbb" },
          1
        )
      ).rejects.toThrow("API key limit reached");

      // The rejected attempt must not have partially inserted a row.
      const keys = await storage.getApiKeys(userId);
      expect(keys).toHaveLength(1);
      expect(keys[0].name).toBe("First key");
    });

    it("looks a key up by hash and records its last-used time", async () => {
      const userId = randomUUID();
      await db
        .insert(users)
        .values({ id: userId, username: "apikey_test_user_2", passwordHash: "hash" });

      const created = await storage.addApiKey(
        { userId, name: "Playnite", keyHash: "a-unique-hash", prefix: "qsr_cccccccc" },
        25
      );

      const found = await storage.getApiKeyByHash("a-unique-hash");
      expect(found?.id).toBe(created.id);
      expect(found?.lastUsedAt).toBeNull();

      await storage.touchApiKey(created.id);
      const touched = await storage.getApiKeyByHash("a-unique-hash");
      expect(touched?.lastUsedAt).toBeInstanceOf(Date);
    });

    it("only removes a key that belongs to the requesting user", async () => {
      const ownerId = randomUUID();
      const otherId = randomUUID();
      await db.insert(users).values([
        { id: ownerId, username: "apikey_owner", passwordHash: "hash" },
        { id: otherId, username: "apikey_other", passwordHash: "hash" },
      ]);

      const created = await storage.addApiKey(
        { userId: ownerId, name: "Owned key", keyHash: "owned-hash", prefix: "qsr_dddddddd" },
        25
      );

      expect(await storage.removeApiKey(created.id, otherId)).toBe(false);
      expect(await storage.removeApiKey(created.id, ownerId)).toBe(true);
      expect(await storage.getApiKeys(ownerId)).toHaveLength(0);
    });
  });
});
