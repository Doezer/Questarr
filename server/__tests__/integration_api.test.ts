import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import {
  mockConfig,
  createStorageMock,
  createIgdbMock,
  createDbMock,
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
import { notifyUser } from "../socket.js";
import { routesLogger } from "../logger.js";

// Like the auth-boundary suite, this one deliberately does NOT mock ../auth.js:
// the whole point is to prove that a real API key authenticates against the
// real middleware, and that it is refused everywhere except /api/integration.
vi.mock("../storage.js", () => ({ storage: createStorageMock() }));
vi.mock("../igdb.js", () => ({ igdbClient: createIgdbMock() }));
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
vi.mock("../config.js", () => ({ config: mockConfig }));
vi.mock("../config-loader.js", () => ({ configLoader: createConfigLoaderMock() }));
vi.mock("../socket.js", () => createSocketMock());

const JWT_SECRET = mockConfig.auth.jwtSecret;
const RAW_KEY = "qsr_test-raw-key-value";
const USER = { id: "user-1", username: "testuser" };

type Mock = ReturnType<typeof vi.fn>;

describe("integration API", () => {
  let app: express.Express;
  let storage: Awaited<typeof import("../storage.js")>["storage"];
  let keyHash: string;
  // Fields of the key record that individual tests override (scope, expiry).
  let keyOverrides: Record<string, unknown>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();

    ({ storage } = await import("../storage.js"));
    const { hashApiKey } = await import("../auth.js");
    keyHash = hashApiKey(RAW_KEY);
    keyOverrides = {};

    (storage.countUsers as Mock).mockResolvedValue(1);
    (storage.getSystemConfig as Mock).mockResolvedValue(undefined);
    (storage.getUser as Mock).mockResolvedValue(USER);
    (storage.getUserSettings as Mock).mockResolvedValue({});
    (storage.getApiKeyByHash as Mock).mockImplementation(async (hash: string) =>
      hash === keyHash
        ? {
            id: "key-1",
            userId: USER.id,
            name: "Playnite",
            keyHash,
            prefix: "qsr_test-ra",
            scope: "all",
            expiresAt: null,
            ...keyOverrides,
          }
        : undefined
    );

    const { db } = await import("../db.js");
    (db.get as Mock).mockResolvedValue({ result: 1 });

    const { registerRoutes } = await import("../routes.js");
    app = express();
    app.use(express.json());
    await registerRoutes(app);
  });

  const withKey = (req: request.Test) => req.set("X-Api-Key", RAW_KEY);
  const tokenFor = (id: string) => jwt.sign({ id, username: "testuser" }, JWT_SECRET);

  describe("authentication", () => {
    it("rejects an unauthenticated integration request", async () => {
      const res = await request(app).get("/api/integration/ping");
      expect(res.status).toBe(401);
    });

    it("accepts a valid API key via X-Api-Key", async () => {
      const res = await withKey(request(app).get("/api/integration/ping"));
      expect(res.status).toBe(200);
      expect(res.body.service).toBe("questarr");
      expect(res.body.authenticatedAs.username).toBe("testuser");
      expect(res.body.usingApiKey).toBe(true);
    });

    it("accepts the same key as an Authorization: Bearer credential", async () => {
      const res = await request(app)
        .get("/api/integration/ping")
        .set("Authorization", `Bearer ${RAW_KEY}`);
      expect(res.status).toBe(200);
      expect(res.body.usingApiKey).toBe(true);
    });

    it("rejects an unknown API key", async () => {
      const res = await request(app)
        .get("/api/integration/ping")
        .set("X-Api-Key", "qsr_not-a-real-key");
      expect(res.status).toBe(401);
      expect(res.body.error).toBe("Invalid API key");
    });

    it("still accepts a JWT, so the browser UI keeps working", async () => {
      const res = await request(app)
        .get("/api/integration/ping")
        .set("Authorization", `Bearer ${tokenFor(USER.id)}`);
      expect(res.status).toBe(200);
      expect(res.body.usingApiKey).toBe(false);
    });

    it("records the key's last-used timestamp", async () => {
      await withKey(request(app).get("/api/integration/ping"));
      expect(storage.touchApiKey).toHaveBeenCalledWith("key-1");
    });

    it("does not fail the request when recording last-used time fails", async () => {
      (storage.touchApiKey as Mock).mockRejectedValue(new Error("db unavailable"));
      const res = await withKey(request(app).get("/api/integration/ping"));
      expect(res.status).toBe(200);
    });

    it("rejects a key whose owning user no longer exists", async () => {
      (storage.getUser as Mock).mockImplementation(async (id: string) =>
        id === USER.id ? undefined : USER
      );

      const res = await withKey(request(app).get("/api/integration/ping"));

      expect(res.status).toBe(401);
      expect(res.body.error).toBe("Invalid API key");
    });

    it("returns 500 when API key authentication itself fails", async () => {
      (storage.getApiKeyByHash as Mock).mockRejectedValue(new Error("db unavailable"));

      const res = await withKey(request(app).get("/api/integration/ping"));

      expect(res.status).toBe(500);
      expect(res.body.error).toBe("Authentication failed");
    });

    it("does NOT accept an API key outside the integration surface", async () => {
      // The key must be useless against the rest of the API — most importantly
      // against key management itself, so a leaked key cannot mint another.
      const res = await request(app).get("/api/config").set("X-Api-Key", RAW_KEY);
      expect(res.status).toBe(401);
    });

    it("does NOT let an API key list or create other keys", async () => {
      const list = await request(app).get("/api/api-keys").set("X-Api-Key", RAW_KEY);
      expect(list.status).toBe(401);

      const create = await request(app)
        .post("/api/api-keys")
        .set("X-Api-Key", RAW_KEY)
        .send({ name: "escalation" });
      expect(create.status).toBe(401);
    });
  });

  describe("key scope and expiry", () => {
    it("rejects an expired key with a stable error code", async () => {
      keyOverrides = { expiresAt: new Date(Date.now() - 1000) };
      const res = await withKey(request(app).get("/api/integration/ping"));
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ error: "API key expired", code: "API_KEY_EXPIRED" });
      expect(storage.getUser).not.toHaveBeenCalled();
    });

    it("accepts a key that expires in the future and reports scope + expiry in /ping", async () => {
      const expiresAt = new Date(Date.now() + 86_400_000);
      keyOverrides = { expiresAt, scope: "library:write" };
      const res = await withKey(request(app).get("/api/integration/ping"));
      expect(res.status).toBe(200);
      expect(res.body.scope).toBe("library:write");
      expect(res.body.expiresAt).toBe(expiresAt.toISOString());
    });

    it("accepts a key with no expiry (legacy keys)", async () => {
      const res = await withKey(request(app).get("/api/integration/ping"));
      expect(res.status).toBe(200);
      expect(res.body.expiresAt).toBeNull();
    });

    it("limits an read key to read routes", async () => {
      keyOverrides = { scope: "read" };
      (storage.getUserGames as Mock).mockResolvedValue([]);
      (storage.getUserSettings as Mock).mockResolvedValue({});

      const ping = await withKey(request(app).get("/api/integration/ping"));
      expect(ping.status).toBe(200);
      const lib = await withKey(request(app).get("/api/integration/library"));
      expect(lib.status).toBe(200);

      const sync = await withKey(
        request(app)
          .post("/api/integration/library/sync")
          .send({ games: [{ title: "Hades" }] })
      );
      expect(sync.status).toBe(403);
      expect(sync.body.code).toBe("API_KEY_SCOPE_DENIED");
      const reqGame = await withKey(
        request(app).post("/api/integration/games/request").send({ title: "Hades" })
      );
      expect(reqGame.status).toBe(403);
    });

    it("lets an library:write key use every route the extension needs", async () => {
      keyOverrides = { scope: "library:write" };
      (storage.getUserGames as Mock).mockResolvedValue([]);
      const sync = await withKey(
        request(app)
          .post("/api/integration/library/sync")
          .send({ games: [{ title: "Hades" }] })
      );
      expect(sync.status).toBe(200);
    });

    it("does not restrict a JWT session by key scope", async () => {
      const res = await request(app)
        .post("/api/integration/library/sync")
        .set("Authorization", `Bearer ${tokenFor(USER.id)}`)
        .send({ games: [{ title: "Hades" }] });
      expect(res.status).toBe(200);
    });

    it("declares a scope on every integration route", async () => {
      const { integrationRouter } = await import("../routes/integration.js");
      const routes = (
        integrationRouter.stack as Array<{
          route?: { path: string; stack: Array<{ handle: { requiredScopes?: string[] } }> };
        }>
      ).filter((layer) => layer.route);
      expect(routes.length).toBeGreaterThan(0);
      for (const layer of routes) {
        const declared = layer.route!.stack.some((l) => Array.isArray(l.handle.requiredScopes));
        expect(declared, `${layer.route!.path} must call requireScope()`).toBe(true);
      }
    });
  });

  describe("admin scope on configuration routes", () => {
    it("lets an admin key list downloaders and indexers", async () => {
      keyOverrides = { scope: "admin" };
      expect((await withKey(request(app).get("/api/downloaders"))).status).toBe(200);
      expect((await withKey(request(app).get("/api/indexers"))).status).toBe(200);
    });

    it.each(["all", "library:write", "read", "requests"])(
      "refuses a %s key on a configuration route",
      async (scope) => {
        keyOverrides = { scope };
        const res = await withKey(request(app).get("/api/downloaders"));
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("API_KEY_SCOPE_DENIED");
      }
    );

    it("refuses an admin key on routes outside the allowlist", async () => {
      keyOverrides = { scope: "admin" };
      expect((await withKey(request(app).get("/api/api-keys"))).status).toBe(401);
      expect((await withKey(request(app).post("/api/api-keys").send({ name: "x" }))).status).toBe(
        401
      );
      expect((await withKey(request(app).get("/api/games"))).status).toBe(401);
    });

    it("lets an admin key use the read routes, like a read key", async () => {
      keyOverrides = { scope: "admin" };
      (storage.getUserGames as Mock).mockResolvedValue([]);
      (storage.getUserSettings as Mock).mockResolvedValue({});
      expect((await withKey(request(app).get("/api/integration/ping"))).status).toBe(200);
      expect((await withKey(request(app).get("/api/integration/library"))).status).toBe(200);
    });

    it("refuses an admin key on integration write routes", async () => {
      keyOverrides = { scope: "admin" };
      const sync = await withKey(
        request(app)
          .post("/api/integration/library/sync")
          .send({ games: [{ title: "Hades" }] })
      );
      expect(sync.status).toBe(403);
      expect(sync.body.code).toBe("API_KEY_SCOPE_DENIED");
      expect(
        (
          await withKey(
            request(app).post("/api/integration/games/request").send({ title: "Hades" })
          )
        ).status
      ).toBe(403);
    });

    it("still serves a JWT session on configuration routes", async () => {
      const res = await request(app)
        .get("/api/downloaders")
        .set("Authorization", `Bearer ${tokenFor(USER.id)}`);
      expect(res.status).toBe(200);
    });

    it("rejects an unknown key on a configuration route", async () => {
      const res = await request(app).get("/api/downloaders").set("X-Api-Key", "qsr_nope");
      expect(res.status).toBe(401);
    });
  });

  describe("GET /api/integration/library", () => {
    it("returns the caller's library in the external shape", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([
        {
          id: "game-1",
          title: "Hollow Knight",
          igdbId: 14593,
          steamAppId: 367520,
          status: "owned",
          coverUrl: "https://example.test/cover.jpg",
          platforms: ["PC"],
          genres: ["Platform"],
          libraryPath: null,
          addedAt: null,
          releaseStatus: "released",
          releaseDate: "2017-02-24",
          // Fields that must not leak into the integration payload:
          userId: "user-1",
          notes: "private note",
        },
      ]);

      const res = await withKey(request(app).get("/api/integration/library"));

      expect(res.status).toBe(200);
      expect(res.body.count).toBe(1);
      expect(res.body.games[0]).toMatchObject({ id: "game-1", title: "Hollow Knight" });
      expect(res.body.games[0]).not.toHaveProperty("notes");
      expect(res.body.games[0]).not.toHaveProperty("userId");
    });

    it("passes a comma-separated status filter through to storage", async () => {
      await withKey(request(app).get("/api/integration/library?status=wanted,owned"));
      expect(storage.getUserGames).toHaveBeenCalledWith("user-1", false, ["wanted", "owned"]);
    });

    it("rejects a malformed status filter instead of silently matching everything", async () => {
      const res = await withKey(request(app).get("/api/integration/library?status=,"));
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid query parameters");
    });

    it("rejects an unknown status value", async () => {
      const res = await withKey(
        request(app).get("/api/integration/library?status=not-a-real-status")
      );
      expect(res.status).toBe(400);
    });

    it("hides content the user filtered out, matching /api/games", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([
        { id: "game-1", title: "Visible Game", status: "owned", isAdultContent: false },
        { id: "game-2", title: "Filtered Game", status: "owned", isAdultContent: true },
      ]);
      (storage.getUserSettings as Mock).mockResolvedValue({ hideAdultContent: true });

      const res = await withKey(request(app).get("/api/integration/library"));

      expect(res.status).toBe(200);
      expect(res.body.count).toBe(1);
      expect(res.body.games.map((g: { id: string }) => g.id)).toEqual(["game-1"]);
    });

    it("returns 500 when the library lookup fails", async () => {
      (storage.getUserGames as Mock).mockRejectedValue(new Error("db unavailable"));

      const res = await withKey(request(app).get("/api/integration/library"));

      expect(res.status).toBe(500);
      expect(res.body.error).toBe("Failed to fetch library");
    });
  });

  describe("storing the Steam app id Playnite sends", () => {
    const game = (id: string, title: string, steamAppId: number | null = null) => ({
      id,
      userId: USER.id,
      title,
      status: "owned",
      igdbId: null,
      steamAppId,
    });
    const sync = (games: object[]) =>
      withKey(request(app).post("/api/integration/library/sync")).send({ games });

    beforeEach(() => {
      (storage.linkSteamAppId as Mock).mockImplementation(async (id: string) => ({ id }));
    });

    it("links a matched game that has none, once", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([game("g1", "Celeste")]);

      await sync([
        { title: "Celeste", steamAppId: 504230 },
        { title: "Celeste", steamAppId: 999 },
      ]);

      expect((storage.linkSteamAppId as Mock).mock.calls).toEqual([
        ["g1", null, 504230, { unclaimedOnly: true }],
      ]);
      expect(notifyUser).toHaveBeenCalledWith("gameUpdated", "g1", USER.id);
    });

    it("keeps an id the game has, and never gives one id to two games", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([
        game("g1", "Celeste", 1),
        game("g2", "Hades"),
      ]);

      await sync([
        { title: "Celeste", steamAppId: 2 },
        { title: "Hades", steamAppId: 1 },
      ]);

      expect(storage.linkSteamAppId).not.toHaveBeenCalled();
    });

    it("links nothing when several games share the title", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([
        game("g1", "Resident Evil 4"),
        game("g2", "Resident Evil 4"),
      ]);

      await sync([{ title: "Resident Evil 4", steamAppId: 2050650 }]);

      expect(storage.linkSteamAppId).not.toHaveBeenCalled();
    });

    it("still answers when the id cannot be stored", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([game("g1", "Celeste")]);
      (storage.linkSteamAppId as Mock).mockRejectedValue(new Error("database is locked"));

      const res = await sync([{ title: "Celeste", steamAppId: 504230 }]);

      expect(res.status).toBe(200);
      expect(res.body.matched).toHaveLength(1);
    });

    it("links existing and newly added games on library import", async () => {
      const { igdbClient } = await import("../igdb.js");
      (igdbClient.searchGames as Mock).mockResolvedValue([{ id: 1 }]);
      (igdbClient.formatGameData as Mock).mockReturnValue({ title: "Hades", igdbId: 113112 });
      (storage.getUserGames as Mock).mockResolvedValue([game("g1", "Celeste")]);
      (storage.addGame as Mock).mockImplementation(async (added: object) => ({
        ...added,
        id: "new-game",
      }));
      (storage.getGame as Mock).mockResolvedValue({ ...game("new-game", "Hades"), igdbId: 113112 });

      const res = await withKey(request(app).post("/api/integration/library/import")).send({
        games: [
          { title: "Celeste", steamAppId: 504230 },
          { title: "Hades", steamAppId: 1145360 },
        ],
      });

      expect(res.body).toMatchObject({ added: 1, existing: 1 });
      expect((storage.linkSteamAppId as Mock).mock.calls).toEqual([
        ["g1", null, 504230, { unclaimedOnly: true }],
        ["new-game", 113112, 1145360, { unclaimedOnly: true }],
      ]);
    });

    it("matches a later entry through the id just stored", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([game("g1", "Celeste")]);

      const res = await sync([
        { title: "Celeste", steamAppId: 504230 },
        { title: "Celeste (Steam)", steamAppId: 504230 },
      ]);

      expect(res.body.matched).toHaveLength(2);
    });

    const importing = async (games: object[], unreadable = false) => {
      const { igdbClient } = await import("../igdb.js");
      (igdbClient.searchGames as Mock).mockResolvedValue([{ id: 1 }]);
      (igdbClient.formatGameData as Mock).mockReturnValue({ title: "Hades", igdbId: 113112 });
      (storage.addGame as Mock).mockImplementation(async (added: object) => ({
        ...added,
        id: "new-game",
      }));
      if (!unreadable) {
        (storage.getGame as Mock).mockResolvedValue({
          ...game("new-game", "Hades"),
          igdbId: 113112,
        });
      }
      return withKey(request(app).post("/api/integration/library/import")).send({ games });
    };

    it("links a game added earlier in the same import", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([]);

      const res = await importing([{ title: "Hades" }, { title: "Hades", steamAppId: 1145360 }]);

      expect(res.body).toMatchObject({ added: 1, existing: 1 });
      expect((storage.linkSteamAppId as Mock).mock.calls).toEqual([
        ["new-game", 113112, 1145360, { unclaimedOnly: true }],
      ]);
    });

    it("does not add a second game for an id just stored", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([game("g1", "Celeste")]);

      const res = await importing([
        { title: "Celeste", steamAppId: 504230 },
        { title: "Celeste Classic Collection", steamAppId: 504230 },
      ]);

      expect(res.body).toMatchObject({ added: 0, existing: 2 });
      expect(storage.addGame).not.toHaveBeenCalled();
    });

    it("counts a game added by the import when the title is shared", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([game("g1", "Hades")]);
      // The added game has another IGDB id than g1, so both are now called "Hades".
      const res = await importing([
        { title: "Hades - Enhanced Edition" },
        { title: "Hades", steamAppId: 1145360 },
      ]);

      expect(res.body).toMatchObject({ added: 1, existing: 1 });
      expect(storage.linkSteamAppId).not.toHaveBeenCalled();
    });

    it("keeps the import going when the game cannot be read or written", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([game("g1", "Celeste")]);
      (storage.linkSteamAppId as Mock).mockRejectedValue(new Error("database is locked"));
      (storage.getGame as Mock).mockRejectedValue(new Error("database is locked"));

      const res = await importing(
        [
          { title: "Celeste", steamAppId: 504230 },
          { title: "Hades", steamAppId: 1145360 },
        ],
        true
      );
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ added: 1, existing: 1 });
    });
  });

  describe("POST /api/integration/library/sync", () => {
    const library = [
      {
        id: "game-1",
        title: "The Witcher 3: Wild Hunt",
        status: "wanted",
        steamAppId: 292030,
      },
      { id: "game-2", title: "Celeste", status: "owned", steamAppId: null },
    ];

    beforeEach(() => {
      (storage.getUserGames as Mock).mockResolvedValue(library);
      (storage.updateGameStatus as Mock).mockResolvedValue(undefined);
    });

    it("matches on a normalized title", async () => {
      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "the witcher 3 wild hunt", externalId: "pn-1" }],
      });

      expect(res.status).toBe(200);
      expect(res.body.matched).toHaveLength(1);
      expect(res.body.matched[0]).toMatchObject({ gameId: "game-1", externalId: "pn-1" });
      expect(res.body.unmatched).toHaveLength(0);
    });

    it("prefers a Steam app id over the title", async () => {
      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "Something Playnite Named Differently", steamAppId: 292030 }],
      });

      expect(res.body.matched[0].gameId).toBe("game-1");
    });

    it("reports titles Questarr does not know", async () => {
      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "A Game Not In Questarr", externalId: "pn-9" }],
      });

      expect(res.body.matched).toHaveLength(0);
      expect(res.body.unmatched).toEqual([{ externalId: "pn-9", title: "A Game Not In Questarr" }]);
    });

    it("never matches two different titles that both normalize to an empty key", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([
        ...library,
        { id: "game-jp", title: "逆転裁判", status: "owned", steamAppId: null },
      ]);

      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "大神", externalId: "pn-jp" }],
      });

      expect(res.body.matched).toHaveLength(0);
      expect(res.body.unmatched).toEqual([{ externalId: "pn-jp", title: "大神" }]);
    });

    it("still matches a symbol-only title through its Steam app id", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([
        { id: "game-jp", title: "逆転裁判", status: "owned", steamAppId: 1234 },
      ]);

      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "大神", steamAppId: 1234 }],
      });

      expect(res.body.matched[0].gameId).toBe("game-jp");
    });

    it("leaves statuses alone unless markInstalledAsOwned is set", async () => {
      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "The Witcher 3: Wild Hunt", installed: true }],
      });

      expect(storage.updateGameStatus).not.toHaveBeenCalled();
      expect(res.body.promotedToOwned).toBe(0);
    });

    it("promotes an installed 'wanted' game to 'owned' when asked", async () => {
      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "The Witcher 3: Wild Hunt", installed: true }],
        markInstalledAsOwned: true,
      });

      expect(storage.updateGameStatus).toHaveBeenCalledWith("game-1", { status: "owned" });
      expect(res.body.promotedToOwned).toBe(1);
      expect(res.body.matched[0].status).toBe("owned");
    });

    it("does not touch a game that is already owned", async () => {
      await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "Celeste", installed: true }],
        markInstalledAsOwned: true,
      });

      expect(storage.updateGameStatus).not.toHaveBeenCalled();
    });

    it("rejects an empty payload", async () => {
      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [],
      });
      expect(res.status).toBe(400);
    });

    it("matches against the first game when two library entries share a normalized title", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([
        ...library,
        { id: "game-3", title: "celeste", status: "owned", steamAppId: null },
      ]);

      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "Celeste" }],
      });

      expect(res.body.matched[0].gameId).toBe("game-2");
    });

    it("returns 500 when the sync fails", async () => {
      (storage.getUserGames as Mock).mockRejectedValue(new Error("db unavailable"));

      const res = await withKey(request(app).post("/api/integration/library/sync")).send({
        games: [{ title: "Anything" }],
      });

      expect(res.status).toBe(500);
      expect(res.body.error).toBe("Library sync failed");
    });
  });

  describe("POST /api/integration/games/request", () => {
    beforeEach(async () => {
      const { igdbClient } = await import("../igdb.js");
      (igdbClient.searchGames as Mock).mockResolvedValue([{ id: 1 }]);
      (igdbClient.formatGameData as Mock).mockReturnValue({
        title: "Hades",
        igdbId: 113112,
        platforms: ["PC"],
        releaseDate: "2020-09-17",
        isAdultContent: false,
        isAgeRestricted: false,
      });
      (storage.getUserGames as Mock).mockResolvedValue([]);
      (storage.addGame as Mock).mockImplementation(async (game: Record<string, unknown>) => ({
        ...game,
        id: "new-game",
      }));
    });

    it("adds a matched game as 'wanted' so auto-search picks it up", async () => {
      const res = await withKey(request(app).post("/api/integration/games/request")).send({
        title: "Hades",
      });

      expect(res.status).toBe(201);
      expect(res.body.game).toMatchObject({ id: "new-game", title: "Hades" });
      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ status: "wanted", userId: "user-1", source: "api" })
      );
    });

    it("persists the IGDB game modes on the added game", async () => {
      const { igdbClient } = await import("../igdb.js");
      (igdbClient.formatGameData as Mock).mockReturnValue({
        title: "Hades",
        igdbId: 113112,
        platforms: ["PC"],
        gameModes: ["Single player", "Co-operative"],
        releaseDate: "2020-09-17",
        isAdultContent: false,
        isAgeRestricted: false,
      });

      await withKey(request(app).post("/api/integration/games/request")).send({ title: "Hades" });

      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ gameModes: ["Single player", "Co-operative"] })
      );
    });

    it("stamps an already-released game so it is not filed as upcoming", async () => {
      await withKey(request(app).post("/api/integration/games/request")).send({ title: "Hades" });

      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ releaseStatus: "released" })
      );
    });

    it("returns 409 when the game is already in the library", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([
        {
          id: "game-1",
          title: "Hades",
          igdbId: 113112,
          status: "owned",
          userId: "user-1",
          notes: "private note",
        },
      ]);

      const res = await withKey(request(app).post("/api/integration/games/request")).send({
        title: "Hades",
      });

      expect(res.status).toBe(409);
      expect(res.body.game.id).toBe("game-1");
      expect(res.body.game).not.toHaveProperty("notes");
      expect(res.body.game).not.toHaveProperty("userId");
      expect(storage.addGame).not.toHaveBeenCalled();
    });

    it("returns 404 when IGDB has no match", async () => {
      const { igdbClient } = await import("../igdb.js");
      (igdbClient.searchGames as Mock).mockResolvedValue([]);

      const res = await withKey(request(app).post("/api/integration/games/request")).send({
        title: "Definitely Not A Game",
      });

      expect(res.status).toBe(404);
    });

    it("hides a content-filtered match behind the same 404", async () => {
      const { igdbClient } = await import("../igdb.js");
      (igdbClient.formatGameData as Mock).mockReturnValue({
        title: "Filtered",
        igdbId: 999,
        isAdultContent: true,
      });
      (storage.getUserSettings as Mock).mockResolvedValue({ hideAdultContent: true });

      const res = await withKey(request(app).post("/api/integration/games/request")).send({
        title: "Filtered",
      });

      expect(res.status).toBe(404);
      expect(storage.addGame).not.toHaveBeenCalled();
    });

    it("rejects a blank title", async () => {
      const res = await withKey(request(app).post("/api/integration/games/request")).send({
        title: "   ",
      });
      expect(res.status).toBe(400);
    });

    it("returns 400 when the matched IGDB data fails schema validation", async () => {
      const { igdbClient } = await import("../igdb.js");
      // No title -- insertGameSchema requires one, so quickAddGameByTitle's
      // own `insertGameSchema.parse` throws a ZodError before storage is touched.
      (igdbClient.formatGameData as Mock).mockReturnValue({
        igdbId: 113112,
        isAdultContent: false,
        isAgeRestricted: false,
      });

      const res = await withKey(request(app).post("/api/integration/games/request")).send({
        title: "Hades",
      });

      expect(res.status).toBe(400);
      expect(storage.addGame).not.toHaveBeenCalled();
    });

    it("returns 500 when the request fails for a reason other than validation", async () => {
      (storage.getUserGames as Mock).mockRejectedValue(new Error("db unavailable"));

      const res = await withKey(request(app).post("/api/integration/games/request")).send({
        title: "Hades",
      });

      expect(res.status).toBe(500);
      expect(res.body.error).toBe("Failed to request game");
    });
  });

  describe("POST /api/integration/play-status", () => {
    const owned = { id: "g-owned", title: "Hades", status: "owned", statusSyncSource: null };
    const manual = { id: "g-manual", title: "Celeste", status: "playing", statusSyncSource: null };
    const wanted = {
      id: "g-wanted",
      title: "Hollow Knight",
      status: "wanted",
      statusSyncSource: null,
    };

    beforeEach(() => {
      (storage.getUserGames as Mock).mockResolvedValue([owned, manual, wanted]);
      (storage.updateGameStatus as Mock).mockImplementation(
        async (id: string, update: { status: string }, opts?: { syncSource?: string }) => ({
          id,
          title: "x",
          status: update.status,
          statusSyncSource: opts?.syncSource ?? null,
        })
      );
    });

    const post = (body: unknown) =>
      withKey(request(app).post("/api/integration/play-status")).send(body as object);

    it("maps the status, records the platform and keeps the user's own status", async () => {
      const res = await post({
        games: [
          { title: "hades", status: "Beaten", platform: "GOG", externalId: "p1" },
          { title: "Celeste", status: "Completed" },
          { title: "Hollow Knight", status: "Playing" },
          { title: "Unknown Game", status: "Playing" },
          { title: "Hades", status: "Speedrunning" },
        ],
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ received: 5, updated: 1, skipped: 3, unmatched: 1 });
      expect(storage.updateGameStatus).toHaveBeenCalledTimes(1);
      expect(storage.updateGameStatus).toHaveBeenCalledWith(
        "g-owned",
        { status: "completed" },
        { syncSource: "gog", allowWanted: false }
      );
      const reasons = res.body.results.map((r: { reason?: string }) => r.reason);
      expect(reasons).toEqual([undefined, "manual_status", "wanted", undefined, "unknown_status"]);
      expect(notifyUser).toHaveBeenCalledWith("gameUpdated", "g-owned", USER.id);
    });

    it("logs which games were left alone and why", async () => {
      await post({
        games: [
          { title: "hades", status: "Beaten" },
          { title: "Celeste", status: "Completed" },
          { title: "Hollow Knight", status: "Playing" },
          { title: "Unknown Game", status: "Playing" },
        ],
      });
      const entry = (routesLogger.info as Mock).mock.calls.find(
        ([, message]) => message === "Play status received through the integration API"
      );
      expect(entry?.[0]).toMatchObject({
        leftOut: [
          { title: "Celeste", result: "skipped", reason: "manual_status" },
          { title: "Hollow Knight", result: "skipped", reason: "wanted" },
          { title: "Unknown Game", result: "unmatched" },
        ],
        leftOutTruncated: 0,
      });
    });

    it("promotes a wanted game only when asked", async () => {
      const res = await post({
        games: [{ title: "Hollow Knight", status: "Not Played" }],
        promoteWanted: true,
      });
      expect(res.body.updated).toBe(1);
    });

    it("reports a status the user set between the read and the write as skipped", async () => {
      (storage.updateGameStatus as Mock).mockResolvedValue(undefined);
      const res = await post({ games: [{ title: "Hades", status: "Playing" }] });
      expect(res.body.skipped).toBe(1);
      expect(res.body.results[0].reason).toBe("manual_status");
    });

    it("rejects an invalid payload and a read-only key", async () => {
      expect((await post({ games: [] })).status).toBe(400);
      keyOverrides.scope = "read";
      const ro = await post({ games: [{ title: "Hades", status: "Playing" }] });
      expect(ro.status).toBe(403);
    });
  });

  describe("POST /api/integration/achievements", () => {
    const game = { id: "game-1", userId: USER.id, title: "Hades" };
    const post = (body: unknown) =>
      withKey(request(app).post("/api/integration/achievements")).send(body as object);
    const entry = { title: "hades", store: "gog", unlocked: 10, total: 49 };

    beforeEach(() => {
      (storage.getUserGames as Mock).mockResolvedValue([game]);
      (storage.getUserAchievementProgress as Mock).mockResolvedValue([]);
    });

    it("stores the first total as a baseline without notifying", async () => {
      const res = await post({ games: [entry] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ updated: 1, unchanged: 0, unmatched: 0, newUnlocks: 0 });
      expect(storage.upsertAchievementProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          gameId: "game-1",
          provider: "playnite-gog",
          unlocked: 10,
          total: 49,
        })
      );
      expect(storage.addNotification).not.toHaveBeenCalled();
    });

    it("counts a later increase as new unlocks and notifies", async () => {
      (storage.getUserAchievementProgress as Mock).mockResolvedValue([
        {
          gameId: "game-1",
          provider: "playnite-gog",
          unlocked: 8,
          total: 49,
          lastUnlockedAt: null,
        },
      ]);
      (storage.addNotification as Mock).mockResolvedValue({ id: "n1", userId: USER.id });
      const res = await post({ games: [entry] });
      expect(res.body).toMatchObject({ updated: 1, newUnlocks: 2 });
      expect(storage.addNotification).toHaveBeenCalledTimes(1);
    });

    it("does not notify for an unlock another source already reported", async () => {
      (storage.getUserAchievementProgress as Mock).mockResolvedValue([
        {
          gameId: "game-1",
          provider: "playnite-gog",
          unlocked: 8,
          total: 49,
          lastUnlockedAt: null,
        },
        { gameId: "game-1", provider: "gog", unlocked: 10, total: 49, lastUnlockedAt: null },
      ]);
      const res = await post({ games: [entry] });
      expect(res.body).toMatchObject({ updated: 1, newUnlocks: 0 });
      expect(storage.addNotification).not.toHaveBeenCalled();
    });

    it("still notifies when another achievement set holds a higher count", async () => {
      (storage.getUserAchievementProgress as Mock).mockResolvedValue([
        {
          gameId: "game-1",
          provider: "playnite-gog",
          unlocked: 8,
          total: 49,
          lastUnlockedAt: null,
        },
        { gameId: "game-1", provider: "steam", unlocked: 30, total: 60, lastUnlockedAt: null },
      ]);
      (storage.addNotification as Mock).mockResolvedValue({ id: "n1", userId: USER.id });
      const res = await post({ games: [entry] });
      expect(res.body).toMatchObject({ updated: 1, newUnlocks: 2 });
    });

    it("refreshes the baseline when a source goes down in the same batch", async () => {
      (storage.getUserAchievementProgress as Mock).mockResolvedValue([
        {
          gameId: "game-1",
          provider: "playnite-gog",
          unlocked: 10,
          total: 49,
          lastUnlockedAt: null,
        },
        {
          gameId: "game-1",
          provider: "playnite-epic",
          unlocked: 5,
          total: 49,
          lastUnlockedAt: null,
        },
      ]);
      (storage.addNotification as Mock).mockResolvedValue({ id: "n1", userId: USER.id });
      const res = await post({
        games: [
          { ...entry, unlocked: 2 },
          { ...entry, store: "epic", unlocked: 6 },
        ],
      });
      expect(res.body).toMatchObject({ updated: 2, newUnlocks: 1 });
    });

    it("leaves an unchanged game alone and keeps the stores apart", async () => {
      (storage.getUserAchievementProgress as Mock).mockResolvedValue([
        {
          gameId: "game-1",
          provider: "playnite-gog",
          unlocked: 10,
          total: 49,
          lastUnlockedAt: null,
        },
      ]);
      const res = await post({ games: [entry, { ...entry, store: "epic" }] });
      expect(res.body).toMatchObject({ updated: 1, unchanged: 1 });
      expect(storage.upsertAchievementProgress).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "playnite-epic" })
      );
    });

    it("counts a game repeated in one request once and refreshes a changed rarest achievement", async () => {
      (storage.getUserAchievementProgress as Mock).mockResolvedValue([
        {
          gameId: "game-1",
          provider: "playnite-gog",
          unlocked: 8,
          total: 49,
          lastUnlockedAt: null,
        },
        {
          gameId: "game-2",
          provider: "playnite-gog",
          unlocked: 3,
          total: 10,
          rarestName: "Old",
          rarestPercent: 5,
          lastUnlockedAt: null,
        },
      ]);
      (storage.getUserGames as Mock).mockResolvedValue([
        game,
        { id: "game-2", userId: USER.id, title: "Celeste" },
      ]);
      (storage.addNotification as Mock).mockResolvedValue({ id: "n1", userId: USER.id });
      const res = await post({
        games: [
          entry,
          entry,
          {
            title: "Celeste",
            store: "gog",
            unlocked: 3,
            total: 10,
            rarestName: "New",
            rarestPercent: 2,
          },
        ],
      });
      expect(res.body).toMatchObject({ updated: 2, unchanged: 0, newUnlocks: 2 });
    });

    it("keeps the fullest of conflicting duplicate snapshots and counts it once", async () => {
      (storage.getUserAchievementProgress as Mock).mockResolvedValue([
        {
          gameId: "game-1",
          provider: "playnite-gog",
          unlocked: 10,
          total: 49,
          lastUnlockedAt: null,
        },
      ]);
      const res = await post({ games: [{ ...entry, unlocked: 8 }, entry] });
      expect(res.body).toMatchObject({ updated: 0, unchanged: 1, newUnlocks: 0 });
      expect(storage.upsertAchievementProgress).not.toHaveBeenCalled();
    });

    it("still notifies for writes that landed before a later write failed", async () => {
      (storage.getUserAchievementProgress as Mock).mockResolvedValue([
        {
          gameId: "game-1",
          provider: "playnite-gog",
          unlocked: 8,
          total: 49,
          lastUnlockedAt: null,
        },
      ]);
      (storage.getUserGames as Mock).mockResolvedValue([
        game,
        { id: "game-2", userId: USER.id, title: "Celeste" },
      ]);
      (storage.addNotification as Mock).mockResolvedValue({ id: "n1", userId: USER.id });
      (storage.upsertAchievementProgress as Mock)
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error("fk"));
      const res = await post({
        games: [entry, { title: "Celeste", store: "gog", unlocked: 1, total: 5 }],
      });
      expect(res.status).toBe(500);
      expect(storage.addNotification).toHaveBeenCalledTimes(1);
    });

    it("reports unknown games and rejects bad payloads", async () => {
      expect((await post({ games: [{ ...entry, title: "Nothing Like It" }] })).body).toMatchObject({
        unmatched: 1,
        updated: 0,
      });
      expect((await post({ games: [{ ...entry, unlocked: 50 }] })).status).toBe(400);
      expect((await post({ games: [{ ...entry, store: "steam" }] })).status).toBe(400);
      expect((await post({ games: [] })).status).toBe(400);
    });
  });

  describe("POST /api/integration/play-time-totals", () => {
    const game = { id: "game-1", userId: USER.id, title: "Hades", steamAppId: 1145360 };
    const post = (body: unknown) =>
      withKey(request(app).post("/api/integration/play-time-totals")).send(body as object);
    const session = (minutes: number) => ({
      startedAt: new Date(Date.now() - minutes * 60_000 - 3_600_000),
      endedAt: new Date(Date.now() - 3_600_000),
    });

    beforeEach(() => {
      (storage.getGame as Mock).mockResolvedValue(undefined);
      (storage.getUserGames as Mock).mockResolvedValue([game]);
      (storage.getGamePlaySessions as Mock).mockResolvedValue([]);
      (storage.getRunningPlaySession as Mock).mockResolvedValue(undefined);
      (storage.addGamePlaySession as Mock).mockImplementation(
        async (s: Record<string, unknown>) => ({ id: "s1", ...s })
      );
    });

    it("records the time Questarr does not have yet as one estimated session", async () => {
      const last = new Date(Date.now() - 86_400_000).toISOString();
      const res = await post({
        games: [{ title: "hades", playtimeSeconds: 7200, lastPlayedAt: last }],
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ imported: 1, minutesAdded: 120, unmatched: 0 });
      expect(storage.addGamePlaySession).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: "game-1", source: "playnite_import" })
      );
      const added = (storage.addGamePlaySession as Mock).mock.calls[0]![0] as {
        startedAt: Date;
        endedAt: Date;
      };
      expect(added.endedAt.toISOString()).toBe(last);
      expect(added.endedAt.getTime() - added.startedAt.getTime()).toBe(120 * 60_000);
    });

    it("subtracts the time already recorded, so a second send adds nothing", async () => {
      (storage.getGamePlaySessions as Mock).mockResolvedValue([session(115)]);
      const res = await post({ games: [{ title: "Hades", playtimeSeconds: 7200 }] });
      expect(res.body).toMatchObject({ imported: 0, unchanged: 1 });
      expect(storage.addGamePlaySession).not.toHaveBeenCalled();
    });

    it("imports only the difference", async () => {
      (storage.getGamePlaySessions as Mock).mockResolvedValue([session(60)]);
      const res = await post({ games: [{ title: "Hades", playtimeSeconds: 7200 }] });
      expect(res.body).toMatchObject({ imported: 1, minutesAdded: 60 });
    });

    it("leaves a game with a running timer and reports unknown games", async () => {
      (storage.getRunningPlaySession as Mock).mockResolvedValue({ id: "t", gameId: "game-1" });
      const res = await post({
        games: [
          { title: "Hades", playtimeSeconds: 7200 },
          { title: "Nothing Like It", playtimeSeconds: 7200 },
        ],
      });
      expect(res.body).toMatchObject({ skipped: 1, unmatched: 1, imported: 0 });
      expect(res.body.results[0].reason).toBe("timer_running");
    });

    it("finds a game the library import stored under IGDB's base title, reading the library once", async () => {
      // Sessions persist across entries, as in the database: the duplicate entry finds the
      // minutes the first one recorded.
      const recorded: Array<Record<string, unknown>> = [];
      (storage.getGamePlaySessions as Mock).mockImplementation(async () => [...recorded]);
      (storage.addGamePlaySession as Mock).mockImplementation(
        async (input: Record<string, unknown>) => {
          const created = { ...input, id: `s${recorded.length}` };
          recorded.push(created);
          return created;
        }
      );
      (storage.getUserGames as Mock).mockResolvedValue([
        { id: "game-2", userId: USER.id, title: "Divinity: Original Sin" },
        { id: "game-3", userId: USER.id, title: "Hades II" },
      ]);
      const res = await post({
        games: [
          { title: "Divinity: Original Sin - Enhanced Edition", playtimeSeconds: 3600 },
          { title: "Hades", playtimeSeconds: 3600 },
          { title: "Divinity: Original Sin - Enhanced Edition", playtimeSeconds: 3600 },
        ],
      });
      expect(res.body).toMatchObject({
        imported: 1,
        unchanged: 1,
        unmatched: 1,
        minutesAdded: 60,
      });
      expect(res.body.results[0].gameId).toBe("game-2");
      expect(storage.addGamePlaySession).toHaveBeenCalledTimes(1);
      expect(storage.getUserGames).toHaveBeenCalledTimes(1);
    });

    it("imports the library entry, then finds that game for its play time", async () => {
      const { igdbClient } = await import("../igdb.js");
      (igdbClient.searchGames as Mock).mockResolvedValue([{ id: 1 }]);
      (igdbClient.formatGameData as Mock).mockReturnValue({
        title: "Divinity: Original Sin",
        igdbId: 1,
        platforms: ["PC"],
        isAdultContent: false,
        isAgeRestricted: false,
      });
      const store: Array<Record<string, unknown>> = [];
      (storage.getUserGames as Mock).mockImplementation(async () => [...store]);
      (storage.addGame as Mock).mockImplementation(async (g: Record<string, unknown>) => {
        const created = { ...g, id: "new-game" };
        store.push(created);
        return created;
      });
      const title = "Divinity: Original Sin - Enhanced Edition";

      const imported = await withKey(request(app).post("/api/integration/library/import")).send({
        games: [{ title, platform: "gog" }],
      });
      expect(imported.body).toMatchObject({ added: 1 });

      const res = await post({ games: [{ title, playtimeSeconds: 7200 }] });
      expect(res.body).toMatchObject({ imported: 1, unmatched: 0 });
      expect(res.body.results[0].gameId).toBe("new-game");
    });

    it("rejects an invalid payload and a read-only key", async () => {
      expect((await post({ games: [] })).status).toBe(400);
      expect((await post({ games: [{ title: "Hades", playtimeSeconds: -1 }] })).status).toBe(400);
      keyOverrides.scope = "read";
      expect((await post({ games: [{ title: "Hades", playtimeSeconds: 600 }] })).status).toBe(403);
    });
  });

  describe("POST /api/integration/library/import", () => {
    const post = (body: unknown) =>
      withKey(request(app).post("/api/integration/library/import")).send(body as object);

    beforeEach(async () => {
      const { igdbClient } = await import("../igdb.js");
      (igdbClient.searchGames as Mock).mockResolvedValue([{ id: 1 }]);
      (igdbClient.formatGameData as Mock).mockReturnValue({
        title: "Hades",
        igdbId: 113112,
        platforms: ["PC"],
        releaseDate: "2020-09-17",
        isAdultContent: false,
        isAgeRestricted: false,
      });
      (storage.getUserGames as Mock).mockResolvedValue([
        { id: "g1", userId: USER.id, title: "Celeste", igdbId: 1 },
      ]);
      (storage.addGame as Mock).mockImplementation(async (game: Record<string, unknown>) => ({
        ...game,
        id: "new-game",
      }));
    });

    it("adds a missing game as owned with the store as its source", async () => {
      const res = await post({ games: [{ title: "Hades", platform: "gog", externalId: "p1" }] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ added: 1, existing: 0, notFound: 0 });
      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ status: "owned", source: "gog", userId: USER.id })
      );
    });

    it("records an Epic game with epic as its source", async () => {
      const res = await post({ games: [{ title: "Hades", platform: "Epic", externalId: "e1" }] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ added: 1 });
      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ status: "owned", source: "epic", userId: USER.id })
      );
    });

    it("skips games already in the library and a title IGDB matches to another game", async () => {
      const res = await post({
        games: [
          { title: "celeste", platform: "gog" },
          { title: "Hades II", platform: "gog" },
        ],
      });
      expect(res.body).toMatchObject({ added: 0, existing: 1, notFound: 1 });
      expect(storage.addGame).not.toHaveBeenCalled();
    });

    it("rejects an empty payload, more than 25 games and a read-only key", async () => {
      expect((await post({ games: [] })).status).toBe(400);
      const many = Array.from({ length: 26 }, (_, i) => ({ title: `Game ${i}` }));
      expect((await post({ games: many })).status).toBe(400);
      keyOverrides.scope = "read";
      expect((await post({ games: [{ title: "Hades" }] })).status).toBe(403);
    });
  });

  describe("POST /api/integration/wishlist/import", () => {
    const post = (body: unknown) =>
      withKey(request(app).post("/api/integration/wishlist/import")).send(body as object);

    beforeEach(async () => {
      const { igdbClient } = await import("../igdb.js");
      (igdbClient.searchGames as Mock).mockResolvedValue([{ id: 1 }]);
      (igdbClient.formatGameData as Mock).mockReturnValue({
        title: "Hades",
        igdbId: 113112,
        platforms: ["PC"],
        releaseDate: "2020-09-17",
        isAdultContent: false,
        isAgeRestricted: false,
      });
      (storage.getUserGames as Mock).mockResolvedValue([
        { id: "g1", userId: USER.id, title: "Celeste", igdbId: 1, status: "owned" },
      ]);
      (storage.addGame as Mock).mockImplementation(async (game: Record<string, unknown>) => ({
        ...game,
        id: "new-game",
      }));
    });

    it("adds a missing game as wanted with the store as its source", async () => {
      const res = await post({ store: "gog", games: [{ title: "Hades", externalId: "p1" }] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ store: "gog", added: 1, existing: 0, notFound: 0 });
      expect(storage.addGame).toHaveBeenCalledWith(
        expect.objectContaining({ status: "wanted", source: "gog", userId: USER.id })
      );
    });

    it("leaves a game already in the library untouched", async () => {
      const res = await post({ store: "epic", games: [{ title: "celeste" }] });
      expect(res.body).toMatchObject({ added: 0, existing: 1 });
      expect(storage.addGame).not.toHaveBeenCalled();
      expect(storage.updateGame).not.toHaveBeenCalled();
    });

    it("keeps one game when two stores wishlist the same title", async () => {
      const res = await post({
        store: "epic",
        games: [{ title: "Hades" }, { title: "Hades" }],
      });
      expect(res.body).toMatchObject({ added: 1, existing: 1 });
      expect(storage.addGame).toHaveBeenCalledTimes(1);
    });

    it("rejects an unknown store and an empty list, and needs the write scope", async () => {
      expect((await post({ store: "itch", games: [{ title: "Hades" }] })).status).toBe(400);
      expect((await post({ store: "gog", games: [] })).status).toBe(400);
      keyOverrides.scope = "read";
      expect((await post({ store: "gog", games: [{ title: "Hades" }] })).status).toBe(403);
    });
  });

  describe("POST /api/integration/play-sessions", () => {
    const game = { id: "game-1", userId: USER.id, title: "Hades", steamAppId: 1145360 };
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

    beforeEach(() => {
      (storage.getGame as Mock).mockResolvedValue(undefined);
      (storage.getUserGames as Mock).mockResolvedValue([game]);
      (storage.getGamePlaySessions as Mock).mockResolvedValue([]);
      (storage.addGamePlaySession as Mock).mockImplementation(
        async (s: Record<string, unknown>) => ({
          id: "session-1",
          ...s,
        })
      );
    });

    it("stores a finished session from Playnite, matched by title", async () => {
      const res = await withKey(request(app).post("/api/integration/play-sessions")).send({
        title: "hades",
        startedAt: minutesAgo(90),
        endedAt: minutesAgo(30),
      });
      expect(res.status).toBe(201);
      expect(res.body.duplicate).toBe(false);
      expect(storage.addGamePlaySession).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: "game-1", userId: USER.id, source: "playnite" })
      );
      // Open pages are told to refresh, for this user only.
      expect(notifyUser).toHaveBeenCalledWith(
        "playSessionsUpdated",
        { source: "playnite", gameId: "game-1" },
        USER.id
      );
    });

    it("matches by Steam App ID and by Questarr game id", async () => {
      const steam = await withKey(request(app).post("/api/integration/play-sessions")).send({
        steamAppId: 1145360,
        startedAt: minutesAgo(60),
        endedAt: minutesAgo(10),
      });
      expect(steam.status).toBe(201);

      (storage.getGame as Mock).mockResolvedValue(game);
      const byId = await withKey(request(app).post("/api/integration/play-sessions")).send({
        gameId: "game-1",
        startedAt: minutesAgo(120),
        endedAt: minutesAgo(70),
      });
      expect(byId.status).toBe(201);
    });

    it("ignores another user's game id", async () => {
      (storage.getGame as Mock).mockResolvedValue({ ...game, userId: "someone-else" });
      (storage.getUserGames as Mock).mockResolvedValue([]);
      const res = await withKey(request(app).post("/api/integration/play-sessions")).send({
        gameId: "game-1",
        startedAt: minutesAgo(60),
        endedAt: minutesAgo(10),
      });
      expect(res.status).toBe(404);
      expect(storage.addGamePlaySession).not.toHaveBeenCalled();
    });

    it("answers 404 and creates nothing for an unknown game", async () => {
      const res = await withKey(request(app).post("/api/integration/play-sessions")).send({
        title: "Unknown Quest",
        startedAt: minutesAgo(60),
        endedAt: minutesAgo(10),
      });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("GAME_NOT_FOUND");
      expect(storage.addGamePlaySession).not.toHaveBeenCalled();
    });

    it("does not count a retried session twice", async () => {
      const startedAt = minutesAgo(60);
      (storage.getGamePlaySessions as Mock).mockResolvedValue([
        { id: "session-0", gameId: "game-1", source: "playnite", startedAt: new Date(startedAt) },
      ]);
      const res = await withKey(request(app).post("/api/integration/play-sessions")).send({
        title: "Hades",
        startedAt,
        endedAt: minutesAgo(10),
      });
      expect(res.status).toBe(200);
      expect(res.body.duplicate).toBe(true);
      expect(storage.addGamePlaySession).not.toHaveBeenCalled();
    });

    it("does not treat a manual session with the same start as a duplicate", async () => {
      const startedAt = minutesAgo(60);
      (storage.getGamePlaySessions as Mock).mockResolvedValue([
        { id: "session-0", gameId: "game-1", source: "manual", startedAt: new Date(startedAt) },
      ]);
      const res = await withKey(request(app).post("/api/integration/play-sessions")).send({
        title: "Hades",
        startedAt,
        endedAt: minutesAgo(10),
      });
      expect(res.status).toBe(201);
      expect(storage.addGamePlaySession).toHaveBeenCalledTimes(1);
    });

    it("stores one session when the same request is retried concurrently", async () => {
      const stored: Array<Record<string, unknown>> = [];
      (storage.getGamePlaySessions as Mock).mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return stored.map((s) => ({ ...s }));
      });
      (storage.addGamePlaySession as Mock).mockImplementation(
        async (s: Record<string, unknown>) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          const row = { id: `session-${stored.length}`, ...s };
          stored.push(row);
          return row;
        }
      );
      const body = { title: "Hades", startedAt: minutesAgo(60), endedAt: minutesAgo(10) };
      const send = () => withKey(request(app).post("/api/integration/play-sessions")).send(body);
      const [a, b, c] = await Promise.all([send(), send(), send()]);
      expect([a.status, b.status, c.status].sort()).toEqual([200, 200, 201]);
      expect(stored).toHaveLength(1);
    });

    it("never matches a title that normalizes to nothing", async () => {
      (storage.getUserGames as Mock).mockResolvedValue([
        { id: "game-2", userId: USER.id, title: "ゲーム", steamAppId: null },
      ]);
      const res = await withKey(request(app).post("/api/integration/play-sessions")).send({
        title: "別のゲーム",
        startedAt: minutesAgo(60),
        endedAt: minutesAgo(10),
      });
      expect(res.status).toBe(404);
      expect(storage.addGamePlaySession).not.toHaveBeenCalled();
    });

    it("applies the manual-entry limits", async () => {
      const post = (body: Record<string, unknown>) =>
        withKey(request(app).post("/api/integration/play-sessions")).send({
          title: "Hades",
          ...body,
        });
      expect((await post({ startedAt: minutesAgo(10), endedAt: minutesAgo(60) })).status).toBe(400);
      expect((await post({ startedAt: minutesAgo(26 * 60), endedAt: minutesAgo(60) })).status).toBe(
        400
      );
      const future = new Date(Date.now() + 3_600_000).toISOString();
      expect((await post({ startedAt: minutesAgo(10), endedAt: future })).status).toBe(400);
      expect((await post({ startedAt: "not a date", endedAt: future })).status).toBe(400);
      expect(
        (
          await withKey(request(app).post("/api/integration/play-sessions")).send({
            startedAt: minutesAgo(10),
            endedAt: minutesAgo(5),
          })
        ).status
      ).toBe(400);
    });

    it("needs the library:write scope", async () => {
      keyOverrides = { scope: "read" };
      const res = await withKey(request(app).post("/api/integration/play-sessions")).send({
        title: "Hades",
        startedAt: minutesAgo(60),
        endedAt: minutesAgo(10),
      });
      expect(res.status).toBe(403);
    });

    it("answers 500 when storage fails", async () => {
      (storage.getUserGames as Mock).mockRejectedValue(new Error("db unavailable"));
      const res = await withKey(request(app).post("/api/integration/play-sessions")).send({
        title: "Hades",
        startedAt: minutesAgo(60),
        endedAt: minutesAgo(10),
      });
      expect(res.status).toBe(500);
    });
  });

  describe("API key management (JWT only)", () => {
    const authed = (req: request.Test) => req.set("Authorization", `Bearer ${tokenFor(USER.id)}`);

    it("returns the raw key exactly once, on creation", async () => {
      (storage.getApiKeys as Mock).mockResolvedValue([]);
      (storage.addApiKey as Mock).mockImplementation(
        async (key: { name: string; prefix: string }) => ({
          id: "key-2",
          userId: USER.id,
          name: key.name,
          prefix: key.prefix,
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        })
      );

      const res = await authed(request(app).post("/api/api-keys")).send({ name: "Playnite" });

      expect(res.status).toBe(201);
      expect(res.body.key).toMatch(/^qsr_/);
      expect(res.body).not.toHaveProperty("keyHash");

      // What got persisted must be the hash, never the key itself.
      const stored = (storage.addApiKey as Mock).mock.calls[0][0];
      expect(stored.keyHash).not.toContain(res.body.key);
      const { hashApiKey } = await import("../auth.js");
      expect(stored.keyHash).toBe(hashApiKey(res.body.key));
    });

    it("never lets a shared cache store key data or a freshly-minted raw key", async () => {
      (storage.getApiKeys as Mock).mockResolvedValue([]);
      (storage.addApiKey as Mock).mockImplementation(
        async (key: { userId: string; name: string; keyHash: string; prefix: string }) => ({
          id: "key-1",
          userId: key.userId,
          name: key.name,
          prefix: key.prefix,
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        })
      );

      const list = await authed(request(app).get("/api/api-keys"));
      expect(list.headers["cache-control"]).toBe("no-store");

      const created = await authed(request(app).post("/api/api-keys")).send({ name: "Playnite" });
      expect(created.headers["cache-control"]).toBe("no-store");
    });

    it("returns 500 when listing keys fails", async () => {
      (storage.getApiKeys as Mock).mockRejectedValue(new Error("db unavailable"));
      const res = await authed(request(app).get("/api/api-keys"));
      expect(res.status).toBe(500);
      expect(res.body.error).toBe("Failed to list API keys");
    });

    it("never exposes the hash when listing keys", async () => {
      (storage.getApiKeys as Mock).mockResolvedValue([
        {
          id: "key-1",
          userId: USER.id,
          name: "Playnite",
          prefix: "qsr_abc",
          createdAt: null,
          lastUsedAt: null,
        },
      ]);

      const res = await authed(request(app).get("/api/api-keys"));

      expect(res.status).toBe(200);
      expect(res.body[0]).not.toHaveProperty("keyHash");
    });

    it("rejects a blank name", async () => {
      const res = await authed(request(app).post("/api/api-keys")).send({ name: "  " });
      expect(res.status).toBe(400);
    });

    it("returns 409 when storage reports the per-user key cap is reached", async () => {
      // storage.addApiKey does the count-and-insert atomically and throws
      // this exact message when the cap is hit; the route translates it to
      // a 409 rather than a generic 500.
      (storage.addApiKey as Mock).mockRejectedValue(new Error("API key limit reached"));

      const res = await authed(request(app).post("/api/api-keys")).send({ name: "One too many" });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/at most/i);
    });

    it("returns 500 when key creation fails for a reason other than the cap", async () => {
      (storage.addApiKey as Mock).mockRejectedValue(new Error("db unavailable"));

      const res = await authed(request(app).post("/api/api-keys")).send({ name: "Playnite" });

      expect(res.status).toBe(500);
      expect(res.body.error).toBe("Failed to create API key");
    });

    it("revokes a key scoped to the calling user", async () => {
      const keyId = "11111111-1111-4111-8111-111111111111";
      (storage.removeApiKey as Mock).mockResolvedValue(true);
      const res = await authed(request(app).delete(`/api/api-keys/${keyId}`));

      expect(res.status).toBe(204);
      expect(storage.removeApiKey).toHaveBeenCalledWith(keyId, USER.id);
    });

    it("returns 404 when the key belongs to someone else", async () => {
      const keyId = "22222222-2222-4222-8222-222222222222";
      (storage.removeApiKey as Mock).mockResolvedValue(false);
      const res = await authed(request(app).delete(`/api/api-keys/${keyId}`));
      expect(res.status).toBe(404);
    });

    it("rejects a malformed key ID before it ever reaches storage", async () => {
      const res = await authed(request(app).delete("/api/api-keys/not-a-uuid"));
      expect(res.status).toBe(400);
      expect(storage.removeApiKey).not.toHaveBeenCalled();
    });

    it("returns 500 when revocation fails", async () => {
      const keyId = "33333333-3333-4333-8333-333333333333";
      (storage.removeApiKey as Mock).mockRejectedValue(new Error("db unavailable"));

      const res = await authed(request(app).delete(`/api/api-keys/${keyId}`));

      expect(res.status).toBe(500);
      expect(res.body.error).toBe("Failed to revoke API key");
    });
  });
});

describe("integrationRouter's own auth guard", () => {
  // Every real mount point runs this router behind authenticateApiKeyOrToken,
  // so req.user is always populated by the time a request reaches it. This
  // guard only exists as defence-in-depth against a future mount that forgets
  // that middleware -- exercise it directly, without going through the app's
  // real auth stack, to prove it actually blocks an unauthenticated request.
  it("returns 401 when mounted without an authentication middleware in front of it", async () => {
    const { integrationRouter } = await import("../routes/integration.js");
    const app = express();
    app.use(express.json());
    app.use("/api/integration", integrationRouter);

    const res = await request(app).get("/api/integration/ping");

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Unauthorized");
  });
});
