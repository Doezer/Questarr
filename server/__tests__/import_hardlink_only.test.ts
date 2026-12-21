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
});
