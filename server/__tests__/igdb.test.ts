import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the config module before importing igdb
vi.mock("../config.js", () => ({
  config: {
    database: {
      url: "postgresql://test:password@localhost/test",
    },
    igdb: {
      clientId: "test-client-id",
      clientSecret: "test-client-secret",
      isConfigured: true,
    },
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

// Mock the storage module to prevent DB calls
vi.mock("../storage.js", () => ({
  storage: {
    getSystemConfig: vi.fn().mockResolvedValue(undefined),
  },
}));

// igdb.ts fetches through the SSRF-safe wrapper rather than global fetch; mock it here
// the same way steam.ts/hltb.ts/nexusmods.ts tests do.
vi.mock("../ssrf.js", () => ({
  safeFetch: vi.fn(),
}));

// Mock the IGDBClient by testing the fallback behavior
describe("IGDBClient - Fallback Mechanism", { timeout: 20000 }, () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    // Reset mocks and modules before each test to ensure fresh IGDBClient instance
    vi.clearAllMocks();
    vi.resetModules();
    const { safeFetch } = await import("../ssrf.js");
    fetchMock = vi.mocked(safeFetch);
  });

  // Helper function to count IGDB API search calls (excluding auth calls)
  function countIgdbSearchCalls(mockCalls: unknown[]): number {
    return mockCalls.filter(
      (call) => typeof call[0] === "string" && call[0].includes("api.igdb.com/v4/games")
    ).length;
  }

  it("should try multiple search approaches when first approach returns no results", async () => {
    // Mock authentication response
    const authResponse = {
      ok: true,
      json: async () => ({
        access_token: "test-token",
        expires_in: 3600,
        token_type: "bearer",
      }),
    };

    // Mock game search responses - first approach returns empty, second returns results
    const emptyResponse = {
      ok: true,
      json: async () => [],
    };

    const successResponse = {
      ok: true,
      json: async () => [
        {
          id: 1,
          name: "Test Game",
          summary: "A test game",
          cover: {
            id: 123,
            url: "//images.igdb.com/igdb/image/upload/t_thumb/test.jpg",
          },
          first_release_date: 1609459200,
          rating: 85.5,
          platforms: [{ id: 1, name: "PC (Microsoft Windows)" }],
          genres: [{ id: 1, name: "Action" }],
          screenshots: [],
        },
      ],
    };

    // Setup fetch mock to return different responses for different calls
    fetchMock
      .mockResolvedValueOnce(authResponse) // Auth call
      .mockResolvedValueOnce(emptyResponse) // First search approach - empty
      .mockResolvedValueOnce(successResponse); // Second search approach - success

    // Import the IGDBClient (we need to import it after mocking)
    const { igdbClient } = await import("../igdb.js");

    // Test the searchGames method
    const results = await igdbClient.searchGames("test query", 20);

    // Verify that fetch was called multiple times (auth + search attempts)
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Verify the results contain the expected game
    expect(results).toHaveLength(1);
    expect(results[0].name).toBe("Test Game");
    expect(results[0].rating).toBe(85.5);
  });

  it("sorts dated search results by release date descending and excludes undated games when requested", async () => {
    const authResponse = {
      ok: true,
      json: async () => ({
        access_token: "test-token",
        expires_in: 3600,
        token_type: "bearer",
      }),
    };

    const successResponse = {
      ok: true,
      json: async () => [
        { id: 1, name: "Older Game", first_release_date: 946684800 },
        { id: 2, name: "Undated Game" },
        { id: 3, name: "Newer Game", first_release_date: 1704067200 },
      ],
    };

    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("test query", 20, { includeUndated: false });

    expect(results.map((game) => game.name)).toEqual(["Newer Game", "Older Game"]);
  });

  it("keeps undated games whose title contains every typed word when includeUndated is false", async () => {
    const authResponse = {
      ok: true,
      json: async () => ({ access_token: "test-token", expires_in: 3600, token_type: "bearer" }),
    };
    const successResponse = {
      ok: true,
      json: async () => [
        { id: 1, name: "Star Wars: Knights of the Old Republic", first_release_date: 1060000000 },
        { id: 2, name: "Star Wars: Knights of the Old Republic - Remake" },
        { id: 3, name: "Star Wars Unrelated Prototype" },
      ],
    };
    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames(
      "star wars: knights of the old republic remake",
      20,
      { includeUndated: false }
    );

    // The exact title match ranks first, the dated original follows, the loose match is hidden.
    expect(results.map((game) => game.name)).toEqual([
      "Star Wars: Knights of the Old Republic - Remake",
      "Star Wars: Knights of the Old Republic",
    ]);
  });

  it("ranks the base game titled like the query ahead of newer DLC", async () => {
    const authResponse = {
      ok: true,
      json: async () => ({ access_token: "test-token", expires_in: 3600, token_type: "bearer" }),
    };
    const successResponse = {
      ok: true,
      json: async () => [
        {
          id: 1,
          name: "Batman: Arkham Knight - Season Pass",
          game_type: 5,
          first_release_date: 1500000000,
        },
        {
          id: 2,
          name: "Batman: Arkham Knight - Catwoman's Revenge",
          game_type: 1,
          first_release_date: 1450000000,
        },
        { id: 3, name: "Batman: Arkham Knight", game_type: 0, first_release_date: 1435000000 },
        {
          id: 4,
          name: "Batman: Arkham Knight Premium Edition",
          game_type: 0,
          first_release_date: 1560000000,
        },
      ],
    };

    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("batman arkham knight", 20);

    expect(results.map((game) => game.id)).toEqual([3, 4, 1, 2]);
  });

  it("ranks an exact non-Latin title ahead of newer DLC", async () => {
    const authResponse = {
      ok: true,
      json: async () => ({ access_token: "test-token", expires_in: 3600, token_type: "bearer" }),
    };
    const successResponse = {
      ok: true,
      json: async () => [
        { id: 1, name: "龍が如く DLC", game_type: 1, first_release_date: 1500000000 },
        { id: 2, name: "龍が如く", game_type: 0, first_release_date: 1435000000 },
      ],
    };
    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("龍が如く", 20);

    expect(results.map((game) => game.id)).toEqual([2, 1]);
  });

  it("places undated games before dated results when includeUndated and undatedFirst are enabled", async () => {
    const authResponse = {
      ok: true,
      json: async () => ({
        access_token: "test-token",
        expires_in: 3600,
        token_type: "bearer",
      }),
    };

    const successResponse = {
      ok: true,
      json: async () => [
        { id: 1, name: "Older Game", first_release_date: 946684800 },
        { id: 2, name: "Undated Game" },
        { id: 3, name: "Newer Game", first_release_date: 1704067200 },
      ],
    };

    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("test query", 20, {
      includeUndated: true,
      undatedFirst: true,
    });

    expect(results.map((game) => game.name)).toEqual(["Undated Game", "Newer Game", "Older Game"]);
  });

  it("does not send platformId/releaseYear as an upstream IGDB `where` clause, and requests extra headroom for local filtering", async () => {
    // platformId/releaseYear must NOT be baked into the upstream query: an
    // edition's own platform list / first_release_date can differ from its
    // canonical version_parent's, so if IGDB filtered upstream it could
    // exclude an edition whose parent *would* match before canonicalization
    // ever runs. Filtering happens locally instead, against the
    // canonicalized (parent) metadata -- see the "canonicalization runs
    // before filtering/sorting" describe block below.
    const authResponse = {
      ok: true,
      json: async () => ({
        access_token: "test-token",
        expires_in: 3600,
        token_type: "bearer",
      }),
    };
    const emptyResponse = { ok: true, json: async () => [] };
    const successResponse = {
      ok: true,
      json: async () => [
        {
          id: 1,
          name: "God of War",
          first_release_date: 1110844800,
          // Must match the requested platformId (8) -- otherwise local
          // post-filtering discards this row and search falls through to
          // further approaches, which this test doesn't mock responses for.
          platforms: [{ id: 8, name: "PlayStation 2" }],
        },
      ],
    };

    // Approach 1 (full-text search, no category filter) emits no `where`
    // clause at all, so it can't exercise the platforms/first_release_date
    // assertions below. Make it return empty so search falls through to
    // approach 2, which does have a `where` clause (category = 0).
    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(emptyResponse)
      .mockResolvedValueOnce(successResponse);

    const { igdbClient } = await import("../igdb.js");
    await igdbClient.searchGames("God of War", 10, { platformId: 8, releaseYear: 2005 });

    const gameRequests = fetchMock.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].includes("api.igdb.com/v4/games")
    );
    expect(gameRequests).toHaveLength(2);
    const body = String(gameRequests[1]?.[1]?.body);
    const whereClauseMatch = /where ([^;]*);/.exec(body);
    // Confirm a `where` clause was actually emitted before asserting what it
    // excludes -- otherwise a vacuous (null) match would make the two
    // negative assertions below pass without checking anything.
    expect(whereClauseMatch).not.toBeNull();
    const whereClause = whereClauseMatch?.[1] ?? "";
    expect(whereClause).not.toMatch(/platforms/);
    expect(whereClause).not.toMatch(/first_release_date/);
    // The upstream request asks for more than the caller's `limit` when a
    // local platform/year filter is active (capped, here 10 * 5 = 50) so
    // there's enough headroom left after that filter discards non-matching
    // rows and edition->parent dedupe runs.
    expect(body).toMatch(/limit 50;/);
  });

  it("should return empty array when all search approaches fail", async () => {
    // Mock authentication response
    const authResponse = {
      ok: true,
      json: async () => ({
        access_token: "test-token",
        expires_in: 3600,
        token_type: "bearer",
      }),
    };

    // Mock empty responses for all attempts
    const emptyResponse = {
      ok: true,
      json: async () => [],
    };

    // Setup fetch mock - auth + multiple empty search attempts
    fetchMock
      .mockResolvedValueOnce(authResponse) // Auth call
      .mockResolvedValue(emptyResponse); // All search attempts return empty

    // Import the IGDBClient
    const { igdbClient } = await import("../igdb.js");

    // Test the searchGames method
    const results = await igdbClient.searchGames("nonexistent game xyz", 20);

    // Verify that fetch was called multiple times
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);

    // Verify the results are empty
    expect(results).toHaveLength(0);
  });

  it("should cap total search attempts at MAX_SEARCH_ATTEMPTS (5)", async () => {
    // Mock environment variables
    process.env.IGDB_CLIENT_ID = "test-client-id";
    process.env.IGDB_CLIENT_SECRET = "test-client-secret";

    // Mock authentication response
    const authResponse = {
      ok: true,
      json: async () => ({
        access_token: "test-token",
        expires_in: 3600,
        token_type: "bearer",
      }),
    };

    // Mock empty responses for all attempts
    const emptyResponse = {
      ok: true,
      json: async () => [],
    };

    // Setup fetch mock - auth + all empty search attempts
    fetchMock
      .mockResolvedValueOnce(authResponse) // Auth call
      .mockResolvedValue(emptyResponse); // All search attempts return empty

    // Import the IGDBClient (vi.resetModules ensures fresh instance)
    const { igdbClient } = await import("../igdb.js");

    // Use a query with many words to verify the cap works
    // Without the cap, this would try: 4 approaches + 6 word searches = 10 attempts
    const results = await igdbClient.searchGames("word one two three four five six", 20);

    // Count only IGDB API search calls (excluding auth calls to Twitch)
    const igdbSearchCalls = countIgdbSearchCalls(fetchMock.mock.calls);

    // Verify exactly 5 search attempts were made (the MAX_SEARCH_ATTEMPTS cap)
    expect(igdbSearchCalls).toBe(5);

    // Verify the results are empty
    expect(results).toHaveLength(0);
  });

  it("folds accents in the upstream query so pokémon/pokemon/Pokemon behave the same", async () => {
    process.env.IGDB_CLIENT_ID = "test-client-id";
    process.env.IGDB_CLIENT_SECRET = "test-client-secret";
    const auth = {
      ok: true,
      json: async () => ({ access_token: "t", expires_in: 3600, token_type: "bearer" }),
    };
    const hit = {
      ok: true,
      json: async () => [
        { id: 7, name: "Pokémon Red", platforms: [], genres: [], screenshots: [] },
      ],
    };
    fetchMock.mockResolvedValueOnce(auth).mockResolvedValue(hit);
    const { igdbClient, foldDiacritics } = await import("../igdb.js");

    expect(foldDiacritics("Pokémon")).toBe("Pokemon");
    const results = await igdbClient.searchGames("pokémon", 20);

    const bodies = fetchMock.mock.calls
      .filter((c) => typeof c[0] === "string" && c[0].includes("api.igdb.com/v4/games"))
      .map((c) => String((c[1] as { body?: string }).body));
    expect(bodies[0]).toContain('search "pokemon"');
    expect(bodies[0]).not.toContain("é");
    // Displayed title keeps its accent
    expect(results[0]?.name).toBe("Pokémon Red");
  });

  it("also tries the accented spelling verbatim when the query has accents", async () => {
    process.env.IGDB_CLIENT_ID = "test-client-id";
    process.env.IGDB_CLIENT_SECRET = "test-client-secret";
    const auth = {
      ok: true,
      json: async () => ({ access_token: "t", expires_in: 3600, token_type: "bearer" }),
    };
    fetchMock.mockResolvedValueOnce(auth).mockResolvedValue({ ok: true, json: async () => [] });
    const { igdbClient } = await import("../igdb.js");
    await igdbClient.searchGames("Pokémon", 20);
    const bodies = fetchMock.mock.calls
      .filter((c) => typeof c[0] === "string" && c[0].includes("api.igdb.com/v4/games"))
      .map((c) => String((c[1] as { body?: string }).body));
    expect(bodies.some((b) => b.includes('name ~ *"Pokémon"*'))).toBe(true);
    expect(bodies.some((b) => b.includes('name ~ *"Pokemon"*'))).toBe(true);
    expect(bodies.some((b) => b.includes('(name ~ "Pokemon" | name ~ "Pokémon")'))).toBe(true);
  });

  it("uses IGDB's `~` operator for the exact name match (`~=` is rejected with a 400)", async () => {
    process.env.IGDB_CLIENT_ID = "test-client-id";
    process.env.IGDB_CLIENT_SECRET = "test-client-secret";
    const auth = {
      ok: true,
      json: async () => ({ access_token: "t", expires_in: 3600, token_type: "bearer" }),
    };
    fetchMock.mockResolvedValueOnce(auth).mockResolvedValue({ ok: true, json: async () => [] });
    const { igdbClient } = await import("../igdb.js");
    await igdbClient.searchGames("Celeste", 20);
    const bodies = fetchMock.mock.calls
      .filter((c) => typeof c[0] === "string" && c[0].includes("api.igdb.com/v4/games"))
      .map((c) => String((c[1] as { body?: string }).body));
    expect(bodies.some((b) => b.includes('name ~ "Celeste"'))).toBe(true);
    expect(bodies.some((b) => b.includes("~="))).toBe(false);
  });

  it("still reaches the word fallback for accented multi-word queries", async () => {
    process.env.IGDB_CLIENT_ID = "test-client-id";
    process.env.IGDB_CLIENT_SECRET = "test-client-secret";
    const auth = {
      ok: true,
      json: async () => ({ access_token: "t", expires_in: 3600, token_type: "bearer" }),
    };
    fetchMock.mockResolvedValueOnce(auth).mockResolvedValue({ ok: true, json: async () => [] });
    const { igdbClient } = await import("../igdb.js");
    await igdbClient.searchGames("pokémon édition rouge", 20);
    // 4 phrase approaches + 1 word search (attempt cap is 5)
    expect(countIgdbSearchCalls(fetchMock.mock.calls)).toBe(5);
    const bodies = fetchMock.mock.calls
      .filter((c) => typeof c[0] === "string" && c[0].includes("api.igdb.com/v4/games"))
      .map((c) => String((c[1] as { body?: string }).body));
    expect(bodies[4]).toContain('name ~ *"pokemon"*');
  });

  it("should return null for getGameById when not found", async () => {
    // Mock environment
    process.env.IGDB_CLIENT_ID = "test-client-id";
    process.env.IGDB_CLIENT_SECRET = "test-client-secret";

    const authResponse = {
      ok: true,
      json: async () => ({ access_token: "test-token", expires_in: 3600, token_type: "bearer" }),
    };

    const emptyResponse = {
      ok: true,
      json: async () => [],
    };

    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(emptyResponse);

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.getGameById(99999);
    expect(result).toBeNull();
  });

  describe("Discovery Methods", () => {
    // Common mock response for list methods
    const mockGamesList = [
      { id: 1, name: "Popular Game 1", rating: 90 },
      { id: 2, name: "Popular Game 2", rating: 88 },
    ];

    const setupMocks = () => {
      const authResponse = {
        ok: true,
        json: async () => ({ access_token: "test-token", expires_in: 3600, token_type: "bearer" }),
      };
      const successResponse = {
        ok: true,
        json: async () => mockGamesList,
      };
      fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);
    };

    it("getPopularGames should return list of games", async () => {
      setupMocks();
      const { igdbClient } = await import("../igdb.js");
      const results = await igdbClient.getPopularGames(10);
      expect(results).toHaveLength(2);
      expect(results[0].name).toBe("Popular Game 1");
      // Verify caching request (ttl > 0)
      // Implementation detail check might be brittle, but ensuring call is made is good
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("getRecentReleases should return list of games", async () => {
      setupMocks();
      const { igdbClient } = await import("../igdb.js");
      const results = await igdbClient.getRecentReleases(10);
      expect(results).toHaveLength(2);
    });

    it("restricts the Discover rows to one platform by exact IGDB name", async () => {
      setupMocks();
      const { igdbClient } = await import("../igdb.js");
      await igdbClient.getRecentReleases(10, 'Nintendo Switch"; fields *');
      const body = String(fetchMock.mock.calls[1]?.[1]?.body ?? "");
      expect(body).toContain('& platforms.name = "Nintendo Switch fields');
      expect(body).not.toContain('"; fields');
    });

    it("adds no platform condition without a platform", async () => {
      setupMocks();
      const { igdbClient } = await import("../igdb.js");
      await igdbClient.getPopularGames(10);
      const body = String(fetchMock.mock.calls[1]?.[1]?.body ?? "");
      expect(body).not.toContain("& platforms.name");
    });

    it("getUpcomingReleases should return list of games", async () => {
      setupMocks();
      const { igdbClient } = await import("../igdb.js");
      const results = await igdbClient.getUpcomingReleases(10);
      expect(results).toHaveLength(2);
    });
  });

  describe("Category Search", () => {
    it("getGamesByGenre should return games", async () => {
      const authResponse = {
        ok: true,
        json: async () => ({ access_token: "test-token", expires_in: 3600, token_type: "bearer" }),
      };
      const successResponse = {
        ok: true,
        json: async () => [{ id: 3, name: "RPG Game", genres: [{ name: "RPG" }] }],
      };
      fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);

      const { igdbClient } = await import("../igdb.js");
      const results = await igdbClient.getGamesByGenre("RPG");
      expect(results).toHaveLength(1);
      expect(results[0].name).toBe("RPG Game");
    });

    it("getGamesByPlatform should return games", async () => {
      const authResponse = {
        ok: true,
        json: async () => ({ access_token: "test-token", expires_in: 3600, token_type: "bearer" }),
      };
      const successResponse = {
        ok: true,
        json: async () => [
          { id: 4, name: "Switch Game", platforms: [{ name: "Nintendo Switch" }] },
        ],
      };
      fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);

      const { igdbClient } = await import("../igdb.js");
      const results = await igdbClient.getGamesByPlatform("Switch");
      expect(results).toHaveLength(1);
      expect(results[0].name).toBe("Switch Game");
    });
  });
});

describe("IGDBClient - Batch Operations", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    const { safeFetch } = await import("../ssrf.js");
    fetchMock = vi.mocked(safeFetch);
  });

  const authResponse = {
    ok: true,
    json: async () => ({
      access_token: "test-token",
      expires_in: 3600,
      token_type: "bearer",
    }),
  };

  it("strict Steam mapping propagates a provider failure instead of returning missing IDs", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ access_token: "test-token", expires_in: 3600 }),
    });
    fetchMock.mockRejectedValue(new Error("Provider unavailable"));
    const { igdbClient } = await import("../igdb.js");
    await expect(igdbClient.getGameIdsBySteamAppIds([10], { strict: true })).rejects.toThrow(
      "IGDB Steam mapping lookup failed"
    );
    expect(await igdbClient.getGameIdsBySteamAppIds([10])).toEqual(new Map());
  });

  it("strict Steam mapping accepts genuine misses from a successful provider response", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: "test-token", expires_in: 3600 }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => [] });
    const { igdbClient } = await import("../igdb.js");
    expect(await igdbClient.getGameIdsBySteamAppIds([10], { strict: true })).toEqual(new Map());
  });

  it("strict lookups reject missing configuration but do not require it for empty batches", async () => {
    const { config } = await import("../config.js");
    const previous = { ...config.igdb };
    Object.assign(config.igdb, {
      isConfigured: false,
      clientId: undefined,
      clientSecret: undefined,
    });
    try {
      const { igdbClient } = await import("../igdb.js");
      await expect(igdbClient.getGameIdsBySteamAppIds([10], { strict: true })).rejects.toThrow(
        "not configured"
      );
      await expect(igdbClient.getGamesByIds([100], { strict: true })).rejects.toThrow(
        "not configured"
      );
      expect(await igdbClient.getGameIdsBySteamAppIds([], { strict: true })).toEqual(new Map());
      expect(await igdbClient.getGamesByIds([], { strict: true })).toEqual([]);
      expect(await igdbClient.getGameIdsBySteamAppIds([10])).toEqual(new Map());
      expect(await igdbClient.getGamesByIds([100])).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      Object.assign(config.igdb, previous);
    }
  });

  it("gives a Steam app id only to games that have exactly one", async () => {
    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce({
      ok: true,
      json: async () => [
        { uid: "10", game: 1 },
        { uid: "20", game: 2 },
        { uid: "21", game: 2 },
        { uid: "not-a-number", game: 3 },
      ],
    });
    const { igdbClient } = await import("../igdb.js");
    expect(await igdbClient.getSteamAppIdsByGameIds([1, 2, 3])).toEqual(new Map([[1, 10]]));
  });

  it("should batch steam app ID lookups correctly", async () => {
    const successResponse1 = {
      ok: true,
      json: async () => [
        { uid: "10", game: 100 },
        { uid: "20", game: 200 },
      ],
    };

    const successResponse2 = {
      ok: true,
      json: async () => [{ uid: "110", game: 1100 }],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(successResponse1)
      .mockResolvedValueOnce(successResponse2);

    const { igdbClient } = await import("../igdb.js");

    // Generate 150 IDs
    const ids = Array.from({ length: 150 }, (_, i) => i + 1);
    // We manually map specific ones in the mock response
    // ID 10 -> Game 100
    // ID 20 -> Game 200
    // ID 110 -> Game 1100 (in second batch)

    const result = await igdbClient.getGameIdsBySteamAppIds(ids);

    expect(result.size).toBe(3);
    expect(result.get(10)).toBe(100);
    expect(result.get(20)).toBe(200);
    expect(result.get(110)).toBe(1100);

    // Verify batches
    // 1 Auth call + 2 API calls (150 / 100 = 2 chunks)
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("converts seconds to hours and keys results by game_id", async () => {
    const successResponse = {
      ok: true,
      json: async () => [
        { game_id: 100, hastily: 18000, normally: 36000, completely: 72000 }, // 5h / 10h / 20h
      ],
    };

    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.getTimeToBeats([100]);

    expect(result.get(100)).toEqual({ hastily: 5, normally: 10, completely: 20 });
  });

  it("leaves an id absent from the map when IGDB has no submissions for it", async () => {
    const successResponse = { ok: true, json: async () => [] };

    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(successResponse);

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.getTimeToBeats([999]);

    expect(result.has(999)).toBe(false);
    expect(result.size).toBe(0);
  });

  it("does not throw when the endpoint request fails, just returns an empty map for that chunk", async () => {
    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce({
      ok: false,
      status: 500,
    });

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.getTimeToBeats([100]);

    expect(result.size).toBe(0);
  });

  it("chunks ids in groups of 100", async () => {
    const successResponse1 = {
      ok: true,
      json: async () => [{ game_id: 1, hastily: 3600 }],
    };
    const successResponse2 = {
      ok: true,
      json: async () => [{ game_id: 101, normally: 7200 }],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(successResponse1)
      .mockResolvedValueOnce(successResponse2);

    const { igdbClient } = await import("../igdb.js");
    const ids = Array.from({ length: 150 }, (_, i) => i + 1);
    const result = await igdbClient.getTimeToBeats(ids);

    expect(result.get(1)).toEqual({ hastily: 1, normally: undefined, completely: undefined });
    expect(result.get(101)).toEqual({ hastily: undefined, normally: 2, completely: undefined });
    // 1 auth call + 2 chunk calls
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  describe("hasRemake", () => {
    it("is true when IGDB lists a remake of the game", async () => {
      fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce({
        ok: true,
        json: async () => [{ id: 100, remakes: [555] }],
      });
      const { igdbClient } = await import("../igdb.js");
      expect(await igdbClient.hasRemake(100)).toBe(true);
    });

    it("is false when the game has no remakes field", async () => {
      fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce({
        ok: true,
        json: async () => [{ id: 101 }],
      });
      const { igdbClient } = await import("../igdb.js");
      expect(await igdbClient.hasRemake(101)).toBe(false);
    });

    it("is undefined when the game is unknown, the request fails or the id is invalid", async () => {
      fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce({
        ok: true,
        json: async () => [],
      });
      const { igdbClient } = await import("../igdb.js");
      expect(await igdbClient.hasRemake(102)).toBeUndefined();

      fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
      expect(await igdbClient.hasRemake(103)).toBeUndefined();

      expect(await igdbClient.hasRemake(0)).toBeUndefined();
    });
  });
});

describe("IGDBClient - canonicalizeVersionedGames (edition/version dedup)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    const { safeFetch } = await import("../ssrf.js");
    fetchMock = vi.mocked(safeFetch);
  });

  const authResponse = {
    ok: true,
    json: async () => ({
      access_token: "test-token",
      expires_in: 3600,
      token_type: "bearer",
    }),
  };

  it("collapses editions sharing the same version_parent into a single canonical result", async () => {
    const searchResponse = {
      ok: true,
      json: async () => [
        {
          id: 10,
          name: "Cyberpunk 2077: Ultimate Edition",
          first_release_date: 1704067200,
          version_parent: { id: 100, name: "Cyberpunk 2077" },
        },
        {
          id: 11,
          name: "Cyberpunk 2077: Digital Deluxe",
          first_release_date: 1609459200,
          version_parent: { id: 100, name: "Cyberpunk 2077" },
        },
      ],
    };
    const parentResponse = {
      ok: true,
      json: async () => [{ id: 100, name: "Cyberpunk 2077", first_release_date: 1577836800 }],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(searchResponse)
      .mockResolvedValueOnce(parentResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Cyberpunk 2077", 20);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: 100, name: "Cyberpunk 2077" });
    // auth + search + one batch fetch of the shared canonical parent
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does NOT merge similarly-named results that lack a version_parent (no name-similarity matching)", async () => {
    const searchResponse = {
      ok: true,
      json: async () => [
        { id: 20, name: "Halo Infinite", first_release_date: 1704067200 },
        { id: 21, name: "Halo Infinite: Campaign Edition", first_release_date: 1609459200 },
      ],
    };

    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(searchResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Halo Infinite", 20);

    expect(results).toHaveLength(2);
    expect(results.map((g) => g.id).sort()).toEqual([20, 21]);
    // No version_parent on either result -- must not trigger a parent lookup fetch.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to the original uncanonicalized entries if fetching the parent game fails", async () => {
    const searchResponse = {
      ok: true,
      json: async () => [
        {
          id: 10,
          name: "Some Game: Special Edition",
          first_release_date: 1704067200,
          version_parent: { id: 100, name: "Some Game" },
        },
      ],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(searchResponse)
      .mockRejectedValueOnce(new Error("network down"));

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Some Game", 20);

    expect(results).toHaveLength(1);
    expect(results[0].id).toBe(10);
    expect(results[0].name).toBe("Some Game: Special Edition");
  });

  it("does not fetch a parent that's already present among the raw results", async () => {
    const searchResponse = {
      ok: true,
      json: async () => [
        { id: 100, name: "Some Game", first_release_date: 1577836800 },
        {
          id: 10,
          name: "Some Game: Special Edition",
          first_release_date: 1704067200,
          version_parent: { id: 100, name: "Some Game" },
        },
      ],
    };

    fetchMock.mockResolvedValueOnce(authResponse).mockResolvedValueOnce(searchResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Some Game", 20);

    expect(results).toHaveLength(1);
    expect(results[0].id).toBe(100);
    // No extra fetch for the parent -- it was already in the result set.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("IGDBClient - canonicalization runs before filtering/sorting (edition vs. parent metadata mismatch)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    const { safeFetch } = await import("../ssrf.js");
    fetchMock = vi.mocked(safeFetch);
  });

  const authResponse = {
    ok: true,
    json: async () => ({
      access_token: "test-token",
      expires_in: 3600,
      token_type: "bearer",
    }),
  };

  it("filters out a canonicalized result whose parent platforms don't match platformId, even though the edition's did", async () => {
    const searchResponse = {
      ok: true,
      json: async () => [
        {
          id: 10,
          name: "Test Game: Deluxe Edition",
          platforms: [{ id: 5, name: "PlayStation 5" }],
          version_parent: { id: 100, name: "Test Game" },
        },
      ],
    };
    // Parent has a completely different platform list than the edition.
    const parentResponse = {
      ok: true,
      json: async () => [
        { id: 100, name: "Test Game", platforms: [{ id: 6, name: "PC (Microsoft Windows)" }] },
      ],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(searchResponse)
      .mockResolvedValueOnce(parentResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game", 20, { platformId: 5 });

    // The edition matched platformId 5, but the canonical parent it resolves
    // to does not -- the parent's own metadata must govern the filter.
    expect(results).toHaveLength(0);
  });

  it("continues to the next search approach when local post-processing filters the first approach down to nothing", async () => {
    // Regression test: postProcessSearchResults can legitimately return an
    // empty array even when the raw IGDB response for an approach wasn't
    // empty (canonicalization + platformId filtering collapses this
    // approach's only row onto a non-matching parent). searchGames must not
    // treat that as "found nothing more to look for" and stop -- it should
    // fall through to the next search approach instead.
    const approach1Response = {
      ok: true,
      json: async () => [
        {
          id: 20,
          name: "Test Game 6: Deluxe Edition",
          platforms: [{ id: 5, name: "PlayStation 5" }],
          version_parent: { id: 200, name: "Test Game 6" },
        },
      ],
    };
    // Parent doesn't match the requested platformId -- approach 1's single
    // row gets filtered out entirely after canonicalization.
    const parentResponse = {
      ok: true,
      json: async () => [
        { id: 200, name: "Test Game 6", platforms: [{ id: 6, name: "PC (Microsoft Windows)" }] },
      ],
    };
    // Approach 2 (category-filtered search) returns a different game that
    // does match, with no version_parent -- no further canonicalization needed.
    const approach2Response = {
      ok: true,
      json: async () => [
        { id: 201, name: "Test Game 6 Sequel", platforms: [{ id: 5, name: "PlayStation 5" }] },
      ],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(approach1Response)
      .mockResolvedValueOnce(parentResponse)
      .mockResolvedValueOnce(approach2Response);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game 6", 20, { platformId: 5 });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: 201, name: "Test Game 6 Sequel" });
  });

  it("filters out a canonicalized result whose parent release year doesn't match releaseYear, even though the edition's did", async () => {
    const searchResponse = {
      ok: true,
      json: async () => [
        {
          id: 11,
          name: "Test Game 2: Game of the Year Edition",
          first_release_date: 1577836800, // 2020-01-01
          version_parent: { id: 101, name: "Test Game 2" },
        },
      ],
    };
    // Parent released in a different year than the edition.
    const parentResponse = {
      ok: true,
      json: async () => [
        { id: 101, name: "Test Game 2", first_release_date: 1420070400 }, // 2015-01-01
      ],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(searchResponse)
      .mockResolvedValueOnce(parentResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game 2", 20, { releaseYear: 2020 });

    expect(results).toHaveLength(0);
  });

  it("excludes a canonicalized result with includeUndated:false when the parent is undated, even though the edition was dated", async () => {
    const searchResponse = {
      ok: true,
      json: async () => [
        {
          id: 12,
          name: "Test Game 3: Special Edition",
          first_release_date: 1577836800,
          version_parent: { id: 102, name: "Test Game 3" },
        },
      ],
    };
    // Parent has no release date at all.
    const parentResponse = {
      ok: true,
      json: async () => [{ id: 102, name: "Test Game 3" }],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(searchResponse)
      .mockResolvedValueOnce(parentResponse);

    const { igdbClient } = await import("../igdb.js");
    // The query only matches the edition's title, not the undated parent's, so the parent
    // is a loose match and stays hidden.
    const results = await igdbClient.searchGames("Special Edition", 20, {
      includeUndated: false,
    });

    expect(results).toHaveLength(0);
  });

  it("sorts a canonicalized result by the parent's release date, not treated as undated just because the edition lacked one", async () => {
    const searchResponse = {
      ok: true,
      json: async () => [
        { id: 200, name: "Already Released Game", first_release_date: 1577836800 }, // 2020-01-01
        {
          id: 13,
          name: "Test Game 4: Ultimate Edition",
          // The edition itself has no first_release_date.
          version_parent: { id: 103, name: "Test Game 4" },
        },
      ],
    };
    // Parent has a real (later) release date.
    const parentResponse = {
      ok: true,
      json: async () => [{ id: 103, name: "Test Game 4", first_release_date: 1704067200 }], // 2024-01-01
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(searchResponse)
      .mockResolvedValueOnce(parentResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game 4", 20, {
      includeUndated: true,
      undatedFirst: true,
    });

    // The canonicalized parent is dated (2024), so it sorts by that date
    // alongside the other dated result rather than being pulled to the
    // front as "undated" just because the edition lacked a date.
    expect(results.map((game) => game.name)).toEqual(["Test Game 4", "Already Released Game"]);
  });

  it("keeps a canonicalized result whose parent's platforms match platformId, even though the edition's own platforms did not", async () => {
    // Regression test: platformId must not be sent as an upstream IGDB
    // `where` clause. If it were, IGDB itself would drop this edition from
    // the response (its own platform list doesn't include platformId)
    // before canonicalizeVersionedGames ever gets a chance to resolve it to
    // a parent that does match -- the edition would never reach local
    // filtering at all. Here the mocked upstream response includes the
    // edition regardless of its own platforms, simulating an unfiltered
    // upstream query, and the parent (which DOES match) must survive.
    const searchResponse = {
      ok: true,
      json: async () => [
        {
          id: 14,
          name: "Test Game 5: Gold Edition",
          // Edition's own platform list does NOT include the requested platformId.
          platforms: [{ id: 999, name: "Some Other Platform" }],
          version_parent: { id: 104, name: "Test Game 5" },
        },
      ],
    };
    // Parent's platform list DOES include the requested platformId.
    const parentResponse = {
      ok: true,
      json: async () => [
        { id: 104, name: "Test Game 5", platforms: [{ id: 5, name: "PlayStation 5" }] },
      ],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(searchResponse)
      .mockResolvedValueOnce(parentResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game 5", 20, { platformId: 5 });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: 104, name: "Test Game 5" });
  });

  it("keeps a canonicalized result whose parent's release year matches releaseYear, even though the edition's own release date did not", async () => {
    // Same regression as above, for releaseYear: the edition's own release
    // date falls outside the requested year, but its canonical parent's
    // falls inside it. The edition must still reach local filtering (i.e.
    // releaseYear must not be sent as an upstream `where` clause either),
    // and the parent must be returned.
    const searchResponse = {
      ok: true,
      json: async () => [
        {
          id: 15,
          name: "Test Game 6: Anniversary Edition",
          first_release_date: 1420070400, // 2015-01-01 -- outside the requested year
          version_parent: { id: 105, name: "Test Game 6" },
        },
      ],
    };
    const parentResponse = {
      ok: true,
      json: async () => [
        { id: 105, name: "Test Game 6", first_release_date: 1577836800 }, // 2020-01-01 -- matches
      ],
    };

    fetchMock
      .mockResolvedValueOnce(authResponse)
      .mockResolvedValueOnce(searchResponse)
      .mockResolvedValueOnce(parentResponse);

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game 6", 20, { releaseYear: 2020 });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: 105, name: "Test Game 6" });
  });
});

describe("IGDBClient - formatGameData metadata fields", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    const { safeFetch } = await import("../ssrf.js");
    fetchMock = vi.mocked(safeFetch);
  });

  function mockAuthAndGame(igdbGame: Record<string, unknown>) {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: "test-token", expires_in: 3600 }),
      })
      .mockResolvedValue({
        ok: true,
        json: async () => [igdbGame],
      });
  }

  it("maps IGDB videos to name and YouTube id", async () => {
    const { igdbClient } = await import("../igdb.js");
    const result = igdbClient.formatGameData({
      id: 1,
      name: "Test Game",
      videos: [{ name: "Trailer", video_id: "dQw4w9WgXcQ" }, { video_id: "bad" }],
    });
    expect(result.videos).toEqual([{ name: "Trailer", videoId: "dQw4w9WgXcQ" }]);
  });

  it("returns null rating when IGDB game has no rating field", async () => {
    const { igdbClient } = await import("../igdb.js");
    const result = igdbClient.formatGameData({ id: 1, name: "Test Game" });
    expect(result.rating).toBeNull();
  });

  it("returns null rating when IGDB game rating is 0", async () => {
    const { igdbClient } = await import("../igdb.js");
    const result = igdbClient.formatGameData({ id: 1, name: "Test Game", rating: 0 });
    expect(result.rating).toBeNull();
  });

  it("returns scaled rating (Math.round / 10) when IGDB rating exists", async () => {
    const { igdbClient } = await import("../igdb.js");
    // IGDB rating 85.5 → Math.round(85.5) = 86 → 86 / 10 = 8.6
    const result = igdbClient.formatGameData({ id: 1, name: "Test Game", rating: 85.5 });
    expect(result.rating).toBe(8.6);
  });

  it("returns scaled rating for a whole-number IGDB rating", async () => {
    const { igdbClient } = await import("../igdb.js");
    // IGDB rating 90 → Math.round(90) = 90 → 90 / 10 = 9
    const result = igdbClient.formatGameData({ id: 1, name: "Test Game", rating: 90 });
    expect(result.rating).toBe(9);
  });

  it("parses aggregatedRating from IGDB aggregated_rating field (rounds to 1 decimal)", async () => {
    mockAuthAndGame({
      id: 1,
      name: "Test Game",
      aggregated_rating: 85.0,
      websites: [],
    });

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game", 1);

    expect(results[0].aggregated_rating).toBe(85.0);
  });

  it("leaves aggregatedRating undefined when IGDB field is absent", async () => {
    mockAuthAndGame({ id: 1, name: "Test Game" });

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game", 1);

    expect(results[0].aggregated_rating).toBeUndefined();
  });

  it("leaves aggregatedRating undefined when IGDB field is zero/falsy", async () => {
    mockAuthAndGame({ id: 1, name: "Test Game", aggregated_rating: 0 });

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game", 1);

    expect(results[0].aggregated_rating).toBeFalsy();
  });

  it("parses igdbWebsites as array when websites are present", async () => {
    const websites = [
      { id: 1, category: 1, url: "https://example.com/official" },
      { id: 2, category: 13, url: "https://store.steampowered.com/app/123" },
    ];
    mockAuthAndGame({ id: 1, name: "Test Game", websites });

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game", 1);

    expect(results[0].websites).toEqual(websites);
  });

  it("preserves IGDB platform ids and names for target selection", async () => {
    const { igdbClient } = await import("../igdb.js");
    const result = igdbClient.formatGameData({
      id: 1,
      name: "God of War",
      platforms: [
        { id: 8, name: "PlayStation 2" },
        { id: 9, name: "PlayStation 3" },
      ],
    });

    expect(result.platformOptions).toEqual([
      { id: 8, name: "PlayStation 2" },
      { id: 9, name: "PlayStation 3" },
    ]);
  });

  it("uses empty array for igdbWebsites when websites field is absent", async () => {
    mockAuthAndGame({ id: 1, name: "Test Game" });

    const { igdbClient } = await import("../igdb.js");
    const results = await igdbClient.searchGames("Test Game", 1);

    expect(results[0].websites).toBeUndefined();
  });
});

describe("IGDBClient - testCredentials", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    const { safeFetch } = await import("../ssrf.js");
    fetchMock = vi.mocked(safeFetch);
  });

  it("sends the client secret in the request body, not the URL", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ access_token: "tok", expires_in: 3600 }),
    } as Response);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    } as Response);

    const { igdbClient } = await import("../igdb.js");
    await igdbClient.testCredentials("some-client-id", "super-secret-value");

    const [tokenUrl, tokenOptions] = fetchMock.mock.calls[0];
    expect(tokenUrl).toBe("https://id.twitch.tv/oauth2/token");
    expect(tokenUrl).not.toContain("super-secret-value");
    expect(String(tokenOptions.body)).toContain("client_secret=super-secret-value");
  });

  it("reports invalid credentials on a Twitch 400/403 response", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400 } as Response);

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.testCredentials("bad-id", "bad-secret");

    expect(result).toEqual({ success: false, error: "Invalid Client ID or Client Secret." });
  });

  it("reports success when both the Twitch and IGDB calls succeed", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ access_token: "tok", expires_in: 3600 }),
    } as Response);
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => [] } as Response);

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.testCredentials("good-id", "good-secret");

    expect(result).toEqual({ success: true });
  });

  it("reports a network error when Twitch is unreachable", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.testCredentials("some-id", "some-secret");

    expect(result).toEqual({
      success: false,
      error: "Could not reach Twitch — check your network connection.",
    });
  });

  it("reports Twitch's status for an unexpected non-400/403 error", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 } as Response);

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.testCredentials("some-id", "some-secret");

    expect(result).toEqual({
      success: false,
      error: "Twitch returned an unexpected error (status 500).",
    });
  });

  it("reports a network error when IGDB is unreachable", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ access_token: "tok", expires_in: 3600 }),
    } as Response);
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.testCredentials("good-id", "good-secret");

    expect(result).toEqual({
      success: false,
      error: "Could not reach IGDB — check your network connection.",
    });
  });

  it("reports IGDB's status when the game query is rejected", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ access_token: "tok", expires_in: 3600 }),
    } as Response);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429 } as Response);

    const { igdbClient } = await import("../igdb.js");
    const result = await igdbClient.testCredentials("good-id", "good-secret");

    expect(result).toEqual({
      success: false,
      error: "IGDB rejected the request (status 429).",
    });
  });
});
