import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express, { type Request, type Response, type NextFunction } from "express";
import request from "supertest";
import type { GogLibraryJobView } from "../../shared/gog-library.js";
import { activeTestDialects, setupTestDb, type TestDb } from "./helpers/db-harness.js";

const fixtures = vi.hoisted(() => ({
  owned: vi.fn(),
  credentials: vi.fn(),
  replaceSecret: vi.fn(),
  refresh: vi.fn(),
  products: vi.fn(),
  search: vi.fn(),
  igdbConfigured: vi.fn(),
  notify: vi.fn(),
  user: { id: "" },
}));
vi.mock("../auth.js", () => ({
  authenticateToken: (req: Request, res: Response, next: NextFunction) => {
    if (!fixtures.user.id) return res.sendStatus(401);
    req.user = fixtures.user;
    return next();
  },
}));
vi.mock("../gog.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../gog.js")>()),
  refreshTokens: fixtures.refresh,
  fetchOwnedProducts: fixtures.products,
}));
vi.mock("../gog-sync.js", () => ({
  gogAccount: { getCredentials: fixtures.credentials, replaceSecret: fixtures.replaceSecret },
}));
vi.mock("../socket.js", () => ({ notifyUser: fixtures.notify }));
vi.mock("../igdb.js", () => ({
  igdbClient: {
    isConfigured: fixtures.igdbConfigured,
    searchGames: fixtures.search,
    formatGameData: (game: { id: number; name: string }) => ({
      igdbId: game.id,
      title: game.name,
      isAdultContent: false,
      isAgeRestricted: false,
      platforms: ["PC"],
      genres: [],
      themes: [],
    }),
  },
}));

const igdb = (id: number, name: string) => ({ id, name, first_release_date: 1_600_000_000 });

describe("GOG owned games", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists games only, once each, and keeps a rotated refresh token", async () => {
    const { getGogOwnedGames, isGogExtra } = await import("../gog-library.js");
    fixtures.credentials.mockResolvedValue({ username: "u", accountId: "1", secret: "old" });
    fixtures.refresh.mockResolvedValue({ accessToken: "a", refreshToken: "new", userId: "1" });
    fixtures.products.mockResolvedValue([
      { id: "10", title: "Witcher" },
      { id: "10", title: "Witcher" },
      { id: "11", title: "Witcher - Soundtrack" },
      { id: "12", title: "Game Art Book" },
      { id: "abc", title: "Broken id" },
      { id: "13", title: "Hades" },
    ]);
    expect(await getGogOwnedGames("u1")).toEqual([
      { gogProductId: 10, title: "Witcher" },
      { gogProductId: 13, title: "Hades" },
    ]);
    expect(fixtures.replaceSecret).toHaveBeenCalledWith("u1", expect.anything(), "new");
    expect(isGogExtra("Hades")).toBe(false);
  });

  it("returns null without a saved account and keeps an unchanged token", async () => {
    const { getGogOwnedGames } = await import("../gog-library.js");
    fixtures.credentials.mockResolvedValueOnce(null);
    expect(await getGogOwnedGames("u1")).toBeNull();
    fixtures.credentials.mockResolvedValue({ username: "u", secret: "same" });
    fixtures.refresh.mockResolvedValue({ accessToken: "a", refreshToken: "same", userId: "1" });
    fixtures.products.mockResolvedValue([]);
    expect(await getGogOwnedGames("u1")).toEqual([]);
    expect(fixtures.replaceSecret).not.toHaveBeenCalled();
  });
});

describe.each(activeTestDialects())("GOG library import (%s)", (dialect) => {
  let ctx: TestDb;
  let app: express.Express;
  let userId: string;
  beforeAll(async () => {
    ctx = await setupTestDb(dialect);
    userId = (await ctx.storage.registerSetupUser({ username: "owner", passwordHash: "hash" })).id;
    vi.doMock("../gog-library.js", async (importOriginal) => ({
      ...(await importOriginal<typeof import("../gog-library.js")>()),
      getGogOwnedGames: fixtures.owned,
    }));
    const { gogLibraryRoutes } = await import("../gog-library-routes.js");
    app = express();
    app.use(express.json());
    app.use(gogLibraryRoutes);
  }, 60_000);
  afterAll(async () => {
    await ctx?.teardown();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    fixtures.user.id = userId;
    fixtures.credentials.mockResolvedValue({ username: "u", secret: "s" });
    fixtures.igdbConfigured.mockResolvedValue(true);
    fixtures.owned.mockResolvedValue([
      { gogProductId: 10, title: "First" },
      { gogProductId: 20, title: "Second" },
      { gogProductId: 30, title: "Unknown Game" },
    ]);
    fixtures.search.mockImplementation(async (title: string) =>
      title === "First" ? [igdb(100, "First")] : title === "Second" ? [igdb(200, "Second")] : []
    );
  });
  async function waitForJob(): Promise<GogLibraryJobView> {
    for (let attempt = 0; attempt < 2000; attempt++) {
      const job = (await request(app).get("/api/gog/library/import/jobs/current")).body
        .job as GogLibraryJobView | null;
      if (job && job.state !== "queued" && job.state !== "running") return job;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("Background import did not finish");
  }

  it("needs a connected GOG account", async () => {
    fixtures.owned.mockResolvedValueOnce(null);
    expect((await request(app).get("/api/gog/library")).status).toBe(400);
    fixtures.credentials.mockResolvedValue(null);
    const start = await request(app)
      .post("/api/gog/library/import/jobs")
      .send({ productIds: [10] });
    expect(start.status).toBe(400);
    expect((await request(app).post("/api/gog/library/import/jobs/retry")).status).toBe(400);
  });

  it("imports matches as Owned, skips unmatched titles and is idempotent", async () => {
    const start = await request(app)
      .post("/api/gog/library/import/jobs")
      .send({ productIds: [10, 20, 30] });
    expect(start.status).toBe(202);
    expect(await waitForJob()).toMatchObject({ state: "completed", added: 2, skipped: 1 });
    const games = await ctx.storage.getUserGames(userId, true);
    expect(
      games
        .filter((g) => g.source === "gog")
        .map((g) => [g.igdbId, g.status])
        .sort()
    ).toEqual([
      [100, "owned"],
      [200, "owned"],
    ]);
    await request(app)
      .post("/api/gog/library/import/jobs")
      .send({ productIds: [10, 20] });
    expect(await waitForJob()).toMatchObject({ added: 0, duplicates: 2 });
  });

  it("does not add a game that is already in the library without an IGDB id", async () => {
    await ctx.storage.addGame({
      userId,
      title: "Third",
      status: "owned",
      source: "playnite",
    } as Parameters<typeof ctx.storage.addGame>[0]);
    fixtures.owned.mockResolvedValue([{ gogProductId: 40, title: "Third" }]);
    fixtures.search.mockResolvedValue([igdb(300, "Third")]);
    const preview = await request(app).get("/api/gog/library");
    expect(preview.body.games[0]).toMatchObject({ gogProductId: 40, alreadyTracked: true });
    await request(app)
      .post("/api/gog/library/import/jobs")
      .send({ productIds: [40] });
    expect(await waitForJob()).toMatchObject({ added: 0, duplicates: 1 });
  });

  it("flags a title match only for library entries without an IGDB id", async () => {
    await ctx.storage.addGame({
      userId,
      igdbId: 555,
      title: "Same Name",
      status: "owned",
      source: "manual",
    } as Parameters<typeof ctx.storage.addGame>[0]);
    fixtures.owned.mockResolvedValue([{ gogProductId: 50, title: "Same Name" }]);
    const preview = await request(app).get("/api/gog/library");
    expect(preview.body.games[0]).toMatchObject({ gogProductId: 50, alreadyTracked: false });
  });

  it("stops the job when the connected account is replaced", async () => {
    fixtures.credentials.mockResolvedValueOnce({ username: "u", accountId: "A", secret: "s" });
    fixtures.credentials.mockResolvedValueOnce({ username: "u", accountId: "A", secret: "s" });
    fixtures.credentials.mockResolvedValue({ username: "u", accountId: "B", secret: "s" });
    await request(app)
      .post("/api/gog/library/import/jobs")
      .send({ productIds: [10, 20] });
    expect(await waitForJob()).toMatchObject({
      state: "failed",
      added: 0,
      message: expect.stringMatching(/account changed/),
    });
  });

  it("fails the job when the account is removed and rejects a bad selection", async () => {
    fixtures.owned.mockResolvedValue(null);
    await request(app)
      .post("/api/gog/library/import/jobs")
      .send({ productIds: [10] });
    expect((await waitForJob()).message).toMatch(/removed/);
    expect(
      (await request(app).post("/api/gog/library/import/jobs").send({ productIds: [] })).status
    ).toBe(400);
  });

  it("maps read errors and retries failed games", async () => {
    const { GogAuthError } = await import("../gog.js");
    fixtures.owned.mockRejectedValueOnce(new GogAuthError("Sign in to GOG again."));
    expect((await request(app).get("/api/gog/library")).status).toBe(400);
    fixtures.owned.mockRejectedValueOnce(new Error("network"));
    expect((await request(app).get("/api/gog/library")).status).toBe(502);

    fixtures.search.mockRejectedValue(new Error("igdb down"));
    await request(app)
      .post("/api/gog/library/import/jobs")
      .send({ productIds: [10, 20] });
    expect(await waitForJob()).toMatchObject({ failed: 2, canRetry: true });
    fixtures.search.mockImplementation(async (title: string) =>
      title === "First" ? [igdb(100, "First")] : []
    );
    expect((await request(app).post("/api/gog/library/import/jobs/retry")).status).toBe(202);
    expect(await waitForJob()).toMatchObject({ failed: 0, canRetry: false });
  });

  it("refuses overlapping jobs and resumes saved ones", async () => {
    const { gogLibraryImporting } = await import("../gog-library-import.js");
    gogLibraryImporting.add(userId);
    try {
      const busy = await request(app)
        .post("/api/gog/library/import/jobs")
        .send({ productIds: [10] });
      expect(busy.status).toBe(409);
    } finally {
      gogLibraryImporting.delete(userId);
    }
    const { resumeGogLibraryImports, getGogLibraryJob } = await import("../gog-library-jobs.js");
    await ctx.storage.setSystemConfig(
      `gog.library.import.${userId}`,
      JSON.stringify({
        id: "6f1c0c1e-0000-4000-8000-000000000001",
        userId,
        gameIds: [10],
        outcomes: {},
        recent: [],
        state: "running",
      })
    );
    expect(await getGogLibraryJob(userId)).toMatchObject({ state: "failed", canRetry: true });
    await resumeGogLibraryImports();
    expect(await waitForJob()).toMatchObject({ state: "completed" });
  });
});
