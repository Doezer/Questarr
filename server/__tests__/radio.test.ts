import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { createLoggerMocks } from "./fixtures/common-route-mocks.js";
import { storage } from "../storage.js";
import { radioRoutes } from "../radio-routes.js";
import { clearSoundtrackCache, musicOnly } from "../soundtrack.js";

vi.mock("../storage.js", () => ({
  storage: { getUserGames: vi.fn(), getImportConfig: vi.fn(), getSystemConfig: vi.fn() },
}));
vi.mock("../logger.js", () => createLoggerMocks());
vi.mock("../auth.js", () => ({
  authenticateToken: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { id: "user-1" };
    next();
  },
}));

let dir: string;

async function touch(rel: string) {
  const full = path.join(dir, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, "audio");
}

const track = (folder: string) => ({ id: "x", title: "t", folder, format: "mp3", size: 1 });

describe("library radio", () => {
  const app = express();
  app.use(radioRoutes);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "radio-"));
    clearSoundtrackCache();
    vi.mocked(storage.getImportConfig).mockResolvedValue({ libraryRoot: dir } as never);
    vi.mocked(storage.getSystemConfig).mockResolvedValue(undefined);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const game = (name: string, genres: string[]) => ({
    id: name,
    title: name,
    coverUrl: null,
    genres,
    libraryPath: path.join(dir, name),
  });

  it("keeps voice lines and sound effects off the air", () => {
    expect(musicOnly([track("data/voice"), track("Game OST/CD1")])).toEqual([
      track("Game OST/CD1"),
    ]);
    expect(musicOnly([track("")])).toHaveLength(1);
    expect(musicOnly(Array.from({ length: 61 }, () => track("sfx")))).toEqual([]);
  });

  it("shuffles a few tracks from each game of the chosen status and genre", async () => {
    for (const name of ["Hades", "Celeste"]) {
      for (let i = 1; i <= 5; i += 1) await touch(`${name}/OST/0${i}.mp3`);
    }
    vi.mocked(storage.getUserGames).mockResolvedValue([
      game("Hades", ["RPG"]),
      game("Celeste", ["Platform"]),
      game("Gone", ["RPG"]),
    ] as never);

    const all = await request(app).get("/api/radio");
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(6);
    expect(storage.getUserGames).toHaveBeenLastCalledWith("user-1", false, [
      "owned",
      "playing",
      "shelved",
      "completed",
    ]);

    const rpg = await request(app).get("/api/radio?status=completed&genre=RPG");
    expect(rpg.body.items.map((i: { gameTitle: string }) => i.gameTitle)).toEqual([
      "Hades",
      "Hades",
      "Hades",
    ]);
    expect(storage.getUserGames).toHaveBeenLastCalledWith("user-1", false, ["completed"]);
  });

  it("refuses a status the radio does not offer", async () => {
    expect((await request(app).get("/api/radio?status=wanted")).status).toBe(400);
  });
});
