import { beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";

const { fsMock, rommMock } = vi.hoisted(() => ({
  fsMock: {
    ensureDir: vi.fn().mockResolvedValue(undefined),
    pathExists: vi.fn().mockResolvedValue(false),
    stat: vi.fn().mockResolvedValue({ isDirectory: () => false }),
    readdir: vi.fn().mockResolvedValue([]),
  },
  rommMock: {
    isRommPlatformFoldersEnabled: vi.fn<() => Promise<boolean>>(),
    requestRommScanAfterImport: vi.fn(),
  },
}));

vi.mock("fs-extra", () => ({ default: fsMock }));
vi.mock("../downloaders.js", () => ({ DownloaderManager: { getDownloadDetails: vi.fn() } }));
vi.mock("../romm.js", () => rommMock);

import { ImportManager } from "../services/ImportManager.js";
import { isValidRommSlug, ROMM_SLUG_BY_IGDB_PLATFORM_ID } from "../../shared/romm-platforms.js";
import { makeImportConfig } from "./helpers/import-test-helpers.js";

function planFor(
  platforms: unknown[],
  downloadTitle = "Some.Game-GRP",
  targetPlatformId: number | null = null,
  importPlatformIds: number[] = []
) {
  const storage = {
    getGameDownload: vi.fn().mockResolvedValue({
      id: "dl-1",
      gameId: "g1",
      downloaderId: "d1",
      downloadHash: "abc",
      downloadTitle,
    }),
    getGame: vi.fn().mockResolvedValue({
      id: "g1",
      title: "Some Game",
      userId: "u1",
      platforms,
      targetPlatformId,
    }),
    getImportConfig: vi
      .fn()
      .mockResolvedValue(makeImportConfig({ libraryRoot: "/roms", importPlatformIds })),
    getDownloader: vi.fn().mockResolvedValue(undefined),
  };
  const manager = new ImportManager(
    storage as never, // NOSONAR
    { translatePath: vi.fn(), getConfiguredRoots: vi.fn().mockResolvedValue([]) } as never, // NOSONAR
    {} as never, // NOSONAR
    {} as never // NOSONAR
  );
  return manager.planConfirmImport("dl-1");
}

describe("RomM platform folders", () => {
  beforeEach(() => {
    rommMock.isRommPlatformFoldersEnabled.mockResolvedValue(true);
  });

  it("uses the RomM slug of the game's platform", async () => {
    expect((await planFor([{ id: 19, name: "Super Nintendo" }])).proposedPath).toBe(
      path.normalize("/roms/snes/Some Game")
    );
    expect((await planFor([8])).proposedPath).toBe(path.normalize("/roms/ps2/Some Game"));
  });

  it("prefers the platform named in the release", async () => {
    expect((await planFor([6], "Some.Game.NSW-GRP")).proposedPath).toBe(
      path.normalize("/roms/switch/Some Game")
    );
  });

  it("uses the chosen target platform before defaulting to win", async () => {
    expect((await planFor(["Super Nintendo"], "Some.Game-GRP", 19)).proposedPath).toBe(
      path.normalize("/roms/snes/Some Game")
    );
  });

  it("puts Switch 2 games in switch-2, not win (#1393)", async () => {
    expect((await planFor([{ id: 508, name: "Nintendo Switch 2" }])).proposedPath).toBe(
      path.normalize("/roms/switch-2/Some Game")
    );
    expect((await planFor([6], "Some.Game.Switch.2-GRP")).proposedPath).toBe(
      path.normalize("/roms/switch-2/Some Game")
    );
  });

  it("keeps the game's platform when it is outside the allowed platforms (#1393)", async () => {
    expect((await planFor([508], "Some.Game-GRP", null, [6])).proposedPath).toBe(
      path.normalize("/roms/switch-2/Some Game")
    );
  });

  it("puts PC games in win", async () => {
    expect((await planFor([])).proposedPath).toBe(path.normalize("/roms/win/Some Game"));
    expect((await planFor([6])).proposedPath).toBe(path.normalize("/roms/win/Some Game"));
  });

  it("keeps the readable folder for a platform RomM has no slug for", async () => {
    expect((await planFor([9999])).proposedPath).toBe(path.normalize("/roms/PC/Some Game"));
  });

  it("keeps readable folder names when the option is off", async () => {
    rommMock.isRommPlatformFoldersEnabled.mockResolvedValue(false);
    expect((await planFor([19])).proposedPath).toBe(path.normalize("/roms/SNES/Some Game"));
  });
});

describe("RomM platform folders in the naming preview", () => {
  it("shows the same folder as a real import", async () => {
    const storage = {
      getImportConfig: vi.fn().mockResolvedValue(makeImportConfig({ libraryRoot: "/roms" })),
      getUserGames: vi
        .fn()
        .mockResolvedValue([{ id: "g1", title: "Some Game", platforms: [{ id: 19 }] }]),
    };
    const manager = new ImportManager(
      storage as never, // NOSONAR
      {} as never, // NOSONAR
      {} as never, // NOSONAR
      {} as never // NOSONAR
    );

    rommMock.isRommPlatformFoldersEnabled.mockResolvedValue(true);
    const withRomm = await manager.previewNaming("{Platform}/{Title}", "u1");
    expect(withRomm[0]?.fullPath).toBe(path.normalize("/roms/snes/Some Game"));
    expect(withRomm.at(-1)?.fullPath).toBe(
      path.normalize("/roms/win/The Example Quest_ Remastered")
    );

    rommMock.isRommPlatformFoldersEnabled.mockResolvedValue(false);
    const withoutRomm = await manager.previewNaming("{Platform}/{Title}", "u1");
    expect(withoutRomm[0]?.fullPath).toBe(path.normalize("/roms/SNES/Some Game"));
  });
});

describe("game platform ids", () => {
  it("reads ids, numeric strings, names and objects, and ignores the rest", () => {
    const manager = new ImportManager(
      {} as never, // NOSONAR
      {} as never, // NOSONAR
      {} as never, // NOSONAR
      {} as never // NOSONAR
    );
    expect(
      manager.getGamePlatformIds({
        platforms: [6, "130", "Nintendo Switch 2", { id: 19 }, { id: "20" }, "unknown", null],
      })
    ).toEqual([6, 130, 508, 19, 20]);
    expect(manager.getGamePlatformIds({ platforms: undefined })).toEqual([]);
  });
});

describe("RomM platform table", () => {
  it("uses RomM's universal slugs, which differ from IGDB's for a few platforms", () => {
    expect(ROMM_SLUG_BY_IGDB_PLATFORM_ID[7]).toBe("psx");
    expect(ROMM_SLUG_BY_IGDB_PLATFORM_ID[29]).toBe("genesis");
    expect(ROMM_SLUG_BY_IGDB_PLATFORM_ID[48]).toBe("ps4");
    expect(ROMM_SLUG_BY_IGDB_PLATFORM_ID[86]).toBe("tg16");
    expect(ROMM_SLUG_BY_IGDB_PLATFORM_ID[119]).toBe("neo-geo-pocket");
  });

  it("only holds slugs that are safe folder names", () => {
    for (const slug of Object.values(ROMM_SLUG_BY_IGDB_PLATFORM_ID)) {
      expect(isValidRommSlug(slug)).toBe(true);
    }
    for (const bad of ["../x", "a/b", "A", "", ".hidden", "a\\b", "x..y"]) {
      expect(isValidRommSlug(bad)).toBe(false);
    }
  });
});
