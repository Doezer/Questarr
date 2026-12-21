import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { PCImportStrategy } from "../services/ImportStrategies.js";

const cleanup: string[] = [];

function tempDir(): string {
  const dir = path.join(
    os.tmpdir(),
    `questarr-hlo-${Date.now()}-${randomBytes(8).toString("hex")}`
  );
  cleanup.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of cleanup.splice(0, cleanup.length)) await fs.remove(dir);
  vi.restoreAllMocks();
});

// Links the first file, then fails every later one like a mount boundary would.
function failAfterFirstLink(code: string) {
  const originalLink = fs.link.bind(fs);
  let calls = 0;
  vi.spyOn(fs, "link").mockImplementation(async (src, dest) => {
    calls += 1;
    if (calls > 1) {
      const err: NodeJS.ErrnoException = new Error("link failed");
      err.code = code;
      throw err;
    }
    return originalLink(src, dest);
  });
}

async function setupTree() {
  const root = tempDir();
  const source = path.join(root, "downloads", "game");
  const destination = path.join(root, "library", "PC", "game");
  await fs.outputFile(path.join(source, "a.bin"), "a");
  await fs.outputFile(path.join(source, "b.bin"), "b");
  return { source, destination };
}

describe("Hardlink only", () => {
  it.each(["EXDEV", "EPERM", "EACCES"])(
    "fails a directory import on %s, removes its links and keeps the source",
    async (code) => {
      const { source, destination } = await setupTree();
      failAfterFirstLink(code);
      const copySpy = vi.spyOn(fs, "copy");

      await expect(
        new PCImportStrategy().executeImport(
          { needsReview: false, originalPath: source, proposedPath: destination, strategy: "pc" },
          "hardlink",
          undefined,
          true
        )
      ).rejects.toThrow(/Hardlink only.*Nothing was copied/);

      expect(copySpy).not.toHaveBeenCalled();
      expect(await fs.pathExists(destination)).toBe(false);
      expect(await fs.readFile(path.join(source, "a.bin"), "utf8")).toBe("a");
      expect(await fs.readFile(path.join(source, "b.bin"), "utf8")).toBe("b");
    }
  );

  it("explains the mount problem on EXDEV", async () => {
    const { source, destination } = await setupTree();
    failAfterFirstLink("EXDEV");
    await expect(
      new PCImportStrategy().executeImport(
        { needsReview: false, originalPath: source, proposedPath: destination, strategy: "pc" },
        "hardlink",
        undefined,
        true
      )
    ).rejects.toThrow(/different filesystems or mounts/);
  });

  it("removes the links already placed by a categorized import", async () => {
    const { source, destination } = await setupTree();
    failAfterFirstLink("EXDEV");
    await expect(
      new PCImportStrategy().executeImport(
        {
          needsReview: false,
          originalPath: source,
          proposedPath: destination,
          strategy: "pc",
          fileCategories: [
            { name: "a.bin", category: "main" },
            { name: "b.bin", category: "main" },
          ],
        },
        "hardlink",
        undefined,
        true
      )
    ).rejects.toThrow(/Hardlink only/);
    expect(await fs.pathExists(path.join(destination, "a.bin"))).toBe(false);
    expect(await fs.pathExists(path.join(source, "a.bin"))).toBe(true);
  });

  it("removes only its own links when merging per file into an existing folder", async () => {
    const { source, destination } = await setupTree();
    await fs.outputFile(path.join(destination, "keep.txt"), "mine");
    failAfterFirstLink("EXDEV");
    await expect(
      new PCImportStrategy().executeImport(
        {
          needsReview: false,
          originalPath: source,
          proposedPath: destination,
          strategy: "pc",
          destinationExists: true,
        },
        "hardlink",
        undefined,
        true
      )
    ).rejects.toThrow(/Hardlink only/);
    expect(await fs.readFile(path.join(destination, "keep.txt"), "utf8")).toBe("mine");
    expect(await fs.pathExists(path.join(destination, "a.bin"))).toBe(false);
  });

  it("still links normally when links work", async () => {
    const { source, destination } = await setupTree();
    const result = await new PCImportStrategy().executeImport(
      { needsReview: false, originalPath: source, proposedPath: destination, strategy: "pc" },
      "hardlink",
      undefined,
      true
    );
    expect(result.modeUsed).toBe("hardlink");
    expect((await fs.stat(path.join(destination, "a.bin"))).ino).toBe(
      (await fs.stat(path.join(source, "a.bin"))).ino
    );
  });

  it("is ignored for other transfer modes and when off", async () => {
    const { source, destination } = await setupTree();
    failAfterFirstLink("EXDEV");
    const result = await new PCImportStrategy().executeImport(
      { needsReview: false, originalPath: source, proposedPath: destination, strategy: "pc" },
      "hardlink",
      undefined,
      false
    );
    expect(result.modeUsed).toBe("copy");
    const copyDest = path.join(path.dirname(destination), "copy-game");
    const copied = await new PCImportStrategy().executeImport(
      { needsReview: false, originalPath: source, proposedPath: copyDest, strategy: "pc" },
      "copy",
      undefined,
      true
    );
    expect(copied.modeUsed).toBe("copy");
  });
  it("keeps what was at the destination when a whole-folder import fails", async () => {
    const { source, destination } = await setupTree();
    await fs.outputFile(path.join(destination, "installed.exe"), "installed");
    failAfterFirstLink("EXDEV");
    await expect(
      new PCImportStrategy().executeImport(
        { needsReview: false, originalPath: source, proposedPath: destination, strategy: "pc" },
        "hardlink",
        undefined,
        true
      )
    ).rejects.toThrow(/Hardlink only/);
    expect(await fs.readFile(path.join(destination, "installed.exe"), "utf8")).toBe("installed");
    expect(await fs.readdir(path.dirname(destination))).toEqual(["game"]);
  });

  it("keeps an existing single file when its link fails, and replaces it when it works", async () => {
    const root = tempDir();
    const source = path.join(root, "downloads", "game.rom");
    const destination = path.join(root, "library", "PC", "game.rom");
    await fs.outputFile(source, "new");
    await fs.outputFile(destination, "old");
    const review = {
      needsReview: false,
      originalPath: source,
      proposedPath: destination,
      strategy: "pc" as const,
    };
    const linkSpy = vi
      .spyOn(fs, "link")
      .mockRejectedValueOnce(Object.assign(new Error("cross-device"), { code: "EXDEV" }));
    await expect(
      new PCImportStrategy().executeImport(review, "hardlink", undefined, true)
    ).rejects.toThrow(/Hardlink only/);
    expect(await fs.readFile(destination, "utf8")).toBe("old");
    expect(await fs.readdir(path.dirname(destination))).toEqual(["game.rom"]);

    linkSpy.mockRestore();
    await new PCImportStrategy().executeImport(review, "hardlink", undefined, true);
    expect(await fs.readFile(destination, "utf8")).toBe("new");
    expect((await fs.stat(destination)).ino).toBe((await fs.stat(source)).ino);
  });

  it("keeps a link an earlier run had placed when a later file fails", async () => {
    const { source, destination } = await setupTree();
    await fs.ensureDir(destination);
    await fs.link(path.join(source, "a.bin"), path.join(destination, "a.bin"));
    const originalLink = fs.link.bind(fs);
    vi.spyOn(fs, "link").mockImplementation(async (src, dest) => {
      if (String(src).endsWith("b.bin")) {
        throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
      }
      return originalLink(src, dest);
    });
    await expect(
      new PCImportStrategy().executeImport(
        {
          needsReview: false,
          originalPath: source,
          proposedPath: destination,
          strategy: "pc",
          destinationExists: true,
        },
        "hardlink",
        undefined,
        true
      )
    ).rejects.toThrow(/Hardlink only/);
    expect((await fs.stat(path.join(destination, "a.bin"))).ino).toBe(
      (await fs.stat(path.join(source, "a.bin"))).ino
    );
    expect(await fs.pathExists(path.join(destination, "b.bin"))).toBe(false);
  });

  it("does not make a move strict: an add-on move still falls back to copy when linking fails", async () => {
    const root = tempDir();
    const gameFolder = path.join(root, "library", "PC", "My Game");
    const destination = path.join(gameFolder, "update");
    const source = path.join(root, "downloads", "patch");
    await fs.outputFile(path.join(gameFolder, "game.exe"), "base");
    await fs.outputFile(path.join(source, "patch.bin"), "patch");
    vi.spyOn(fs, "link").mockRejectedValue(
      Object.assign(new Error("cross-device"), { code: "EXDEV" })
    );
    const result = await new PCImportStrategy().executeImport(
      {
        needsReview: false,
        originalPath: source,
        proposedPath: destination,
        strategy: "pc",
        addonGameFolder: gameFolder,
      },
      "move",
      undefined,
      true
    );
    expect(result.modeUsed).toBe("move");
    expect(await fs.readFile(path.join(destination, "patch.bin"), "utf8")).toBe("patch");
  });
  it("stages under a short name, so a file name near the limit still links", async () => {
    const root = tempDir();
    const name = `${"x".repeat(246)}.bin`;
    const source = path.join(root, "downloads", name);
    const destination = path.join(root, "library", "PC", name);
    await fs.outputFile(source, "long");
    const result = await new PCImportStrategy().executeImport(
      { needsReview: false, originalPath: source, proposedPath: destination, strategy: "pc" },
      "hardlink",
      undefined,
      true
    );
    expect(result.modeUsed).toBe("hardlink");
    expect((await fs.stat(destination)).ino).toBe((await fs.stat(source)).ino);
    expect(await fs.readdir(path.dirname(destination))).toEqual([name]);
  });

  it("puts the old destination back when placing the new links fails", async () => {
    const root = tempDir();
    const source = path.join(root, "downloads", "game");
    const destination = path.join(root, "library", "PC", "game");
    await fs.outputFile(path.join(source, "a.bin"), "new");
    await fs.outputFile(path.join(destination, "installed.exe"), "installed");
    const originalRename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(from).includes(".questarr-link-")) throw new Error("rename failed");
      return originalRename(from, to);
    });
    await expect(
      new PCImportStrategy().executeImport(
        { needsReview: false, originalPath: source, proposedPath: destination, strategy: "pc" },
        "hardlink",
        undefined,
        true
      )
    ).rejects.toThrow("rename failed");
    expect(await fs.readFile(path.join(destination, "installed.exe"), "utf8")).toBe("installed");
    expect(await fs.readdir(path.dirname(destination))).toEqual(["game"]);
  });
});
