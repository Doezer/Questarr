import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express, { type Request, type Response, type NextFunction } from "express";
import request from "supertest";
import { activeTestDialects, setupTestDb, type TestDb } from "./helpers/db-harness.js";

const fixtures = vi.hoisted(() => ({
  safeFetch: vi.fn(),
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
vi.mock("../ssrf.js", () => ({ safeFetch: fixtures.safeFetch }));
vi.mock("../socket.js", () => ({ notifyUser: fixtures.notify }));
vi.mock("../apprise.js", () => ({ appriseClient: { send: vi.fn() } }));
vi.mock("../credential-crypto.js", () => ({
  encryptCredential: async (value: string) => `enc:${value}`,
  decryptCredential: async (value: string) => value.replace(/^enc:/, ""),
}));

const CODE = "oF8OSgZVMFb7a8Y3Dolrz4YPqDUnG7TCTsekYKcWnFNcmWWC";
const LOGIN_ADDRESS = `https://embed.gog.com/on_login_success?origin=client&code=${CODE}`;
const T0 = new Date("2026-12-24T10:00:00Z");
const hours = (n: number) => new Date(T0.getTime() + n * 3_600_000);

const json = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  headers: { get: () => null },
  json: async () => body,
});

type Item = { date_unlocked: string | null };
const item = (unlockedAt: string | null): Item => ({ date_unlocked: unlockedAt });

interface GogWorld {
  /** Achievements by product id; a missing id answers 404 (no achievements). */
  achievements: Record<string, Item[] | "error">;
  products: { id: number; title: string }[];
  loggedIn: boolean;
  /** Refresh tokens GOG accepts. */
  validRefresh: Set<string>;
  rotate: boolean;
}

let counter = 0;
const world: GogWorld = {
  achievements: {},
  products: [],
  loggedIn: true,
  validRefresh: new Set(),
  rotate: true,
};

function resetWorld() {
  counter = 0;
  world.achievements = {};
  world.products = [];
  world.loggedIn = true;
  world.validRefresh = new Set();
  world.rotate = true;
}

function answerGog() {
  fixtures.safeFetch.mockImplementation(async (url: string) => {
    const u = new URL(String(url));
    if (u.host === "auth.gog.com" && u.pathname === "/token") {
      const grant = u.searchParams.get("grant_type");
      if (grant === "authorization_code" && u.searchParams.get("code") !== CODE) {
        return json({ error: "invalid_grant" }, 400);
      }
      if (grant === "refresh_token") {
        const old = u.searchParams.get("refresh_token") ?? "";
        if (!world.validRefresh.has(old)) return json({ error: "invalid_grant" }, 400);
        if (world.rotate) world.validRefresh.delete(old);
      }
      const refresh =
        world.rotate || grant === "authorization_code" ? `refresh-${++counter}` : "refresh-1";
      world.validRefresh.add(refresh);
      return json({
        access_token: `access-${counter}`,
        refresh_token: refresh,
        user_id: "4821",
      });
    }
    if (u.pathname === "/userData.json") {
      return json({ isLoggedIn: world.loggedIn, username: "VincentG", userId: "4821" });
    }
    if (u.pathname === "/account/getFilteredProducts") {
      return json({ totalPages: 1, products: world.products });
    }
    const match = /^\/clients\/(\d+)\/users\/4821\/achievements$/.exec(u.pathname);
    if (u.host === "gameplay.gog.com" && match) {
      const found = world.achievements[match[1]!];
      if (found === "error") return json({}, 500);
      if (!found) return json({}, 404);
      return json({ total_count: found.length, items: found });
    }
    return json({}, 404);
  });
}

describe("GOG sign-in address", () => {
  it("finds the code in an address or a bare code", async () => {
    const { extractLoginCode } = await import("../gog.js");
    expect(extractLoginCode(LOGIN_ADDRESS)).toBe(CODE);
    expect(extractLoginCode(`  ${CODE}  `)).toBe(CODE);
    expect(extractLoginCode("https://embed.gog.com/on_login_success?origin=client")).toBeNull();
    expect(extractLoginCode("hello")).toBeNull();
  });
});

describe("GOG matching", () => {
  it("matches the title on a PC copy only", async () => {
    const { matchGogGame } = await import("../gog.js");
    const products = [{ id: "1", title: "The Witcher 3: Wild Hunt", unlocked: 0 }];
    const pc = { title: "The Witcher 3: Wild Hunt", platforms: ["PC (Microsoft Windows)"] };
    expect(matchGogGame(pc, products)).toBe(products[0]);
    expect(matchGogGame({ ...pc, platforms: ["PlayStation 5"] }, products)).toBeNull();
    expect(matchGogGame({ ...pc, title: "Other" }, products)).toBeNull();
  });
});

describe.each(activeTestDialects())("GOG achievements sync (%s)", (dialect) => {
  let ctx: TestDb;
  let app: express.Express;
  let userId: string;
  let gameId: string;
  let noAchievementsId: string;
  let gog: typeof import("../gog-sync.js");

  async function connect() {
    answerGog();
    await gog.gogAccount.saveAccount(userId, { secret: `login:${LOGIN_ADDRESS}` });
    await gog.gogAccount.setEnabled(userId, true);
    fixtures.safeFetch.mockClear();
  }

  beforeAll(async () => {
    ctx = await setupTestDb(dialect);
    const user = await ctx.storage.registerSetupUser({ username: "owner", passwordHash: "hash" });
    userId = user.id;
    gog = await import("../gog-sync.js");
    const { gogRoutes } = await import("../gog-routes.js");
    app = express();
    app.use(express.json());
    app.use(gogRoutes);
  }, 60_000);
  afterAll(async () => {
    await ctx?.teardown();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    resetWorld();
    fixtures.user.id = userId;
    for (const game of await ctx.storage.getUserGames(userId, true)) {
      await ctx.storage.removeGame(game.id);
    }
    gameId = (
      await ctx.storage.addGame({
        userId,
        igdbId: Math.floor(Math.random() * 1e9),
        title: "Gwent",
        status: "owned",
        platforms: ["PC (Microsoft Windows)"],
      })
    ).id;
    noAchievementsId = (
      await ctx.storage.addGame({
        userId,
        igdbId: Math.floor(Math.random() * 1e9),
        title: "Old Classic",
        status: "owned",
        platforms: ["PC (Microsoft Windows)"],
      })
    ).id;
    world.products = [
      { id: 111, title: "Gwent" },
      { id: 222, title: "Old Classic" },
      { id: 333, title: "Not in the library" },
    ];
    world.achievements = {
      "111": [item("2026-12-01T10:00:00Z"), item(null), item(null), item("2026-12-05T09:00:00Z")],
    };
    await gog.gogAccount.clearAccount(userId);
  });

  it("stores matched games, drops games without achievements and notifies on new unlocks", async () => {
    await connect();
    expect(await gog.gogAccount.sync(userId, { now: T0 })).toEqual({
      gamesSynced: 1,
      newUnlocks: 0,
    });
    const rows = await ctx.storage.getUserAchievementProgress(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ gameId, provider: "gog", unlocked: 2, total: 4 });
    expect(rows.some((r) => r.gameId === noAchievementsId)).toBe(false);
    expect(await ctx.storage.getNotifications(userId)).toHaveLength(0);

    world.achievements["111"] = [
      item("2026-12-01T10:00:00Z"),
      item("2026-12-24T09:00:00Z"),
      item(null),
      item("2026-12-05T09:00:00Z"),
    ];
    expect(await gog.gogAccount.sync(userId, { now: hours(13) })).toEqual({
      gamesSynced: 1,
      newUnlocks: 1,
    });
    expect(fixtures.notify).toHaveBeenCalledWith("achievementsUpdated", { source: "gog" }, userId);
  });

  it("keeps the new refresh token GOG hands out, so the next run can sign in", async () => {
    await connect();
    await gog.gogAccount.sync(userId, { now: T0 });
    const first = await gog.gogAccount.getCredentials(userId);
    await gog.gogAccount.sync(userId, { now: hours(13), force: true });
    const second = await gog.gogAccount.getCredentials(userId);
    expect(second?.secret).not.toBe(first?.secret);
    // Both runs signed in: the old token is refused by the fake GOG once replaced.
    expect((await gog.gogAccount.getStatus(userId)).lastError).toBeNull();
    expect(second).toMatchObject({ username: "VincentG", accountId: "4821" });
  });

  it("keeps the stored progress of a game GOG could not read", async () => {
    await connect();
    await gog.gogAccount.sync(userId, { now: T0 });
    world.achievements["111"] = "error";
    await gog.gogAccount.sync(userId, { now: hours(13) });
    expect(await ctx.storage.getUserAchievementProgress(userId)).toHaveLength(1);
  });

  it("reports a refused sign-in without leaking a token", async () => {
    await connect();
    world.validRefresh.clear();
    expect(await gog.gogAccount.sync(userId, { now: T0 })).toEqual({
      gamesSynced: 0,
      newUnlocks: 0,
    });
    const status = await gog.gogAccount.getStatus(userId);
    expect(status.lastError).toMatch(/GOG/);
    expect(JSON.stringify(status)).not.toMatch(/refresh-|access-|oF8OSg/);
  });

  it("does not bring a removed account back when a run finishes after the removal", async () => {
    await connect();
    const answer = fixtures.safeFetch.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fixtures.safeFetch.mockImplementation(async (url: string) => {
      // The sign-in of the run is slow: the account is removed while it is in flight.
      if (String(url).includes("grant_type=refresh_token")) await gate;
      return answer(url);
    });
    const running = gog.gogAccount.sync(userId, { now: T0 });
    await vi.waitFor(() => expect(fixtures.safeFetch).toHaveBeenCalled());
    await gog.gogAccount.clearAccount(userId);
    release();
    await running;
    expect(await gog.gogAccount.getCredentials(userId)).toBeNull();
    expect(await ctx.storage.getUserAchievementProgress(userId)).toHaveLength(0);
  });

  it("saves, shows and removes the account over HTTP", async () => {
    answerGog();
    const bad = await request(app)
      .put("/api/gog-achievements/credentials")
      .send({ login: "not an address" });
    expect(bad.status).toBe(400);

    const saved = await request(app)
      .put("/api/gog-achievements/credentials")
      .send({ login: LOGIN_ADDRESS });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ available: true, username: "VincentG" });
    expect(JSON.stringify(saved.body)).not.toMatch(/refresh-|access-|oF8OSg/);

    const refused = await request(app)
      .put("/api/gog-achievements/credentials")
      .send({
        login: `https://embed.gog.com/on_login_success?origin=client&code=WrongCode${"x".repeat(30)}`,
      });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/GOG/);

    const removed = await request(app).delete("/api/gog-achievements/credentials");
    expect(removed.body).toMatchObject({ available: false, enabled: false, username: null });
  });

  it("needs a signed-in account to sync", async () => {
    await expect(gog.gogAccount.sync(userId, { force: true })).rejects.toBeDefined();
    const res = await request(app).put("/api/gog-achievements/credentials").send({});
    expect(res.status).toBe(400);
  });
});
