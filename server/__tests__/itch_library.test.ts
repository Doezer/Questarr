import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express, { type Request, type Response, type NextFunction } from "express";
import request from "supertest";
import type { ItchLibraryJobView } from "../../shared/itch-library.js";
import { activeTestDialects, setupTestDb, type TestDb } from "./helpers/db-harness.js";

const fixtures = vi.hoisted(() => ({
  owned: vi.fn(),
  key: vi.fn(),
  save: vi.fn(),
  search: vi.fn(),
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
vi.mock("../middleware.js", () => ({
  sensitiveEndpointLimiter: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock("../itch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../itch.js")>()),
  getItchOwnedGames: fixtures.owned,
  getItchApiKey: fixtures.key,
  saveItchApiKey: fixtures.save,
}));
vi.mock("../socket.js", () => ({ notifyUser: fixtures.notify }));
vi.mock("../igdb.js", () => ({
  igdbClient: {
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

const igdb = (id: number, name: string, year = 2020) => ({
  id,
  name,
  first_release_date: Date.UTC(year, 5, 1) / 1000,
});

describe("pickIgdbMatch", () => {
  it("accepts one exact title and rejects ambiguous or distant-year matches", async () => {
    const { pickIgdbMatch } = await import("../itch-library-import.js");
    const game = { itchGameId: 1, title: "Celeste!", year: 2018 };
    expect(
      pickIgdbMatch(game, [igdb(1, "Celeste", 2018), igdb(2, "Celeste Classic", 2016)])?.id
    ).toBe(1);
    expect(pickIgdbMatch(game, [igdb(1, "Celeste", 2018), igdb(2, "celeste", 2018)])).toBeNull();
    expect(pickIgdbMatch(game, [igdb(1, "Celeste", 2010)])).toBeNull();
    expect(
      pickIgdbMatch({ itchGameId: 2, title: "Pokémon Quest" }, [igdb(3, "Pokemon Quest")])?.id
    ).toBe(3);
  });
});

describe.each(activeTestDialects())("itch.io owned-library (%s)", (dialect) => {
  let ctx: TestDb;
  let app: express.Express;
  let userId: string;
  beforeAll(async () => {
    ctx = await setupTestDb(dialect);
    userId = (await ctx.storage.registerSetupUser({ username: "owner", passwordHash: "hash" })).id;
    const { itchLibraryRoutes } = await import("../itch-library-routes.js");
    app = express();
    app.use(express.json());
    app.use(itchLibraryRoutes);
  }, 60_000);
  afterAll(async () => {
    await ctx?.teardown();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    fixtures.user.id = userId;
    fixtures.key.mockResolvedValue("secret-key");
    fixtures.owned.mockResolvedValue([
      { itchGameId: 10, title: "First" },
      { itchGameId: 20, title: "Second" },
      { itchGameId: 30, title: "Unknown Jam Game" },
    ]);
    fixtures.search.mockImplementation(async (title: string) =>
      title === "First" ? [igdb(100, "First")] : title === "Second" ? [igdb(200, "Second")] : []
    );
  });
  async function waitForJob(): Promise<ItchLibraryJobView> {
    for (let attempt = 0; attempt < 2000; attempt++) {
      const job = (await request(app).get("/api/itch/library/import/jobs/current")).body
        .job as ItchLibraryJobView | null;
      if (job && job.state !== "queued" && job.state !== "running") return job;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("Background import did not finish");
  }

  it("requires a saved key", async () => {
    fixtures.key.mockResolvedValue(null);
    expect((await request(app).get("/api/itch/library")).status).toBe(400);
  });

  it("imports matches as Owned, skips unmatched titles and is idempotent", async () => {
    const start = await request(app)
      .post("/api/itch/library/import/jobs")
      .send({ gameIds: [10, 20, 30] });
    expect(start.status).toBe(202);
    const job = await waitForJob();
    expect(job).toMatchObject({ state: "completed", added: 2, skipped: 1, failed: 0 });
    const games = await ctx.storage.getUserGames(userId, true);
    expect(
      games
        .filter((g) => g.source === "itch")
        .map((g) => [g.igdbId, g.status])
        .sort()
    ).toEqual([
      [100, "owned"],
      [200, "owned"],
    ]);

    await request(app)
      .post("/api/itch/library/import/jobs")
      .send({ gameIds: [10, 20] });
    expect(await waitForJob()).toMatchObject({ added: 0, duplicates: 2 });
  });

  it("flags games already in the library in the preview", async () => {
    await request(app)
      .post("/api/itch/library/import/jobs")
      .send({ gameIds: [10, 30] });
    await waitForJob();
    const { body } = await request(app).get("/api/itch/library");
    const flags = Object.fromEntries(
      body.games.map((g: { itchGameId: number; alreadyTracked: boolean }) => [
        g.itchGameId,
        g.alreadyTracked,
      ])
    );
    // 10 resolved to an IGDB game in the library; 30 had no match.
    expect(flags[10]).toBe(true);
    expect(flags[30]).toBe(false);

    // A library game without an IGDB id must not mark unresolved games as tracked.
    await ctx.storage.addGame({
      userId,
      title: "Manual entry",
      status: "owned",
      source: "manual",
    } as Parameters<typeof ctx.storage.addGame>[0]);
    fixtures.owned.mockResolvedValueOnce([{ itchGameId: 77, title: "Never imported" }]);
    const next = await request(app).get("/api/itch/library");
    expect(next.body.games[0].alreadyTracked).toBe(false);
  });

  it("reports the key status and saves, rejects and removes keys", async () => {
    expect((await request(app).get("/api/itch")).body).toEqual({ configured: true });
    const bad = await request(app).put("/api/itch/credentials").send({ apiKey: "short" });
    expect(bad.status).toBe(400);
    expect((await request(app).put("/api/itch/credentials").send({})).status).toBe(400);
    const ok = await request(app)
      .put("/api/itch/credentials")
      .send({ apiKey: "abcdefghijklmnop1234" });
    expect(ok.body).toEqual({ configured: true });
    expect(fixtures.save).toHaveBeenCalledWith(userId, "abcdefghijklmnop1234");
    expect((await request(app).put("/api/itch/credentials").send({ apiKey: "" })).body).toEqual({
      configured: false,
    });

    const { ItchAuthError, ItchRequestError } = await import("../itch.js");
    fixtures.save.mockRejectedValueOnce(new ItchAuthError());
    const key = { apiKey: "abcdefghijklmnop1234" };
    expect((await request(app).put("/api/itch/credentials").send(key)).status).toBe(400);
    fixtures.save.mockRejectedValueOnce(new ItchRequestError("down"));
    expect((await request(app).put("/api/itch/credentials").send(key)).status).toBe(502);
    fixtures.save.mockRejectedValueOnce(new Error("boom"));
    expect((await request(app).put("/api/itch/credentials").send(key)).status).toBe(500);
  });

  it("maps library read errors", async () => {
    const { ItchAuthError } = await import("../itch.js");
    fixtures.owned.mockRejectedValueOnce(new ItchAuthError());
    expect((await request(app).get("/api/itch/library")).status).toBe(400);
    fixtures.owned.mockRejectedValueOnce(new Error("network"));
    expect((await request(app).get("/api/itch/library")).status).toBe(502);
  });

  it("retries only failed games and refuses overlapping jobs", async () => {
    fixtures.search.mockRejectedValue(new Error("igdb down"));
    await request(app)
      .post("/api/itch/library/import/jobs")
      .send({ gameIds: [10, 20] });
    expect(await waitForJob()).toMatchObject({ failed: 2, canRetry: true });

    fixtures.search.mockImplementation(async (title: string) =>
      title === "First" ? [igdb(100, "First")] : []
    );
    const retry = await request(app).post("/api/itch/library/import/jobs/retry");
    expect(retry.status).toBe(202);
    expect(await waitForJob()).toMatchObject({ total: 2, failed: 0, canRetry: false });
    expect((await request(app).post("/api/itch/library/import/jobs/retry")).status).toBe(400);

    const { itchLibraryImporting } = await import("../itch-library-import.js");
    itchLibraryImporting.add(userId);
    try {
      const busy = await request(app)
        .post("/api/itch/library/import/jobs")
        .send({ gameIds: [10] });
      expect(busy.status).toBe(409);
    } finally {
      itchLibraryImporting.delete(userId);
    }
  });

  it("fails the job when the key is removed or the library changed", async () => {
    fixtures.key.mockResolvedValueOnce("secret-key").mockResolvedValue(null);
    await request(app)
      .post("/api/itch/library/import/jobs")
      .send({ gameIds: [10] });
    expect((await waitForJob()).message).toMatch(/key was removed/);

    fixtures.key.mockResolvedValue("secret-key");
    await request(app)
      .post("/api/itch/library/import/jobs")
      .send({ gameIds: [999] });
    expect((await waitForJob()).message).toMatch(/library changed/);
  });

  it("resumes saved imports and shows orphaned ones as interrupted", async () => {
    const { resumeItchLibraryImports, getItchLibraryJob } = await import("../itch-library-jobs.js");
    const { itchLibraryImporting } = await import("../itch-library-import.js");
    const checkpoint = {
      id: "6f1c0c1e-0000-4000-8000-000000000001",
      userId,
      gameIds: [10],
      outcomes: {},
      recent: [],
      state: "running",
    };
    await ctx.storage.setSystemConfig(`itch.library.import.${userId}`, JSON.stringify(checkpoint));
    expect(await getItchLibraryJob(userId)).toMatchObject({ state: "failed", canRetry: true });

    await resumeItchLibraryImports();
    expect(itchLibraryImporting.has(userId) || (await waitForJob()).state === "completed").toBe(
      true
    );
    expect(await waitForJob()).toMatchObject({ state: "completed" });

    await ctx.storage.setSystemConfig(`itch.library.import.${userId}`, "{bad");
    await expect(getItchLibraryJob(userId)).rejects.toThrow();
    await resumeItchLibraryImports();
  });

  it("rejects an invalid selection", async () => {
    expect(
      (await request(app).post("/api/itch/library/import/jobs").send({ gameIds: [] })).status
    ).toBe(400);
  });

  it("reports a failed lookup as retryable", async () => {
    fixtures.search.mockRejectedValue(new Error("igdb down"));
    await request(app)
      .post("/api/itch/library/import/jobs")
      .send({ gameIds: [10] });
    expect(await waitForJob()).toMatchObject({ failed: 1, canRetry: true });
  });
});
