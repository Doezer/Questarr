import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  __testing,
  matchUnmatchedFolder,
  ignoreUnmatchedFolder,
  searchUnmatchedFolder,
  clearUnmatched,
  rescanRootFolderById,
  rescanAllEnabledRootFolders,
  scanRootFolderById,
  scanAllEnabledRootFolders,
  getScanProgress,
  getAllUnmatched,
  rebaseGameFiles,
} from "../library-scanner.js";
import type { RootFolder, Game } from "../../shared/schema.js";

const { scoreMatch, isIgnoredFile } = __testing;

const mockRootFolder: RootFolder = {
  id: "rf-1",
  path: "/mnt/old-library",
  name: null,
  enabled: true,
  accessible: true,
  diskFreeBytes: null,
  diskTotalBytes: null,
  lastScannedAt: null,
  createdAt: new Date(),
};

vi.mock("../storage.js", () => ({
  storage: {
    getRootFolder: vi.fn(),
    getEnabledRootFolders: vi.fn().mockResolvedValue([]),
    touchRootFolderScanned: vi.fn().mockResolvedValue(undefined),
    getAllGames: vi.fn().mockResolvedValue([]),
    getIgnoredScanFolders: vi.fn().mockResolvedValue([]),
    addIgnoredScanFolder: vi.fn().mockResolvedValue(undefined),
    getGameByIgdbId: vi.fn(),
    getUserGames: vi.fn(async () => []),
    addGame: vi.fn(),
    updateGame: vi.fn(),
    updateGameStatus: vi.fn(),
    getGameFiles: vi.fn().mockResolvedValue([]),
    addGameFile: vi.fn(),
    updateGameFilePath: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../socket.js", () => ({
  notifyUser: vi.fn(),
}));

vi.mock("../igdb.js", () => ({
  igdbClient: {
    searchGames: vi.fn().mockResolvedValue([]),
    getGameById: vi.fn().mockResolvedValue(null),
    getGameIdBySteamAppId: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock("../logger.js", () => ({
  igdbLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  routesLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe("library-scanner scoreMatch", () => {
  it("scores an exact title match as 1", () => {
    expect(scoreMatch("The Witcher 3", "The Witcher 3")).toBe(1);
  });

  it("scores a close but not identical title highly", () => {
    const score = scoreMatch("Witcher 3 Wild Hunt", "The Witcher 3: Wild Hunt");
    expect(score).toBeGreaterThan(0.5);
  });

  it("scores unrelated titles low", () => {
    const score = scoreMatch("Stardew Valley", "Doom Eternal");
    expect(score).toBeLessThan(0.3);
  });

  it("returns 0 for empty input", () => {
    expect(scoreMatch("", "Doom Eternal")).toBe(0);
    expect(scoreMatch("Doom Eternal", "")).toBe(0);
  });
});

describe("library-scanner isIgnoredFile", () => {
  it("ignores nfo/checksum/artwork files", () => {
    expect(isIgnoredFile("readme.nfo")).toBe(true);
    expect(isIgnoredFile("game.sfv")).toBe(true);
    expect(isIgnoredFile("cover.jpg")).toBe(true);
  });

  it("does not ignore installers or archives", () => {
    expect(isIgnoredFile("setup.exe")).toBe(false);
    expect(isIgnoredFile("game.iso")).toBe(false);
    expect(isIgnoredFile("game.zip")).toBe(false);
  });
});

describe("matchUnmatchedFolder", () => {
  beforeEach(async () => {
    const { storage } = await import("../storage.js");
    vi.mocked(storage.getRootFolder).mockResolvedValue(mockRootFolder);
  });

  it("rejects a folderName that was never queued as unmatched (path traversal attempt)", async () => {
    // No scan has run, so nothing is queued — this must never fall back to
    // joining the client-supplied folderName onto the filesystem path.
    await expect(matchUnmatchedFolder("rf-1", "../../../etc", 123, "user-1")).rejects.toThrow(
      /no matching unmatched entry/i
    );
  });

  it("rejects when the root folder itself does not exist", async () => {
    const { storage } = await import("../storage.js");
    vi.mocked(storage.getRootFolder).mockResolvedValue(undefined);
    await expect(matchUnmatchedFolder("missing", "Some Game", 123, "user-1")).rejects.toThrow(
      /root folder not found/i
    );
  });
});

describe("scanRootFolderById concurrency guard", () => {
  it("skips a second scan of the same root folder while one is already running", async () => {
    const { storage } = await import("../storage.js");
    let resolveGetRootFolder!: (v: RootFolder) => void;
    vi.mocked(storage.getRootFolder).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGetRootFolder = resolve;
        })
    );

    const first = scanRootFolderById("rf-1", "user-1");
    // The second call should see the guard is already held and return
    // immediately without ever calling storage.getRootFolder again.
    const callCountBeforeSecond = vi.mocked(storage.getRootFolder).mock.calls.length;
    await scanRootFolderById("rf-1", "user-1");
    expect(vi.mocked(storage.getRootFolder).mock.calls).toHaveLength(callCountBeforeSecond);

    // Unblock the first scan so it can finish and release the guard.
    resolveGetRootFolder(mockRootFolder);
    await first;
  });

  it("keeps a failing follow-up scan from failing the scan that queued it", async () => {
    const { storage } = await import("../storage.js");
    const disabled: RootFolder = { ...mockRootFolder, id: "rf-followup", enabled: false };
    let resolveGetRootFolder!: (v: RootFolder) => void;
    vi.mocked(storage.getRootFolder).mockReset();
    vi.mocked(storage.getRootFolder)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveGetRootFolder = resolve;
          })
      )
      // The folder was deleted before the follow-up scan looked it up.
      .mockResolvedValue(undefined);

    const first = scanRootFolderById("rf-followup", "user-1");
    await rescanRootFolderById("rf-followup", "user-1");
    resolveGetRootFolder(disabled);

    await expect(first).resolves.toBeUndefined();
    expect(storage.getRootFolder).toHaveBeenCalledTimes(2);
  });

  it("queues one more scan when a rescan is requested while one is running", async () => {
    const { storage } = await import("../storage.js");
    const disabled: RootFolder = { ...mockRootFolder, id: "rf-queue", enabled: false };
    let resolveGetRootFolder!: (v: RootFolder) => void;
    vi.mocked(storage.getRootFolder).mockReset();
    vi.mocked(storage.getRootFolder)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveGetRootFolder = resolve;
          })
      )
      .mockResolvedValue(disabled);

    const first = scanRootFolderById("rf-queue", "user-1");
    // Two requests while the first scan runs collapse into a single follow-up.
    await rescanRootFolderById("rf-queue", "user-1");
    await rescanRootFolderById("rf-queue", "user-1");
    expect(storage.getRootFolder).toHaveBeenCalledTimes(1);

    resolveGetRootFolder(disabled);
    await first;
    expect(storage.getRootFolder).toHaveBeenCalledTimes(2);
  });
});

describe("scanRootFolderById full scan", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-scan-"));

    // "Halo Infinite": a directory candidate with a main file and a nested
    // dlc/ folder — exercises the auto-match (new game) and category-by-
    // parent-folder branches.
    await fs.promises.mkdir(path.join(tmpDir, "Halo Infinite", "dlc"), { recursive: true });
    await fs.promises.writeFile(path.join(tmpDir, "Halo Infinite", "setup.exe"), "x");
    await fs.promises.writeFile(path.join(tmpDir, "Halo Infinite", "dlc", "bonus.zip"), "x");

    // "Existing Game": auto-matches an IGDB id that storage already has a
    // (non-owned) game for — exercises the "update status" branch.
    await fs.promises.mkdir(path.join(tmpDir, "Existing Game"));
    await fs.promises.writeFile(path.join(tmpDir, "Existing Game", "install.exe"), "x");

    // Standalone file with no strong IGDB match — exercises the unmatched
    // branch, including an empty candidates list.
    await fs.promises.writeFile(path.join(tmpDir, "Mystery Game.iso"), "x");

    // Folder with only ignored files (nfo) — exercises the "skip candidate
    // with no usable files" branch; IGDB is never queried for it.
    await fs.promises.mkdir(path.join(tmpDir, "IgnoredOnly"));
    await fs.promises.writeFile(path.join(tmpDir, "IgnoredOnly", "readme.nfo"), "x");

    const rootFolder: RootFolder = { ...mockRootFolder, id: "rf-1", path: tmpDir };

    const { storage } = await import("../storage.js");
    vi.mocked(storage.getRootFolder).mockResolvedValue(rootFolder);
    vi.mocked(storage.addGameFile).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGame).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGameStatus).mockResolvedValue(undefined as never);
    vi.mocked(storage.touchRootFolderScanned).mockResolvedValue(undefined);
    vi.mocked(storage.addGame).mockImplementation(
      async (g) => ({ id: `game-${g.igdbId}`, ...g }) as unknown as Game
    );
    vi.mocked(storage.getGameByIgdbId).mockImplementation(async (igdbId: number) => {
      if (igdbId === 2) {
        return { id: "existing-game", status: "wanted", igdbId: 2 } as unknown as Game;
      }
      return undefined;
    });
    // "Existing Game"'s install.exe is already tracked — exercises the
    // "skip already-tracked file" branch in assignFilesToGame.
    vi.mocked(storage.getGameFiles).mockImplementation(async (gameId: string) =>
      gameId === "existing-game"
        ? ([{ filePath: path.join(tmpDir, "Existing Game", "install.exe") }] as unknown as Awaited<
            ReturnType<typeof storage.getGameFiles>
          >)
        : []
    );

    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockImplementation(async (query: string) => {
      if (query === "Halo Infinite") {
        // Full metadata so igdbToInsertGame's optional-field mapping branches
        // (cover/screenshots/platforms/genres/involved_companies) run too.
        return [
          {
            id: 1,
            name: "Halo Infinite",
            summary: "A Spartan's journey.",
            first_release_date: 1638835200,
            rating: 87.5,
            cover: { url: "//images.igdb.com/t_thumb/cover.jpg" },
            screenshots: [{ url: "//images.igdb.com/t_thumb/shot1.jpg" }],
            platforms: [{ name: "PC" }],
            genres: [{ name: "Shooter" }],
            involved_companies: [
              { publisher: true, developer: false, company: { name: "Xbox Game Studios" } },
              { publisher: false, developer: true, company: { name: "343 Industries" } },
            ],
          },
        ] as never;
      }
      if (query === "Existing Game") return [{ id: 2, name: "Existing Game" }] as never;
      return [];
    });
  });

  it("auto-matches strong candidates, queues weak ones as unmatched, and skips empty folders", async () => {
    const { storage } = await import("../storage.js");
    const { igdbClient } = await import("../igdb.js");

    await scanRootFolderById("rf-1", "user-1");

    const progress = getScanProgress("rf-1");
    expect(progress?.status).toBe("completed");
    expect(progress?.matched).toBe(2);
    expect(progress?.unmatched).toBe(1);
    expect(progress?.errors).toBe(0);
    // The ignored-only folder never reaches file classification / IGDB.
    expect(progress?.processedCandidates).toBe(4);

    // New game created for the never-seen IGDB id, with a dlc-categorized file.
    expect(storage.addGame).toHaveBeenCalledTimes(1);
    expect(storage.updateGame).toHaveBeenCalledWith(
      "game-1",
      expect.objectContaining({ libraryPath: path.join(tmpDir, "Halo Infinite") })
    );
    expect(storage.addGameFile).toHaveBeenCalledWith(
      expect.objectContaining({ category: "dlc", originalName: "bonus.zip" })
    );

    // Existing, not-yet-owned game gets promoted to owned rather than re-created,
    // and since it had no libraryPath yet, the discovered folder is set on it too.
    expect(storage.updateGameStatus).toHaveBeenCalledWith(
      "existing-game",
      { status: "owned" },
      { preserveCurated: true }
    );
    expect(storage.updateGame).toHaveBeenCalledWith("existing-game", {
      libraryPath: path.join(tmpDir, "Existing Game"),
    });

    // Weak match queued for manual review with no candidates.
    const unmatched = getAllUnmatched();
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0].folderName).toBe("Mystery Game.iso");
    expect(unmatched[0].candidates).toEqual([]);

    // The reason is logged so a missed match can be diagnosed from the scan log.
    const { igdbLogger } = await import("../logger.js");
    expect(igdbLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        folderName: "Mystery Game.iso",
        candidates: 0,
        threshold: expect.any(Number),
      }),
      expect.stringContaining("IGDB returned no candidates")
    );

    // The IGDB-less ignored folder was never queried.
    expect(igdbClient.searchGames).not.toHaveBeenCalledWith("IgnoredOnly", 10);

    // Clients refresh their games list once the scan has added games.
    const { notifyUser } = await import("../socket.js");
    expect(notifyUser).toHaveBeenCalledWith("gameUpdated", "rf-1");
  });

  it("keeps folders already linked to a game out of review and skips their IGDB lookup", async () => {
    const { storage } = await import("../storage.js");
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockClear();
    vi.mocked(storage.getAllGames).mockResolvedValueOnce([
      { id: "manual-game", libraryPath: path.join(tmpDir, "Mystery Game.iso") },
    ] as unknown as Game[]);

    await scanRootFolderById("rf-1", "user-1");

    expect(getAllUnmatched()).toHaveLength(0);
    expect(getScanProgress("rf-1")?.unmatched).toBe(0);
    expect(getScanProgress("rf-1")?.matched).toBe(3);
    const { notifyUser } = await import("../socket.js");
    expect(notifyUser).toHaveBeenCalledWith("gameUpdated", "rf-1");
    expect(igdbClient.searchGames).not.toHaveBeenCalledWith("Mystery Game", 10);
    expect(storage.addGameFile).toHaveBeenCalledWith(
      expect.objectContaining({ gameId: "manual-game", originalName: "Mystery Game.iso" })
    );
  });

  it("keeps an ignored folder out of review and skips its IGDB lookup", async () => {
    const { storage } = await import("../storage.js");
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockClear();
    vi.mocked(storage.getIgnoredScanFolders).mockResolvedValueOnce([
      { id: "ig-1", rootFolderId: "rf-1", folderName: "Mystery Game.iso", createdAt: new Date() },
    ]);

    await scanRootFolderById("rf-1", "user-1");

    expect(storage.getIgnoredScanFolders).toHaveBeenCalledWith("rf-1");
    expect(getAllUnmatched()).toHaveLength(0);
    expect(getScanProgress("rf-1")?.unmatched).toBe(0);
    expect(igdbClient.searchGames).not.toHaveBeenCalledWith("Mystery Game", 10);
  });

  it("ignoreUnmatchedFolder persists the name and drops the entry from review", async () => {
    const { storage } = await import("../storage.js");
    await scanRootFolderById("rf-1", "user-1");
    expect(getAllUnmatched().map((e) => e.folderName)).toEqual(["Mystery Game.iso"]);

    await ignoreUnmatchedFolder("rf-1", "Mystery Game.iso");

    expect(storage.addIgnoredScanFolder).toHaveBeenCalledWith("rf-1", "Mystery Game.iso");
    expect(getAllUnmatched()).toHaveLength(0);
  });

  it("ignoreUnmatchedFolder refuses a name that is not awaiting review", async () => {
    const { storage } = await import("../storage.js");
    vi.mocked(storage.addIgnoredScanFolder).mockClear();
    await expect(ignoreUnmatchedFolder("rf-1", "../etc")).rejects.toThrow(
      "No matching unmatched entry for this root folder"
    );
    expect(storage.addIgnoredScanFolder).not.toHaveBeenCalled();
  });

  it("still refreshes clients when the scan fails after adding games", async () => {
    const { storage } = await import("../storage.js");
    vi.mocked(storage.touchRootFolderScanned).mockRejectedValue(new Error("db locked"));

    await scanRootFolderById("rf-1", "user-1");

    expect(getScanProgress("rf-1")?.status).toBe("failed");
    const { notifyUser } = await import("../socket.js");
    expect(notifyUser).toHaveBeenCalledWith("gameUpdated", "rf-1");
  });

  it("refreshes clients when a game was added but setting its path failed", async () => {
    const { storage } = await import("../storage.js");
    vi.mocked(storage.updateGame).mockRejectedValue(new Error("db locked"));

    await scanRootFolderById("rf-1", "user-1");

    expect(storage.addGame).toHaveBeenCalled();
    expect(getScanProgress("rf-1")?.matched).toBe(0);
    const { notifyUser } = await import("../socket.js");
    expect(notifyUser).toHaveBeenCalledWith("gameUpdated", "rf-1");
  });

  it("refreshes clients when a game was written but its files failed", async () => {
    const { storage } = await import("../storage.js");
    vi.mocked(storage.getGameFiles).mockRejectedValue(new Error("db locked"));

    await scanRootFolderById("rf-1", "user-1");

    expect(getScanProgress("rf-1")?.matched).toBe(0);
    const { notifyUser } = await import("../socket.js");
    expect(notifyUser).toHaveBeenCalledWith("gameUpdated", "rf-1");
  });

  it("scanAllEnabledRootFolders scans every enabled folder", async () => {
    const tmpDir2 = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-scan-2-"));
    const folderA: RootFolder = { ...mockRootFolder, id: "rf-1", path: tmpDir };
    const folderB: RootFolder = { ...mockRootFolder, id: "rf-2", path: tmpDir2 };

    const { storage } = await import("../storage.js");
    vi.mocked(storage.getEnabledRootFolders).mockResolvedValue([folderA, folderB]);
    vi.mocked(storage.getRootFolder).mockImplementation(async (id: string) =>
      id === "rf-2" ? folderB : folderA
    );

    await scanAllEnabledRootFolders("user-1");

    // An implementation that only scans folders[0] would leave rf-2 untouched.
    expect(getScanProgress("rf-1")?.status).toBe("completed");
    expect(getScanProgress("rf-2")?.status).toBe("completed");
  });

  it("shows the rest of a batch as queued so status never looks idle between folders", async () => {
    const tmpDir2 = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-scan-2-"));
    const folderA: RootFolder = { ...mockRootFolder, id: "rf-1", path: tmpDir };
    const folderB: RootFolder = { ...mockRootFolder, id: "rf-batch-b", path: tmpDir2 };

    const { storage } = await import("../storage.js");
    vi.mocked(storage.getEnabledRootFolders).mockResolvedValue([folderA, folderB]);
    vi.mocked(storage.getRootFolder).mockImplementation(async (id: string) =>
      id === "rf-batch-b" ? folderB : folderA
    );
    // Snapshot folder B's status each time folder A reports progress.
    const statusesOfB: Array<string | undefined> = [];
    const { notifyUser } = await import("../socket.js");
    vi.mocked(notifyUser).mockImplementation(() => {
      if (getScanProgress("rf-1")?.status === "completed") {
        statusesOfB.push(getScanProgress("rf-batch-b")?.status);
      }
    });

    await scanAllEnabledRootFolders("user-1");
    vi.mocked(notifyUser).mockReset();

    // When folder A completes, folder B is already waiting, not missing.
    expect(statusesOfB[0]).toBe("queued");
    expect(getScanProgress("rf-batch-b")?.status).toBe("completed");
  });

  it("keeps scanning the rest of a batch when one folder is gone", async () => {
    const { storage } = await import("../storage.js");
    const gone: RootFolder = { ...mockRootFolder, id: "rf-gone", path: "/mnt/gone" };
    const kept: RootFolder = { ...mockRootFolder, id: "rf-1", path: tmpDir };
    vi.mocked(storage.getEnabledRootFolders).mockResolvedValue([gone, kept]);
    // The first folder was deleted after the batch listed it.
    vi.mocked(storage.getRootFolder).mockImplementation(async (id: string) =>
      id === "rf-gone" ? undefined : kept
    );

    await rescanAllEnabledRootFolders("user-1");

    expect(getScanProgress("rf-1")?.status).toBe("completed");
  });

  it("restores a folder's previous status when its queued scan does not run", async () => {
    const disabled: RootFolder = { ...mockRootFolder, id: "rf-off", enabled: false };
    const { storage } = await import("../storage.js");
    vi.mocked(storage.getEnabledRootFolders).mockResolvedValue([disabled]);
    vi.mocked(storage.getRootFolder).mockResolvedValue(disabled);

    await scanAllEnabledRootFolders("user-1");

    expect(getScanProgress("rf-off")).toBeUndefined();
  });
});

describe("same-basename standalone files stay independently resolvable", () => {
  it("keeps Game.iso and Game.zip as distinct unmatched entries", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-basename-"));
    await fs.promises.writeFile(path.join(tmpDir, "Game.iso"), "x");
    await fs.promises.writeFile(path.join(tmpDir, "Game.zip"), "x");
    const rootFolder: RootFolder = { ...mockRootFolder, id: "rf-basename", path: tmpDir };

    const { storage } = await import("../storage.js");
    vi.mocked(storage.getRootFolder).mockResolvedValue(rootFolder);
    vi.mocked(storage.getGameFiles).mockResolvedValue([]);
    vi.mocked(storage.addGameFile).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGame).mockResolvedValue(undefined as never);
    vi.mocked(storage.touchRootFolderScanned).mockResolvedValue(undefined);
    vi.mocked(storage.getGameByIgdbId).mockResolvedValue(undefined);
    vi.mocked(storage.addGame).mockImplementation(
      async (g) => ({ id: `game-${g.igdbId}`, ...g }) as unknown as Game
    );

    const { igdbClient } = await import("../igdb.js");
    // Only a weak match for either — both land in the unmatched queue with id 99 offered.
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 99, name: "Totally Unrelated Title" },
    ] as never);

    await scanRootFolderById("rf-basename", "user-1");

    const beforeMatch = getAllUnmatched().filter((e) => e.rootFolderId === "rf-basename");
    expect(beforeMatch.map((e) => e.folderName).sort()).toEqual(["Game.iso", "Game.zip"]);
    expect(new Set(beforeMatch.map((e) => e.absolutePath)).size).toBe(2);

    // Resolving Game.iso must not clear Game.zip's queued entry too.
    vi.mocked(igdbClient.getGameById).mockResolvedValueOnce({
      id: 99,
      name: "Totally Unrelated Title",
    } as never);
    await matchUnmatchedFolder("rf-basename", "Game.iso", 99, "user-1");

    const afterMatch = getAllUnmatched().filter((e) => e.rootFolderId === "rf-basename");
    expect(afterMatch.map((e) => e.folderName)).toEqual(["Game.zip"]);
  });
});

describe("existing game libraryPath handling", () => {
  it("preserves an already-managed libraryPath instead of overwriting it", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-libpath-"));
    await fs.promises.mkdir(path.join(tmpDir, "Portal 2"));
    await fs.promises.writeFile(path.join(tmpDir, "Portal 2", "setup.exe"), "x");
    const rootFolder: RootFolder = { ...mockRootFolder, id: "rf-libpath", path: tmpDir };

    const { storage } = await import("../storage.js");
    vi.mocked(storage.getRootFolder).mockResolvedValue(rootFolder);
    vi.mocked(storage.getGameFiles).mockResolvedValue([]);
    vi.mocked(storage.addGameFile).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGame).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGameStatus).mockResolvedValue(undefined as never);
    vi.mocked(storage.touchRootFolderScanned).mockResolvedValue(undefined);
    // Already owned AND already has a managed libraryPath from a prior import.
    vi.mocked(storage.getGameByIgdbId).mockResolvedValue({
      id: "managed-game",
      status: "owned",
      igdbId: 7,
      libraryPath: "/data/library/Portal 2",
    } as unknown as Game);

    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockResolvedValue([{ id: 7, name: "Portal 2" }] as never);

    // Other tests in this file reuse these same mocks — reset call history
    // so this test only sees calls made by its own scan below.
    vi.mocked(storage.updateGameStatus).mockClear();
    vi.mocked(storage.updateGame).mockClear();

    await scanRootFolderById("rf-libpath", "user-1");

    // Status is already "owned" and libraryPath is already set — neither
    // update call should fire, let alone overwrite the managed path.
    expect(storage.updateGameStatus).not.toHaveBeenCalled();
    expect(storage.updateGame).not.toHaveBeenCalled();
  });

  it("adopts a manual game with the same title instead of adding a duplicate", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-manual-"));
    await fs.promises.mkdir(path.join(tmpDir, "Portal 2"));
    await fs.promises.writeFile(path.join(tmpDir, "Portal 2", "setup.exe"), "x");
    const rootFolder: RootFolder = { ...mockRootFolder, id: "rf-manual", path: tmpDir };

    const { storage } = await import("../storage.js");
    vi.mocked(storage.getRootFolder).mockResolvedValue(rootFolder);
    vi.mocked(storage.getGameFiles).mockResolvedValue([]);
    vi.mocked(storage.addGameFile).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGameStatus).mockResolvedValue(undefined as never);
    vi.mocked(storage.touchRootFolderScanned).mockResolvedValue(undefined);
    vi.mocked(storage.getGameByIgdbId).mockResolvedValue(undefined);
    const manual = {
      id: "manual-1",
      title: "Portal 2",
      igdbId: null,
      status: "wanted",
      summary: "My own summary",
      coverUrl: null,
      genres: [],
      platforms: [],
    };
    vi.mocked(storage.getUserGames).mockResolvedValue([manual] as unknown as Game[]);
    vi.mocked(storage.updateGame).mockImplementation(
      async (_id, updates) => ({ ...manual, ...updates }) as unknown as Game
    );
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      {
        id: 7,
        name: "Portal 2",
        first_release_date: 1577836800,
        summary: "IGDB summary",
        cover: { url: "//images.igdb.com/t_thumb/abc.jpg" },
        genres: [{ name: "Puzzle" }],
        platforms: [{ name: "PC (Microsoft Windows)" }],
      },
    ] as never);
    vi.mocked(storage.addGame).mockClear();
    vi.mocked(storage.updateGame).mockClear();

    await scanRootFolderById("rf-manual", "user-1");

    expect(storage.addGame).not.toHaveBeenCalled();
    const adoption = vi
      .mocked(storage.updateGame)
      .mock.calls.find(([id, u]) => id === "manual-1" && "igdbId" in u)![1];
    expect(adoption).toMatchObject({
      igdbId: 7,
      coverUrl: "https://images.igdb.com/t_cover_big/abc.jpg",
      genres: ["Puzzle"],
      platforms: ["PC (Microsoft Windows)"],
    });
    // User-entered values are kept; delay tracking starts from IGDB's date.
    expect(adoption).not.toHaveProperty("summary");
    expect(adoption).not.toHaveProperty("releaseDate");
    expect(adoption).toMatchObject({ originalReleaseDate: "2020-01-01" });
    vi.mocked(storage.getUserGames).mockResolvedValue([]);
  });

  it("does not adopt when two manual games share the title", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-manual2-"));
    await fs.promises.mkdir(path.join(tmpDir, "Portal 2"));
    await fs.promises.writeFile(path.join(tmpDir, "Portal 2", "setup.exe"), "x");
    const rootFolder: RootFolder = { ...mockRootFolder, id: "rf-manual2", path: tmpDir };

    const { storage } = await import("../storage.js");
    vi.mocked(storage.getRootFolder).mockResolvedValue(rootFolder);
    vi.mocked(storage.getGameFiles).mockResolvedValue([]);
    vi.mocked(storage.addGameFile).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGameStatus).mockResolvedValue(undefined as never);
    vi.mocked(storage.touchRootFolderScanned).mockResolvedValue(undefined);
    vi.mocked(storage.getGameByIgdbId).mockResolvedValue(undefined);
    const manual = { id: "manual-1", title: "Portal 2", igdbId: null, status: "wanted" };
    const other = { id: "manual-2", title: "portal 2", igdbId: null, status: "wanted" };
    vi.mocked(storage.getUserGames).mockResolvedValue([manual, other] as unknown as Game[]);
    vi.mocked(storage.updateGame).mockImplementation(
      async (_id, updates) => ({ ...manual, ...updates }) as unknown as Game
    );
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockResolvedValue([{ id: 7, name: "Portal 2" }] as never);
    vi.mocked(storage.addGame).mockClear();
    vi.mocked(storage.addGameFile).mockClear();
    vi.mocked(storage.updateGame).mockClear();

    await scanRootFolderById("rf-manual2", "user-1");

    expect(storage.updateGame).not.toHaveBeenCalledWith("manual-1", { igdbId: 7 });
    expect(storage.updateGame).not.toHaveBeenCalledWith("manual-2", { igdbId: 7 });
    // The folder stays in Needs Review instead of creating or attaching to a game.
    expect(storage.addGame).not.toHaveBeenCalled();
    expect(storage.addGameFile).not.toHaveBeenCalled();
    expect(
      getAllUnmatched().some((e) => e.rootFolderId === "rf-manual2" && e.folderName === "Portal 2")
    ).toBe(true);
    vi.mocked(storage.getUserGames).mockResolvedValue([]);
  });

  it("keeps a playing game's status when a scan finds its folder", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-playing-"));
    await fs.promises.mkdir(path.join(tmpDir, "Portal 2"));
    await fs.promises.writeFile(path.join(tmpDir, "Portal 2", "setup.exe"), "x");
    const rootFolder: RootFolder = { ...mockRootFolder, id: "rf-playing", path: tmpDir };

    const { storage } = await import("../storage.js");
    vi.mocked(storage.getRootFolder).mockResolvedValue(rootFolder);
    vi.mocked(storage.getGameFiles).mockResolvedValue([]);
    vi.mocked(storage.addGameFile).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGame).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGameStatus).mockResolvedValue(undefined as never);
    vi.mocked(storage.touchRootFolderScanned).mockResolvedValue(undefined);
    vi.mocked(storage.getGameByIgdbId).mockResolvedValue({
      id: "playing-game",
      status: "playing",
      igdbId: 7,
      libraryPath: null,
    } as unknown as Game);

    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockResolvedValue([{ id: 7, name: "Portal 2" }] as never);

    vi.mocked(storage.updateGameStatus).mockClear();
    vi.mocked(storage.updateGame).mockClear();

    await scanRootFolderById("rf-playing", "user-1");

    expect(storage.updateGameStatus).not.toHaveBeenCalled();
    // The discovered folder is still recorded on the game.
    expect(storage.updateGame).toHaveBeenCalledWith("playing-game", {
      libraryPath: path.join(tmpDir, "Portal 2"),
    });
  });
});

describe("matchUnmatchedFolder with release-style folder names", () => {
  const folderName = "Absolum v1.01 [CUSA53342] [EUR]";

  async function scanReleaseFolder(rootFolderId: string) {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-release-"));
    await fs.promises.mkdir(path.join(tmpDir, folderName));
    await fs.promises.writeFile(path.join(tmpDir, folderName, "game.pkg"), "x");
    const rootFolder: RootFolder = { ...mockRootFolder, id: rootFolderId, path: tmpDir };

    const { storage } = await import("../storage.js");
    vi.mocked(storage.getRootFolder).mockResolvedValue(rootFolder);
    vi.mocked(storage.getGameFiles).mockResolvedValue([]);
    vi.mocked(storage.addGameFile).mockResolvedValue(undefined as never);
    vi.mocked(storage.updateGame).mockResolvedValue(undefined as never);
    vi.mocked(storage.touchRootFolderScanned).mockResolvedValue(undefined);
    vi.mocked(storage.getGameByIgdbId).mockResolvedValue(undefined);
    vi.mocked(storage.addGame).mockImplementation(
      async (g) => ({ id: `game-${g.igdbId}`, ...g }) as unknown as Game
    );

    const { igdbClient } = await import("../igdb.js");
    // IGDB only knows the game under its cleaned title; the raw release name
    // finds nothing, which is what happened in production.
    vi.mocked(igdbClient.searchGames).mockImplementation(async (query: string) =>
      query === folderName ? [] : ([{ id: 314, name: "Absolum Deluxe Something" }] as never)
    );
    vi.mocked(igdbClient.getGameById).mockResolvedValue({
      id: 314,
      name: "Absolum Deluxe Something",
    } as never);

    await scanRootFolderById(rootFolderId, "user-1");
    const entry = getAllUnmatched().find(
      (e) => e.rootFolderId === rootFolderId && e.folderName === folderName
    );
    expect(entry?.candidates.map((c) => c.igdbId)).toEqual([314]);
    return igdbClient;
  }

  it("accepts a candidate the scan offered even when the raw name finds nothing", async () => {
    await scanReleaseFolder("rf-release-ok");

    const result = await matchUnmatchedFolder("rf-release-ok", folderName, 314, "user-1");

    expect(result.gameId).toBe("game-314");
    expect(getAllUnmatched().some((e) => e.rootFolderId === "rf-release-ok")).toBe(false);
  });

  it("rejects an IGDB id the scan did not offer for that folder", async () => {
    const igdbClient = await scanReleaseFolder("rf-release-bad");
    vi.mocked(igdbClient.getGameById).mockClear();

    await expect(matchUnmatchedFolder("rf-release-bad", folderName, 999, "user-1")).rejects.toThrow(
      /not found in top candidates/i
    );
    expect(igdbClient.getGameById).not.toHaveBeenCalled();
  });

  it("matches a game the user found by searching a name of their own", async () => {
    const igdbClient = await scanReleaseFolder("rf-release-search");
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 777, name: "Absolum", first_release_date: 1735689600 },
    ] as never);
    vi.mocked(igdbClient.getGameById).mockResolvedValue({ id: 777, name: "Absolum" } as never);

    const candidates = await searchUnmatchedFolder("rf-release-search", folderName, "Absolum");

    expect(igdbClient.searchGames).toHaveBeenLastCalledWith("Absolum", 10);
    expect(candidates).toEqual([
      { igdbId: 777, name: "Absolum", releaseYear: 2025, coverUrl: null },
    ]);
    // The searched result replaces the scan's guesses, so it can now be matched.
    const result = await matchUnmatchedFolder("rf-release-search", folderName, 777, "user-1");
    expect(result.gameId).toBe("game-777");
  });

  it("ranks name-search results by title score, then by the year typed", async () => {
    const igdbClient = await scanReleaseFolder("rf-release-rank");
    const at = (year: number) => Date.UTC(year, 5, 1) / 1000;
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 1, name: "Portal 2", first_release_date: at(2011) },
      { id: 2, name: "Portal: Prelude", first_release_date: at(2008) },
      { id: 3, name: "Portal", first_release_date: at(2007) },
      { id: 4, name: "Portal", first_release_date: at(2022) },
    ] as never);

    const plain = await searchUnmatchedFolder("rf-release-rank", folderName, "Portal");
    expect(plain.map((c) => c.igdbId)).toEqual([3, 4, 1, 2]);

    // A year in the typed name breaks the tie between two games with the same title.
    const withYear = await searchUnmatchedFolder("rf-release-rank", folderName, "Portal (2022)");
    expect(withYear.map((c) => c.igdbId)).toEqual([4, 3, 1, 2]);
  });

  it("scores a hyphenated typed title whole, not as a release group suffix", async () => {
    const igdbClient = await scanReleaseFolder("rf-release-hyphen");
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 1, name: "X" },
      { id: 2, name: "X-Men" },
    ] as never);

    const found = await searchUnmatchedFolder("rf-release-hyphen", folderName, "X-Men (2000)");

    expect(found.map((c) => c.igdbId)).toEqual([2, 1]);
  });

  it("keeps a typed standalone year as part of the title", async () => {
    const igdbClient = await scanReleaseFolder("rf-release-f1");
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 1, name: "F1" },
      { id: 2, name: "F1 2020" },
    ] as never);

    const found = await searchUnmatchedFolder("rf-release-f1", folderName, "F1 2020");

    expect(found.map((c) => c.igdbId)).toEqual([2, 1]);
  });

  it("still accepts a candidate offered before a later name search", async () => {
    // Another tab still shows the scan's list after this one searched a name.
    const igdbClient = await scanReleaseFolder("rf-release-two-tabs");
    vi.mocked(igdbClient.searchGames).mockResolvedValue([{ id: 777, name: "Absolum" }] as never);
    await searchUnmatchedFolder("rf-release-two-tabs", folderName, "Absolum");

    const result = await matchUnmatchedFolder("rf-release-two-tabs", folderName, 314, "user-1");

    expect(result.gameId).toBe("game-314");
  });

  it("drops search results when a rescan rebuilt the entry meanwhile", async () => {
    const igdbClient = await scanReleaseFolder("rf-release-race");
    vi.mocked(igdbClient.searchGames).mockImplementation(async () => {
      // A rescan clears and rebuilds the review list while IGDB answers.
      clearUnmatched("rf-release-race", folderName);
      return [{ id: 777, name: "Absolum" }] as never;
    });

    await expect(searchUnmatchedFolder("rf-release-race", folderName, "Absolum")).rejects.toThrow(
      /no matching unmatched entry/i
    );
  });

  it("refuses to search for a folder that is not awaiting review", async () => {
    await expect(searchUnmatchedFolder("rf-unknown", "Nope", "Absolum")).rejects.toThrow(
      /no matching unmatched entry/i
    );
  });
});

describe("scanRootFolderById Nintendo Switch dumps", () => {
  it("matches flat .nsp/.xci files and attaches their update and DLC to the base game", async () => {
    const { storage } = await import("../storage.js");
    const { igdbClient } = await import("../igdb.js");
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-switch-"));
    const base = "Hades [0100535012974000][v0].nsp";
    const update = "Hades [0100535012974800][v65536].nsp";
    const dlc = "Bonus Pack Alpha [0100535012975001][v0].nsp";
    for (const f of [base, update, dlc]) await fs.promises.writeFile(path.join(dir, f), "x");

    vi.mocked(storage.getRootFolder).mockReset();
    vi.mocked(storage.getRootFolder).mockResolvedValue({
      ...mockRootFolder,
      id: "rf-switch",
      path: dir,
    });
    vi.mocked(storage.getAllGames).mockResolvedValue([]);
    vi.mocked(storage.getGameByIgdbId).mockResolvedValue(undefined);
    vi.mocked(storage.getGameFiles).mockResolvedValue([]);
    vi.mocked(storage.addGame).mockResolvedValue({ id: "g-hades" } as Game);
    vi.mocked(storage.addGameFile).mockClear();
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 1, name: "Hades", platforms: [{ id: 130, name: "Nintendo Switch" }] } as never,
    ]);

    await scanRootFolderById("rf-switch", "user-1");

    // The title id is not part of the query, and the Switch platform is tried first.
    expect(igdbClient.searchGames).toHaveBeenCalledWith("Hades", 10, { platformId: 130 });
    expect(getAllUnmatched().filter((e) => e.rootFolderId === "rf-switch")).toEqual([]);
    expect(storage.addGame).toHaveBeenCalledTimes(1);
    const added = vi
      .mocked(storage.addGameFile)
      .mock.calls.map(([f]) => [f.originalName, f.category]);
    expect(added).toEqual(
      expect.arrayContaining([
        [base, "main"],
        [update, "update"],
        [dlc, "dlc"],
      ])
    );
    expect(vi.mocked(storage.addGameFile).mock.calls.every(([f]) => f.gameId === "g-hades")).toBe(
      true
    );
    await fs.promises.rm(dir, { recursive: true, force: true });
  });

  it("registers the family of a base dump inside a folder so a sibling DLC file attaches", async () => {
    const { storage } = await import("../storage.js");
    const { igdbClient } = await import("../igdb.js");
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-switch-"));
    const base = "Hades [0100535012974000][v0].nsp";
    const dlc = "Bonus Pack Alpha [0100535012975001][v0].nsp";
    await fs.promises.mkdir(path.join(dir, "Hades"));
    await fs.promises.writeFile(path.join(dir, "Hades", base), "x");
    await fs.promises.writeFile(path.join(dir, dlc), "x");
    vi.mocked(storage.getRootFolder).mockReset();
    vi.mocked(storage.getRootFolder).mockResolvedValue({
      ...mockRootFolder,
      id: "rf-switch-dir",
      path: dir,
    });
    vi.mocked(storage.getAllGames).mockResolvedValue([]);
    vi.mocked(storage.getGameByIgdbId).mockResolvedValue(undefined);
    vi.mocked(storage.getGameFiles).mockResolvedValue([]);
    vi.mocked(storage.addGame).mockReset();
    vi.mocked(storage.addGame).mockResolvedValue({ id: "g-hades" } as Game);
    vi.mocked(storage.addGameFile).mockClear();
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 1, name: "Hades", platforms: [{ id: 130, name: "Nintendo Switch" }] } as never,
    ]);

    await scanRootFolderById("rf-switch-dir", "user-1");

    expect(storage.addGame).toHaveBeenCalledTimes(1);
    const added = vi
      .mocked(storage.addGameFile)
      .mock.calls.map(([f]) => [f.originalName, f.gameId]);
    expect(added).toEqual(
      expect.arrayContaining([
        [base, "g-hades"],
        [dlc, "g-hades"],
      ])
    );
    await fs.promises.rm(dir, { recursive: true, force: true });
  });

  it("falls back to an unfiltered search when the Switch-filtered results are weak", async () => {
    const { storage } = await import("../storage.js");
    const { igdbClient } = await import("../igdb.js");
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-switch-"));
    await fs.promises.writeFile(path.join(dir, "Hades [0100535012974000][v0].nsp"), "x");
    vi.mocked(storage.getRootFolder).mockReset();
    vi.mocked(storage.getRootFolder).mockResolvedValue({
      ...mockRootFolder,
      id: "rf-switch-weak",
      path: dir,
    });
    vi.mocked(storage.addGame).mockResolvedValue({ id: "g-hades" } as Game);
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames)
      .mockResolvedValueOnce([{ id: 2, name: "Hades Rival Quest" } as never])
      .mockResolvedValueOnce([{ id: 1, name: "Hades" } as never]);

    await scanRootFolderById("rf-switch-weak", "user-1");

    expect(igdbClient.searchGames).toHaveBeenCalledTimes(2);
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 1 });
    await fs.promises.rm(dir, { recursive: true, force: true });
  });
});

describe("scanRootFolderById IGDB matching hints", () => {
  const unix = (y: number) => Math.floor(Date.UTC(y, 5, 1) / 1000);

  async function scanFolder(folder: string) {
    const { storage } = await import("../storage.js");
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "questarr-hints-"));
    await fs.promises.mkdir(path.join(dir, folder));
    await fs.promises.writeFile(path.join(dir, folder, "setup.exe"), "x");
    vi.mocked(storage.getRootFolder).mockReset();
    vi.mocked(storage.getRootFolder).mockResolvedValue({
      ...mockRootFolder,
      id: "rf-hints",
      path: dir,
    });
    vi.mocked(storage.getAllGames).mockResolvedValue([]);
    vi.mocked(storage.getIgnoredScanFolders).mockResolvedValue([]);
    vi.mocked(storage.getGameByIgdbId).mockResolvedValue(undefined);
    vi.mocked(storage.getGameFiles).mockResolvedValue([]);
    vi.mocked(storage.addGame).mockClear();
    vi.mocked(storage.addGame).mockImplementation(
      async (g) => ({ id: `game-${g.igdbId}`, ...g }) as unknown as Game
    );
    clearUnmatched("rf-hints");
    await scanRootFolderById("rf-hints", "user-1");
    await fs.promises.rm(dir, { recursive: true, force: true });
  }

  it("asks IGDB for ten candidates and drops the year from the query", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 5, name: "Celeste", first_release_date: unix(2018) } as never,
    ]);

    await scanFolder("Celeste (2018)");

    expect(igdbClient.searchGames).toHaveBeenCalledWith("Celeste", 10);
    const { storage } = await import("../storage.js");
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 5 });
  });

  it("finds the game even when IGDB lists it behind its sequels", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 11, name: "Portal 2", first_release_date: unix(2011) },
      { id: 12, name: "Portal Stories: Mel", first_release_date: unix(2015) },
      { id: 13, name: "Portal: Still Alive", first_release_date: unix(2008) },
      { id: 14, name: "Portal Reloaded", first_release_date: unix(2022) },
      { id: 15, name: "Portal Knights", first_release_date: unix(2017) },
      { id: 16, name: "Portal", first_release_date: unix(2007) },
    ] as never);

    await scanFolder("Portal (2007)");

    const { storage } = await import("../storage.js");
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 16 });
  });

  it("uses the year to choose between games of the same name", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 21, name: "Prey", first_release_date: unix(2017) },
      { id: 22, name: "Prey", first_release_date: unix(2006) },
    ] as never);

    await scanFolder("Prey (2006)");

    const { storage } = await import("../storage.js");
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 22 });
  });

  it("matches a folder that carries an IGDB id without searching", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.getGameById).mockResolvedValueOnce({
      id: 1234,
      name: "Totally Different Name",
    } as never);

    await scanFolder("Whatever Folder {igdb-1234}");

    expect(igdbClient.getGameById).toHaveBeenCalledWith(1234);
    expect(igdbClient.searchGames).not.toHaveBeenCalled();
    const { storage } = await import("../storage.js");
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 1234 });
  });

  it("resolves a Steam app id tag to its IGDB game", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.getGameIdBySteamAppId).mockResolvedValueOnce(77);
    vi.mocked(igdbClient.getGameById).mockResolvedValueOnce({
      id: 77,
      name: "Half-Life 2",
    } as never);

    await scanFolder("hl2 [steam-220]");

    expect(igdbClient.getGameIdBySteamAppId).toHaveBeenCalledWith(220);
    const { storage } = await import("../storage.js");
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 77 });
  });

  it("falls back to the title search when the tagged id is unknown to IGDB", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockResolvedValue([{ id: 31, name: "Hades" }] as never);
    vi.mocked(igdbClient.getGameById).mockResolvedValueOnce(null);

    await scanFolder("Hades {igdb-999999}");

    expect(igdbClient.searchGames).toHaveBeenCalledWith("Hades", 10);
    const { storage } = await import("../storage.js");
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 31 });
  });

  it("does not skip the unfiltered search after a weak platform match", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockImplementation(async (_q, _l, options) =>
      options?.platformId
        ? ([
            // title score ~0.77 (word overlap + prefix)
            { id: 51, name: "Super Hades Gold", first_release_date: unix(2020) },
          ] as never)
        : ([{ id: 52, name: "Super Hades", first_release_date: unix(2020) }] as never)
    );

    await scanFolder("Super Hades (2020) [0100535012974000][v0].nsp");

    expect(igdbClient.searchGames).toHaveBeenCalledWith("Super Hades", 10);
    const { storage } = await import("../storage.js");
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 52 });
  });

  it("sends a moderate title match to review even when the year agrees", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    // title score ~0.77: the matching year must not auto-link it
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 61, name: "Super Hades Gold", first_release_date: unix(2020) },
    ] as never);
    const { storage } = await import("../storage.js");
    vi.mocked(storage.addGame).mockClear();

    await scanFolder("Super Hades (2020)");

    expect(storage.addGame).not.toHaveBeenCalled();
    const entry = getAllUnmatched().find((e) => e.rootFolderId === "rf-hints");
    expect(entry?.candidates.map((c) => c.igdbId)).toEqual([61]);
  });

  it("prefers the better unfiltered title over a weaker filtered one with the right year", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockImplementation(async (_q, _l, options) =>
      options?.platformId
        ? ([
            { id: 71, name: "Alpha Beta Gamma Delta X Y", first_release_date: unix(2020) },
          ] as never)
        : ([{ id: 72, name: "Alpha Beta Gamma", first_release_date: unix(2019) }] as never)
    );

    // filtered: title ~0.77; unfiltered: title 0.85, other year
    await scanFolder("Alpha Beta Gamma Delta (2020) [0100535012974000][v0].nsp");

    const { storage } = await import("../storage.js");
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 72 });
  });

  it("keeps the unfiltered result when titles tie and only its year matches", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockImplementation(async (_q, _l, options) =>
      options?.platformId
        ? ([{ id: 91, name: "Super Hades Gold", first_release_date: unix(2019) }] as never)
        : ([{ id: 92, name: "Super Hades Gold", first_release_date: unix(2020) }] as never)
    );
    const { storage } = await import("../storage.js");
    vi.mocked(storage.addGame).mockClear();

    // both titles score ~0.77 (below auto-match): the year-matching one must be offered
    await scanFolder("Super Hades (2020) [0100535012974000][v0].nsp");

    expect(storage.addGame).not.toHaveBeenCalled();
    const entry = getAllUnmatched().find((e) => e.rootFolderId === "rf-hints");
    expect(entry?.candidates.map((c) => c.igdbId)).toEqual([92]);
  });

  it("never lets a matching year outrank a better title", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      // title 0.9, same year as the folder
      { id: 81, name: "Alpha Beta Gamma Delta X", first_release_date: unix(2020) },
      // exact title, other year
      { id: 82, name: "Alpha Beta Gamma Delta", first_release_date: unix(2019) },
    ] as never);

    await scanFolder("Alpha Beta Gamma Delta (2020)");

    const { storage } = await import("../storage.js");
    expect(vi.mocked(storage.addGame).mock.calls.at(-1)?.[0]).toMatchObject({ igdbId: 82 });
  });

  it("gives each review candidate its small IGDB cover", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      {
        id: 91,
        name: "Cover Quest Remake",
        cover: { url: "//images.igdb.com/igdb/image/upload/t_thumb/co1abc.jpg" },
      },
      { id: 92, name: "Cover Quest Sequel" },
      // not an IGDB image host: never handed to the browser
      { id: 93, name: "Cover Quest Odd", cover: { url: "//evil.example/t_thumb/x.jpg" } },
    ] as never);

    await scanFolder("Cover Quest");

    const entry = getAllUnmatched().find((e) => e.rootFolderId === "rf-hints");
    expect(entry?.candidates.map((c) => [c.igdbId, c.coverUrl])).toEqual([
      [91, "https://images.igdb.com/igdb/image/upload/t_cover_small/co1abc.jpg"],
      [92, null],
      [93, null],
    ]);
  });

  it("lists the likeliest candidates first for review", async () => {
    const { igdbClient } = await import("../igdb.js");
    vi.mocked(igdbClient.searchGames).mockReset();
    vi.mocked(igdbClient.searchGames).mockResolvedValue([
      { id: 41, name: "Totally Other Thing" },
      { id: 42, name: "Obscure Quest Remake" },
    ] as never);

    await scanFolder("Obscure Quest");

    const entry = getAllUnmatched().find((e) => e.rootFolderId === "rf-hints");
    expect(entry?.candidates.map((c) => c.igdbId)).toEqual([42, 41]);
  });
});

describe("library-scanner rebaseGameFiles", () => {
  it("switches the path prefix of the rows under the old folder and leaves the others alone", async () => {
    const { storage } = await import("../storage.js");
    vi.mocked(storage.getGameFiles).mockResolvedValueOnce([
      { id: "f1", filePath: "/lib/Xbox/Halo/disc/a.iso" },
      { id: "f2", filePath: "/lib/Xbox/Halo/b.iso" },
      { id: "f3", filePath: "/lib/Xbox/Halo-Update/u.iso" },
      { id: "f4", filePath: "/elsewhere/dlc.zip" },
    ] as never);
    const updated = await rebaseGameFiles("g1", "/lib/PC/Halo", "/lib/Xbox/Halo");
    expect(updated).toBe(2);
    expect(storage.updateGameFilePath).toHaveBeenCalledWith(
      "f1",
      path.resolve("/lib/PC/Halo", "disc", "a.iso")
    );
    expect(storage.updateGameFilePath).toHaveBeenCalledWith(
      "f2",
      path.resolve("/lib/PC/Halo", "b.iso")
    );
    expect(storage.updateGameFilePath).toHaveBeenCalledTimes(2);
  });

  it("also follows rows stored under the canonical spelling of a symlinked library", async () => {
    const { storage } = await import("../storage.js");
    vi.mocked(storage.updateGameFilePath).mockClear();
    vi.mocked(storage.getGameFiles).mockResolvedValueOnce([
      { id: "f1", filePath: "/mnt/real/PS2/Game/a.iso" },
      { id: "f2", filePath: "/games/PS2/Game/b.iso" },
      { id: "f3", filePath: "/mnt/real/PS2/Game-Update/u.iso" },
    ] as never);
    const updated = await rebaseGameFiles("g1", "/games/PC/Game", "/games/PS2/Game", {
      from: "/mnt/real/PS2/Game",
      to: "/mnt/real/PC/Game",
    });
    expect(updated).toBe(2);
    expect(storage.updateGameFilePath).toHaveBeenCalledWith(
      "f1",
      path.resolve("/mnt/real/PC/Game", "a.iso")
    );
    expect(storage.updateGameFilePath).toHaveBeenCalledWith(
      "f2",
      path.resolve("/games/PC/Game", "b.iso")
    );
  });
});
