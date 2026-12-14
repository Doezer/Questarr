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
