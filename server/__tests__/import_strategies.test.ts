import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import {
  PCImportStrategy,
  reorganizeBySortExtras,
  gatherFiles,
  categorizeRelativeFiles,
  addonSubfolderFor,
} from "../services/ImportStrategies.js";
import { makeGame, makeImportConfig } from "./helpers/import-test-helpers.js";

const cleanup: string[] = [];

function tempDir(): string {
  const dir = path.join(
    os.tmpdir(),
    `questarr-import-${Date.now()}-${randomBytes(8).toString("hex")}`
  );
  cleanup.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of cleanup.splice(0, cleanup.length)) {
    await fs.remove(dir);
  }
  vi.restoreAllMocks();
});

describe("ImportStrategies", () => {
  it("skips extraction staging directories when gathering a game folder's files", async () => {
    // Another import may still be unpacking into (or an interrupted one may have left) a
    // .questarr-extract-* directory inside the game folder; its files are not game content.
    const gameDir = tempDir();
    await fs.outputFile(path.join(gameDir, "game.exe"), "exe");
    await fs.outputFile(path.join(gameDir, ".questarr-extract-AbC123", "partial.bin"), "half");
    await fs.outputFile(path.join(gameDir, ".questarr-extract-AbC123.bak", "0"), "old");

    // A nested directory with that name is game content: staging only sits at the root.
    await fs.outputFile(path.join(gameDir, "assets", ".questarr-extract-data", "a.pak"), "pak");

    expect((await gatherFiles(gameDir, { skipExtractStaging: true })).sort()).toEqual(
      [
        path.join(gameDir, "assets", ".questarr-extract-data", "a.pak"),
        path.join(gameDir, "game.exe"),
      ].sort()
    );
  });

  it("moves a source directory named like a staging directory into the library", async () => {
    // Only library folders skip staging names; in a download they are ordinary content,
    // and move mode deletes the source afterwards.
    const root = tempDir();
    const source = path.join(root, "downloads", "Game");
    const destination = path.join(root, "library", "PC", "Game");
    await fs.outputFile(path.join(source, "game.exe"), "exe");
    await fs.outputFile(path.join(source, ".questarr-extract-data", "level.pak"), "pak");

    expect(await gatherFiles(source)).toContain(
      path.join(source, ".questarr-extract-data", "level.pak")
    );
    await new PCImportStrategy().executeImport(
      { needsReview: false, originalPath: source, proposedPath: destination, strategy: "pc" },
      "move"
    );

    expect(
      await fs.readFile(path.join(destination, ".questarr-extract-data", "level.pak"), "utf8")
    ).toBe("pak");
  });

  it.each(["EXDEV", "EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP"])(
    "falls back to copy when hardlink fails with %s",
    async (code) => {
      const root = tempDir();
      const source = path.join(root, "downloads", "cross-device.rom");
      const destination = path.join(root, "library", "PC", "cross-device.rom");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "rom-bytes");

      const linkSpy = vi.spyOn(fs, "link").mockRejectedValueOnce({ code } as NodeJS.ErrnoException);
      const copySpy = vi.spyOn(fs, "copy");

      const strategy = new PCImportStrategy();
      const result = await strategy.executeImport(
        {
          needsReview: false,
          originalPath: source,
          proposedPath: destination,
          strategy: "pc",
        },
        "hardlink"
      );

      expect(result.modeUsed).toBe("copy");
      expect(copySpy).toHaveBeenCalled();
      expect(await fs.pathExists(destination)).toBe(true);
    }
  );

  // ---------------------------------------------------------------------------
  // PCImportStrategy.executeImport() — single file vs directory source
  // ---------------------------------------------------------------------------

  describe("PCImportStrategy.executeImport()", () => {
    it.each(["move", "copy"] as const)(
      "destinationExists (%s): keeps the files already in the destination folder",
      async (mode) => {
        const root = tempDir();
        const source = path.join(root, "downloads", "Update-B");
        const destination = path.join(root, "library", "PC", "Game");
        await fs.outputFile(path.join(source, "b1.bin"), "b1");
        await fs.outputFile(path.join(source, "sub", "b2.bin"), "b2");
        await fs.outputFile(path.join(destination, "update-a", "a.bin"), "a");

        await new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: source,
            proposedPath: destination,
            strategy: "pc",
            destinationExists: true,
          },
          mode
        );

        expect(await fs.readFile(path.join(destination, "update-a", "a.bin"), "utf8")).toBe("a");
        expect(await fs.readFile(path.join(destination, "b1.bin"), "utf8")).toBe("b1");
        expect(await fs.readFile(path.join(destination, "sub", "b2.bin"), "utf8")).toBe("b2");
      }
    );

    it("destinationExists: refuses to replace a same-named file", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "Update-B");
      const destination = path.join(root, "library", "PC", "Game");
      await fs.outputFile(path.join(source, "game.exe"), "new");
      await fs.outputFile(path.join(destination, "game.exe"), "old");

      await expect(
        new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: source,
            proposedPath: destination,
            strategy: "pc",
            destinationExists: true,
          },
          "copy"
        )
      ).rejects.toThrow(/refusing to overwrite/);
      expect(await fs.readFile(path.join(destination, "game.exe"), "utf8")).toBe("old");
    });

    it("destinationExists: a single file does not replace the destination", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "game.iso");
      const destination = path.join(root, "library", "PC", "game.iso");
      await fs.outputFile(source, "new");
      await fs.outputFile(destination, "old");

      await expect(
        new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: source,
            proposedPath: destination,
            strategy: "pc",
            destinationExists: true,
          },
          "move"
        )
      ).rejects.toThrow(/refusing to overwrite/);
      expect(await fs.readFile(destination, "utf8")).toBe("old");
      expect(await fs.pathExists(source)).toBe(true);
    });

    it("destinationExists: a source that already sits at the destination is a no-op", async () => {
      const root = tempDir();
      const file = path.join(root, "library", "PC", "Game", "game.iso");
      await fs.outputFile(file, "iso");

      await expect(
        new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: file,
            proposedPath: file,
            strategy: "pc",
            destinationExists: true,
          },
          "move"
        )
      ).resolves.toMatchObject({ destDir: file });
      expect(await fs.readFile(file, "utf8")).toBe("iso");
    });

    it("destinationExists: refuses a destination nested inside the source", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "Release");
      const destination = path.join(source, "library", "PC", "Game");
      await fs.outputFile(path.join(source, "a.bin"), "a");
      await fs.outputFile(path.join(destination, "keep.bin"), "keep");

      await expect(
        new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: source,
            proposedPath: destination,
            strategy: "pc",
            destinationExists: true,
          },
          "move"
        )
      ).rejects.toThrow(/inside the source/);
      expect(await fs.readFile(path.join(destination, "keep.bin"), "utf8")).toBe("keep");
      expect(await fs.pathExists(path.join(source, "a.bin"))).toBe(true);
    });

    it("destinationExists: refuses a nested destination on the categorized (Sort Extras) path too", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "Release");
      const destination = path.join(source, "library", "PC", "Game");
      await fs.outputFile(path.join(source, "a.bin"), "a");
      await fs.outputFile(path.join(destination, "keep.bin"), "keep");

      await expect(
        new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: source,
            proposedPath: destination,
            strategy: "pc",
            destinationExists: true,
            fileCategories: [{ name: "a.bin", category: "main" }],
          },
          "move"
        )
      ).rejects.toThrow(/inside the source/);
      expect(await fs.readFile(path.join(destination, "keep.bin"), "utf8")).toBe("keep");
      expect(await fs.pathExists(path.join(source, "a.bin"))).toBe(true);
    });

    it("destinationExists: refuses a destination that reaches into the source through a symlink", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "Release");
      const realDestination = path.join(source, "library", "PC", "Game");
      await fs.outputFile(path.join(source, "a.bin"), "a");
      await fs.outputFile(path.join(realDestination, "keep.bin"), "keep");
      const linkedLibrary = path.join(root, "linked-library");
      await fs.symlink(path.join(source, "library"), linkedLibrary);
      const destination = path.join(linkedLibrary, "PC", "Game");

      await expect(
        new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: source,
            proposedPath: destination,
            strategy: "pc",
            destinationExists: true,
          },
          "move"
        )
      ).rejects.toThrow(/inside the source/);
      expect(await fs.readFile(path.join(realDestination, "keep.bin"), "utf8")).toBe("keep");
      expect(await fs.pathExists(path.join(source, "a.bin"))).toBe(true);
    });

    it("destinationExists: refuses a destination folder that is itself a symlink into the source", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "Release");
      const realDestination = path.join(source, "sub");
      await fs.outputFile(path.join(source, "a.bin"), "a");
      await fs.outputFile(path.join(realDestination, "keep.bin"), "keep");
      const destination = path.join(root, "library", "PC", "Game");
      await fs.ensureDir(path.dirname(destination));
      await fs.symlink(realDestination, destination);

      await expect(
        new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: source,
            proposedPath: destination,
            strategy: "pc",
            destinationExists: true,
          },
          "move"
        )
      ).rejects.toThrow(/inside the source/);
      expect(await fs.readFile(path.join(realDestination, "keep.bin"), "utf8")).toBe("keep");
      expect(await fs.pathExists(path.join(source, "a.bin"))).toBe(true);
    });

    it("destinationExists: a copy that fails partway leaves no copied file behind to block a retry", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "Update-B");
      const destination = path.join(root, "library", "PC", "Game");
      await fs.outputFile(path.join(source, "a.bin"), "a");
      await fs.outputFile(path.join(source, "b.bin"), "b");
      await fs.outputFile(path.join(destination, "keep.bin"), "keep");

      const realCopy = fs.copy.bind(fs);
      let calls = 0;
      vi.spyOn(fs, "copy").mockImplementation(((...args: unknown[]) => {
        calls += 1;
        if (calls === 2) return Promise.reject(new Error("ENOSPC"));
        return (realCopy as (...a: unknown[]) => Promise<void>)(...args);
      }) as typeof fs.copy);

      await expect(
        new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: source,
            proposedPath: destination,
            strategy: "pc",
            destinationExists: true,
          },
          "copy"
        )
      ).rejects.toThrow("ENOSPC");

      expect(await fs.readdir(destination)).toEqual(["keep.bin"]);
    });

    it("without destinationExists (overwrite on) the destination is still replaced", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "Game");
      const destination = path.join(root, "library", "PC", "Game");
      await fs.outputFile(path.join(source, "new.bin"), "new");
      await fs.outputFile(path.join(destination, "old.bin"), "old");

      await new PCImportStrategy().executeImport(
        { needsReview: false, originalPath: source, proposedPath: destination, strategy: "pc" },
        "move"
      );

      expect(await fs.pathExists(path.join(destination, "old.bin"))).toBe(false);
      expect(await fs.pathExists(path.join(destination, "new.bin"))).toBe(true);
    });

    it("source is a single FILE: filesPlaced contains exactly that file path", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "single-game.exe");
      const destination = path.join(root, "library", "PC", "single-game.exe");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "exe-bytes");

      const strategy = new PCImportStrategy();
      const result = await strategy.executeImport(
        {
          needsReview: false,
          originalPath: source,
          proposedPath: destination,
          strategy: "pc",
        },
        "copy"
      );

      expect(result.filesPlaced).toHaveLength(1);
      expect(result.filesPlaced[0]).toBe(destination);
    });

    it("source is a DIRECTORY: filesPlaced contains all files inside destination", async () => {
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      const destination = path.join(root, "library", "PC", "game-folder");
      await fs.ensureDir(sourceDir);
      await fs.writeFile(path.join(sourceDir, "game.exe"), "exe-bytes");
      await fs.writeFile(path.join(sourceDir, "data.pak"), "pak-bytes");

      const strategy = new PCImportStrategy();
      const result = await strategy.executeImport(
        {
          needsReview: false,
          originalPath: sourceDir,
          proposedPath: destination,
          strategy: "pc",
        },
        "copy"
      );

      expect(result.filesPlaced.length).toBe(2);
      expect(result.filesPlaced.some((p) => p.endsWith("game.exe"))).toBe(true);
      expect(result.filesPlaced.some((p) => p.endsWith("data.pak"))).toBe(true);
    });

    it("source is a DIRECTORY: hardlink mode links every file instead of falling back to copy", async () => {
      // Regression test for a directory-wide hardlink attempt: fs.link()
      // always rejects a directory with EPERM on Linux, so the multi-file
      // (no sortExtras) path used to hand the whole source folder to
      // fs.link() and silently fall back to a full copy every time. Each
      // file inside the directory should now be its own hardlink, matching
      // what `cp -al` does on the CLI.
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      const destination = path.join(root, "library", "PC", "game-folder");
      await fs.ensureDir(path.join(sourceDir, "nested"));
      await fs.writeFile(path.join(sourceDir, "game.exe"), "exe-bytes");
      await fs.writeFile(path.join(sourceDir, "nested", "data.pak"), "pak-bytes");

      const strategy = new PCImportStrategy();
      const result = await strategy.executeImport(
        {
          needsReview: false,
          originalPath: sourceDir,
          proposedPath: destination,
          strategy: "pc",
        },
        "hardlink"
      );

      expect(result.modeUsed).toBe("hardlink");

      const exeSource = await fs.stat(path.join(sourceDir, "game.exe"));
      const exeDest = await fs.stat(path.join(destination, "game.exe"));
      expect(exeDest.ino).toBe(exeSource.ino);
      expect(exeDest.dev).toBe(exeSource.dev);

      const pakSource = await fs.stat(path.join(sourceDir, "nested", "data.pak"));
      const pakDest = await fs.stat(path.join(destination, "nested", "data.pak"));
      expect(pakDest.ino).toBe(pakSource.ino);
      expect(pakDest.dev).toBe(pakSource.dev);
    });

    it("refuses a directory hardlink when the destination is nested inside the source", async () => {
      // Regression test: withHardlinkFallback removes an existing destination before
      // linking. If destination were inside source, that removal would delete source
      // (and anything else under it) before the hardlink was even attempted.
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      const destination = path.join(sourceDir, "nested", "game-folder");
      await fs.ensureDir(sourceDir);
      await fs.writeFile(path.join(sourceDir, "game.exe"), "exe-bytes");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: destination,
            strategy: "pc",
          },
          "hardlink"
        )
      ).rejects.toThrow("must not overlap for a hardlink transfer");

      // Source survives untouched.
      expect(await fs.pathExists(path.join(sourceDir, "game.exe"))).toBe(true);
    });

    it("refuses a directory hardlink when the source is nested inside the destination", async () => {
      // Regression test: hardlinkTree's own ensureDir(destination) plus its walk of
      // source would otherwise recurse into the very directory it just created.
      const root = tempDir();
      const destination = path.join(root, "library", "PC", "My Game");
      const sourceDir = path.join(destination, "nested", "game-folder");
      await fs.ensureDir(sourceDir);
      await fs.writeFile(path.join(sourceDir, "game.exe"), "exe-bytes");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: destination,
            strategy: "pc",
          },
          "hardlink"
        )
      ).rejects.toThrow("must not overlap for a hardlink transfer");
    });

    it("sorts detected add-on files while preserving main and existing category paths", async () => {
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      const destination = path.join(root, "library", "PC", "My Game");
      await fs.ensureDir(path.join(sourceDir, "dlc"));
      await fs.ensureDir(path.join(sourceDir, "update"));
      await fs.writeFile(path.join(sourceDir, "base.nsp"), "base");
      await fs.writeFile(path.join(sourceDir, "Game Update v1.nsp"), "update");
      await fs.writeFile(path.join(sourceDir, "Game Expansion Pack.nsp"), "dlc");
      await fs.writeFile(path.join(sourceDir, "Game OST.zip"), "extra");
      await fs.writeFile(path.join(sourceDir, "dlc", "Game DLC Pack.nsp"), "nested-dlc");
      await fs.writeFile(path.join(sourceDir, "update", "Game DLC Patch.nsp"), "nested-update");

      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        sourceDir,
        makeGame({ title: "My Game" }),
        path.join(root, "library"),
        makeImportConfig({ sortExtras: true, overwriteExisting: true })
      );
      const result = await strategy.executeImport(plan, "copy");

      expect(result.filesPlaced).toEqual(
        expect.arrayContaining([
          path.join(destination, "base.nsp"),
          path.join(destination, "update", "Game Update v1.nsp"),
          path.join(destination, "dlc", "Game Expansion Pack.nsp"),
          path.join(destination, "extra", "Game OST.zip"),
          path.join(destination, "dlc", "Game DLC Pack.nsp"),
          path.join(destination, "update", "Game DLC Patch.nsp"),
        ])
      );
      expect(await fs.pathExists(path.join(destination, "dlc", "dlc"))).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // PCImportStrategy.executeImport() — transfer failure propagates
  // ---------------------------------------------------------------------------

  describe("PCImportStrategy.executeImport() transfer failure", () => {
    it("propagates error when underlying file transfer throws", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "game.exe");
      const destination = path.join(root, "library", "PC", "game.exe");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "exe-bytes");

      const copySpy = vi.spyOn(fs, "copy").mockRejectedValueOnce(new Error("write error"));

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: source,
            proposedPath: destination,
            strategy: "pc",
          },
          "copy"
        )
      ).rejects.toThrow("write error");
    });
  });

  // ---------------------------------------------------------------------------
  // PCImportStrategy.planImport() — destination conflict detection
  // ---------------------------------------------------------------------------

  describe("PCImportStrategy.planImport()", () => {
    it("needsReview false when destination does not exist", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "game.exe");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "exe-bytes");

      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        source,
        makeGame({ title: "My Game" }),
        path.join(root, "library"),
        makeImportConfig()
      );

      expect(plan.needsReview).toBe(false);
      expect(plan.strategy).toBe("pc");
      expect(plan.proposedPath).toContain("My Game");
      expect(plan.proposedPath).toMatch(/My Game\.exe$/);
    });

    it("names the destination from the rename pattern", async () => {
      const root = tempDir();
      const folder = path.join(root, "downloads", "Release");
      await fs.outputFile(path.join(folder, "game.exe"), "exe");
      const single = path.join(root, "downloads", "single.exe");
      await fs.writeFile(single, "exe");
      const strategy = new PCImportStrategy();
      const game = makeGame({ title: "My Game", releaseDate: "2019-03-02" });
      const config = makeImportConfig({ renamePattern: "{Platform}/{Title} ({Year}) [{Group}]" });
      const lib = path.join(root, "library");

      const dirPlan = await strategy.planImport(folder, game, lib, config, "PC", {
        downloadTitle: "My.Game.v1.0-FLT",
      });
      expect(dirPlan.proposedPath).toBe(path.join(lib, "PC", "My Game (2019) [FLT]"));

      const filePlan = await strategy.planImport(single, game, lib, config, "PC", {
        downloadTitle: "My.Game.v1.0-FLT",
      });
      expect(filePlan.proposedPath).toBe(path.join(lib, "PC", "My Game (2019) [FLT].exe"));

      const unpacked = await strategy.planImport(single, game, lib, config, "PC", {
        treatAsDirectory: true,
      });
      expect(unpacked.proposedPath).toBe(path.join(lib, "PC", "My Game (2019)"));
    });

    it("puts a single file in its own game folder when asked to", async () => {
      const root = tempDir();
      const folder = path.join(root, "downloads", "Release");
      await fs.outputFile(path.join(folder, "game.exe"), "exe");
      const single = path.join(root, "downloads", "single.nsp");
      await fs.writeFile(single, "nsp");
      const strategy = new PCImportStrategy();
      const game = makeGame({ title: "My Game" });
      const lib = path.join(root, "library");
      const config = makeImportConfig({
        renamePattern: "{Platform}/{Title}",
        folderForSingleFiles: true,
      });

      const filePlan = await strategy.planImport(single, game, lib, config, "Switch");
      expect(filePlan.proposedPath).toBe(path.join(lib, "Switch", "My Game", "My Game.nsp"));
      // the game's own entry is the folder, which is what an upgrade replaces
      expect(filePlan.wrapperFolder).toBe(path.join(lib, "Switch", "My Game"));

      // folders and archives that will be unpacked already get a folder of their own
      const dirPlan = await strategy.planImport(folder, game, lib, config, "Switch");
      expect(dirPlan.proposedPath).toBe(path.join(lib, "Switch", "My Game"));
      const unpacked = await strategy.planImport(single, game, lib, config, "Switch", {
        treatAsDirectory: true,
      });
      expect(unpacked.proposedPath).toBe(path.join(lib, "Switch", "My Game"));

      // a file without an extension is a single file too
      const bare = path.join(root, "downloads", "gamefile");
      await fs.writeFile(bare, "bin");
      const barePlan = await strategy.planImport(bare, game, lib, config, "Switch");
      expect(barePlan.proposedPath).toBe(path.join(lib, "Switch", "My Game", "My Game"));

      // and the file stays directly in the platform folder when it is off
      const off = await strategy.planImport(
        single,
        game,
        lib,
        { ...config, folderForSingleFiles: false },
        "Switch"
      );
      expect(off.proposedPath).toBe(path.join(lib, "Switch", "My Game.nsp"));
      expect(off.wrapperFolder).toBeUndefined();

      const result = await strategy.executeImport(filePlan, "copy");
      expect(result.filesPlaced.length).toBe(1);
      expect(await fs.readFile(path.join(lib, "Switch", "My Game", "My Game.nsp"), "utf8")).toBe(
        "nsp"
      );
    });

    it("refuses to import a wrapped file into a game folder that is a symlink", async () => {
      const root = tempDir();
      const single = path.join(root, "downloads", "single.nsp");
      await fs.outputFile(single, "nsp");
      const outside = path.join(root, "elsewhere");
      await fs.ensureDir(outside);
      const lib = path.join(root, "library");
      await fs.ensureDir(path.join(lib, "Switch"));
      await fs.symlink(outside, path.join(lib, "Switch", "My Game"));
      const strategy = new PCImportStrategy();
      const config = makeImportConfig({
        renamePattern: "{Platform}/{Title}",
        folderForSingleFiles: true,
      });

      const plan = await strategy.planImport(
        single,
        makeGame({ title: "My Game" }),
        lib,
        config,
        "Switch"
      );
      await expect(strategy.executeImport(plan, "copy")).rejects.toThrow(/symlinked game folder/);
      expect(await fs.readdir(outside)).toEqual([]);
    });

    it("keeps a hostile release name inside the library", async () => {
      const root = tempDir();
      const folder = path.join(root, "downloads", "Release");
      await fs.outputFile(path.join(folder, "game.exe"), "exe");
      const lib = path.join(root, "library");
      const plan = await new PCImportStrategy().planImport(
        folder,
        makeGame({ title: "My Game" }),
        lib,
        makeImportConfig({ renamePattern: "{Platform}/{Title} [{Group}] {Source} {Version}" }),
        "PC",
        { downloadTitle: "My.Game-..\\..\\x" }
      );
      expect(path.relative(lib, plan.proposedPath).split(path.sep)).toHaveLength(2);
    });

    it("rejects a computed destination that would escape targetRoot", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "game.exe");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "exe-bytes");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.planImport(
          source,
          makeGame({ title: "My Game" }),
          path.join(root, "library"),
          makeImportConfig(),
          // platformDir is always a fixed, code-controlled value in production
          // (resolvePlatformFolderName's lookup table or "PC"), never user input —
          // this exercises the containment guard as a defensive invariant, the same
          // way sourcePath's traversal would be caught if that ever changed.
          "../../outside"
        )
      ).rejects.toThrow("Computed destination escapes the configured library root");
    });

    it("sanitizeFsName strips path separators, so a title alone can never escape targetRoot", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "game.exe");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "exe-bytes");

      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        source,
        makeGame({ title: "../../../etc" }),
        path.join(root, "library"),
        makeImportConfig()
      );

      const libraryRoot = path.join(root, "library");
      const relativeToLibrary = path.relative(libraryRoot, plan.proposedPath);
      expect(
        relativeToLibrary === "" ||
          (!relativeToLibrary.startsWith("..") && !path.isAbsolute(relativeToLibrary))
      ).toBe(true);
    });

    it("needsReview true when destination exists and overwriteExisting is false", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "game.exe");
      const existing = path.join(root, "library", "PC", "My Game.exe");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "exe-bytes");
      await fs.ensureFile(existing);

      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        source,
        makeGame({ title: "My Game" }),
        path.join(root, "library"),
        makeImportConfig({ overwriteExisting: false })
      );

      expect(plan.needsReview).toBe(true);
      expect(plan.reviewReason).toMatch(/Destination already exists/);
    });

    it("rejects duplicate resolved destinations before transferring", async () => {
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      const destination = path.join(root, "library", "PC", "My Game");
      await fs.ensureDir(path.join(sourceDir, "dlc"));
      await fs.writeFile(path.join(sourceDir, "Game DLC Pack.nsp"), "root");
      await fs.writeFile(path.join(sourceDir, "dlc", "Game DLC Pack.nsp"), "nested");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: destination,
            strategy: "pc",
            fileCategories: [
              { name: "Game DLC Pack.nsp", category: "dlc" },
              { name: path.join("dlc", "Game DLC Pack.nsp"), category: "dlc" },
            ],
          },
          "copy"
        )
      ).rejects.toThrow("Duplicate import destination");
      expect(await fs.pathExists(path.join(destination, "dlc", "Game DLC Pack.nsp"))).toBe(false);
    });

    it("reports the requested batch mode even when a single file falls back", async () => {
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      const destination = path.join(root, "library", "PC", "My Game");
      await fs.ensureDir(sourceDir);
      await fs.writeFile(path.join(sourceDir, "game.exe"), "main");
      await fs.writeFile(path.join(sourceDir, "Game DLC Pack.nsp"), "dlc");

      // Only the DLC file's hardlink fails; the base game file hardlinks fine.
      const originalLink = fs.link.bind(fs);
      vi.spyOn(fs, "link").mockImplementation(async (src, dest) => {
        if (String(src).endsWith("Game DLC Pack.nsp")) {
          const err: NodeJS.ErrnoException = new Error("cross-device");
          err.code = "EXDEV";
          throw err;
        }
        return originalLink(src, dest);
      });

      const strategy = new PCImportStrategy();
      const result = await strategy.executeImport(
        {
          needsReview: false,
          originalPath: sourceDir,
          proposedPath: destination,
          strategy: "pc",
          fileCategories: [
            { name: "game.exe", category: "main" },
            { name: "Game DLC Pack.nsp", category: "dlc" },
          ],
        },
        "hardlink"
      );

      // modeUsed reflects the requested batch mode, not just the last file's
      // fallback; the per-file fallback is still visible in conflictsResolved.
      expect(result.modeUsed).toBe("hardlink");
      expect(result.conflictsResolved).toEqual(["Game DLC Pack.nsp (mode fallback: copy)"]);
      expect(await fs.pathExists(path.join(destination, "dlc", "Game DLC Pack.nsp"))).toBe(true);

      // Confirm the base game file is an actual hardlink (same inode), not
      // merely a file that happens to exist at the destination.
      const sourceStat = await fs.stat(path.join(sourceDir, "game.exe"));
      const destStat = await fs.stat(path.join(destination, "game.exe"));
      expect(destStat.ino).toBe(sourceStat.ino);
      expect(destStat.dev).toBe(sourceStat.dev);
    });

    it("preserves the packs parent directory for neutral filenames", async () => {
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      const destination = path.join(root, "library", "PC", "My Game");
      await fs.ensureDir(path.join(sourceDir, "packs"));
      await fs.writeFile(path.join(sourceDir, "packs", "content.bin"), "pack");

      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        sourceDir,
        makeGame({ title: "My Game" }),
        path.join(root, "library"),
        makeImportConfig({ sortExtras: true, overwriteExisting: true })
      );
      const result = await strategy.executeImport(plan, "copy");

      expect(result.filesPlaced).toContain(path.join(destination, "packs", "content.bin"));
    });

    it("keeps the existing flat destination for a single file when sorting is enabled", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "game.exe");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "exe-bytes");

      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        source,
        makeGame({ title: "My Game" }),
        path.join(root, "library"),
        makeImportConfig({ sortExtras: true })
      );

      expect(plan.proposedPath).toMatch(/My Game\.exe$/);
      expect(plan.fileCategories).toBeUndefined();
    });

    it("treatAsDirectory strips the extension even for a single-file source", async () => {
      const root = tempDir();
      const source = path.join(root, "downloads", "game.zip");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "zip-bytes");

      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        source,
        makeGame({ title: "My Game" }),
        path.join(root, "library"),
        makeImportConfig(),
        undefined,
        { treatAsDirectory: true }
      );

      expect(plan.proposedPath).toMatch(/My Game$/);
      expect(plan.proposedPath.endsWith(".zip")).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // PCImportStrategy.executeImport() — excludePaths
  // ---------------------------------------------------------------------------

  describe("PCImportStrategy.executeImport() with excludePaths", () => {
    // Shared by every test below: a source directory holding an archive plus whatever
    // extra content the test itself writes, and the destination it'll import into.
    async function makeExcludeFixture(
      extraFiles: Record<string, string> = { "game.rom": "rom-bytes" }
    ) {
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "release");
      const destination = path.join(root, "library", "PC", "My Game");
      const archivePath = path.join(sourceDir, "game.zip");
      await fs.ensureDir(sourceDir);
      await fs.writeFile(archivePath, "zip-bytes");
      for (const [name, content] of Object.entries(extraFiles)) {
        await fs.writeFile(path.join(sourceDir, name), content);
      }
      return {
        sourceDir,
        destination,
        archivePath,
        excludePaths: new Set([path.resolve(archivePath)]),
      };
    }

    it("skips excluded files during a directory move, but still moves the rest", async () => {
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture();

      const strategy = new PCImportStrategy();
      const result = await strategy.executeImport(
        { needsReview: false, originalPath: sourceDir, proposedPath: destination, strategy: "pc" },
        "move",
        excludePaths
      );

      expect(result.filesPlaced).toEqual([path.join(destination, "game.rom")]);
      expect(await fs.pathExists(path.join(destination, "game.zip"))).toBe(false);
      expect(await fs.pathExists(path.join(destination, "game.rom"))).toBe(true);
      // Excluded files are left behind when the rest of the directory is moved out —
      // the whole source directory (including what wasn't transferred) is removed at
      // the end of a move, same as if nothing had been excluded.
      expect(await fs.pathExists(sourceDir)).toBe(false);
    });

    it("skips excluded files during a directory hardlink", async () => {
      const { sourceDir, destination, archivePath, excludePaths } = await makeExcludeFixture();
      const looseFile = path.join(sourceDir, "game.rom");

      const strategy = new PCImportStrategy();
      const result = await strategy.executeImport(
        { needsReview: false, originalPath: sourceDir, proposedPath: destination, strategy: "pc" },
        "hardlink",
        excludePaths
      );

      expect(result.modeUsed).toBe("hardlink");
      expect(await fs.pathExists(path.join(destination, "game.zip"))).toBe(false);
      const romSource = await fs.stat(looseFile);
      const romDest = await fs.stat(path.join(destination, "game.rom"));
      expect(romDest.ino).toBe(romSource.ino);
      // The excluded archive is untouched at the source — hardlink mode never removes
      // the source directory the way move does.
      expect(await fs.pathExists(archivePath)).toBe(true);
    });

    it("throws when every file in the directory is excluded", async () => {
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture({});

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: destination,
            strategy: "pc",
          },
          "copy",
          excludePaths
        )
      ).rejects.toThrow("No files to transfer after applying exclusions");
    });

    it("throws when exclusions consume the entire categorized (fileCategories) plan too", async () => {
      // Same regression as "throws when every file in the directory is excluded", but for
      // the categorized branch: isAlreadyExtracted matching doesn't guarantee any
      // category entry survives outside the excluded volume set, so this branch needs
      // the same empty-plan guard rather than silently reporting success.
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture({});

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: destination,
            strategy: "pc",
            fileCategories: [{ name: "game.zip", category: "main" }],
          },
          "copy",
          excludePaths
        )
      ).rejects.toThrow("No files to transfer after applying exclusions");
    });

    it("refuses to overwrite a destination file that already exists (e.g. from a prior extraction)", async () => {
      // Regression test: transferDirectoryPerFile is how ImportManager transfers a
      // directory source's remaining loose files after extracting the archive straight
      // into destination (hardlink/symlink mode). transferSingleFile always overwrites,
      // so a loose file sharing a name with something extraction just produced would
      // silently replace it instead of failing loudly.
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture({
        "game.rom": "loose-rom-bytes",
      });
      await fs.ensureDir(destination);
      await fs.writeFile(path.join(destination, "game.rom"), "extracted-rom-bytes");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: destination,
            strategy: "pc",
          },
          "copy",
          excludePaths
        )
      ).rejects.toThrow("Destination already exists, refusing to overwrite");

      // The pre-existing (extracted) file survives untouched.
      expect(await fs.readFile(path.join(destination, "game.rom"), "utf8")).toBe(
        "extracted-rom-bytes"
      );
    });

    it("recognizes files an interrupted hardlink transfer already placed, in both branches", async () => {
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture({
        "game.rom": "loose-rom-bytes",
      });
      await fs.ensureDir(destination);
      await fs.link(path.join(sourceDir, "game.rom"), path.join(destination, "game.rom"));

      const strategy = new PCImportStrategy();
      const plan = {
        needsReview: false,
        originalPath: sourceDir,
        proposedPath: destination,
        strategy: "pc" as const,
      };
      await expect(strategy.executeImport(plan, "hardlink", excludePaths)).resolves.toBeDefined();
      await expect(
        strategy.executeImport(
          { ...plan, fileCategories: [{ name: "game.rom", category: "main" }] },
          "hardlink",
          excludePaths
        )
      ).resolves.toBeDefined();
    });

    it("retries in copy mode over a hardlink left by an interrupted run", async () => {
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture({
        "game.rom": "loose-rom-bytes",
      });
      await fs.ensureDir(destination);
      await fs.link(path.join(sourceDir, "game.rom"), path.join(destination, "game.rom"));

      const strategy = new PCImportStrategy();
      await strategy.executeImport(
        {
          needsReview: false,
          originalPath: sourceDir,
          proposedPath: destination,
          strategy: "pc",
          fileCategories: [{ name: "game.rom", category: "main" }],
        },
        "copy",
        excludePaths
      );
      expect(await fs.readFile(path.join(destination, "game.rom"), "utf8")).toBe("loose-rom-bytes");
      expect(await fs.pathExists(path.join(sourceDir, "game.rom"))).toBe(true);
    });

    it("never removes the source when source and destination are the same path (sortExtras)", async () => {
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      await fs.ensureDir(sourceDir);
      await fs.writeFile(path.join(sourceDir, "game.rom"), "rom-bytes");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: sourceDir,
            strategy: "pc",
            fileCategories: [{ name: "game.rom", category: "main" }],
          },
          "copy",
          new Set([path.join(sourceDir, "other.zip")])
        )
      ).rejects.toThrow("Destination already exists, refusing to overwrite");
      expect(await fs.readFile(path.join(sourceDir, "game.rom"), "utf8")).toBe("rom-bytes");
    });

    it("never removes the source reached through a symlinked destination directory", async () => {
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      const aliasDir = path.join(root, "alias");
      await fs.ensureDir(sourceDir);
      await fs.writeFile(path.join(sourceDir, "game.rom"), "rom-bytes");
      await fs.symlink(sourceDir, aliasDir);

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: aliasDir,
            strategy: "pc",
            fileCategories: [{ name: "game.rom", category: "main" }],
          },
          "copy",
          new Set([path.join(sourceDir, "other.zip")])
        )
      ).rejects.toThrow("Destination already exists, refusing to overwrite");
      expect(await fs.readFile(path.join(sourceDir, "game.rom"), "utf8")).toBe("rom-bytes");
    });

    it("never removes a symlink entry that is both source and destination (sortExtras)", async () => {
      const root = tempDir();
      const sourceDir = path.join(root, "downloads", "game-folder");
      await fs.ensureDir(sourceDir);
      await fs.writeFile(path.join(root, "target.rom"), "rom-bytes");
      await fs.symlink(path.join(root, "target.rom"), path.join(sourceDir, "game.rom"));

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: sourceDir,
            strategy: "pc",
            fileCategories: [{ name: "game.rom", category: "main" }],
          },
          "symlink",
          new Set([path.join(sourceDir, "other.zip")])
        )
      ).rejects.toThrow("Destination already exists, refusing to overwrite");
      expect((await fs.lstat(path.join(sourceDir, "game.rom"))).isSymbolicLink()).toBe(true);
      expect(await fs.readlink(path.join(sourceDir, "game.rom"))).toBe(
        path.join(root, "target.rom")
      );
    });

    it("still refuses an unrelated destination file in hardlink mode", async () => {
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture({
        "game.rom": "loose-rom-bytes",
      });
      await fs.ensureDir(destination);
      await fs.writeFile(path.join(destination, "game.rom"), "loose-rom-bytes");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: destination,
            strategy: "pc",
            fileCategories: [{ name: "game.rom", category: "main" }],
          },
          "hardlink",
          excludePaths
        )
      ).rejects.toThrow("Destination already exists, refusing to overwrite");
    });

    it("skips excluded entries in the sortExtras per-file path too", async () => {
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture({
        "Game Update v1.nsp": "update",
      });

      const strategy = new PCImportStrategy();
      const result = await strategy.executeImport(
        {
          needsReview: false,
          originalPath: sourceDir,
          proposedPath: destination,
          strategy: "pc",
          fileCategories: [
            { name: "game.zip", category: "main" },
            { name: "Game Update v1.nsp", category: "update" },
          ],
        },
        "copy",
        excludePaths
      );

      expect(result.filesPlaced).toEqual([path.join(destination, "update", "Game Update v1.nsp")]);
      expect(await fs.pathExists(path.join(destination, "game.zip"))).toBe(false);
    });

    it("refuses to overwrite a destination file that already exists in the categorized (fileCategories) branch too", async () => {
      // Same regression as the transferDirectoryPerFile version above, but for the
      // categorized branch: unpackViaLinkedExtraction extracts an archive straight into
      // destination before calling executeImport for the remaining loose files, so a
      // categorized entry sharing a name with something extraction just produced needs
      // the same guard — the duplicate-destination check above only compares planned
      // entries against each other, not against what's already on disk.
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture({
        "game.rom": "loose-rom-bytes",
      });
      await fs.ensureDir(destination);
      await fs.writeFile(path.join(destination, "game.rom"), "extracted-rom-bytes");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: destination,
            strategy: "pc",
            fileCategories: [{ name: "game.rom", category: "main" }],
          },
          "copy",
          excludePaths
        )
      ).rejects.toThrow("Destination already exists, refusing to overwrite");

      // The pre-existing (extracted) file survives untouched.
      expect(await fs.readFile(path.join(destination, "game.rom"), "utf8")).toBe(
        "extracted-rom-bytes"
      );
    });

    it("refuses to transfer through a symlinked destination ancestor from a planted archive entry", async () => {
      // Regression test: unpackViaLinkedExtraction extracts an archive into destination
      // before this runs. A malicious archive entry could plant a symlinked directory
      // there — if the source also has a loose file nested under that same name,
      // ensureParentDir's old fs.ensureDir(path.dirname(...)) would follow the symlink
      // and write the file outside destination entirely.
      const { sourceDir, destination, excludePaths } = await makeExcludeFixture({});
      await fs.ensureDir(path.join(sourceDir, "subfolder"));
      await fs.writeFile(path.join(sourceDir, "subfolder", "game.rom"), "loose-rom-bytes");

      const outsideDir = tempDir();
      await fs.ensureDir(outsideDir);
      await fs.ensureDir(destination);
      await fs.symlink(outsideDir, path.join(destination, "subfolder"));

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sourceDir,
            proposedPath: destination,
            strategy: "pc",
          },
          "copy",
          excludePaths
        )
      ).rejects.toThrow("Refusing to transfer through a non-directory or symlinked path");

      // Nothing was written through the symlink into the outside directory.
      expect(await fs.pathExists(path.join(outsideDir, "game.rom"))).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // Sensitive-path guards — transferFile/gatherFiles walk the filesystem
  // independently of the planImport-time isSensitivePath check, so they carry
  // their own guard rather than trusting every future caller to check first.
  // ---------------------------------------------------------------------------

  // The guard lists POSIX system directories (/etc, /proc, ...), which do not exist on
  // Windows: there "/etc/passwd" resolves to "D:\\etc\\passwd", a legitimate user path
  // (so is "D:\\dev"), and refusing it would block real folders.
  describe("sensitive-path guards", () => {
    const sensitiveDir = process.platform === "win32" ? "C:\\Windows\\System32" : "/etc";

    it("executeImport refuses a source under a sensitive system path", async () => {
      const root = tempDir();
      const destination = path.join(root, "library", "PC", "My Game");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: path.join(sensitiveDir, "passwd"),
            proposedPath: destination,
            strategy: "pc",
          },
          "copy"
        )
      ).rejects.toThrow("Refusing to process a sensitive system path");
    });

    it("gatherFiles refuses a sensitive system path", async () => {
      await expect(gatherFiles(sensitiveDir)).rejects.toThrow(
        "Refusing to process a sensitive system path"
      );
    });

    it("executeImport refuses a sensitive path in the categorized (fileCategories) branch too", async () => {
      // Regression test: the categorized branch calls transferSingleFile directly,
      // bypassing transferFile's own guard — the check has to live at executeImport's
      // shared entry point to actually cover this branch.
      const root = tempDir();
      const destination = path.join(root, "library", "PC", "My Game");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: sensitiveDir,
            proposedPath: destination,
            strategy: "pc",
            fileCategories: [{ name: "passwd", category: "main" }],
          },
          "copy"
        )
      ).rejects.toThrow("Refusing to process a sensitive system path");
    });
  });

  // ---------------------------------------------------------------------------
  // Source-root containment — configured downloader roots
  // ---------------------------------------------------------------------------

  describe("source-root containment", () => {
    it("planImport allows a source under a configured root", async () => {
      const root = tempDir();
      const downloadsRoot = path.join(root, "downloads");
      const source = path.join(downloadsRoot, "game.exe");
      await fs.ensureDir(downloadsRoot);
      await fs.writeFile(source, "exe-bytes");

      const strategy = new PCImportStrategy([downloadsRoot]);
      await expect(
        strategy.planImport(
          source,
          makeGame({ title: "My Game" }),
          path.join(root, "library"),
          makeImportConfig()
        )
      ).resolves.toMatchObject({ originalPath: source });
    });

    it("planImport refuses a source outside every configured root", async () => {
      const root = tempDir();
      const downloadsRoot = path.join(root, "downloads");
      const outsideDir = path.join(root, "elsewhere");
      const source = path.join(outsideDir, "game.exe");
      await fs.ensureDir(outsideDir);
      await fs.writeFile(source, "exe-bytes");

      const strategy = new PCImportStrategy([downloadsRoot]);
      await expect(
        strategy.planImport(
          source,
          makeGame({ title: "My Game" }),
          path.join(root, "library"),
          makeImportConfig()
        )
      ).rejects.toThrow("Refusing to process a path outside the configured downloader roots");
    });

    it("planImport applies no restriction when no roots are configured", async () => {
      const root = tempDir();
      const source = path.join(root, "anywhere", "game.exe");
      await fs.ensureDir(path.dirname(source));
      await fs.writeFile(source, "exe-bytes");

      const strategy = new PCImportStrategy();
      await expect(
        strategy.planImport(
          source,
          makeGame({ title: "My Game" }),
          path.join(root, "library"),
          makeImportConfig()
        )
      ).resolves.toMatchObject({ originalPath: source });
    });

    it("executeImport refuses an out-of-root originalPath without planImport first", async () => {
      // Regression test: confirmImport can supply review.originalPath directly, so
      // the containment check has to be enforced here too, independently of planImport.
      const root = tempDir();
      const downloadsRoot = path.join(root, "downloads");
      const destination = path.join(root, "library", "PC", "My Game");

      const strategy = new PCImportStrategy([downloadsRoot]);
      await expect(
        strategy.executeImport(
          {
            needsReview: false,
            originalPath: path.join(root, "elsewhere", "game.exe"),
            proposedPath: destination,
            strategy: "pc",
          },
          "copy"
        )
      ).rejects.toThrow("Refusing to process a path outside the configured downloader roots");
    });
  });

  // ---------------------------------------------------------------------------
  // reorganizeBySortExtras() — post-extraction categorization pass
  // ---------------------------------------------------------------------------

  describe("reorganizeBySortExtras()", () => {
    it("moves categorized files into subdirectories in place, leaving main files alone", async () => {
      const root = tempDir();
      const destDir = path.join(root, "library", "PC", "My Game");
      await fs.ensureDir(destDir);
      await fs.writeFile(path.join(destDir, "game.exe"), "main");
      await fs.writeFile(path.join(destDir, "Game Update v1.nsp"), "update");
      await fs.writeFile(path.join(destDir, "Game Expansion Pack.nsp"), "dlc");

      await reorganizeBySortExtras(destDir);

      expect(await fs.pathExists(path.join(destDir, "game.exe"))).toBe(true);
      expect(await fs.pathExists(path.join(destDir, "update", "Game Update v1.nsp"))).toBe(true);
      expect(await fs.pathExists(path.join(destDir, "dlc", "Game Expansion Pack.nsp"))).toBe(true);
      expect(await fs.pathExists(path.join(destDir, "Game Update v1.nsp"))).toBe(false);
    });

    it("is a no-op for files that already sit in their correct category directory", async () => {
      const root = tempDir();
      const destDir = path.join(root, "library", "PC", "My Game");
      await fs.ensureDir(path.join(destDir, "dlc"));
      await fs.writeFile(path.join(destDir, "dlc", "Game DLC Pack.nsp"), "dlc");

      const moveSpy = vi.spyOn(fs, "move");
      await reorganizeBySortExtras(destDir);

      expect(moveSpy).not.toHaveBeenCalled();
    });

    it("keeps a release wrapped in an edition-named folder in place", async () => {
      // "GOTY" in the wrapper's name used to send the whole game into dlc/.
      const root = tempDir();
      const destDir = path.join(root, "library", "PC", "Foo");
      const wrapper = path.join(destDir, "Foo.GOTY.Edition");
      await fs.ensureDir(path.join(wrapper, "Data", "Patch"));
      await fs.writeFile(path.join(wrapper, "foo.exe"), "main");
      await fs.writeFile(path.join(wrapper, "Data", "Patch", "x.pak"), "data");
      await fs.writeFile(path.join(destDir, "Foo.GOTY.Edition.nfo"), "nfo");

      await reorganizeBySortExtras(destDir);

      expect(await fs.pathExists(path.join(wrapper, "foo.exe"))).toBe(true);
      expect(await fs.pathExists(path.join(wrapper, "Data", "Patch", "x.pak"))).toBe(true);
      expect(await fs.pathExists(path.join(destDir, "dlc"))).toBe(false);
      expect(await fs.pathExists(path.join(destDir, "update"))).toBe(false);
    });

    it("leaves a game's internal folders alone and moves extras as whole folders", async () => {
      const root = tempDir();
      const destDir = path.join(root, "library", "PC", "Foo");
      await fs.ensureDir(path.join(destDir, "Data", "Patch"));
      await fs.ensureDir(path.join(destDir, "Foo Soundtrack"));
      await fs.writeFile(path.join(destDir, "foo.exe"), "main");
      await fs.writeFile(path.join(destDir, "Data", "Patch", "x.pak"), "data");
      await fs.writeFile(path.join(destDir, "Foo Soundtrack", "01.flac"), "music");

      await reorganizeBySortExtras(destDir);

      expect(await fs.pathExists(path.join(destDir, "Data", "Patch", "x.pak"))).toBe(true);
      expect(await fs.pathExists(path.join(destDir, "update"))).toBe(false);
      expect(await fs.pathExists(path.join(destDir, "extra", "Foo Soundtrack", "01.flac"))).toBe(
        true
      );
    });

    it("rejects a collision instead of silently overwriting one file with another", async () => {
      // A root-level update file and an identically-named file already sitting in
      // "update/" both categorize to the same destination — without a collision check,
      // whichever fs.move runs second overwrites the first (overwrite: true) rather than
      // surfacing the conflict.
      const root = tempDir();
      const destDir = path.join(root, "library", "PC", "My Game");
      await fs.ensureDir(path.join(destDir, "update"));
      await fs.writeFile(path.join(destDir, "Game Update v1.nsp"), "root-copy");
      await fs.writeFile(path.join(destDir, "update", "Game Update v1.nsp"), "existing-copy");

      const moveSpy = vi.spyOn(fs, "move");
      await expect(reorganizeBySortExtras(destDir)).rejects.toThrow(
        "Duplicate sortExtras destination"
      );
      expect(moveSpy).not.toHaveBeenCalled();
    });
  });

  describe("categorizeRelativeFiles()", () => {
    const p = (...segments: string[]) => path.join(...segments);

    it("categorizes each top-level item by its own name, not by the paths inside it", () => {
      expect(
        categorizeRelativeFiles([
          "game.exe",
          p("Data", "Patch", "x.pak"),
          p("Game Update v1.2", "setup.exe"),
          "Game Expansion Pack.nsp",
        ])
      ).toEqual([
        { name: "game.exe", category: "main" },
        { name: p("Data", "Patch", "x.pak"), category: "main" },
        { name: p("Game Update v1.2", "setup.exe"), category: "update" },
        { name: "Game Expansion Pack.nsp", category: "dlc" },
      ]);
    });

    it("looks inside a single wrapper folder, even next to release metadata files", () => {
      expect(
        categorizeRelativeFiles([
          "Foo.GOTY.Edition.nfo",
          p("Foo.GOTY.Edition", "foo.exe"),
          p("Foo.GOTY.Edition", "Foo OST", "01.flac"),
        ])
      ).toEqual([
        { name: "Foo.GOTY.Edition.nfo", category: "main" },
        { name: p("Foo.GOTY.Edition", "foo.exe"), category: "main" },
        { name: p("Foo.GOTY.Edition", "Foo OST", "01.flac"), category: "extra" },
      ]);
    });

    it("keeps the category of a release's only directory when its name marks an extra", () => {
      expect(
        categorizeRelativeFiles([p("Update v1.2", "setup.exe"), p("Bonus Soundtrack", "01.flac")])
      ).toEqual([
        { name: p("Update v1.2", "setup.exe"), category: "update" },
        { name: p("Bonus Soundtrack", "01.flac"), category: "extra" },
      ]);
      expect(categorizeRelativeFiles([p("Update v1.2", "setup.exe")])).toEqual([
        { name: p("Update v1.2", "setup.exe"), category: "update" },
      ]);
      expect(categorizeRelativeFiles([p("Game.GOTY.Edition.Update.v1.2", "setup.exe")])).toEqual([
        { name: p("Game.GOTY.Edition.Update.v1.2", "setup.exe"), category: "update" },
      ]);
      expect(categorizeRelativeFiles([p("Bonus Soundtrack", "01.flac")])).toEqual([
        { name: p("Bonus Soundtrack", "01.flac"), category: "extra" },
      ]);
    });

    it("only skips the outer release wrapper, not the game's internal folders", () => {
      expect(categorizeRelativeFiles([p("Game", "Data", "Patch", "x.pak")])).toEqual([
        { name: p("Game", "Data", "Patch", "x.pak"), category: "main" },
      ]);
    });

    it("still treats edition words as a DLC signal for items inside the release", () => {
      expect(categorizeRelativeFiles(["game.exe", p("Deluxe Content", "bonus.dat")])).toEqual([
        { name: "game.exe", category: "main" },
        { name: p("Deluxe Content", "bonus.dat"), category: "dlc" },
      ]);
    });

    it("leaves items already named after a category folder where they are", () => {
      expect(categorizeRelativeFiles([p("update", "Game DLC Patch.nsp"), "base.nsp"])).toEqual([
        { name: p("update", "Game DLC Patch.nsp"), category: "main" },
        { name: "base.nsp", category: "main" },
      ]);
    });

    it("does not treat a sole internal game folder as a wrapper", () => {
      expect(
        categorizeRelativeFiles([p("Data", "Patch", "x.pak"), p("Data", "Maps", "m.pak")])
      ).toEqual([
        { name: p("Data", "Patch", "x.pak"), category: "main" },
        { name: p("Data", "Maps", "m.pak"), category: "main" },
      ]);
    });

    it("sorts category folders found inside a wrapper", () => {
      expect(
        categorizeRelativeFiles([
          p("Game", "game.exe"),
          p("Game", "DLC", "addon.pak"),
          p("Game", "Packs", "skins.pak"),
        ])
      ).toEqual([
        { name: p("Game", "game.exe"), category: "main" },
        { name: p("Game", "DLC", "addon.pak"), category: "dlc" },
        { name: p("Game", "Packs", "skins.pak"), category: "packs" },
      ]);
    });
  });

  describe("update and DLC subfolders (addonSubfolders)", () => {
    const on = makeImportConfig({ addonSubfolders: true });

    it("files an update folder under <game>/update without touching the game's entry", async () => {
      const root = tempDir();
      const source = path.join(root, "dl", "Game.Update.v1.2-GRP");
      await fs.outputFile(path.join(source, "patch.bin"), "p");
      const plan = await new PCImportStrategy().planImport(
        source,
        makeGame({ title: "My Game" }),
        path.join(root, "lib"),
        on,
        "win",
        { releaseCategory: "update", downloadTitle: "Game.Update.v1.2-GRP" }
      );
      expect(plan.proposedPath).toBe(path.join(root, "lib", "win", "My Game", "update"));
      expect(plan.addonGameFolder).toBe(path.join(root, "lib", "win", "My Game"));
      expect(plan.needsReview).toBe(false);
    });

    it("keeps the file name of a single DLC file and merges into an existing dlc folder", async () => {
      const root = tempDir();
      const file = path.join(root, "dl", "dlc1.zip");
      await fs.outputFile(file, "z");
      const lib = path.join(root, "lib");
      const folder = path.join(root, "dl", "DLC2");
      await fs.outputFile(path.join(folder, "b.bin"), "b");
      await fs.ensureDir(path.join(lib, "win", "My Game", "dlc"));
      const strategy = new PCImportStrategy();
      const game = makeGame({ title: "My Game" });
      const filePlan = await strategy.planImport(file, game, lib, on, "win", {
        releaseCategory: "dlc",
      });
      expect(filePlan.proposedPath).toBe(path.join(lib, "win", "My Game", "dlc", "dlc1.zip"));
      const dirPlan = await strategy.planImport(folder, game, lib, on, "win", {
        releaseCategory: "dlc",
      });
      expect(dirPlan.needsReview).toBe(false);
    });

    it.each(["move", "hardlink", "copy"] as const)(
      "keeps the files of an earlier update when a second one joins update/ (%s)",
      async (mode) => {
        const root = tempDir();
        const lib = path.join(root, "lib");
        const strategy = new PCImportStrategy();
        const game = makeGame({ title: "My Game" });
        for (const [name, file] of [
          ["Game.Update.v1.1-GRP", "one.bin"],
          ["Game.Update.v1.2-GRP", "two.bin"],
        ] as const) {
          const source = path.join(root, "dl", name);
          await fs.outputFile(path.join(source, file), file);
          const plan = await strategy.planImport(source, game, lib, on, "win", {
            releaseCategory: "update",
            downloadTitle: name,
          });
          expect(plan.needsReview).toBe(false);
          await strategy.executeImport(plan, mode);
        }
        const dir = path.join(lib, "win", "My Game", "update");
        expect((await fs.readdir(dir)).sort()).toEqual(["one.bin", "two.bin"]);
      }
    );

    it("never replaces a single add-on file already in place, even with overwrite on", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const file = path.join(root, "dl", "dlc1.zip");
      await fs.outputFile(file, "new");
      await fs.outputFile(path.join(lib, "win", "My Game", "dlc", "dlc1.zip"), "old");
      const plan = await new PCImportStrategy().planImport(
        file,
        makeGame({ title: "My Game" }),
        lib,
        makeImportConfig({ addonSubfolders: true, overwriteExisting: true }),
        "win",
        { releaseCategory: "dlc" }
      );
      expect(plan.needsReview).toBe(true);
    });

    it("refuses at execution to replace a single add-on file that appeared after planning", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const file = path.join(root, "dl", "dlc1.zip");
      await fs.outputFile(file, "new");
      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        file,
        makeGame({ title: "My Game" }),
        lib,
        makeImportConfig({ addonSubfolders: true, overwriteExisting: true }),
        "win",
        { releaseCategory: "dlc" }
      );
      expect(plan.needsReview).toBe(false);
      await fs.outputFile(plan.proposedPath, "old");
      await expect(strategy.executeImport(plan, "copy")).rejects.toThrow("refusing to overwrite");
      expect(await fs.readFile(plan.proposedPath, "utf8")).toBe("old");
    });

    it("refuses an add-on destination outside the game folder", async () => {
      const root = tempDir();
      const file = path.join(root, "dl", "dlc1.zip");
      await fs.outputFile(file, "new");
      await expect(
        new PCImportStrategy().executeImport(
          {
            needsReview: false,
            originalPath: file,
            proposedPath: path.join(root, "elsewhere", "dlc", "dlc1.zip"),
            addonGameFolder: path.join(root, "lib", "Game"),
            strategy: "pc",
          },
          "copy"
        )
      ).rejects.toThrow("outside the game folder");
      expect(await fs.pathExists(path.join(root, "elsewhere"))).toBe(false);
    });

    it("places a single add-on file on a filesystem without links, never replacing", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const file = path.join(root, "dl", "dlc1.zip");
      await fs.outputFile(file, "new");
      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        file,
        makeGame({ title: "My Game" }),
        lib,
        makeImportConfig({ addonSubfolders: true }),
        "win",
        { releaseCategory: "dlc" }
      );
      vi.spyOn(fs, "link").mockRejectedValue(
        Object.assign(new Error("not supported"), { code: "EPERM" })
      );
      await fs.chmod(file, 0o755);
      await strategy.executeImport(plan, "copy");
      expect(await fs.readFile(plan.proposedPath, "utf8")).toBe("new");
      // an updater keeps its executable bits when links are not available
      // (Windows has no POSIX permission bits, so only check the mode elsewhere)
      if (process.platform !== "win32") {
        expect((await fs.stat(plan.proposedPath)).mode & 0o777).toBe(0o755);
      }
      expect((await fs.readdir(path.dirname(plan.proposedPath))).sort()).toEqual(["dlc1.zip"]);
      // a second import of the same name is refused and the first file stays
      await fs.outputFile(file, "other");
      await expect(strategy.executeImport(plan, "copy")).rejects.toThrow();
      expect(await fs.readFile(plan.proposedPath, "utf8")).toBe("new");
    });

    it("refuses a single add-on file when the dlc folder is a link", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const file = path.join(root, "dl", "dlc1.zip");
      await fs.outputFile(file, "new");
      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        file,
        makeGame({ title: "My Game" }),
        lib,
        makeImportConfig({ addonSubfolders: true }),
        "win",
        { releaseCategory: "dlc" }
      );
      const outside = path.join(root, "outside");
      await fs.ensureDir(outside);
      await fs.ensureDir(path.dirname(path.dirname(plan.proposedPath)));
      await fs.symlink(outside, path.dirname(plan.proposedPath));
      await expect(strategy.executeImport(plan, "copy")).rejects.toThrow("link or a file");
      expect(await fs.readdir(outside)).toEqual([]);
    });

    it("moves a single add-on file across devices by copying, then drops the source", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const file = path.join(root, "dl", "dlc1.zip");
      await fs.outputFile(file, "new");
      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        file,
        makeGame({ title: "My Game" }),
        lib,
        makeImportConfig({ addonSubfolders: true }),
        "win",
        { releaseCategory: "dlc" }
      );
      vi.spyOn(fs, "link").mockRejectedValue(
        Object.assign(new Error("cross-device"), { code: "EXDEV" })
      );
      await strategy.executeImport(plan, "move");
      vi.restoreAllMocks();
      expect(await fs.readFile(plan.proposedPath, "utf8")).toBe("new");
      expect(await fs.pathExists(file)).toBe(false);
    });

    it("never replaces a file that appears while a link-less copy is under way", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const file = path.join(root, "dl", "dlc1.zip");
      await fs.outputFile(file, "new");
      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        file,
        makeGame({ title: "My Game" }),
        lib,
        makeImportConfig({ addonSubfolders: true }),
        "win",
        { releaseCategory: "dlc" }
      );
      vi.spyOn(fs, "link").mockRejectedValue(
        Object.assign(new Error("no links"), { code: "EPERM" })
      );
      const realCopy = fs.copy;
      vi.spyOn(fs, "copy").mockImplementation((async (...args: Parameters<typeof fs.copy>) => {
        await realCopy(...args);
        // the target is created after the copy, before the name is claimed
        await fs.outputFile(plan.proposedPath, "old");
      }) as typeof fs.copy);
      await expect(strategy.executeImport(plan, "copy")).rejects.toThrow();
      vi.restoreAllMocks();
      expect(await fs.readFile(plan.proposedPath, "utf8")).toBe("old");
      expect((await fs.readdir(path.dirname(plan.proposedPath))).sort()).toEqual(["dlc1.zip"]);
    });

    it("removes the partial file of a failed single add-on copy so a retry works", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const file = path.join(root, "dl", "dlc1.zip");
      await fs.outputFile(file, "new");
      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        file,
        makeGame({ title: "My Game" }),
        lib,
        makeImportConfig({ addonSubfolders: true }),
        "win",
        { releaseCategory: "dlc" }
      );
      vi.spyOn(fs, "copy").mockImplementationOnce((async (_src: string, dest: string) => {
        await fs.outputFile(dest, "par");
        throw new Error("disk full");
      }) as unknown as typeof fs.copy);
      await expect(strategy.executeImport(plan, "copy")).rejects.toThrow("disk full");
      vi.restoreAllMocks();
      expect(await fs.pathExists(plan.proposedPath)).toBe(false);
      await strategy.executeImport(plan, "copy");
      expect(await fs.readFile(plan.proposedPath, "utf8")).toBe("new");
    });

    it.each(["move", "hardlink", "copy", "symlink"] as const)(
      "never replaces a single add-on file created after the execution check (%s)",
      async (mode) => {
        const root = tempDir();
        const lib = path.join(root, "lib");
        const file = path.join(root, "dl", "dlc1.zip");
        await fs.outputFile(file, "new");
        const strategy = new PCImportStrategy();
        const plan = await strategy.planImport(
          file,
          makeGame({ title: "My Game" }),
          lib,
          makeImportConfig({ addonSubfolders: true }),
          "win",
          { releaseCategory: "dlc" }
        );
        // the target appears right after the "does it exist" check
        await fs.outputFile(plan.proposedPath, "old");
        vi.spyOn(fs, "pathExists").mockResolvedValue(false as never);
        await expect(strategy.executeImport(plan, mode)).rejects.toThrow();
        vi.restoreAllMocks();
        expect(await fs.readFile(plan.proposedPath, "utf8")).toBe("old");
        expect(await fs.pathExists(file)).toBe(true);
      }
    );

    it("removes the files a failed merge placed so a retry is not blocked", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const source = path.join(root, "dl", "Game.Update.v1.3-GRP");
      await fs.outputFile(path.join(source, "a.bin"), "a");
      await fs.outputFile(path.join(source, "b.bin"), "b");
      const dest = path.join(lib, "win", "My Game", "update");
      await fs.ensureDir(dest);
      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        source,
        makeGame({ title: "My Game" }),
        lib,
        on,
        "win",
        { releaseCategory: "update", downloadTitle: "Game.Update.v1.3-GRP" }
      );
      // b.bin is replaced by a directory the transfer cannot overwrite
      const realCopy = fs.copy;
      let calls = 0;
      vi.spyOn(fs, "copy").mockImplementation(((...args: Parameters<typeof fs.copy>) => {
        calls += 1;
        if (calls === 2) {
          // some bytes are written before the failure
          return fs.outputFile(args[1] as string, "par").then(() => {
            throw new Error("disk full");
          });
        }
        return realCopy(...args);
      }) as typeof fs.copy);
      await expect(strategy.executeImport(plan, "copy")).rejects.toThrow("disk full");
      vi.restoreAllMocks();
      expect(await fs.readdir(dest)).toEqual([]);
      await strategy.executeImport(plan, "copy");
      expect((await fs.readdir(dest)).sort()).toEqual(["a.bin", "b.bin"]);
    });

    it("uses the folder of the game already in the library", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const base = path.join(lib, "win", "Game 1.0");
      await fs.ensureDir(base);
      const source = path.join(root, "dl", "Game.Update.v1.1-GRP");
      await fs.outputFile(path.join(source, "p.bin"), "p");
      const plan = await new PCImportStrategy().planImport(
        source,
        makeGame({ title: "Game", libraryPath: base }),
        lib,
        { ...on, renamePattern: "{Platform}/{Title} {Version}" },
        "win",
        { releaseCategory: "update", downloadTitle: "Game.Update.v1.1-GRP" }
      );
      expect(plan.proposedPath).toBe(path.join(base, "update"));
    });

    it("refuses to merge into an update folder that is a link", async () => {
      const root = tempDir();
      const lib = path.join(root, "lib");
      const outside = path.join(root, "outside");
      await fs.ensureDir(outside);
      const gameDir = path.join(lib, "win", "My Game");
      await fs.ensureDir(gameDir);
      await fs.symlink(outside, path.join(gameDir, "update"));
      const source = path.join(root, "dl", "Game.Update.v1.1-GRP");
      await fs.outputFile(path.join(source, "p.bin"), "p");
      const strategy = new PCImportStrategy();
      const plan = await strategy.planImport(
        source,
        makeGame({ title: "My Game" }),
        lib,
        on,
        "win",
        { releaseCategory: "update", downloadTitle: "Game.Update.v1.1-GRP" }
      );
      await expect(strategy.executeImport(plan, "copy")).rejects.toThrow("link");
      expect(await fs.readdir(outside)).toEqual([]);
    });

    it("changes nothing when off, for a main release, or for a combined pack", () => {
      expect(addonSubfolderFor(makeImportConfig(), "update")).toBeUndefined();
      expect(addonSubfolderFor(on, "main")).toBeUndefined();
      expect(addonSubfolderFor(on, "extra")).toBeUndefined();
      expect(addonSubfolderFor(on, "update", "Game.Base.Game.+.Update.v1.2")).toBeUndefined();
      expect(addonSubfolderFor(on, "update", "Game.incl.Update.v1.2")).toBeUndefined();
      expect(addonSubfolderFor(on, "dlc", "Game.incl.DLC-GRP")).toBeUndefined();
      expect(addonSubfolderFor(on, "update", "Zelda.+.Update.v1.2")).toBeUndefined();
      expect(addonSubfolderFor(on, "dlc", "Zelda.+.DLC.Pack")).toBeUndefined();
      expect(addonSubfolderFor(on, "update", "Game.Update.v1.2-GRP")).toBe("update");
      expect(addonSubfolderFor(on, "dlc", "Game.DLC.Pack-GRP")).toBe("dlc");
    });
  });
});
