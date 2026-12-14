import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";

const { storageMock, managerMock, scannerMock, pathSecurityMock, rommMock } = vi.hoisted(() => ({
  rommMock: {
    isRommPlatformFoldersEnabled: vi.fn<() => Promise<boolean>>(),
    requestRommScanAfterImport: vi.fn(),
  },
  pathSecurityMock: { isSensitivePath: vi.fn<(p: string) => Promise<boolean>>() },
  storageMock: {
    getImportConfig: vi.fn(),
    getGame: vi.fn(),
    updateGame: vi.fn().mockResolvedValue(undefined),
  },
  managerMock: {
    isPlatformFolderName: vi.fn<(n: string) => boolean>(),
    resolveLibraryPlatformFolder: vi.fn(),
    acquireGameLock: vi.fn(async () => () => undefined),
  },
  scannerMock: { replaceGameFilesFromPath: vi.fn().mockResolvedValue(1) },
}));

vi.mock("../storage.js", () => ({ storage: storageMock }));
vi.mock("../services/index.js", () => ({ importManager: managerMock }));
vi.mock("../romm.js", () => rommMock);
vi.mock("../library-scanner.js", () => scannerMock);
vi.mock("../path-security.js", () => pathSecurityMock);

import {
  PlatformRelocationError,
  previewPlatformRelocation,
  relocateGameToPlatform,
} from "../platform-relocation.js";

let root: string;

function game(over: Record<string, unknown> = {}) {
  return {
    id: "g1",
    userId: "u1",
    platforms: [{ id: 12 }],
    libraryPath: path.join(root, "Xbox 360", "Halo (EU)"),
    ...over,
  };
}

describe("platform relocation", () => {
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "platform-reloc-"));
    await fs.ensureDir(path.join(root, "Xbox 360", "Halo (EU)"));
    await fs.writeFile(path.join(root, "Xbox 360", "Halo (EU)", "a.iso"), "x");
    vi.clearAllMocks();
    pathSecurityMock.isSensitivePath.mockResolvedValue(false);
    rommMock.isRommPlatformFoldersEnabled.mockResolvedValue(false);
    storageMock.getImportConfig.mockResolvedValue({ libraryRoot: root, importPlatformIds: [] });
    storageMock.getGame.mockImplementation(async () => game());
    managerMock.isPlatformFolderName.mockImplementation((n) => ["Xbox 360", "PC"].includes(n));
    managerMock.resolveLibraryPlatformFolder.mockResolvedValue("PC");
  });

  afterEach(async () => {
    await fs.remove(root);
  });

  it("proposes the folder of the new platform and keeps the rest of the path", async () => {
    const proposal = await previewPlatformRelocation(game(), "u1", 6);
    expect(proposal).toMatchObject({
      currentFolder: "Xbox 360",
      newFolder: "PC",
      to: path.join(root, "PC", "Halo (EU)"),
      destinationExists: false,
    });
    expect(managerMock.resolveLibraryPlatformFolder).toHaveBeenCalledWith(
      { platforms: [{ id: 12 }], targetPlatformId: 6 },
      []
    );
  });

  it("proposes nothing when the folder already matches or is not a platform folder", async () => {
    managerMock.resolveLibraryPlatformFolder.mockResolvedValue("Xbox 360");
    expect(await previewPlatformRelocation(game(), "u1", 12)).toBeNull();
    managerMock.resolveLibraryPlatformFolder.mockResolvedValue("PC");
    const loose = game({ libraryPath: path.join(root, "Custom", "Halo") });
    expect(await previewPlatformRelocation(loose, "u1", 6)).toBeNull();
    expect(await previewPlatformRelocation(game({ libraryPath: null }), "u1", 6)).toBeNull();
  });

  it("ignores a path outside the library root", async () => {
    const outside = game({ libraryPath: path.join(os.tmpdir(), "Xbox 360", "Halo") });
    expect(await previewPlatformRelocation(outside, "u1", 6)).toBeNull();
  });

  it("moves the files and updates the stored paths", async () => {
    const to = await relocateGameToPlatform("g1", "u1", 6);
    expect(to).toBe(path.join(root, "PC", "Halo (EU)"));
    expect(await fs.pathExists(path.join(root, "PC", "Halo (EU)", "a.iso"))).toBe(true);
    expect(await fs.pathExists(path.join(root, "Xbox 360", "Halo (EU)"))).toBe(false);
    expect(storageMock.updateGame).toHaveBeenCalledWith("g1", { libraryPath: to });
    expect(scannerMock.replaceGameFilesFromPath).toHaveBeenCalledWith(
      "g1",
      to,
      path.join(root, "Xbox 360", "Halo (EU)")
    );
  });

  it("asks RomM to rescan after a move when platform folders are on", async () => {
    rommMock.isRommPlatformFoldersEnabled.mockResolvedValue(true);
    await relocateGameToPlatform("g1", "u1", 6);
    expect(rommMock.requestRommScanAfterImport).toHaveBeenCalledTimes(1);
  });

  it("never overwrites an existing destination", async () => {
    await fs.ensureDir(path.join(root, "PC", "Halo (EU)"));
    await expect(relocateGameToPlatform("g1", "u1", 6)).rejects.toThrow(/already exists/);
    expect(await fs.pathExists(path.join(root, "Xbox 360", "Halo (EU)", "a.iso"))).toBe(true);
    expect(storageMock.updateGame).not.toHaveBeenCalled();
  });

  it("refuses another user's game and sensitive paths", async () => {
    storageMock.getGame.mockResolvedValue(game({ userId: "someone-else" }));
    await expect(relocateGameToPlatform("g1", "u1", 6)).rejects.toBeInstanceOf(
      PlatformRelocationError
    );
    storageMock.getGame.mockImplementation(async () => game());
    pathSecurityMock.isSensitivePath.mockResolvedValue(true);
    await expect(relocateGameToPlatform("g1", "u1", 6)).rejects.toThrow(/sensitive/);
  });

  it("moves everything back when the database write fails", async () => {
    scannerMock.replaceGameFilesFromPath.mockRejectedValueOnce(new Error("db down"));
    await expect(relocateGameToPlatform("g1", "u1", 6)).rejects.toThrow("db down");
    expect(await fs.pathExists(path.join(root, "Xbox 360", "Halo (EU)", "a.iso"))).toBe(true);
    expect(await fs.pathExists(path.join(root, "PC", "Halo (EU)"))).toBe(false);
  });

  it("does nothing for a game without a movable path", async () => {
    storageMock.getGame.mockResolvedValue(game({ libraryPath: null }));
    expect(await relocateGameToPlatform("g1", "u1", 6)).toBeNull();
  });
});
