import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { createLoggerMocks } from "./fixtures/common-route-mocks.js";
import { storage } from "../storage.js";
import { soundtrackRoutes } from "../soundtrack-routes.js";
import {
  clearSoundtrackCache,
  decodeTrackId,
  encodeTrackId,
  scanSoundtrack,
  titleFromFileName,
} from "../soundtrack.js";

vi.mock("../storage.js", () => ({ storage: { getGame: vi.fn() } }));
vi.mock("../logger.js", () => createLoggerMocks());
vi.mock("../auth.js", () => ({
  authenticateToken: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { id: "user-1" };
    next();
  },
}));

const gameId = "123e4567-e89b-12d3-a456-426614174000";
let dir: string;

async function touch(rel: string, content = "audio") {
  const full = path.join(dir, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
}

describe("soundtrack scanner", () => {
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ost-"));
    clearSoundtrackCache();
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("cleans titles from file names", () => {
    expect(titleFromFileName("03 - Main Theme.flac")).toBe("Main Theme");
    expect(titleFromFileName("Disc 2 - 07. Boss_Fight.mp3")).toBe("Boss Fight");
    expect(titleFromFileName("Intro.ogg")).toBe("Intro");
  });

  it("round-trips track ids and rejects malformed ones", () => {
    const id = encodeTrackId("OST/01 Theme.mp3");
    expect(decodeTrackId(id)).toBe("OST/01 Theme.mp3");
    expect(decodeTrackId("not valid!")).toBeNull();
  });

  it("prefers soundtrack folders over other audio in the game data", async () => {
    await touch("Soundtrack/02 B.mp3");
    await touch("Soundtrack/01 A.mp3");
    await touch("data/voice/line1.ogg");
    await touch("readme.txt");
    const tracks = await scanSoundtrack(dir);
    expect(tracks.map((t) => t.title)).toEqual(["A", "B"]);
    expect(tracks[0]?.folder).toBe("Soundtrack");
  });

  it("falls back to every audio file when no soundtrack folder exists", async () => {
    await touch("album/01 One.flac");
    await touch("cover.jpg");
    const tracks = await scanSoundtrack(dir);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.format).toBe("flac");
  });
});

describe("soundtrack routes", () => {
  const app = express();
  app.use(soundtrackRoutes);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ost-"));
    clearSoundtrackCache();
    vi.mocked(storage.getGame).mockResolvedValue({
      id: gameId,
      userId: "user-1",
      libraryPath: dir,
    } as never);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lists tracks and streams one with Range support", async () => {
    await touch("OST/01 Theme.mp3", "0123456789");
    const list = await request(app).get(`/api/games/${gameId}/soundtrack`);
    expect(list.status).toBe(200);
    const trackId = list.body.tracks[0].id as string;

    const full = await request(app).get(`/api/games/${gameId}/soundtrack/tracks/${trackId}/stream`);
    expect(full.status).toBe(200);
    expect(full.headers["content-type"]).toContain("audio/mpeg");

    const partial = await request(app)
      .get(`/api/games/${gameId}/soundtrack/tracks/${trackId}/stream`)
      .set("Range", "bytes=0-3");
    expect(partial.status).toBe(206);
  });

  it("rejects traversal and non-audio ids", async () => {
    await touch("OST/01 Theme.mp3");
    const outside = path.join(path.dirname(dir), "secret.mp3");
    await fs.writeFile(outside, "x");
    try {
      const traversal = encodeTrackId(`../${path.basename(outside)}`);
      const res = await request(app).get(
        `/api/games/${gameId}/soundtrack/tracks/${traversal}/stream`
      );
      expect(res.status).toBe(404);

      const text = encodeTrackId("OST/notes.txt");
      const res2 = await request(app).get(`/api/games/${gameId}/soundtrack/tracks/${text}/stream`);
      expect(res2.status).toBe(404);
    } finally {
      await fs.rm(outside, { force: true });
    }
  });

  it("hides another user's game", async () => {
    vi.mocked(storage.getGame).mockResolvedValue({
      id: gameId,
      userId: "someone-else",
      libraryPath: dir,
    } as never);
    const res = await request(app).get(`/api/games/${gameId}/soundtrack`);
    expect(res.status).toBe(404);
  });

  it("returns an empty list when the game has no folder", async () => {
    vi.mocked(storage.getGame).mockResolvedValue({ id: gameId, userId: "user-1" } as never);
    const res = await request(app).get(`/api/games/${gameId}/soundtrack`);
    expect(res.body).toEqual({ tracks: [] });
    const stream = await request(app).get(
      `/api/games/${gameId}/soundtrack/tracks/${encodeTrackId("a.mp3")}/stream`
    );
    expect(stream.status).toBe(404);
  });
});
