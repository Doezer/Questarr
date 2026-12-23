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
import { serverId } from "../music-server.js";

const provider = vi.hoisted(() => ({ searchAlbums: vi.fn(), albumTracks: vi.fn() }));
const serverSettings = vi.hoisted(() => ({ url: "", secret: "", username: "" }));
vi.mock("../music-server.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../music-server.js")>()),
  readMusicServerSettings: async () => {
    if (serverSettings.url === "unreadable") throw new Error("settings unavailable");
    return { provider: "subsonic", ...serverSettings };
  },
  createMusicProvider: () => provider,
}));
vi.mock("../storage.js", () => ({
  storage: {
    getUserGames: vi.fn(),
    getImportConfig: vi.fn(),
    getSystemConfig: vi.fn(),
    getUserSettings: vi.fn(),
  },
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
    Object.assign(serverSettings, { url: "", secret: "", username: "" });
    provider.searchAlbums.mockReset();
    provider.albumTracks.mockReset();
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

  const useServer = (...names: string[]) => {
    Object.assign(serverSettings, { url: "http://music.test", secret: "s", username: "u" });
    vi.mocked(storage.getUserGames).mockResolvedValue(names.map((n) => game(n, [])) as never);
  };

  it("asks the music server for games without local music", async () => {
    useServer("Hades");
    provider.searchAlbums.mockResolvedValue([{ id: "al1", name: "Hades" }]);
    provider.albumTracks.mockResolvedValue([{ ...track("Hades"), id: "s1" }]);

    const res = await request(app).get("/api/radio");

    expect(res.body.items).toEqual([
      expect.objectContaining({ source: "server", gameTitle: "Hades" }),
    ]);
  });

  it("stops asking the music server after a failure", async () => {
    useServer("Hades", "Celeste", "Portal");
    provider.searchAlbums.mockRejectedValue(new Error("down"));

    const res = await request(app).get("/api/radio");

    expect(res.body.items).toEqual([]);
    expect(provider.searchAlbums).toHaveBeenCalledTimes(2);
    expect(res.body.incomplete).toBe(true);
  });

  it("reports the games it had no lookup left for", async () => {
    useServer(...Array.from({ length: 11 }, (_, i) => `Game ${i}`));
    provider.searchAlbums.mockResolvedValue([]);

    const res = await request(app).get("/api/radio");

    expect(res.body).toEqual({ items: [], incomplete: true });
    expect(provider.searchAlbums).toHaveBeenCalledTimes(10);
  });

  it.each([
    ["replaced", { username: "someone else" }],
    ["unreadable", { url: "unreadable" }],
  ])("stops searching once the server settings are %s", async (_case, change) => {
    useServer("Hades", "Celeste");
    provider.searchAlbums.mockImplementation(async () => {
      Object.assign(serverSettings, change);
      return [
        { id: "al1", name: "Hades" },
        { id: "al2", name: "Celeste" },
      ];
    });
    provider.albumTracks.mockResolvedValue([{ ...track("OST"), id: "s1" }]);

    const res = await request(app).get("/api/radio");

    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(0);
    expect(res.body.incomplete).toBe(true);
    expect(provider.searchAlbums).toHaveBeenCalledTimes(1);
  });

  it("does not follow up with a server that was replaced during a search", async () => {
    useServer("Hades");
    provider.searchAlbums.mockImplementation(async () => {
      serverSettings.url = "http://other.test";
      return [{ id: "al1", name: "Hades" }];
    });

    const res = await request(app).get("/api/radio");

    expect(res.body).toEqual({ items: [], incomplete: true });
    expect(provider.albumTracks).not.toHaveBeenCalled();
  });

  it("still plays local music when the server settings cannot be read", async () => {
    await touch("Hades/OST/01.mp3");
    vi.mocked(storage.getUserGames).mockResolvedValue([game("Hades", [])] as never);
    serverSettings.url = "unreadable";

    const res = await request(app).get("/api/radio");

    expect(res.body.items).toHaveLength(1);
    expect(res.body.incomplete).toBe(true);
  });

  it("drops tracks from a server replaced while they were being listed", async () => {
    useServer("Hades");
    provider.searchAlbums.mockResolvedValue([{ id: "al1", name: "Hades" }]);
    provider.albumTracks.mockImplementation(async () => {
      serverSettings.url = "http://other.test";
      return [{ ...track("Hades"), id: "s1" }];
    });

    const res = await request(app).get("/api/radio");

    expect(res.body).toEqual({ items: [], incomplete: true });
  });

  it("does not search a server replaced while it opened a chosen album", async () => {
    useServer("Hades");
    const server = serverId({ provider: "subsonic", ...serverSettings });
    vi.mocked(storage.getSystemConfig).mockResolvedValue(
      JSON.stringify({ server, album: { id: "picked", name: "Hades" } })
    );
    provider.albumTracks.mockImplementation(async () => {
      serverSettings.url = "http://other.test";
      throw new Error("gone");
    });

    const res = await request(app).get("/api/radio");

    expect(res.body).toEqual({ items: [], incomplete: true });
    expect(provider.albumTracks).toHaveBeenCalledWith("picked");
    expect(provider.searchAlbums).not.toHaveBeenCalled();
  });
});
