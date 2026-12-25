import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../config.js", () => ({
  config: {
    database: { url: "postgresql://test:password@localhost/test" },
    igdb: { clientId: "id", clientSecret: "secret", isConfigured: true },
    server: {
      port: 5000,
      host: "localhost",
      nodeEnv: "test",
      isDevelopment: false,
      isProduction: false,
      isTest: true,
    },
  },
}));
vi.mock("../storage.js", () => ({
  storage: { getSystemConfig: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../ssrf.js", () => ({ safeFetch: vi.fn() }));

const authResponse = {
  ok: true,
  json: async () => ({ access_token: "t", expires_in: 3600, token_type: "bearer" }),
};

describe("IGDBClient.getGameFranchises", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetAllMocks();
    vi.resetModules();
    const { safeFetch } = await import("../ssrf.js");
    fetchMock = vi.mocked(safeFetch);
  });

  it("merges franchise and collection of the same name, dedupes, drops the game itself and DLC, sorts by release", async () => {
    const w1 = { id: 1, name: "Witcher 1", first_release_date: 100, game_type: 0 };
    const w2 = { id: 2, name: "Witcher 2", first_release_date: 200, game_type: 0 };
    const w3 = { id: 3, name: "Witcher 3", first_release_date: 300, game_type: 0 };
    const dlc = { id: 4, name: "Blood and Wine", first_release_date: 400, game_type: 1 };
    const spin = { id: 5, name: "Gwent", first_release_date: 250, game_type: 0 };
    fetchMock.mockImplementation(async (_url: unknown, init?: { body?: unknown }) => {
      const body = String(init?.body ?? "");
      if (!body) return authResponse;
      return {
        ok: true,
        json: async () => [
          {
            id: 3,
            franchises: [{ name: "The Witcher", games: [w3, w2, spin, dlc] }],
            collections: [{ name: "the witcher", games: [w1, w2, w3] }],
          },
        ],
      };
    });

    const { igdbClient } = await import("../igdb.js");
    const groups = await igdbClient.getGameFranchises(3);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.name).toBe("The Witcher");
    expect(groups[0]?.games.map((g) => g.id)).toEqual([1, 2, 5]);
  });

  it("falls back to the legacy single franchise and returns [] when nothing links", async () => {
    fetchMock.mockImplementation(async (_url: unknown, init?: { body?: unknown }) => {
      const body = String(init?.body ?? "");
      if (!body) return authResponse;
      return {
        ok: true,
        json: async () =>
          body.includes("id = 9;")
            ? [{ id: 9, franchise: { name: "Old", games: [{ id: 10, name: "Sequel" }] } }]
            : [{ id: 9 }],
      };
    });
    const { igdbClient } = await import("../igdb.js");
    expect((await igdbClient.getGameFranchises(9))[0]?.games.map((g) => g.id)).toEqual([10]);
    vi.resetModules();
    const again = (await import("../igdb.js")).igdbClient;
    expect(await again.getGameFranchises(11)).toEqual([]);
  });
});

describe("IGDBClient discovery helpers", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let queries: string[];

  beforeEach(async () => {
    vi.resetAllMocks();
    vi.resetModules();
    queries = [];
    const { safeFetch } = await import("../ssrf.js");
    fetchMock = vi.mocked(safeFetch);
    fetchMock.mockImplementation(async (_url: unknown, init?: { body?: unknown }) => {
      const body = String(init?.body ?? "");
      if (!body) return authResponse;
      queries.push(body);
      if (body.includes("involved_companies.company.id")) {
        return {
          ok: true,
          json: async () => [
            {
              involved_companies: [
                { developer: true, publisher: true, company: { id: 1, name: "Studio" } },
                { developer: false, publisher: true, company: { id: 2, name: "Pub" } },
              ],
            },
          ],
        };
      }
      return { ok: true, json: async () => [{ id: 50, name: "Other" }] };
    });
  });

  it("limits the top of the year to that calendar year and rejects bad years", async () => {
    const { igdbClient } = await import("../igdb.js");
    await igdbClient.getTopGamesOfYear(2024, 5);
    const q = queries.at(-1) ?? "";
    expect(q).toContain(`first_release_date >= ${Date.UTC(2024, 0, 1) / 1000}`);
    expect(q).toContain("sort rating desc");
    expect(await igdbClient.getTopGamesOfYear(Number.NaN)).toEqual([]);
    expect(await igdbClient.getTopGamesOfYear(1800)).toEqual([]);
  });

  it("groups same-studio games by role and lists a developer-publisher once", async () => {
    const { igdbClient } = await import("../igdb.js");
    const groups = await igdbClient.getGamesBySameCompany(7);
    expect(groups.map((g) => g.name)).toEqual(["Developer: Studio", "Publisher: Pub"]);
    expect(queries.some((q) => q.includes("id != 7"))).toBe(true);
  });

  it("builds the quiz query from sanitised answers", async () => {
    const { igdbClient } = await import("../igdb.js");
    await igdbClient.getQuizGames({ genre: 'RPG"; fields x', theme: "Fantasy", sinceYear: 2010 });
    const q = queries.at(-1) ?? "";
    expect(q).toContain('themes.name = ("Fantasy")');
    expect(q).not.toContain('"; fields x');
    expect(q).toContain(`first_release_date >= ${Date.UTC(2010, 0, 1) / 1000}`);
  });
});
