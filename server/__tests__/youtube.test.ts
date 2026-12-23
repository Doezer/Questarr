import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { createLoggerMocks } from "./fixtures/common-route-mocks.js";
import { storage } from "../storage.js";
import { youtubeRoutes } from "../youtube-routes.js";
import { parseYouTubeLink, youTubeEmbedUrl } from "../../shared/youtube.js";

vi.mock("../storage.js", () => ({
  storage: { getGame: vi.fn(), getSystemConfig: vi.fn(), setSystemConfig: vi.fn() },
}));
vi.mock("../logger.js", () => createLoggerMocks());
vi.mock("../auth.js", () => ({
  authenticateToken: (req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { id: "user-1" };
    next();
  },
}));

const GAME = "11111111-1111-1111-1111-111111111111";
const VIDEO = "dQw4w9WgXcQ";
const LIST = "PL1234567890abcdef";

describe("YouTube links", () => {
  it.each([
    [`https://www.youtube.com/watch?v=${VIDEO}&t=30`, { videoId: VIDEO }],
    [`youtu.be/${VIDEO}`, { videoId: VIDEO }],
    [`https://music.youtube.com/playlist?list=${LIST}`, { playlistId: LIST }],
    [`https://www.youtube.com/watch?v=${VIDEO}&list=${LIST}`, { videoId: VIDEO, playlistId: LIST }],
    [`https://www.youtube.com/watch?v=${VIDEO}&list=RD${VIDEO}`, { videoId: VIDEO }],
    [`https://youtube.com/shorts/${VIDEO}`, { videoId: VIDEO }],
  ])("reads %s", (url, link) => {
    expect(parseYouTubeLink(url)).toEqual(link);
  });

  it.each([
    "",
    "not a link",
    `https://evil.example/watch?v=${VIDEO}`,
    `https://youtube.com.evil.example/watch?v=${VIDEO}`,
    "https://www.youtube.com/watch?v=short",
    "https://www.youtube.com/@channel",
    "javascript:alert(1)",
    "https://youtu.be/videoseries",
  ])("refuses %j", (url) => {
    expect(parseYouTubeLink(url)).toBeNull();
  });

  it("builds a privacy-enhanced player address", () => {
    expect(youTubeEmbedUrl({ videoId: VIDEO })).toBe(
      `https://www.youtube-nocookie.com/embed/${VIDEO}?autoplay=1&rel=0`
    );
    expect(youTubeEmbedUrl({ playlistId: LIST })).toBe(
      `https://www.youtube-nocookie.com/embed/videoseries?autoplay=1&rel=0&list=${LIST}`
    );
  });
});

describe("YouTube link routes", () => {
  const app = express();
  app.use(express.json());
  app.use(youtubeRoutes);
  const path = `/api/games/${GAME}/youtube`;

  beforeEach(() => {
    vi.mocked(storage.getGame).mockResolvedValue({ id: GAME, userId: "user-1" } as never);
    vi.mocked(storage.getSystemConfig).mockReset();
    vi.mocked(storage.setSystemConfig).mockReset();
  });

  it("saves only the ids of a pasted link", async () => {
    const res = await request(app)
      .put(path)
      .send({ url: `https://youtu.be/${VIDEO}?si=track` });

    expect(res.body).toEqual({ link: { videoId: VIDEO } });
    expect(storage.setSystemConfig).toHaveBeenCalledWith(
      `youtube.soundtrack.${GAME}`,
      JSON.stringify({ videoId: VIDEO })
    );
  });

  it("refuses other links", async () => {
    const res = await request(app).put(path).send({ url: "https://example.com" });

    expect(res.status).toBe(400);
    expect(storage.setSystemConfig).not.toHaveBeenCalled();
  });

  it("reads a saved link back, ignoring a damaged one", async () => {
    vi.mocked(storage.getSystemConfig).mockResolvedValueOnce(JSON.stringify({ playlistId: LIST }));
    expect((await request(app).get(path)).body).toEqual({ link: { playlistId: LIST } });
    vi.mocked(storage.getSystemConfig).mockResolvedValueOnce("{");
    expect((await request(app).get(path)).body).toEqual({ link: null });
  });

  it("removes a link", async () => {
    const res = await request(app).delete(path);

    expect(res.body).toEqual({ link: null });
    expect(storage.setSystemConfig).toHaveBeenCalledWith(`youtube.soundtrack.${GAME}`, "");
  });

  it("hides another user's game", async () => {
    vi.mocked(storage.getGame).mockResolvedValue({ id: GAME, userId: "someone" } as never);

    expect((await request(app).get(path)).status).toBe(404);
    expect((await request(app).delete(path)).status).toBe(404);
    expect(
      (
        await request(app)
          .put(path)
          .send({ url: `https://youtu.be/${VIDEO}` })
      ).status
    ).toBe(404);
    expect(storage.setSystemConfig).not.toHaveBeenCalled();
  });
});
