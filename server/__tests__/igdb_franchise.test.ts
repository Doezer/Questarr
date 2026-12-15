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
