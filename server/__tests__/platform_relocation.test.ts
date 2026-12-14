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
    updateGame: vi.fn(),
  },
  managerMock: {
    isPlatformFolderName: vi.fn<(n: string) => boolean>(),
    resolveLibraryPlatformFolder: vi.fn(),
    acquireGameLock: vi.fn(async () => () => undefined),
    acquireDestinationLock: vi.fn(async () => () => undefined),
  },
  scannerMock: { rebaseGameFiles: vi.fn().mockResolvedValue(1) },
}));

vi.mock("../storage.js", () => ({ storage: storageMock }));
vi.mock("../services/index.js", () => ({ importManager: managerMock }));
vi.mock("../romm.js", () => rommMock);
vi.mock("../library-scanner.js", () => scannerMock);
vi.mock("../path-security.js", () => pathSecurityMock);

import {
  PlatformRelocationError,
  previewPlatformRelocation,
  changeGameTargetPlatform,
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
    storageMock.updateGame.mockReset();
    storageMock.updateGame.mockImplementation(async () => game());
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

  const target = { targetPlatformId: 6, targetPlatformName: "PC (Microsoft Windows)" };
  const oldDir = () => path.join(root, "Xbox 360", "Halo (EU)");
  const newDir = () => path.join(root, "PC", "Halo (EU)");

  it("moves the files, rebases their rows and saves the target", async () => {
    const result = await changeGameTargetPlatform("g1", "u1", target, true);
    expect(result.relocatedTo).toBe(newDir());
    expect(await fs.pathExists(path.join(newDir(), "a.iso"))).toBe(true);
    expect(await fs.pathExists(oldDir())).toBe(false);
    expect(storageMock.updateGame).toHaveBeenCalledWith("g1", { libraryPath: newDir() });
    expect(storageMock.updateGame).toHaveBeenCalledWith("g1", target);
    expect(scannerMock.rebaseGameFiles).toHaveBeenCalledWith(
      "g1",
      newDir(),
      oldDir(),
      expect.objectContaining({ from: expect.any(String), to: expect.any(String) })
    );
  });

  it("only saves the target when no move is asked for", async () => {
    const result = await changeGameTargetPlatform("g1", "u1", target, false);
    expect(result.relocatedTo).toBeNull();
    expect(await fs.pathExists(oldDir())).toBe(true);
    expect(storageMock.updateGame).toHaveBeenCalledTimes(1);
  });

  it("holds the game lock until the target is saved", async () => {
    const events: string[] = [];
    managerMock.acquireGameLock.mockImplementationOnce(async () => () => events.push("release"));
    storageMock.updateGame.mockImplementation(
      async (_id: string, data: Record<string, unknown>) => {
        if ("targetPlatformId" in data) events.push("target saved");
        return game();
      }
    );
    await changeGameTargetPlatform("g1", "u1", target, true);
    expect(events).toEqual(["target saved", "release"]);
  });

  it("asks RomM to rescan after a move when platform folders are on", async () => {
    rommMock.isRommPlatformFoldersEnabled.mockResolvedValue(true);
    await changeGameTargetPlatform("g1", "u1", target, true);
    expect(rommMock.requestRommScanAfterImport).toHaveBeenCalledTimes(1);
  });

  it("never overwrites an existing destination and leaves the target alone", async () => {
    await fs.ensureDir(newDir());
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).rejects.toThrow(
      /already exists/
    );
    expect(await fs.pathExists(path.join(oldDir(), "a.iso"))).toBe(true);
    expect(storageMock.updateGame).not.toHaveBeenCalled();
  });

  it("refuses another user's game and sensitive paths", async () => {
    storageMock.getGame.mockResolvedValue(game({ userId: "someone-else" }));
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).rejects.toBeInstanceOf(
      PlatformRelocationError
    );
    storageMock.getGame.mockImplementation(async () => game());
    pathSecurityMock.isSensitivePath.mockResolvedValue(true);
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).rejects.toThrow(/sensitive/);
  });

  it("moves everything back when recording the new paths fails", async () => {
    scannerMock.rebaseGameFiles.mockRejectedValueOnce(new Error("db down"));
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).rejects.toThrow("db down");
    expect(await fs.pathExists(path.join(oldDir(), "a.iso"))).toBe(true);
    expect(await fs.pathExists(newDir())).toBe(false);
  });

  it("moves everything back when saving the target fails", async () => {
    storageMock.updateGame.mockImplementation(
      async (_id: string, data: Record<string, unknown>) => {
        if ("targetPlatformId" in data) throw new Error("target write failed");
        return game();
      }
    );
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).rejects.toThrow(
      "target write failed"
    );
    expect(await fs.pathExists(path.join(oldDir(), "a.iso"))).toBe(true);
    expect(await fs.pathExists(newDir())).toBe(false);
  });

  it("removes a partial copy left by a failed transfer so a retry can run", async () => {
    await fs.writeFile(path.join(oldDir(), "b.iso"), "y".repeat(50));
    const realMove = fs.move.bind(fs);
    const move = vi.spyOn(fs, "move").mockImplementationOnce(async (from, to) => {
      await fs.ensureDir(to as string);
      await fs.copyFile(path.join(from as string, "a.iso"), path.join(to as string, "a.iso"));
      throw new Error("EFBIG");
    });
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).rejects.toThrow("EFBIG");
    expect(await fs.pathExists(newDir())).toBe(false);
    expect(await fs.pathExists(path.join(oldDir(), "b.iso"))).toBe(true);
    move.mockRestore();
    expect(realMove).toBeDefined();
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).resolves.toMatchObject({
      relocatedTo: newDir(),
    });
  });

  it("keeps a complete copy when only removing the source failed", async () => {
    vi.spyOn(fs, "move").mockImplementationOnce(async (from, to) => {
      await fs.copy(from as string, to as string);
      throw new Error("EBUSY");
    });
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).rejects.toThrow("EBUSY");
    expect(await fs.pathExists(path.join(newDir(), "a.iso"))).toBe(true);
    expect(await fs.pathExists(path.join(oldDir(), "a.iso"))).toBe(true);
  });

  it("serializes moves into one folder so the loser never deletes the winner's files", async () => {
    await fs.ensureDir(path.join(root, "PS2", "Halo (EU)"));
    await fs.writeFile(path.join(root, "PS2", "Halo (EU)", "other.iso"), "z");
    managerMock.isPlatformFolderName.mockImplementation((n) =>
      ["Xbox 360", "PS2", "PC"].includes(n)
    );
    const tails = new Map<string, Promise<void>>();
    managerMock.acquireDestinationLock.mockImplementation(async (key: string) => {
      const previous = tails.get(key) ?? Promise.resolve();
      let open!: () => void;
      tails.set(
        key,
        previous.then(() => new Promise<void>((r) => (open = r)))
      );
      await previous;
      return () => open();
    });
    storageMock.getGame.mockImplementation(async (id: string) =>
      id === "g1" ? game() : game({ id: "g2", libraryPath: path.join(root, "PS2", "Halo (EU)") })
    );
    const results = await Promise.allSettled([
      changeGameTargetPlatform("g1", "u1", target, true),
      changeGameTargetPlatform("g2", "u1", target, true),
    ]);
    // Either move may take the lock first: exactly one wins and the other leaves it untouched.
    const [first, second] = results;
    expect([first?.status, second?.status].sort()).toEqual(["fulfilled", "rejected"]);
    const winnerIsG1 = first?.status === "fulfilled";
    expect(await fs.pathExists(path.join(newDir(), winnerIsG1 ? "a.iso" : "other.iso"))).toBe(true);
    const loserSource = winnerIsG1
      ? path.join(root, "PS2", "Halo (EU)", "other.iso")
      : path.join(oldDir(), "a.iso");
    expect(await fs.pathExists(loserSource)).toBe(true);
  });

  it("refuses to move a relative link that would break at the destination", async () => {
    await fs.remove(oldDir());
    await fs.ensureDir(path.join(root, "Xbox 360", "data", "Halo"));
    await fs.symlink(path.join("data", "Halo"), oldDir());
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).rejects.toThrow(
      /relative link/
    );
    expect(await fs.pathExists(path.join(root, "PC"))).toBe(false);
    expect(storageMock.updateGame).not.toHaveBeenCalled();
  });

  it("moves a relative link when both locations reach the same target", async () => {
    await fs.remove(oldDir());
    const payload = path.join(root, "payload", "Halo");
    await fs.ensureDir(payload);
    for (const platformFolder of [path.dirname(oldDir()), path.dirname(newDir())]) {
      await fs.ensureDir(platformFolder);
      await fs.symlink(path.join("..", "payload"), path.join(platformFolder, "data"));
    }
    await fs.symlink(path.join("data", "Halo"), oldDir());
    const result = await changeGameTargetPlatform("g1", "u1", target, true);
    expect(result.relocatedTo).not.toBeNull();
    expect(await fs.pathExists(newDir())).toBe(true);
  });

  it("restores a link that only resolved through itself before the move", async () => {
    await fs.remove(oldDir());
    const gameName = path.basename(oldDir());
    await fs.ensureDir(path.join(root, "payload", gameName));
    const sourceFolder = path.dirname(oldDir());
    const destinationFolder = path.dirname(newDir());
    await fs.symlink(path.join("..", "payload"), path.join(sourceFolder, "data"));
    await fs.ensureDir(destinationFolder);
    await fs.symlink(
      path.join("..", path.basename(sourceFolder)),
      path.join(destinationFolder, "data")
    );
    await fs.symlink(path.join("data", gameName), oldDir());
    await expect(changeGameTargetPlatform("g1", "u1", target, true)).rejects.toThrow(
      /relative link/
    );
    expect(await fs.lstat(oldDir()).then((stat) => stat.isSymbolicLink())).toBe(true);
    expect(await fs.pathExists(newDir())).toBe(false);
    expect(storageMock.updateGame).not.toHaveBeenCalled();
  });

  it("saves the target and moves nothing for a game without a movable path", async () => {
    storageMock.getGame.mockResolvedValue(game({ libraryPath: null }));
    const result = await changeGameTargetPlatform("g1", "u1", target, true);
    expect(result.relocatedTo).toBeNull();
    expect(storageMock.updateGame).toHaveBeenCalledWith("g1", target);
  });
});
