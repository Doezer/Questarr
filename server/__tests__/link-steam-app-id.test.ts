import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activeTestDialects, setupTestDb, type TestDb } from "./helpers/db-harness.js";

describe.each(activeTestDialects())("linkSteamAppId (%s)", (dialect) => {
  let ctx: TestDb;
  beforeAll(async () => {
    ctx = await setupTestDb(dialect);
  });
  afterAll(async () => {
    await ctx?.teardown();
  });

  it("writes only while the game has no Steam id and is still the same IGDB game", async () => {
    const user = await ctx.storage.registerSetupUser({ username: "owner", passwordHash: "hash" });
    const { id } = await ctx.storage.addGame({
      userId: user.id,
      igdbId: 7,
      title: "Hades",
      status: "owned",
    });
    expect(await ctx.storage.linkSteamAppId(id, 8, 10)).toBeUndefined();
    expect(await ctx.storage.linkSteamAppId(id, 7, 10)).toMatchObject({ steamAppId: 10 });
    expect(await ctx.storage.linkSteamAppId(id, 7, 20)).toBeUndefined();
    expect(await ctx.storage.getGame(id)).toMatchObject({ steamAppId: 10 });
  });

  it("links a game without an IGDB id when none is expected", async () => {
    const [user] = await ctx.storage.getAllUsers();
    const { id } = await ctx.storage.addGame({ userId: user!.id, title: "Indie", status: "owned" });
    expect(await ctx.storage.linkSteamAppId(id, 7, 30)).toBeUndefined();
    expect(await ctx.storage.linkSteamAppId(id, null, 30)).toMatchObject({ steamAppId: 30 });
  });
});
