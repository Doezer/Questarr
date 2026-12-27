import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setupTestDb, type TestDb } from "./helpers/db-harness.js";

const igdb = vi.hoisted(() => ({ byIds: vi.fn() }));
vi.mock("../socket.js", () => ({ notifyUser: vi.fn() }));
vi.mock("../igdb.js", () => ({
  igdbClient: {
    isConfigured: async () => true,
    getGamesByIds: igdb.byIds,
    formatGameData: (game: { id: number; name: string }) => ({
      igdbId: game.id,
      title: game.name,
      isAdultContent: false,
      isAgeRestricted: false,
      platforms: [],
      genres: [],
      themes: [],
    }),
  },
}));

type Mode = "paged" | "legacy-array" | "legacy-huge" | "short-page" | "garbage" | "endless";
let mode: Mode = "paged";
const TOTAL = 35_000;
const TOKEN = "good-token";

/** A mock of RomM's `GET /api/roms` (limit/offset paging, bearer token). */
function mockRomm(): http.Server {
  return http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      return res.end('{"detail":"Not authenticated"}');
    }
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== "/api/roms") return res.end("[]");
    const limit = Number(url.searchParams.get("limit"));
    const offset = Number(url.searchParams.get("offset"));
    // Every game has two regional ROMs; every 10th game sits on a platform Questarr does not know.
    const rom = (i: number) => {
      const game = Math.floor(i / 2) + 1;
      const known = game % 10 !== 0;
      return {
        id: i + 1,
        name: `Game ${game}`,
        igdb_id: game % 7 === 0 ? null : game,
        platform_slug: known ? "snes" : "some-unknown-platform",
        platform_fs_slug: known ? "snes" : "some-unknown-platform",
        platform_display_name: known ? "SNES" : "Mystery",
        fs_name: `Game ${game} (${i % 2 ? "Europe" : "USA"}).sfc`,
      };
    };
    // A broken server: full pages for ever and no total.
    if (mode === "endless") {
      return res.end(
        JSON.stringify({ items: Array.from({ length: limit }, (_, k) => rom(offset + k)) })
      );
    }
    const items = Array.from({ length: Math.max(0, Math.min(limit, TOTAL - offset)) }, (_, k) =>
      rom(offset + k)
    );
    if (mode === "short-page") {
      return res.end(JSON.stringify({ items: [rom(0)], total: 500, limit, offset }));
    }
    if (mode === "legacy-huge") {
      return res.end(JSON.stringify(Array.from({ length: 100_001 }, (_, k) => rom(k))));
    }
    if (mode === "legacy-array") return res.end(JSON.stringify(items));
    if (mode === "garbage") return res.end('{"message":"hello"}');
    return res.end(JSON.stringify({ items, total: TOTAL, limit, offset }));
  });
}

describe("RomM API client and a large import", () => {
  let ctx: TestDb;
  let server: http.Server;
  let userId: string;
  beforeAll(async () => {
    ctx = await setupTestDb("sqlite");
    userId = (await ctx.storage.registerSetupUser({ username: "owner", passwordHash: "hash" })).id;
    server = mockRomm().listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { writeRommSettings } = await import("../romm.js");
    await writeRommSettings({
      enabled: true,
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      apiToken: TOKEN,
    });
  }, 60_000);
  afterAll(async () => {
    server?.close();
    await ctx?.teardown();
  });

  it("pages through a 35,000 ROM library and groups it", async () => {
    mode = "paged";
    const { getRommOwnedGames } = await import("../romm-library-import.js");
    const groups = (await getRommOwnedGames())!;
    // 17,500 games, minus every 7th (no IGDB id).
    const expected = Array.from({ length: 17_500 }, (_, i) => i + 1).filter((g) => g % 7 !== 0);
    expect(groups).toHaveLength(expected.length);
    expect(groups.every((g) => g.romCount === 2)).toBe(true);
  }, 60_000);

  it("rejects a wrong token, an unreadable answer and reads a legacy plain list", async () => {
    const { readRommSettings, rommClient } = await import("../romm.js");
    const settings = await readRommSettings();
    await expect(rommClient.listAllRoms({ ...settings, apiToken: "bad" })).rejects.toThrow(
      /rejected the API token/
    );
    mode = "garbage";
    await expect(rommClient.listAllRoms(settings)).rejects.toThrow(/did not return a ROM list/);
    mode = "legacy-array";
    expect(await rommClient.listAllRoms(settings)).toHaveLength(250);
    mode = "paged";
  });

  it("refuses a legacy list over the ROM limit", async () => {
    const { readRommSettings, rommClient } = await import("../romm.js");
    mode = "legacy-huge";
    await expect(rommClient.listAllRoms(await readRommSettings())).rejects.toThrow(
      /catalog read was stopped/
    );
    mode = "paged";
  }, 60_000);

  it("refuses a short page that still leaves ROMs unread", async () => {
    const { readRommSettings, rommClient } = await import("../romm.js");
    mode = "short-page";
    await expect(rommClient.listAllRoms(await readRommSettings())).rejects.toThrow(
      /incomplete ROM list/
    );
    mode = "paged";
  });

  it("gives up on a catalog that never ends", async () => {
    const { readRommSettings, rommClient } = await import("../romm.js");
    mode = "endless";
    await expect(rommClient.listAllRoms(await readRommSettings())).rejects.toThrow(
      /catalog read was stopped/
    );
    mode = "paged";
  }, 60_000);

  it("adds each game once, keeps unknown platforms untargeted, and a rerun changes nothing", async () => {
    const { groupRoms, importRommLibraryBatch } = await import("../romm-library-import.js");
    const { rommClient, readRommSettings } = await import("../romm.js");
    const groups = groupRoms(await rommClient.listAllRoms(await readRommSettings()));
    const byId = (n: number) => groups.find((g) => g.rommGameId === n)!;
    // Game 1 is already in the library (and has a status the import must not touch).
    await ctx.storage.addGame({
      userId,
      igdbId: 1,
      title: "Game 1",
      status: "playing",
      source: "manual",
    } as Parameters<typeof ctx.storage.addGame>[0]);
    // IGDB knows games 1, 2 and 10 (10 sits on a platform Questarr has no slug for).
    igdb.byIds.mockImplementation(async (ids: number[]) =>
      ids
        .filter((id) => [2, 10].includes(id))
        .map((id) => ({
          id,
          name: `Game ${id}`,
          platforms: [{ id: 19, name: "Super Nintendo Entertainment System" }],
        }))
    );
    const batch = [byId(1), byId(2), byId(10), byId(3)];
    const first = await importRommLibraryBatch(userId, batch);
    expect(first.map((r) => [r.rommGameId, r.outcome])).toEqual([
      [1, "duplicate"],
      [2, "added"],
      [10, "added"],
      [3, "not_found"],
    ]);
    const library = () => ctx.storage.getUserGames(userId, true);
    const snapshot = JSON.stringify(
      (await library()).map((g) => [g.igdbId, g.status, g.targetPlatformId]).sort()
    );
    const rows = await library();
    expect(rows.filter((g) => g.igdbId === 1)).toHaveLength(1);
    expect(rows.find((g) => g.igdbId === 1)?.status).toBe("playing");
    expect(rows.find((g) => g.igdbId === 2)?.targetPlatformId).toBe(19);
    expect(rows.find((g) => g.igdbId === 10)?.targetPlatformId ?? null).toBeNull();
    // Rerun: everything already there, nothing is added or changed.
    const second = await importRommLibraryBatch(userId, batch);
    expect(second.map((r) => r.outcome)).toEqual([
      "duplicate",
      "duplicate",
      "duplicate",
      "not_found",
    ]);
    expect(
      JSON.stringify((await library()).map((g) => [g.igdbId, g.status, g.targetPlatformId]).sort())
    ).toBe(snapshot);
  });
});
