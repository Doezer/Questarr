import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const getGame = vi.fn();
vi.mock("../storage.js", () => ({ storage: { getGame: (id: string) => getGame(id) } }));
vi.mock("../logger.js", () => ({
  routesLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

let root = "";
vi.mock("../game-journal-routes.js", () => ({ screenshotsRootDir: () => root }));

import { recoverMovedAsideMedia } from "../game-media-recovery.js";

const LIVE = "11111111-1111-1111-1111-111111111111";
const GONE = "22222222-2222-2222-2222-222222222222";
const SUFFIX = "33333333-3333-3333-3333-333333333333";

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "questarr-recovery-"));
  getGame.mockReset();
  getGame.mockImplementation(async (id: string) => (id === LIVE ? { id } : undefined));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("recoverMovedAsideMedia", () => {
  it("moves media back for a game that still exists and discards it for one that is gone", async () => {
    await fs.mkdir(path.join(root, `${LIVE}.deleting-${SUFFIX}`));
    await fs.writeFile(path.join(root, `${LIVE}.deleting-${SUFFIX}`, "a.png"), "x");
    await fs.mkdir(path.join(root, `${GONE}.deleting-${SUFFIX}`));
    await fs.mkdir(path.join(root, "unrelated-folder"));

    await recoverMovedAsideMedia();

    await expect(fs.readFile(path.join(root, LIVE, "a.png"), "utf8")).resolves.toBe("x");
    await expect(fs.stat(path.join(root, `${LIVE}.deleting-${SUFFIX}`))).rejects.toThrow();
    await expect(fs.stat(path.join(root, `${GONE}.deleting-${SUFFIX}`))).rejects.toThrow();
    await expect(fs.stat(path.join(root, "unrelated-folder"))).resolves.toBeTruthy();
  });

  it("keeps the parked media of a live game whose folder already exists", async () => {
    await fs.mkdir(path.join(root, LIVE));
    await fs.writeFile(path.join(root, LIVE, "current.png"), "new");
    await fs.mkdir(path.join(root, `${LIVE}.deleting-${SUFFIX}`));

    await recoverMovedAsideMedia();

    await expect(fs.readFile(path.join(root, LIVE, "current.png"), "utf8")).resolves.toBe("new");
    await expect(fs.stat(path.join(root, `${LIVE}.deleting-${SUFFIX}`))).resolves.toBeTruthy();
  });

  it("does nothing when the screenshots folder does not exist", async () => {
    await fs.rm(root, { recursive: true, force: true });
    await expect(recoverMovedAsideMedia()).resolves.toBeUndefined();
  });
});
