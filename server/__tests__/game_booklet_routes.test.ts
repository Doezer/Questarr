import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import {
  mockConfig,
  createStorageMock,
  createIgdbMock,
  createAuthMock,
  createDbModuleMock,
  createLoggerMocks,
  createRssMock,
  createTorznabMock,
  createNewznabMock,
  createProwlarrMock,
  createXrelMock,
  createAppriseMock,
  createDownloaderManagerMock,
  createSteamRoutesMock,
  createSearchMock,
  createConfigLoaderMock,
  createSocketMock,
} from "./fixtures/common-route-mocks.js";
import { registerRoutes } from "../routes.js";
import { storage } from "../storage.js";
import { igdbClient } from "../igdb.js";
import type { Game } from "../../shared/schema.js";

vi.mock("../storage.js", () => ({ storage: createStorageMock() }));
vi.mock("../igdb.js", () => ({ igdbClient: createIgdbMock() }));
vi.mock("../auth.js", () => createAuthMock());
vi.mock("../db.js", () => createDbModuleMock());
vi.mock("../logger.js", () => createLoggerMocks());
vi.mock("../rss.js", () => ({ rssService: createRssMock() }));
vi.mock("../torznab.js", () => ({ torznabClient: createTorznabMock() }));
vi.mock("../newznab.js", () => ({ newznabClient: createNewznabMock() }));
vi.mock("../prowlarr.js", () => ({ prowlarrClient: createProwlarrMock() }));
vi.mock("../xrel.js", () => createXrelMock());
vi.mock("../apprise.js", async () => createAppriseMock());
vi.mock("../downloaders.js", () => ({ DownloaderManager: createDownloaderManagerMock() }));
vi.mock("../steam-routes.js", () => ({ steamRoutes: createSteamRoutesMock() }));
vi.mock("../search.js", () => createSearchMock());

vi.mock("../middleware.js", async () => {
  const actual = await vi.importActual<typeof import("../middleware.js")>("../middleware.js");
  return {
    ...actual,
    sensitiveEndpointLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
    authRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
    scanRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  };
});

vi.mock("../config.js", () => ({ config: mockConfig }));
vi.mock("../config-loader.js", () => ({ configLoader: createConfigLoaderMock() }));
vi.mock("../socket.js", () => createSocketMock());

const OWNER_ID = "user-1";
const gameId = "123e4567-e89b-12d3-a456-426614174000";

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: gameId,
    userId: OWNER_ID,
    title: "Test Game",
    igdbId: 42,
    summary: "Stored summary",
    coverUrl: "https://img/cover.jpg",
    screenshots: ["https://img/s1.jpg", "https://img/s2.jpg"],
    ...overrides,
  } as Game;
}

describe("Game booklet routes", () => {
  let app: express.Express;

  beforeEach(async () => {
    vi.clearAllMocks();
    app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    await registerRoutes(app);
    vi.mocked(storage.getGame).mockResolvedValue(
      makeGame() as unknown as Awaited<ReturnType<typeof storage.getGame>>
    );
    vi.mocked(storage.getGameNote).mockResolvedValue(undefined);
    vi.mocked(igdbClient.getGameStory).mockResolvedValue({});
  });

  it("returns 404 for a game that belongs to someone else", async () => {
    vi.mocked(storage.getGame).mockResolvedValue(
      makeGame({ userId: "other" }) as unknown as Awaited<ReturnType<typeof storage.getGame>>
    );
    expect((await request(app).get(`/api/games/${gameId}/booklet`)).status).toBe(404);
    expect(
      (await request(app).put(`/api/games/${gameId}/booklet/notes`).send({ body: "x" })).status
    ).toBe(404);
    expect(storage.saveGameNote).not.toHaveBeenCalled();
  });

  it("builds the booklet from IGDB story text, screenshots and the player's notes", async () => {
    vi.mocked(igdbClient.getGameStory).mockResolvedValue({
      storyline: "Long ago...",
      summary: "IGDB summary",
    });
    vi.mocked(storage.getGameNote).mockResolvedValue({
      id: "n1",
      gameId,
      userId: OWNER_ID,
      body: "Code is 1234",
      updatedAt: new Date(1234),
    });
    const res = await request(app).get(`/api/games/${gameId}/booklet`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      title: "Test Game",
      coverUrl: "https://img/cover.jpg",
      storyline: "Long ago...",
      summary: "IGDB summary",
      screenshots: ["https://img/s1.jpg", "https://img/s2.jpg"],
      notes: "Code is 1234",
      notesRevision: 1234,
    });
    expect(igdbClient.getGameStory).toHaveBeenCalledWith(42);
  });

  it("falls back to the stored summary when IGDB has nothing or fails", async () => {
    vi.mocked(igdbClient.getGameStory).mockRejectedValue(new Error("IGDB down"));
    const res = await request(app).get(`/api/games/${gameId}/booklet`);
    expect(res.status).toBe(200);
    expect(res.body.storyline).toBeNull();
    expect(res.body.summary).toBe("Stored summary");
    expect(res.body.notes).toBe("");
  });

  it("does not ask IGDB for a game without an IGDB id", async () => {
    vi.mocked(storage.getGame).mockResolvedValue(
      makeGame({ igdbId: null, summary: null, screenshots: null }) as unknown as Awaited<
        ReturnType<typeof storage.getGame>
      >
    );
    const res = await request(app).get(`/api/games/${gameId}/booklet`);
    expect(res.status).toBe(200);
    expect(igdbClient.getGameStory).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({ summary: null, screenshots: [] });
  });

  it("saves notes, dropping control characters but keeping line breaks", async () => {
    vi.mocked(storage.saveGameNote).mockImplementation(async (g, u, body) => ({
      id: "n1",
      gameId: g,
      userId: u,
      body,
      updatedAt: new Date(),
    }));
    const res = await request(app)
      .put(`/api/games/${gameId}/booklet/notes`)
      .send({ body: "line one\nline\u0000 two\u0007" });
    expect(res.status).toBe(200);
    expect(storage.saveGameNote).toHaveBeenCalledWith(gameId, OWNER_ID, "line one\nline two");
    expect(res.body.notes).toBe("line one\nline two");
  });

  it("saves against a base revision and refuses a stale one with the current notes", async () => {
    const stored = { id: "n1", gameId, userId: OWNER_ID, body: "newer", updatedAt: new Date(2000) };
    vi.mocked(storage.saveGameNoteIfRevision).mockResolvedValueOnce({
      ...stored,
      body: "mine",
      updatedAt: new Date(3000),
    });
    const ok = await request(app)
      .put(`/api/games/${gameId}/booklet/notes`)
      .send({ body: "mine", baseRevision: 2000 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ notes: "mine", revision: 3000 });
    expect(storage.saveGameNoteIfRevision).toHaveBeenCalledWith(gameId, OWNER_ID, "mine", 2000);

    vi.mocked(storage.saveGameNoteIfRevision).mockResolvedValueOnce(null);
    vi.mocked(storage.getGameNote).mockResolvedValueOnce(stored);
    const stale = await request(app)
      .put(`/api/games/${gameId}/booklet/notes`)
      .send({ body: "old tab", baseRevision: 1000 });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ notes: "newer", revision: 2000 });
  });

  it("names the base revision when that is what is wrong", async () => {
    const res = await request(app)
      .put(`/api/games/${gameId}/booklet/notes`)
      .send({ body: "fine", baseRevision: -1 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/baseRevision/);
    expect(storage.saveGameNoteIfRevision).not.toHaveBeenCalled();
  });

  it("rejects notes over the limit and non-text bodies", async () => {
    const tooLong = await request(app)
      .put(`/api/games/${gameId}/booklet/notes`)
      .send({ body: "a".repeat(10_001) });
    expect(tooLong.status).toBe(400);
    const wrongType = await request(app)
      .put(`/api/games/${gameId}/booklet/notes`)
      .send({ body: 5 });
    expect(wrongType.status).toBe(400);
    expect(storage.saveGameNote).not.toHaveBeenCalled();
  });

  it("answers 500 when saving fails", async () => {
    vi.mocked(storage.saveGameNote).mockRejectedValue(new Error("db"));
    const res = await request(app).put(`/api/games/${gameId}/booklet/notes`).send({ body: "x" });
    expect(res.status).toBe(500);
  });
});
