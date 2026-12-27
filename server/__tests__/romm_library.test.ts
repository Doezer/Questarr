import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express, { type Request, type Response, type NextFunction } from "express";
import request from "supertest";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { activeTestDialects, setupTestDb, type TestDb } from "./helpers/db-harness.js";

const fixtures = vi.hoisted(() => ({
  roms: vi.fn(),
  byIds: vi.fn(),
  igdbConfigured: vi.fn(),
  user: { id: "" },
}));
vi.mock("../auth.js", () => ({
  authenticateToken: (req: Request, res: Response, next: NextFunction) => {
    req.user = fixtures.user;
    return next();
  },
}));
vi.mock("../romm.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../romm.js")>()),
  readRommSettings: async () => ({
    enabled: true,
    url: "http://romm.local",
    apiToken: "t",
    platformFolders: false,
    syncEnabled: false,
    scanAfterImport: false,
  }),
  rommClient: { listAllRoms: fixtures.roms },
}));
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));
vi.mock("../igdb.js", () => ({
  igdbClient: {
    isConfigured: fixtures.igdbConfigured,
    getGamesByIds: fixtures.byIds,
    formatGameData: (game: { id: number; name: string }) => ({
      igdbId: game.id,
      title: game.name,
      isAdultContent: false,
      isAgeRestricted: false,
      platforms: ["Atari Lynx"],
      genres: [],
      themes: [],
    }),
  },
}));

const rom = (id: number, igdb: number | null, name: string, fsName = `${name}.lnx`) => ({
  id,
  name,
  igdb_id: igdb,
  platform_slug: "lynx",
  platform_fs_slug: "lynx",
  platform_display_name: "Atari Lynx",
  fs_name: fsName,
});

describe("RomM grouping and file linking", () => {
  it("groups regional duplicates by IGDB id and drops unidentified ROMs", async () => {
    const { groupRoms } = await import("../romm-library-import.js");
    const groups = groupRoms([
      rom(1, 10, "Batman Returns"),
      rom(2, 10, "Batman Returns", "Batman Returns (Europe).lnx"),
      rom(3, null, "Unknown"),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ rommGameId: 10, romCount: 2, platforms: ["Atari Lynx"] });
  });

  it("links only files that exist under a root and never path-traversing names", async () => {
    const { findRomPath } = await import("../romm-library-import.js");
    const root = await mkdtemp(path.join(os.tmpdir(), "romm-"));
    try {
      await mkdir(path.join(root, "lynx"));
      await writeFile(path.join(root, "lynx", "A.lnx"), "x");
      expect(await findRomPath([rom(1, 1, "A")], [root])).toBe(path.join(root, "lynx", "A.lnx"));
      expect(await findRomPath([rom(2, 2, "B")], [root])).toBeNull();
      expect(await findRomPath([rom(3, 3, "C", "../x")], [root])).toBeNull();
      // `fs_path` is relative to RomM's library; the root may be RomM's roms folder itself.
      await mkdir(path.join(root, "other"));
      await writeFile(path.join(root, "other", "D.lnx"), "x");
      expect(
        await findRomPath(
          [{ ...rom(4, 4, "D"), platform_fs_slug: "zzz", fs_path: "roms/other" }],
          [root]
        )
      ).toBe(path.join(root, "other", "D.lnx"));
      expect(await findRomPath([{ ...rom(5, 5, "D"), fs_path: "roms/../etc" }], [root])).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not pick between the same name in two library roots", async () => {
    const { findRomPath } = await import("../romm-library-import.js");
    const one = await mkdtemp(path.join(os.tmpdir(), "romm-one-"));
    const two = await mkdtemp(path.join(os.tmpdir(), "romm-two-"));
    try {
      for (const root of [one, two]) {
        await mkdir(path.join(root, "lynx"));
        await writeFile(path.join(root, "lynx", "A.lnx"), "x");
      }
      // Both hold an A.lnx and nothing says which one RomM means: no link at all.
      expect(await findRomPath([rom(1, 1, "A")], [one, two])).toBeNull();
      // The same roots under another name for one folder are one match, not two.
      expect(await findRomPath([rom(1, 1, "A")], [one, one])).toBe(path.join(one, "lynx", "A.lnx"));
      await rm(path.join(two, "lynx", "A.lnx"));
      expect(await findRomPath([rom(1, 1, "A")], [one, two])).toBe(path.join(one, "lynx", "A.lnx"));
    } finally {
      await rm(one, { recursive: true, force: true });
      await rm(two, { recursive: true, force: true });
    }
  });

  it("never links through a symlink out of the root, to a bare roms folder, or to a taken path", async () => {
    const { findRomPath } = await import("../romm-library-import.js");
    const root = await mkdtemp(path.join(os.tmpdir(), "romm-root-"));
    const outside = await mkdtemp(path.join(os.tmpdir(), "romm-out-"));
    try {
      await writeFile(path.join(outside, "x.lnx"), "x");
      await symlink(outside, path.join(root, "lynx"));
      expect(await findRomPath([rom(1, 1, "x", "x.lnx")], [root])).toBeNull();
      // `fs_path` of just `roms` must not turn the ROM name into a root-level path.
      await mkdir(path.join(root, "snes"));
      expect(
        await findRomPath([{ ...rom(2, 2, "snes", "snes"), fs_path: "roms" }], [root])
      ).toBeNull();
      // A path another game already uses is never handed to a second one.
      await writeFile(path.join(root, "snes", "A.sfc"), "x");
      const a = { ...rom(3, 3, "A", "A.sfc"), platform_fs_slug: "snes", fs_path: "snes" };
      const linked = path.join(root, "snes", "A.sfc");
      expect(await findRomPath([a], [root])).toBe(linked);
      expect(await findRomPath([a], [root], new Set([linked]))).toBeNull();
      // A second name for the same file is the same ROM.
      await symlink(path.join(root, "snes"), path.join(root, "alias"));
      const viaAlias = { ...a, platform_fs_slug: "alias", fs_path: "alias" };
      expect(await findRomPath([viaAlias], [root], new Set([linked]))).toBeNull();
      // A folder that holds another game's link, or sits inside one, is not handed out either.
      await mkdir(path.join(root, "snes", "disc"));
      await writeFile(path.join(root, "snes", "disc", "disc.iso"), "x");
      const folder = { ...rom(4, 4, "disc", "disc"), platform_fs_slug: "snes", fs_path: "snes" };
      const inside = {
        ...rom(5, 5, "disc", "disc.iso"),
        platform_fs_slug: "snes",
        fs_path: "snes/disc",
      };
      const folderPath = path.join(root, "snes", "disc");
      expect(await findRomPath([folder], [root])).toBe(folderPath);
      expect(
        await findRomPath([folder], [root], new Set([path.join(folderPath, "disc.iso")]))
      ).toBeNull();
      expect(await findRomPath([inside], [root])).toBe(path.join(folderPath, "disc.iso"));
      expect(await findRomPath([inside], [root], new Set([folderPath]))).toBeNull();
      // A name that merely starts with two dots is a child, not a way out.
      await writeFile(path.join(folderPath, "..disc.iso"), "x");
      const dots = { ...inside, fs_name: "..disc.iso" };
      expect(await findRomPath([dots], [root], new Set([folderPath]))).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe.each(activeTestDialects())("RomM library import (%s)", (dialect) => {
  let ctx: TestDb;
  let app: express.Express;
  let userId: string;
  let root: string;
  beforeAll(async () => {
    ctx = await setupTestDb(dialect);
    userId = (await ctx.storage.registerSetupUser({ username: "owner", passwordHash: "hash" })).id;
    root = await mkdtemp(path.join(os.tmpdir(), "romm-lib-"));
    await mkdir(path.join(root, "lynx"));
    await writeFile(path.join(root, "lynx", "Batman Returns.lnx"), "x");
    await ctx.storage.addRootFolder({ path: root, name: "RomM" } as Parameters<
      typeof ctx.storage.addRootFolder
    >[0]);
    const { rommLibraryRoutes } = await import("../romm-library-routes.js");
    app = express();
    app.use(express.json());
    app.use(rommLibraryRoutes);
  }, 60_000);
  afterAll(async () => {
    await ctx?.teardown();
    await rm(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    fixtures.user.id = userId;
    fixtures.igdbConfigured.mockResolvedValue(true);
    fixtures.roms.mockResolvedValue([
      rom(1, 10, "Batman Returns"),
      rom(2, 10, "Batman Returns", "Batman Returns (Europe).lnx"),
      rom(3, null, "Unknown"),
    ]);
    fixtures.byIds.mockResolvedValue([
      { id: 10, name: "Batman Returns", platforms: [{ id: 61, name: "Atari Lynx" }] },
    ]);
  });
  async function waitForJob() {
    for (let attempt = 0; attempt < 2000; attempt++) {
      const job = (await request(app).get("/api/romm/library/import/jobs/current")).body.job;
      if (job && job.state !== "queued" && job.state !== "running") return job;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(
      "Background import did not finish: " +
        JSON.stringify((await request(app).get("/api/romm/library/import/jobs/current")).body)
    );
  }

  it("previews one game per IGDB id and imports it as Owned, linked in place", async () => {
    const preview = await request(app).get("/api/romm/library");
    expect(preview.body.note).toMatch(/1 ROMs skipped/);
    expect(preview.body.games).toEqual([
      expect.objectContaining({ rommGameId: 10, romCount: 2, alreadyTracked: false }),
    ]);
    const start = await request(app)
      .post("/api/romm/library/import/jobs")
      .send({ rommGameIds: [10] });
    expect(start.status).toBe(202);
    expect(await waitForJob()).toMatchObject({ state: "completed", added: 1 });
    const game = (await ctx.storage.getUserGames(userId, true)).find((g) => g.igdbId === 10);
    expect(game).toMatchObject({
      status: "owned",
      source: "romm",
      libraryPath: path.join(root, "lynx", "Batman Returns.lnx"),
    });
    await request(app)
      .post("/api/romm/library/import/jobs")
      .send({ rommGameIds: [10] });
    expect(await waitForJob()).toMatchObject({ added: 0, duplicates: 1 });
  });

  it("repairs a missing link on a rerun and keeps duplicates when IGDB fails", async () => {
    const { importRommLibraryBatch, groupRoms } = await import("../romm-library-import.js");
    await writeFile(path.join(root, "lynx", "Tetris.lnx"), "x");
    const group = groupRoms([rom(30, 30, "Tetris")])[0]!;
    const game = await ctx.storage.addGame({
      userId,
      igdbId: 30,
      title: "Tetris",
      status: "owned",
      source: "romm",
    } as Parameters<typeof ctx.storage.addGame>[0]);
    // IGDB is down: the game already in the library is still a duplicate, not a failure.
    fixtures.byIds.mockRejectedValueOnce(new Error("down"));
    const other = groupRoms([rom(31, 31, "Other")])[0]!;
    const down = await importRommLibraryBatch(userId, [group, other]);
    expect(down.map((r) => r.outcome)).toEqual(["duplicate", "failed"]);
    // The rerun links the files the first run could not.
    const { notifyUser } = await import("../socket.js");
    vi.mocked(notifyUser).mockClear();
    const rerun = await importRommLibraryBatch(userId, [group]);
    expect(rerun[0]?.outcome).toBe("duplicate");
    // Other open tabs hear about the repaired link.
    expect(notifyUser).toHaveBeenCalledWith("gameUpdated", game.id, userId);
    expect((await ctx.storage.getGame(game.id))?.libraryPath).toBe(
      path.join(root, "lynx", "Tetris.lnx")
    );
  });

  it("reports the connection, and answers 400 on a retry with nothing to retry", async () => {
    expect((await request(app).get("/api/romm/library/status")).body).toEqual({ connected: true });
    fixtures.igdbConfigured.mockResolvedValueOnce(false);
    const blocked = await request(app).post("/api/romm/library/import/jobs/retry");
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toMatch(/IGDB/);
    fixtures.igdbConfigured.mockResolvedValueOnce(false);
    const start = await request(app)
      .post("/api/romm/library/import/jobs")
      .send({ rommGameIds: [1] });
    expect(start.status).toBe(400);
  });

  it("skips a game IGDB cannot return and rejects an empty selection", async () => {
    fixtures.byIds.mockResolvedValue([]);
    fixtures.roms.mockResolvedValue([rom(5, 77, "Ghost")]);
    await request(app)
      .post("/api/romm/library/import/jobs")
      .send({ rommGameIds: [77] });
    expect(await waitForJob()).toMatchObject({ added: 0, skipped: 1 });
    expect(
      (await request(app).post("/api/romm/library/import/jobs").send({ rommGameIds: [] })).status
    ).toBe(400);
  });
});
