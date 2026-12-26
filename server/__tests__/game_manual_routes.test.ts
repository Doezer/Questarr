import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import os from "os";
import path from "path";
import fs from "fs/promises";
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
import { configLoader } from "../config-loader.js";
import { fileTypeFromBuffer } from "file-type";
import {
  downloadManual,
  ManualNotFoundError,
  ManualTooLargeError,
  searchManuals,
} from "../internet-archive.js";
import type { Game, GameManual } from "../../shared/schema.js";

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
vi.mock("file-type", () => ({ fileTypeFromBuffer: vi.fn() }));
vi.mock("../internet-archive.js", async () => {
  const actual =
    await vi.importActual<typeof import("../internet-archive.js")>("../internet-archive.js");
  return { ...actual, searchManuals: vi.fn(), downloadManual: vi.fn() };
});

const OWNER_ID = "user-1";
const gameId = "123e4567-e89b-12d3-a456-426614174000";
const manualId = "523e4567-e89b-12d3-a456-426614174000";

const PDF_BYTES = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "latin1"
);
const FAKE_PDF = Buffer.from("this is not a pdf at all, just some text", "utf-8");

function makeGame(overrides: Partial<Game> = {}): Game {
  return { id: gameId, userId: OWNER_ID, title: "Test Game", ...overrides } as Game;
}

function makeManual(overrides: Partial<GameManual> = {}): GameManual {
  return {
    id: manualId,
    gameId,
    userId: OWNER_ID,
    filePath: "/tmp/x.pdf",
    title: "Manual",
    fileSize: 100,
    createdAt: new Date(),
    ...overrides,
  };
}

describe("Game manual routes", () => {
  let app: express.Express;
  let tempRoot: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "questarr-manuals-"));
    vi.mocked(configLoader.getConfigDir).mockReturnValue(tempRoot);
    app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    await registerRoutes(app);
    vi.mocked(storage.getGame).mockResolvedValue(
      makeGame() as unknown as Awaited<ReturnType<typeof storage.getGame>>
    );
    vi.mocked(fileTypeFromBuffer).mockResolvedValue({ ext: "pdf", mime: "application/pdf" });
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it("returns 404 for a game that belongs to someone else", async () => {
    vi.mocked(storage.getGame).mockResolvedValue(
      makeGame({ userId: "other" }) as unknown as Awaited<ReturnType<typeof storage.getGame>>
    );
    const response = await request(app).get(`/api/games/${gameId}/manuals`);
    expect(response.status).toBe(404);
  });

  it("lists manuals with a file URL and without the disk path", async () => {
    vi.mocked(storage.getGameManuals).mockResolvedValue([makeManual()]);
    const response = await request(app).get(`/api/games/${gameId}/manuals`);
    expect(response.status).toBe(200);
    expect(response.body[0].url).toBe(`/api/games/${gameId}/manuals/${manualId}/file`);
    expect(response.body[0]).not.toHaveProperty("filePath");
  });

  it("searches the Internet Archive with the game title", async () => {
    vi.mocked(searchManuals).mockResolvedValue([
      {
        identifier: "test-game-manual",
        title: "Test Game manual",
        pageUrl: "https://archive.org/details/test-game-manual",
      },
    ]);
    const response = await request(app).get(`/api/games/${gameId}/manuals/search`);
    expect(response.status).toBe(200);
    expect(searchManuals).toHaveBeenCalledWith("Test Game");
    expect(response.body.results[0].identifier).toBe("test-game-manual");
  });

  it("answers 502 when the Internet Archive search fails", async () => {
    vi.mocked(searchManuals).mockRejectedValue(new Error("down"));
    const response = await request(app).get(`/api/games/${gameId}/manuals/search`);
    expect(response.status).toBe(502);
  });

  it("imports a manual from the Internet Archive", async () => {
    vi.mocked(downloadManual).mockResolvedValue({ buffer: PDF_BYTES, title: "Test Game manual" });
    vi.mocked(storage.addGameManual).mockImplementation(async (m) => makeManual({ ...m }));
    const response = await request(app)
      .post(`/api/games/${gameId}/manuals/import`)
      .send({ identifier: "test-game-manual" });
    expect(response.status).toBe(201);
    expect(response.body.title).toBe("Test Game manual");
    expect(response.body).not.toHaveProperty("filePath");
    const stored = vi.mocked(storage.addGameManual).mock.calls[0]?.[0];
    expect(stored?.filePath).toMatch(/^[0-9a-f-]+\.pdf$/);
    await expect(
      fs.readFile(path.join(tempRoot, "screenshots", gameId, "manuals", stored?.filePath ?? ""))
    ).resolves.toEqual(PDF_BYTES);
  });

  it("rejects an import with a bad identifier", async () => {
    const response = await request(app)
      .post(`/api/games/${gameId}/manuals/import`)
      .send({ identifier: "../etc/passwd" });
    expect(response.status).toBe(400);
    expect(downloadManual).not.toHaveBeenCalled();
  });

  it("rejects an imported file that is not a PDF", async () => {
    vi.mocked(downloadManual).mockResolvedValue({ buffer: FAKE_PDF, title: "x" });
    vi.mocked(fileTypeFromBuffer).mockResolvedValue(undefined);
    const response = await request(app)
      .post(`/api/games/${gameId}/manuals/import`)
      .send({ identifier: "test-game-manual" });
    expect(response.status).toBe(422);
    expect(storage.addGameManual).not.toHaveBeenCalled();
  });

  it("maps a too large or missing import to 413 and 404", async () => {
    vi.mocked(downloadManual).mockRejectedValueOnce(new ManualTooLargeError("big"));
    const tooLarge = await request(app)
      .post(`/api/games/${gameId}/manuals/import`)
      .send({ identifier: "big-manual" });
    expect(tooLarge.status).toBe(413);
    vi.mocked(downloadManual).mockRejectedValueOnce(new ManualNotFoundError("none"));
    const missing = await request(app)
      .post(`/api/games/${gameId}/manuals/import`)
      .send({ identifier: "no-pdf" });
    expect(missing.status).toBe(404);
  });

  it("uploads a PDF and stores it under the game's manuals folder", async () => {
    vi.mocked(storage.addGameManual).mockImplementation(async (m) => makeManual({ ...m }));
    const response = await request(app)
      .post(`/api/games/${gameId}/manuals`)
      .attach("file", PDF_BYTES, { filename: "Quest Guide.pdf", contentType: "application/pdf" });
    expect(response.status).toBe(201);
    expect(response.body.title).toBe("Quest Guide");
    expect(response.body).not.toHaveProperty("filePath");
    const stored = vi.mocked(storage.addGameManual).mock.calls[0]?.[0];
    expect(stored?.fileSize).toBe(PDF_BYTES.length);
    // Only the file name is stored, so a restore under another config directory still resolves.
    expect(stored?.filePath).toMatch(/^[0-9a-f-]+\.pdf$/);
    await expect(
      fs.readFile(path.join(tempRoot, "screenshots", gameId, "manuals", stored?.filePath ?? ""))
    ).resolves.toEqual(PDF_BYTES);
  });

  it("writes nothing when the game is deleted or reassigned while the upload waits for the lock", async () => {
    vi.mocked(storage.getGame)
      .mockResolvedValueOnce(makeGame() as unknown as Awaited<ReturnType<typeof storage.getGame>>)
      .mockResolvedValueOnce(
        makeGame({ userId: "other" }) as unknown as Awaited<ReturnType<typeof storage.getGame>>
      );
    const response = await request(app)
      .post(`/api/games/${gameId}/manuals`)
      .attach("file", PDF_BYTES, { filename: "Guide.pdf", contentType: "application/pdf" });
    expect(response.status).toBe(404);
    expect(storage.addGameManual).not.toHaveBeenCalled();
    await expect(fs.stat(path.join(tempRoot, "screenshots", gameId))).rejects.toThrow();
  });

  it("rejects a file whose bytes are not a PDF", async () => {
    const response = await request(app)
      .post(`/api/games/${gameId}/manuals`)
      .attach("file", FAKE_PDF, { filename: "x.pdf", contentType: "application/pdf" });
    expect(response.status).toBe(400);
    expect(storage.addGameManual).not.toHaveBeenCalled();
  });

  it("rejects a truncated PDF with no end marker", async () => {
    const response = await request(app)
      .post(`/api/games/${gameId}/manuals`)
      .attach("file", Buffer.from("%PDF-1.4\n" + "x".repeat(100)), {
        filename: "x.pdf",
        contentType: "application/pdf",
      });
    expect(response.status).toBe(400);
  });

  it("rejects a declared non-PDF type", async () => {
    const response = await request(app)
      .post(`/api/games/${gameId}/manuals`)
      .attach("file", PDF_BYTES, { filename: "x.png", contentType: "image/png" });
    expect(response.status).toBe(400);
  });

  it("serves the file inline as a sandboxed PDF", async () => {
    const dir = path.join(tempRoot, "screenshots", gameId, "manuals");
    await fs.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, "a.pdf");
    await fs.writeFile(filePath, PDF_BYTES);
    vi.mocked(storage.getGameManuals).mockResolvedValue([makeManual({ filePath: "a.pdf" })]);
    const response = await request(app).get(`/api/games/${gameId}/manuals/${manualId}/file`);
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/pdf");
    expect(response.headers["content-security-policy"]).toBe("sandbox");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("refuses a stored path that escapes the manuals folder", async () => {
    vi.mocked(storage.getGameManuals).mockResolvedValue([
      makeManual({ filePath: "../../../../etc/passwd" }),
    ]);
    const response = await request(app).get(`/api/games/${gameId}/manuals/${manualId}/file`);
    expect(response.status).toBe(500);
  });

  it("renames a manual and validates the title", async () => {
    vi.mocked(storage.renameGameManual).mockResolvedValue(makeManual({ title: "New" }));
    const ok = await request(app)
      .patch(`/api/games/${gameId}/manuals/${manualId}`)
      .send({ title: "New" });
    expect(ok.status).toBe(200);
    expect(storage.renameGameManual).toHaveBeenCalledWith(manualId, gameId, OWNER_ID, "New");
    const bad = await request(app)
      .patch(`/api/games/${gameId}/manuals/${manualId}`)
      .send({ title: "  " });
    expect(bad.status).toBe(400);
  });

  it("deletes the record and the file", async () => {
    const dir = path.join(tempRoot, "screenshots", gameId, "manuals");
    await fs.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, "a.pdf");
    await fs.writeFile(filePath, PDF_BYTES);
    vi.mocked(storage.getGameManuals).mockResolvedValue([makeManual({ filePath: "a.pdf" })]);
    vi.mocked(storage.deleteGameManual).mockResolvedValue(makeManual({ filePath: "a.pdf" }));
    const response = await request(app).delete(`/api/games/${gameId}/manuals/${manualId}`);
    expect(response.status).toBe(204);
    await expect(fs.access(filePath)).rejects.toThrow();
    expect(storage.deleteGameManual).toHaveBeenCalledWith(manualId, gameId, OWNER_ID);
  });

  it("deletes the record when the file is already gone", async () => {
    vi.mocked(storage.getGameManuals).mockResolvedValue([makeManual({ filePath: "gone.pdf" })]);
    vi.mocked(storage.deleteGameManual).mockResolvedValue(makeManual({ filePath: "gone.pdf" }));
    const response = await request(app).delete(`/api/games/${gameId}/manuals/${manualId}`);
    expect(response.status).toBe(204);
    expect(storage.deleteGameManual).toHaveBeenCalled();
  });

  it("keeps the PDF when the row cannot be deleted, so nothing is lost", async () => {
    const file = path.join(tempRoot, "screenshots", gameId, "manuals", "keep.pdf");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, PDF_BYTES);
    vi.mocked(storage.getGameManuals).mockResolvedValue([makeManual({ filePath: "keep.pdf" })]);
    vi.mocked(storage.deleteGameManual).mockRejectedValueOnce(new Error("db down"));
    const response = await request(app).delete(`/api/games/${gameId}/manuals/${manualId}`);
    expect(response.status).toBe(500);
    await expect(fs.readFile(file)).resolves.toEqual(PDF_BYTES);
  });

  it("still answers 204 when the file cannot be removed after the row is deleted", async () => {
    // A directory at the file's path makes unlink fail with something other than ENOENT.
    await fs.mkdir(path.join(tempRoot, "screenshots", gameId, "manuals", "stuck.pdf"), {
      recursive: true,
    });
    vi.mocked(storage.getGameManuals).mockResolvedValue([makeManual({ filePath: "stuck.pdf" })]);
    const response = await request(app).delete(`/api/games/${gameId}/manuals/${manualId}`);
    expect(response.status).toBe(204);
    expect(storage.deleteGameManual).toHaveBeenCalled();
  });

  it("retries a failed file removal on the next list and leaves other PDFs alone", async () => {
    const dir = path.join(tempRoot, "screenshots", gameId, "manuals");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "failed.pdf"), PDF_BYTES);
    await fs.writeFile(path.join(dir, "no-row-but-not-pending.pdf"), PDF_BYTES);
    await fs.writeFile(path.join(dir, "kept.pdf"), PDF_BYTES);
    await fs.writeFile(path.join(dir, ".pending-delete"), "failed.pdf\nkept.pdf\n");
    vi.mocked(storage.getGameManuals).mockResolvedValue([makeManual({ filePath: "kept.pdf" })]);
    const list = await request(app).get(`/api/games/${gameId}/manuals`);
    expect(list.status).toBe(200);
    await expect(fs.access(path.join(dir, "failed.pdf"))).rejects.toThrow();
    // A PDF that merely has no row is never deleted, and a pending name with a row is kept.
    await expect(fs.readFile(path.join(dir, "no-row-but-not-pending.pdf"))).resolves.toEqual(
      PDF_BYTES
    );
    await expect(fs.readFile(path.join(dir, "kept.pdf"))).resolves.toEqual(PDF_BYTES);
  });

  it("remembers a file that could not be removed so it is retried later", async () => {
    const dir = path.join(tempRoot, "screenshots", gameId, "manuals");
    await fs.mkdir(path.join(dir, "stuck.pdf"), { recursive: true });
    // The row exists for the lookup, then no row points at the file once it is deleted.
    vi.mocked(storage.getGameManuals)
      .mockResolvedValueOnce([makeManual({ filePath: "stuck.pdf" })])
      .mockResolvedValue([]);
    const response = await request(app).delete(`/api/games/${gameId}/manuals/${manualId}`);
    expect(response.status).toBe(204);
    await expect(fs.readFile(path.join(dir, ".pending-delete"), "utf8")).resolves.toContain(
      "stuck.pdf"
    );
  });

  it("returns 404 when deleting an unknown manual", async () => {
    vi.mocked(storage.getGameManuals).mockResolvedValue([]);
    const response = await request(app).delete(`/api/games/${gameId}/manuals/${manualId}`);
    expect(response.status).toBe(404);
    expect(storage.deleteGameManual).not.toHaveBeenCalled();
  });

  it("removes the stored file when recording the upload fails", async () => {
    vi.mocked(storage.addGameManual).mockRejectedValue(new Error("db down"));
    const response = await request(app)
      .post(`/api/games/${gameId}/manuals`)
      .attach("file", PDF_BYTES, { filename: "Quest Guide.pdf", contentType: "application/pdf" });
    expect(response.status).toBe(500);
    const dir = path.join(tempRoot, "screenshots", gameId, "manuals");
    await expect(fs.readdir(dir)).resolves.toEqual([]);
  });
});
