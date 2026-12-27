import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
import type { Game } from "../../shared/schema.js";

// Real filesystem and real fs-extra on purpose: the symlink behaviour of the
// delete-files option cannot be shown with mocked fs calls.
vi.mock("../storage.js", () => ({ storage: createStorageMock() }));
vi.mock("../igdb.js", () => ({ igdbClient: createIgdbMock() }));
vi.mock("../auth.js", () => createAuthMock());
vi.mock("../db.js", () => createDbModuleMock());
vi.mock("../logger.js", () => createLoggerMocks());
vi.mock("../rss.js", () => ({ rssService: createRssMock() }));
vi.mock("../torznab.js", () => ({ torznabClient: createTorznabMock() }));
vi.mock("../newznab.js", () => ({ newznabClient: createNewznabMock() }));
vi.mock("../prowlarr.js", () => ({ prowlarrClient: createProwlarrMock() }));
vi.mock("../prowlarr-settings.js", () => ({
  loadProwlarrSyncSettings: vi.fn().mockResolvedValue(null),
  saveProwlarrSyncSettings: vi.fn().mockResolvedValue(undefined),
  revokeProwlarrHttpOptIn: vi.fn().mockResolvedValue(undefined),
}));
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
  };
});

vi.mock("../config.js", () => ({ config: mockConfig }));
vi.mock("../credential-crypto.js", async () => {
  const actual =
    await vi.importActual<typeof import("../credential-crypto.js")>("../credential-crypto.js");
  return {
    ...actual,
    encryptCredential: vi.fn(async (value: string) => `enc:v1:${value}`),
    decryptCredential: vi.fn(async (value: string) => value),
  };
});
vi.mock("../config-loader.js", () => ({ configLoader: createConfigLoaderMock() }));
vi.mock("../socket.js", () => createSocketMock());

describe("DELETE /api/games/:id?deleteFiles=true with symlinks", () => {
  let app: express.Express;
  let tmp: string;
  let root: string;
  let outside: string;

  const gameAt = (libraryPath: string) =>
    ({ id: GAME_ID, userId: "user-1", libraryPath }) as unknown as Game;
  const GAME_ID = "123e4567-e89b-12d3-a456-426614174000";

  const touch = (file: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "x");
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "questarr-del-")));
    root = path.join(tmp, "library");
    outside = path.join(tmp, "elsewhere");
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    vi.mocked(storage.getImportConfig).mockResolvedValue({ libraryRoot: root } as never);
    vi.mocked(storage.getAllRootFolders).mockResolvedValue([]);
    vi.mocked(storage.removeGame).mockResolvedValue(true);
    app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    await registerRoutes(app);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const del = () => request(app).delete(`/api/games/${GAME_ID}?deleteFiles=true`);

  it("deletes a plain game folder inside the library root", async () => {
    const game = path.join(root, "PC", "Game");
    touch(path.join(game, "a.bin"));
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));

    const res = await del();

    expect(res.body.fileDeletion).toEqual({ deleted: true, path: game });
    expect(fs.existsSync(game)).toBe(false);
  });

  it("refuses a link that leaves the library through a symlink below a platform folder", async () => {
    // library/PC/Game -> a directory somewhere else, and the game sits inside it
    touch(path.join(outside, "Precious", "save.dat"));
    fs.mkdirSync(path.join(root, "PC"));
    fs.symlinkSync(outside, path.join(root, "PC", "Game"));
    const game = path.join(root, "PC", "Game", "Precious");
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));

    const res = await del();

    expect(res.body.fileDeletion).toEqual({
      deleted: false,
      reason: "outside-library-root",
      path: game,
    });
    expect(fs.existsSync(path.join(outside, "Precious", "save.dat"))).toBe(true);
  });

  it("deletes below a top-level symlink, the same layout as a linked platform folder", async () => {
    touch(path.join(outside, "Precious", "save.dat"));
    fs.symlinkSync(outside, path.join(root, "escape"));
    const game = path.join(root, "escape", "Precious");
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));

    const res = await del();

    expect(res.body.fileDeletion.deleted).toBe(true);
  });

  it("still deletes inside a platform folder that is a symlink to another disk", async () => {
    touch(path.join(outside, "snes", "Game", "a.sfc"));
    fs.symlinkSync(path.join(outside, "snes"), path.join(root, "snes"));
    const game = path.join(root, "snes", "Game");
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));

    const res = await del();

    expect(res.body.fileDeletion).toEqual({ deleted: true, path: game });
    expect(fs.existsSync(path.join(outside, "snes", "Game"))).toBe(false);
    expect(fs.existsSync(path.join(outside, "snes"))).toBe(true);
  });

  it("deletes inside a library root that is itself a symlink", async () => {
    const real = path.join(tmp, "nas");
    fs.mkdirSync(real);
    const link = path.join(tmp, "link-root");
    fs.symlinkSync(real, link);
    vi.mocked(storage.getImportConfig).mockResolvedValue({ libraryRoot: link } as never);
    touch(path.join(real, "PC", "Game", "a.bin"));
    const game = path.join(link, "PC", "Game");
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));

    const res = await del();

    expect(res.body.fileDeletion).toEqual({ deleted: true, path: game });
    expect(fs.existsSync(path.join(real, "PC", "Game"))).toBe(false);
  });

  it("refuses a nested symlink that points outside the platform folder it sits in", async () => {
    // library/PC is a deliberate link to a disk, but PC/Game/Mod points at an
    // unrelated place and a game link was written through it.
    const disk = path.join(tmp, "disk");
    fs.mkdirSync(path.join(disk, "Game"), { recursive: true });
    fs.symlinkSync(disk, path.join(root, "PC"));
    touch(path.join(outside, "Precious", "save.dat"));
    fs.symlinkSync(outside, path.join(disk, "Game", "Mod"));
    const game = path.join(root, "PC", "Game", "Mod", "Precious");
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));

    const res = await del();

    expect(res.body.fileDeletion.deleted).toBe(false);
    expect(fs.existsSync(path.join(outside, "Precious", "save.dat"))).toBe(true);
  });

  it("refuses a nested symlink to another platform folder inside the library", async () => {
    touch(path.join(root, "PS", "Other", "a.bin"));
    fs.mkdirSync(path.join(root, "PC", "Game"), { recursive: true });
    fs.symlinkSync(path.join(root, "PS"), path.join(root, "PC", "Game", "Link"));
    const game = path.join(root, "PC", "Game", "Link", "Other");
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));

    const res = await del();

    expect(res.body.fileDeletion.deleted).toBe(false);
    expect(fs.existsSync(path.join(root, "PS", "Other", "a.bin"))).toBe(true);
  });

  it("removes a final symlink without touching what it points to", async () => {
    touch(path.join(outside, "Precious", "save.dat"));
    fs.mkdirSync(path.join(root, "PC"));
    fs.symlinkSync(path.join(outside, "Precious"), path.join(root, "PC", "Game"));
    const game = path.join(root, "PC", "Game");
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));

    const res = await del();

    expect(res.body.fileDeletion.deleted).toBe(true);
    expect(fs.existsSync(game)).toBe(false);
    expect(fs.existsSync(path.join(outside, "Precious", "save.dat"))).toBe(true);
  });

  it("refuses a platform link that leads back to the library root", async () => {
    fs.symlinkSync(tmp, path.join(root, "PC"));
    // library/PC -> tmp, so library/PC/library is the library root itself
    const game = path.join(root, "PC", "library");
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));

    const res = await del();

    expect(res.body.fileDeletion.deleted).toBe(false);
    expect(fs.existsSync(path.join(root))).toBe(true);
  });

  it("refuses when the library root does not exist", async () => {
    const game = path.join(root, "PC", "Game");
    vi.mocked(storage.getGame).mockResolvedValue(gameAt(game));
    fs.rmSync(root, { recursive: true, force: true });

    const res = await del();

    expect(res.body.fileDeletion.deleted).toBe(false);
  });
});
